// 训练中自适应：练完一组，下一组该加还是该减。
//
// 这是运动房里的真问题：用户不知道该不该加重量。只在开练时算一次建议没用，
// 表现是在**组间**变化的。
//
// 规则刻意保守：只有「做满且轻松」才加一档；没做满就降，差 2 次以上降两档。
// 宁可少加，不可多加——第一组失败会把整场训练的心态打掉。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// `sessionMachine.ts` 里用的是无扩展名的相对导入（NSH 的构建器认，node 不认），
// 所以这里补一个解析钩子——与 `session-machine.test.mjs` 同一套做法。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

// 必须在钩子装好**之后**再动态导入：静态 import 会被提升到 registerHooks 之前执行。
const { applyAdviceWeight, createSession, defaultSet, prescribeNextSet, sessionReducer } =
  await import("../src/lib/sessionMachine.ts");

const STEP = 2.5;

function input(overrides) {
  return {
    id: "x",
    name: "杠铃卧推",
    equipment: "barbell",
    note: "",
    repSec: 4,
    sets: [
      defaultSet({ kind: "warmup", weightKg: 20, reps: 10 }),
      defaultSet({ weightKg: 40, reps: 8 }),
      defaultSet({ weightKg: 40, reps: 8 }),
      defaultSet({ weightKg: 40, reps: 8 }),
    ],
    ...overrides,
  };
}

function completed(reps, difficulty, weightKg = 40) {
  return defaultSet({ weightKg, reps, difficulty });
}

test("做满且轻松 → 加一档", () => {
  const out = prescribeNextSet(completed(8, "easy"), STEP, 8);
  assert.equal(out.weightKg, 42.5);
  assert.equal(out.deltaKg, 2.5);
  assert.match(out.reason, /轻松/);
});

test("做满且正常 → 保持", () => {
  const out = prescribeNextSet(completed(8, "normal"), STEP, 8);
  assert.equal(out.weightKg, 40);
  assert.equal(out.deltaKg, 0);
});

test("做满但很吃力 → 守住，不加", () => {
  const out = prescribeNextSet(completed(8, "hard"), STEP, 8);
  assert.equal(out.weightKg, 40, "已经吃力还加，下一组大概率失败");
});

test("没做满 1 次 → 降一档", () => {
  const out = prescribeNextSet(completed(7, "hard"), STEP, 8);
  assert.equal(out.weightKg, 37.5);
});

test("少 2 次以上 → 降两档", () => {
  const out = prescribeNextSet(completed(5, "hard"), STEP, 8);
  assert.equal(out.weightKg, 35);
  assert.match(out.reason, /降 2 档/);
});

test("自重动作调次数而不是重量", () => {
  const easy = prescribeNextSet(defaultSet({ weightKg: null, reps: 10, difficulty: "easy" }), STEP, 10);
  assert.equal(easy.weightKg, null);
  assert.equal(easy.reps, 11);

  const missed = prescribeNextSet(defaultSet({ weightKg: null, reps: 8, difficulty: "hard" }), STEP, 10);
  assert.equal(missed.reps, 9);
});

test("重量不会被降到负数", () => {
  const out = prescribeNextSet(completed(3, "hard", 2.5), STEP, 8);
  assert.ok(out.weightKg >= 0, `实际 ${out.weightKg}`);
});

test("完成一组后，下一组自动按表现改重量", () => {
  // 热身 20kg×10 → 第一组正式 40kg×8 轻松 → 第二组应变成 42.5kg
  let state = createSession([input()]);
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "completeSet" }); // 热身
  state = sessionReducer(state, { type: "skipRest" });
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "setDifficulty", exerciseIndex: 0, setIndex: 1, difficulty: "easy" });
  state = sessionReducer(state, { type: "completeSet" });

  const next = state.exercises[0].sets[2];
  assert.equal(next.weightKg, 42.5, `实际 ${next.weightKg}`);
});

test("用户自己调过的下一组不被覆盖", () => {
  let state = createSession([input()]);
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "completeSet" });
  state = sessionReducer(state, { type: "skipRest" });
  state = sessionReducer(state, { type: "startNow" });
  // 用户手动把第二组改成 60kg：说明他有自己的判断。
  state = sessionReducer(state, {
    type: "setWeight",
    kg: 60,
    exerciseIndex: 0,
    setIndex: 2,
  });
  state = sessionReducer(state, { type: "setDifficulty", exerciseIndex: 0, setIndex: 1, difficulty: "easy" });
  state = sessionReducer(state, { type: "completeSet" });

  assert.equal(state.exercises[0].sets[2].weightKg, 60, "不该覆盖用户手动设的重量");
});

test("热身组不参与自适应", () => {
  let state = createSession([input()]);
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "completeSet" }); // 热身 20kg×10
  const work = state.exercises[0].sets[1];
  assert.equal(work.weightKg, 40, "热身的轻松不代表正式组该加");
});

test("建议重量真的写进还没做的实做组", () => {
  // 「建议」如果只停在卡片上，就等于没做——这里固定它必须变成起始重量。
  let state = createSession([input()]);
  state = applyAdviceWeight(state, 45);
  const workWeights = state.exercises[0].sets.filter((s) => s.kind === "work").map((s) => s.weightKg);
  assert.deepEqual(workWeights, [45, 45, 45]);
  // 热身不受影响：热身配重是另一件事，不能跟着建议走。
  assert.equal(state.exercises[0].sets[0].weightKg, 20);
});

test("建议不覆盖已经做完的组", () => {
  let state = createSession([input()]);
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "completeSet" }); // 热身完成
  state = sessionReducer(state, { type: "skipRest" });
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "completeSet" }); // 第 1 组 40kg 完成
  const before = state.exercises[0].sets[1].weightKg;
  state = applyAdviceWeight(state, 45);
  assert.equal(state.exercises[0].sets[1].weightKg, before, "做完的组是历史，不能改");
  assert.equal(state.exercises[0].sets[2].weightKg, 45, "没做的组才应用建议");
});

test("没有建议或无变化时原样返回", () => {
  const state = createSession([input()]);
  assert.equal(applyAdviceWeight(state, null), state);
  assert.equal(applyAdviceWeight(state, 0), state);

  const applied = applyAdviceWeight(state, 45);
  assert.equal(applyAdviceWeight(applied, 45), applied, "重复应用应返回同一对象");
});

test("建议 + 组间自适应可以叠加", () => {
  // 开练建议 45kg，第一组做满且轻松 → 第二组 47.5kg。
  let state = createSession([input()]);
  state = applyAdviceWeight(state, 45);
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "completeSet" }); // 热身
  state = sessionReducer(state, { type: "skipRest" });
  state = sessionReducer(state, { type: "startNow" });
  state = sessionReducer(state, { type: "setDifficulty", exerciseIndex: 0, setIndex: 1, difficulty: "easy" });
  state = sessionReducer(state, { type: "completeSet" });
  assert.equal(state.exercises[0].sets[2].weightKg, 47.5);
});

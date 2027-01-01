// 训练转换事件 → 全屏提示 / 触感（纯函数测试，node:test 直接跑）。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

const {
  createSession,
  defaultSet,
  sessionReducer,
} = await import("../src/lib/sessionMachine.ts");
const { cueForTransition, hapticForTransition } = await import("../src/lib/sessionCue.ts");
const { SESSION_MOODS } = await import("../src/lib/sessionMood.ts");
const { AA_NORMAL_TEXT, tokenContrast } = await import("../src/lib/contrast.ts");

function exercise(overrides = {}) {
  return {
    id: "e1",
    name: "杠铃卧推",
    equipment: "barbell",
    note: "",
    repSec: 4,
    sets: [defaultSet({ weightKg: 20 }), defaultSet({ weightKg: 20 })],
    ...overrides,
  };
}

function run(initial, actions) {
  return actions.reduce((state, action) => sessionReducer(state, action), initial);
}

const apply = (state, action) => sessionReducer(state, action);

/** 开始第一组并完成它 → 进入休息。 */
function restingAfterFirstSet(state) {
  return run(state, [{ type: "startNow" }, { type: "completeSet" }]);
}

test("触感：单组完成 medium，整场完成 success，不重复", () => {
  const state = createSession([exercise()]);
  const work = run(state, [{ type: "startNow" }]);
  const rest = apply(work, { type: "completeSet" });
  assert.equal(hapticForTransition(work, rest, "completeSet"), "medium");
  assert.equal(cueForTransition(work, rest, "completeSet"), null);

  // 最后一组（第 2 组）做组中：完成这一组直接进 done。
  const lastWork = run(state, [
    { type: "startNow" },
    { type: "completeSet" },
    { type: "tick", seconds: 90 },
    { type: "startNow" },
  ]);
  assert.equal(lastWork.phase, "work");
  assert.equal(lastWork.setIndex, 1);
  const done = apply(lastWork, { type: "completeSet" });
  assert.equal(done.phase, "done");
  assert.equal(hapticForTransition(lastWork, done, "completeSet"), "success");
  assert.equal(cueForTransition(lastWork, done, "completeSet"), null);
});

test("触感：休息自然结束 warning，手动跳过 light", () => {
  const state = createSession([exercise()]);
  const rest = restingAfterFirstSet(state);
  const natural = apply(rest, { type: "tick", seconds: rest.restLeft });
  assert.equal(natural.phase, "prepare");
  assert.equal(hapticForTransition(rest, natural, "tick"), "warning");

  const skipped = apply(rest, { type: "skipRest" });
  assert.equal(skipped.phase, "prepare");
  assert.equal(hapticForTransition(rest, skipped, "skipRest"), "light");
});

test("触感：跳过本组、开始做组、重做上一组都不震", () => {
  const state = createSession([exercise()]);
  const work = run(state, [{ type: "startNow" }]);
  assert.equal(hapticForTransition(state, work, "startNow"), null);

  const skipped = apply(work, { type: "skipSet" });
  assert.equal(skipped.phase, "rest");
  assert.equal(hapticForTransition(work, skipped, "skipSet"), null);

  const rest = apply(work, { type: "completeSet" });
  const redone = apply(rest, { type: "redoLast" });
  assert.equal(redone.phase, "prepare");
  assert.equal(hapticForTransition(rest, redone, "redoLast"), null);
  assert.equal(cueForTransition(rest, redone, "redoLast"), null);
});

test("全屏提示：休息自然结束 → 下一组动作名 / 第几组 / 处方", () => {
  const state = createSession([exercise()]);
  const rest = restingAfterFirstSet(state);
  const next = apply(rest, { type: "tick", seconds: rest.restLeft });
  const cue = cueForTransition(rest, next, "tick");
  assert.ok(cue !== null);
  assert.equal(cue.kind, "rest-elapsed");
  assert.equal(cue.eyebrow, "休息结束");
  assert.equal(cue.title, "杠铃卧推");
  assert.equal(cue.detail, "第 2 / 2 组 · 10 秒后开始");
  assert.equal(cue.prescription, "20 kg × 8 次");
  assert.equal(cue.mood, "act");
  assert.ok(cue.announcement.includes("休息结束"));
  assert.ok(cue.announcement.includes("杠铃卧推"));
});

test("全屏提示：手动跳过休息眉题是「下一组」，换动作是「下一个动作」", () => {
  const sameExercise = createSession([exercise()]);
  const rest = restingAfterFirstSet(sameExercise);
  const skipped = apply(rest, { type: "skipRest" });
  const cue = cueForTransition(rest, skipped, "skipRest");
  assert.ok(cue !== null);
  assert.equal(cue.kind, "rest-skipped");
  assert.equal(cue.eyebrow, "下一组");

  const second = exercise({
    id: "e2",
    name: "哑铃飞鸟",
    equipment: "dumbbell",
    sets: [defaultSet({ weightKg: 8, reps: 6 })],
  });
  const first = exercise({ sets: [defaultSet({ weightKg: 20 })] });
  const crossRest = restingAfterFirstSet(createSession([first, second]));
  assert.equal(crossRest.phase, "rest");
  const crossNext = apply(crossRest, { type: "tick", seconds: crossRest.restLeft });
  const crossCue = cueForTransition(crossRest, crossNext, "tick");
  assert.ok(crossCue !== null);
  assert.equal(crossCue.kind, "next-exercise");
  assert.equal(crossCue.eyebrow, "下一个动作");
  assert.equal(crossCue.title, "哑铃飞鸟");
  assert.equal(crossCue.detail, "第 1 / 1 组 · 10 秒后开始");
  assert.equal(crossCue.prescription, "8 kg × 6 次");
});

test("全屏提示：计时组处方是秒数，热身组标明热身", () => {
  const state = createSession([
    exercise({
      sets: [
        defaultSet({ weightKg: 20 }),
        defaultSet({ kind: "warmup", reps: null, seconds: 45, weightKg: null }),
      ],
    }),
  ]);
  const rest = restingAfterFirstSet(state);
  const next = apply(rest, { type: "tick", seconds: rest.restLeft });
  const cue = cueForTransition(rest, next, "tick");
  assert.ok(cue !== null);
  assert.equal(cue.detail, "热身组 · 第 2 / 2 组 · 10 秒后开始");
  assert.equal(cue.prescription, "45 秒");
});

test("情绪色：每种状态的字色在填充色上至少 4.5:1", () => {
  for (const key of ["prepare", "act", "due", "rest", "done"]) {
    const mood = SESSION_MOODS[key];
    assert.ok(mood !== undefined, `缺少 ${key}`);
    for (const background of [mood.fill, mood.fillTop]) {
      const ratio = tokenContrast(mood.onMood, background);
      assert.ok(ratio !== null, `${key} 的颜色无法解析`);
      assert.ok(
        ratio >= AA_NORMAL_TEXT,
        `${key}.onMood 在 ${background} 上对比度 ${ratio.toFixed(2)}:1 低于 ${AA_NORMAL_TEXT}:1`,
      );
    }
  }
});

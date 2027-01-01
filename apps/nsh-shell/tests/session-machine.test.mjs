// 训练沉浸模式状态机的测试。
//
// 纯函数，用 node:test 直接跑——和 `plates.test.mjs`、`load-basis.test.mjs` 同一套做法。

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
  sessionReducer,
  currentExercise,
  currentSet,
  defaultSet,
  expectedSetSeconds,
  completedBeats,
  totalBeats,
  repIndex,
  stage,
  primaryAction,
  skipLabel,
  exerciseProgress,
  sessionStats,
  loadSetupFor,
  formatRest,
  formatElapsed,
  restPreview,
  DEFAULT_PREPARE_SECONDS,
  DEFAULT_REST_SECONDS,
  MIN_REST_SECONDS,
  MAX_SETS_PER_EXERCISE,
  MAX_REST_SECONDS,
} = await import("../src/lib/sessionMachine.ts");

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

/** 跳过准备直接进入做组。 */
const started = (state) => run(state, [{ type: "startNow" }]);

test("开练先进入准备，倒数 10 秒后自动开始", () => {
  const initial = createSession([exercise()]);
  assert.equal(initial.phase, "prepare");
  assert.equal(initial.prepareLeft, DEFAULT_PREPARE_SECONDS);
  assert.equal(DEFAULT_PREPARE_SECONDS, 10);
  const half = run(initial, [{ type: "tick", seconds: 4 }]);
  assert.equal(half.phase, "prepare");
  assert.equal(half.prepareLeft, 6);
  const begun = run(half, [{ type: "tick", seconds: 6 }]);
  assert.equal(begun.phase, "work");
  assert.equal(begun.setElapsed, 0);
  // 正计时从准备阶段就开始走
  assert.equal(begun.elapsedSec, 10);
});

test("准备阶段可以立即开始", () => {
  const state = started(createSession([exercise()]));
  assert.equal(state.phase, "work");
  assert.equal(state.prepareLeft, 0);
  // 非准备阶段调用无副作用
  assert.deepEqual(run(state, [{ type: "startNow" }]), state);
});

test("悬浮计时三态：准备开做 → 第 n 个第 n 秒 → 请结束休息", () => {
  const initial = createSession([exercise()]);
  assert.deepEqual(stage(initial), {
    kind: "prepare",
    title: "准备开做",
    detail: "10 秒后开始",
    seconds: 10,
    beatsDone: 0,
    beatsTotal: 8,
  });

  const work = run(started(initial), [{ type: "tick", seconds: 8 }]);
  // 一组 8 次 × 4 秒 = 32 秒的预期；第 8 秒时做到第 3 个
  assert.equal(expectedSetSeconds(work), 32);
  assert.equal(repIndex(work), 3);
  assert.equal(stage(work).kind, "act");
  assert.equal(stage(work).title, "第 3 个 · 第 8 秒");

  const due = run(work, [{ type: "tick", seconds: 60 }]);
  assert.equal(stage(due).kind, "due");
  assert.equal(stage(due).title, "请结束休息");
  assert.equal(stage(due).detail, "本组总用时 68 秒");
});

test("计时组没有「第几个」，按目标秒数走", () => {
  const timed = createSession([
    exercise({ sets: [defaultSet({ reps: null, seconds: 30 })] }),
  ]);
  const work = run(started(timed), [{ type: "tick", seconds: 12 }]);
  assert.equal(repIndex(work), null);
  assert.equal(stage(work).title, "第 12 秒");
  assert.equal(stage(work).detail, "目标 30 秒");
  assert.equal(stage(work).kind, "act");
  const due = run(work, [{ type: "tick", seconds: 20 }]);
  assert.equal(stage(due).kind, "due");
});

test("闪烁节拍：计数组按单个动作时长推进，n 次后停在 n", () => {
  // 3 次 × 3 秒：第 3、6、9 秒各完成一次；第 9 秒同时进入到点。
  const state = createSession([
    exercise({
      repSec: 3,
      sets: [defaultSet({ reps: 3, weightKg: 20 }), defaultSet({ reps: 3, weightKg: 20 })],
    }),
  ]);
  assert.equal(totalBeats(state), 3);
  assert.equal(completedBeats(state), 0);

  let work = started(state);
  assert.deepEqual(
    [stage(work).kind, stage(work).beatsDone, stage(work).beatsTotal],
    ["act", 0, 3],
  );
  work = run(work, [{ type: "tick", seconds: 2 }]);
  assert.equal(stage(work).beatsDone, 0);

  work = run(work, [{ type: "tick", seconds: 1 }]);
  assert.equal(stage(work).kind, "act");
  assert.equal(stage(work).beatsDone, 1);
  assert.equal(repIndex(work), 2);

  work = run(work, [{ type: "tick", seconds: 3 }]);
  assert.equal(stage(work).beatsDone, 2);

  work = run(work, [{ type: "tick", seconds: 3 }]);
  assert.equal(stage(work).kind, "due");
  assert.equal(stage(work).beatsDone, 3);

  // 到点后继续计时：不再增加（不补闪第 4 下）。
  work = run(work, [{ type: "tick", seconds: 15 }]);
  assert.equal(stage(work).beatsDone, 3);
  assert.equal(stage(work).beatsTotal, 3);

  // 完成后进入休息：节拍归零。
  const rest = run(work, [{ type: "completeSet" }]);
  assert.equal(stage(rest).kind, "rest");
  assert.equal(stage(rest).beatsDone, 0);
});

test("闪烁节拍：计时组整段算一个动作，到点闪一下", () => {
  const state = createSession([
    exercise({ sets: [defaultSet({ reps: null, seconds: 30 })] }),
  ]);
  assert.equal(totalBeats(state), 1);
  let work = started(state);
  work = run(work, [{ type: "tick", seconds: 29 }]);
  assert.equal(stage(work).kind, "act");
  assert.equal(stage(work).beatsDone, 0);
  work = run(work, [{ type: "tick", seconds: 1 }]);
  assert.equal(stage(work).kind, "due");
  assert.equal(stage(work).beatsDone, 1);
  work = run(work, [{ type: "tick", seconds: 10 }]);
  assert.equal(stage(work).beatsDone, 1);
});

test("完成本组进入休息，本组用时落进记录", () => {
  const work = run(started(createSession([exercise()])), [{ type: "tick", seconds: 40 }]);
  const rest = run(work, [{ type: "completeSet" }]);
  assert.equal(rest.phase, "rest");
  assert.equal(rest.restLeft, DEFAULT_REST_SECONDS);
  const set = rest.exercises[0].sets[0];
  assert.equal(set.done, true);
  assert.equal(set.durationSec, 40);
  assert.equal(set.skipped, false);
});

test("同动作连做时休息不少于 45 秒，跨动作按组内设置", () => {
  const short = createSession([
    exercise({
      sets: [defaultSet({ restSec: 20 }), defaultSet({ restSec: 20 })],
    }),
  ]);
  const sameExercise = run(started(short), [{ type: "completeSet" }]);
  assert.equal(sameExercise.restLeft, MIN_REST_SECONDS);

  const cross = createSession([
    exercise({ sets: [defaultSet({ restSec: 20 })] }),
    exercise({ id: "e2", name: "划船", sets: [defaultSet()] }),
  ]);
  const across = run(started(cross), [{ type: "completeSet" }]);
  assert.equal(across.restLeft, 20);
});

test("休息倒计时归零自动进入下一组的准备", () => {
  const rest = run(started(createSession([exercise()])), [{ type: "completeSet" }]);
  const next = run(rest, [{ type: "tick", seconds: DEFAULT_REST_SECONDS }]);
  assert.equal(next.phase, "prepare");
  assert.equal(next.setIndex, 1);
  assert.equal(next.prepareLeft, DEFAULT_PREPARE_SECONDS);
  assert.equal(next.setElapsed, 0);
});

test("跳过休息立刻进入下一组准备", () => {
  const rest = run(started(createSession([exercise()])), [{ type: "completeSet" }]);
  const next = run(rest, [{ type: "skipRest" }]);
  assert.equal(next.phase, "prepare");
  assert.equal(next.setIndex, 1);
});

test("延长休息有上限", () => {
  const rest = run(started(createSession([exercise()])), [{ type: "completeSet" }]);
  const longer = run(rest, [{ type: "addRest", seconds: 15 }]);
  assert.equal(longer.restLeft, DEFAULT_REST_SECONDS + 15);
  const capped = run(longer, [{ type: "addRest", seconds: 9999 }]);
  assert.equal(capped.restLeft, MAX_REST_SECONDS);
  // 非休息阶段无效
  const work = started(createSession([exercise()]));
  assert.deepEqual(run(work, [{ type: "addRest", seconds: 15 }]), work);
});

test("跳过本组推进流程但不记这组", () => {
  const skipped = run(started(createSession([exercise()])), [{ type: "skipSet" }]);
  assert.equal(skipped.phase, "rest");
  const set = skipped.exercises[0].sets[0];
  assert.equal(set.done, false);
  assert.equal(set.skipped, true);
  assert.equal(set.durationSec, null);
  // 准备阶段也能跳过
  const fromPrepare = run(createSession([exercise()]), [{ type: "skipSet" }]);
  assert.equal(fromPrepare.phase, "rest");
  assert.equal(fromPrepare.exercises[0].sets[0].skipped, true);
});

test("最后一个动作的最后一组做完直接结束，不插休息", () => {
  const single = createSession([exercise({ sets: [defaultSet()] })]);
  const done = run(started(single), [{ type: "completeSet" }]);
  assert.equal(done.phase, "done");
  assert.equal(currentExercise(done), undefined);
  assert.equal(currentSet(done), undefined);
  // 结束前没有休息阶段：日志里只有这组
  assert.equal(done.exercises[0].sets[0].done, true);
});

test("动作之间插休息，休息完进入下一个动作的准备", () => {
  const two = createSession([
    exercise({ sets: [defaultSet()] }),
    exercise({ id: "e2", name: "划船", sets: [defaultSet()] }),
  ]);
  const rest = run(started(two), [{ type: "completeSet" }]);
  assert.equal(rest.phase, "rest");
  const next = run(rest, [{ type: "skipRest" }]);
  assert.equal(next.exerciseIndex, 1);
  assert.equal(next.setIndex, 0);
  assert.equal(next.phase, "prepare");
  assert.equal(currentExercise(next).name, "划船");
});

test("重做上一组：撤销最近一条完成记录并回到那一组", () => {
  const after = run(started(createSession([exercise()])), [
    { type: "tick", seconds: 30 },
    { type: "completeSet" },
    { type: "skipRest" },
  ]);
  assert.equal(after.setIndex, 1);
  const redone = run(after, [{ type: "redoLast" }]);
  assert.equal(redone.setIndex, 0);
  assert.equal(redone.phase, "prepare");
  assert.equal(redone.exercises[0].sets[0].done, false);
  assert.equal(redone.exercises[0].sets[0].durationSec, null);
  // 没有可重做的组时无副作用
  const fresh = createSession([exercise()]);
  assert.deepEqual(run(fresh, [{ type: "redoLast" }]), fresh);
});

test("主按钮与跳过按钮随阶段变化", () => {
  const initial = createSession([exercise()]);
  assert.equal(primaryAction(initial).label, "立即开始");
  assert.equal(skipLabel(initial), "跳过本组");
  const work = started(initial);
  assert.equal(primaryAction(work).label, "完成本组");
  assert.equal(primaryAction(work).action.type, "completeSet");
  const rest = run(work, [{ type: "completeSet" }]);
  assert.equal(primaryAction(rest).label, "跳过休息");
  assert.equal(primaryAction(rest).action.type, "skipRest");
  // 休息时没有可跳过的组
  assert.equal(skipLabel(rest), null);
  assert.equal(primaryAction({ ...rest, phase: "done" }).label, "结束训练");
});

test("现场调整只改当前组，不动处方里的其它组，也不改计划值", () => {
  const state = started(createSession([exercise({ sets: [defaultSet({ weightKg: 20, plannedWeightKg: 20 }), defaultSet({ weightKg: 20, plannedWeightKg: 20 })] })]));
  const adjusted = run(state, [
    { type: "adjustWeight", delta: 2.5 },
    { type: "adjustReps", delta: -2 },
  ]);
  assert.equal(adjusted.exercises[0].sets[0].weightKg, 22.5);
  assert.equal(adjusted.exercises[0].sets[0].reps, 6);
  // 计划重量不跟着现场调整变
  assert.equal(adjusted.exercises[0].sets[0].plannedWeightKg, 20);
  assert.equal(adjusted.exercises[0].sets[1].weightKg, 20);
  assert.equal(adjusted.exercises[0].sets[1].reps, 8);
  // 重量不为负，次数至少 1
  const floored = run(state, [
    { type: "adjustWeight", delta: -999 },
    { type: "adjustReps", delta: -999 },
  ]);
  assert.equal(floored.exercises[0].sets[0].weightKg, 0);
  assert.equal(floored.exercises[0].sets[0].reps, 1);
});

test("换口径时计划重量跟着换算", () => {
  const state = createSession([
    exercise({ sets: [defaultSet({ weightKg: 20, plannedWeightKg: 20 })] }),
  ]);
  const switched = run(state, [{ type: "setBasis", basis: "total", exerciseId: "e1" }]);
  assert.equal(switched.exercises[0].sets[0].weightKg, 60);
  assert.equal(switched.exercises[0].sets[0].plannedWeightKg, 60);
});

test("编辑页可以改任意一组的重量与次数", () => {
  const state = createSession([exercise()]);
  const edited = run(state, [
    { type: "setWeight", kg: 62.5, exerciseIndex: 0, setIndex: 1 },
    { type: "setReps", reps: 5, exerciseIndex: 0, setIndex: 1 },
    { type: "setWeight", kg: null, exerciseIndex: 0, setIndex: 0 },
  ]);
  assert.equal(edited.exercises[0].sets[1].weightKg, 62.5);
  assert.equal(edited.exercises[0].sets[1].reps, 5);
  assert.equal(edited.exercises[0].sets[0].weightKg, null);
  // 越界的目标被忽略
  assert.deepEqual(
    run(state, [{ type: "setWeight", kg: 10, exerciseIndex: 5, setIndex: 0 }]),
    state,
  );
});

test("标记热身组 / 正式组，并改难度", () => {
  const state = createSession([exercise()]);
  const marked = run(state, [
    { type: "setKind", kind: "warmup", exerciseIndex: 0, setIndex: 0 },
    { type: "setDifficulty", difficulty: "hard", exerciseIndex: 0, setIndex: 1 },
  ]);
  assert.equal(marked.exercises[0].sets[0].kind, "warmup");
  assert.equal(marked.exercises[0].sets[1].difficulty, "hard");
  assert.equal(marked.exercises[0].sets[0].difficulty, null);
});

test("新增一组复制最后一组的处方，且有上限", () => {
  const state = createSession([exercise()]);
  const added = run(state, [{ type: "addSet", exerciseIndex: 0 }]);
  assert.equal(added.exercises[0].sets.length, 3);
  assert.equal(added.exercises[0].sets[2].weightKg, 20);
  assert.equal(added.exercises[0].sets[2].done, false);

  let full = createSession([
    exercise({ sets: Array.from({ length: MAX_SETS_PER_EXERCISE }, () => defaultSet()) }),
  ]);
  full = run(full, [{ type: "addSet", exerciseIndex: 0 }]);
  assert.equal(full.exercises[0].sets.length, MAX_SETS_PER_EXERCISE);
});

test("改标题与备注", () => {
  const state = createSession([exercise()], { title: "推日" });
  assert.equal(state.title, "推日");
  const edited = run(state, [
    { type: "setTitle", title: "推日 · 改" },
    { type: "setNote", note: "肩胛收紧", exerciseIndex: 0 },
  ]);
  assert.equal(edited.title, "推日 · 改");
  assert.equal(edited.exercises[0].note, "肩胛收紧");
});

test("拖动排序后当前动作的指针跟着走", () => {
  const three = createSession([
    exercise({ id: "a", name: "A", sets: [defaultSet()] }),
    exercise({ id: "b", name: "B", sets: [defaultSet()] }),
    exercise({ id: "c", name: "C", sets: [defaultSet()] }),
  ]);
  // 当前动作是 A（下标 0）。把 A 拖到最后：指针跟着 A 走。
  const dragged = run(started(three), [{ type: "moveExercise", from: 0, to: 2 }]);
  assert.deepEqual(
    dragged.exercises.map((item) => item.id),
    ["b", "c", "a"],
  );
  assert.equal(dragged.exerciseIndex, 2);
  assert.equal(currentExercise(dragged).name, "A");

  // 把排在当前动作之前的 B 拖到当前动作之后：指针前移一位，仍指着 A。
  const shifted = run(dragged, [{ type: "moveExercise", from: 0, to: 2 }]);
  assert.deepEqual(
    shifted.exercises.map((item) => item.id),
    ["c", "a", "b"],
  );
  assert.equal(shifted.exerciseIndex, 1);
  assert.equal(currentExercise(shifted).name, "A");

  // 把当前动作之后的 C 拖到当前动作之前：指针后移一位，仍指着 A。
  const before = run(shifted, [{ type: "moveExercise", from: 2, to: 0 }]);
  assert.deepEqual(
    before.exercises.map((item) => item.id),
    ["b", "c", "a"],
  );
  assert.equal(before.exerciseIndex, 2);
  assert.equal(currentExercise(before).name, "A");

  // 越界或原地不动都无效
  assert.deepEqual(run(shifted, [{ type: "moveExercise", from: 1, to: 1 }]), shifted);
  assert.deepEqual(run(shifted, [{ type: "moveExercise", from: 0, to: 9 }]), shifted);
});

test("换口径不换负荷：每侧 20 切成含杠仍是同一副片子", () => {
  const state = createSession([exercise()]);
  assert.equal(loadSetupFor(state, 0).basis, "side");
  const switched = run(state, [{ type: "setBasis", basis: "total", exerciseId: "e1" }]);
  assert.equal(loadSetupFor(switched, 0).basis, "total");
  assert.equal(loadSetupFor(switched, 0).inferred, false);
  // 20kg/侧 + 20kg 杆 = 60kg 含杠
  assert.equal(switched.exercises[0].sets[0].weightKg, 60);
  // 切回去也还原
  const back = run(switched, [{ type: "setBasis", basis: "side", exerciseId: "e1" }]);
  assert.equal(back.exercises[0].sets[0].weightKg, 20);
  // 不存在的动作 id 被忽略
  assert.deepEqual(run(state, [{ type: "setBasis", basis: "total", exerciseId: "nope" }]), state);
});

test("哑铃换口径：每只 12.5 ⇄ 一对 25", () => {
  const state = createSession([
    exercise({ id: "db", name: "哑铃卧推", equipment: "dumbbell", sets: [defaultSet({ weightKg: 12.5 })] }),
  ]);
  assert.equal(loadSetupFor(state, 0).basis, "hand");
  const pair = run(state, [{ type: "setBasis", basis: "total", exerciseId: "db" }]);
  assert.equal(pair.exercises[0].sets[0].weightKg, 25);
});

test("统计：热身组不计容量，跳过与未做都不计", () => {
  const state = createSession([
    exercise({
      sets: [
        defaultSet({ kind: "warmup", weightKg: 20 }),
        defaultSet({ weightKg: 20 }),
        defaultSet({ weightKg: 20 }),
      ],
    }),
  ]);
  assert.deepEqual(sessionStats(state), {
    doneSets: 0,
    totalSets: 3,
    doneExercises: 0,
    totalExercises: 1,
    volumeKg: 0,
  });
  const warmupDone = run(started(state), [{ type: "completeSet" }, { type: "skipRest" }]);
  assert.equal(sessionStats(warmupDone).doneSets, 1);
  // 热身组不计入容量
  assert.equal(sessionStats(warmupDone).volumeKg, 0);
  const workDone = run(started(warmupDone), [{ type: "completeSet" }]);
  // 挂片每侧 20 → 等效负荷 40
  assert.equal(sessionStats(workDone).volumeKg, 40);
  assert.equal(sessionStats(workDone).doneExercises, 1);
});

test("进度：当前动作的组数与当前组", () => {
  const state = createSession([exercise()]);
  assert.deepEqual(exerciseProgress(state, 0), { total: 2, done: 0, current: 0 });
  const after = run(started(state), [{ type: "completeSet" }, { type: "skipRest" }]);
  assert.deepEqual(exerciseProgress(after, 0), { total: 2, done: 1, current: 1 });
  assert.deepEqual(exerciseProgress(after, 3), { total: 0, done: 0, current: -1 });
});

test("非法动作被忽略而不是抛错", () => {
  const initial = createSession([exercise()]);
  assert.deepEqual(run(initial, [{ type: "completeSet" }]), initial);
  assert.deepEqual(run(initial, [{ type: "skipRest" }]), initial);
  // 准备阶段可以预调重量（用户常在开始前就把重量改好），所以这条不是「非法」
  assert.equal(run(initial, [{ type: "adjustWeight", delta: 5 }]).exercises[0].sets[0].weightKg, 25);
  const done = { ...initial, phase: "done" };
  assert.deepEqual(run(done, [{ type: "tick", seconds: 5 }]), done);
  assert.deepEqual(run(done, [{ type: "adjustWeight", delta: 5 }]), done);
});

test("练到一半补动作：追加到末尾，不动当前指针", () => {
  const initial = started(createSession([exercise()]));
  const added = run(initial, [
    { type: "addExercise", exercise: exercise({ id: "e2", name: "哑铃飞鸟" }) },
  ]);
  assert.equal(added.exercises.length, 2);
  assert.equal(added.exercises[1].name, "哑铃飞鸟");
  assert.equal(added.exerciseIndex, 0);
  assert.equal(added.setIndex, 0);
  assert.equal(added.phase, "work");
  // 原动作没有被改写。
  assert.deepEqual(added.exercises[0], initial.exercises[0]);
});

test("训练结束后不再接动作", () => {
  const done = { ...createSession([exercise()]), phase: "done" };
  const after = run(done, [{ type: "addExercise", exercise: exercise({ id: "e2" }) }]);
  assert.deepEqual(after, done);
});

test("空训练直接是 done", () => {
  const empty = createSession([]);
  assert.equal(empty.phase, "done");
  assert.equal(sessionStats(empty).totalSets, 0);
  assert.equal(stage(empty).kind, "done");
});

test("计时格式", () => {
  assert.equal(formatRest(90), "1:30");
  assert.equal(formatRest(5), "0:05");
  assert.equal(formatRest(-10), "0:00");
  assert.equal(formatElapsed(0), "00:00");
  assert.equal(formatElapsed(65), "01:05");
  assert.equal(formatElapsed(3725), "1:02:05");
});

test("休息预览：同一动作往后看一组，重量沿用计划值", () => {
  const state = createSession([
    exercise({ sets: [defaultSet({ weightKg: 20 }), defaultSet({ weightKg: 22.5 })] }),
  ]);
  // 做完第 1 组 → 进入休息，指针还停在第 1 组。
  const rest = sessionReducer(sessionReducer(state, { type: "startNow" }), { type: "completeSet" });
  assert.equal(rest.phase, "rest");
  assert.equal(rest.setIndex, 0);

  const preview = restPreview(rest);
  assert.ok(preview !== null);
  assert.equal(preview.state, "next");
  assert.equal(preview.nextExerciseName, "杠铃卧推");
  assert.equal(preview.nextSetIndex, 1);
  assert.equal(preview.nextSetCount, 2);
  assert.equal(preview.nextWeightKg, 22.5);
  assert.equal(preview.left, rest.restLeft);
});

test("休息预览：这一组做完就跨到下一个动作的第 1 组", () => {
  const second = exercise({ id: "e2", name: "哑铃飞鸟", sets: [defaultSet({ weightKg: 8 })] });
  const state = createSession([exercise({ sets: [defaultSet({ weightKg: 20 })] }), second]);
  const rest = sessionReducer(sessionReducer(state, { type: "startNow" }), { type: "completeSet" });
  const preview = restPreview(rest);
  assert.ok(preview !== null);
  assert.equal(preview.state, "next");
  assert.equal(preview.nextExerciseName, "哑铃飞鸟");
  assert.equal(preview.nextExerciseIndex, 1);
  assert.equal(preview.nextSetIndex, 0);
  assert.equal(preview.nextWeightKg, 8);
});

test("最后一组做完不插休息：机器直接结束，预览为空", () => {
  // `completeSet` 在最后一场的最后一组上直接 `advance()`，所以这里根本没有 rest 相位。
  // `restPreview` 里那个 "done" 分支只防一手：休息期间用户把后面的动作从编辑页删掉。
  const state = createSession([exercise({ sets: [defaultSet({ weightKg: 20 })] })]);
  const done = sessionReducer(sessionReducer(state, { type: "startNow" }), { type: "completeSet" });
  assert.equal(done.phase, "done");
  assert.equal(restPreview(done), null);
});

test("休息预览：不在休息就是 null", () => {
  const state = createSession([exercise()]);
  assert.equal(restPreview(state), null);
});

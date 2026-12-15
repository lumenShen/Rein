// 任务返回悬浮窗纯投影与几何偏移单测（无 nsh 依赖）。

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

const { createSession, defaultSet, sessionReducer } = await import("../src/lib/sessionMachine.ts");
const {
  FLOAT_STACK_GAP,
  floatingTaskBottomOffset,
  floatingTaskOrder,
  focusTaskSpec,
  resolveSelectedTask,
  runTaskSpec,
  workoutTaskSpec,
} = await import("../src/lib/taskFloat.ts");

function makeSession() {
  return createSession(
    [
      {
        id: "bench",
        name: "杠铃卧推",
        equipment: "barbell",
        note: "",
        repSec: 4,
        sets: [defaultSet(), defaultSet()],
      },
    ],
    { title: "推举日", prepareSec: 10 },
  );
}

test("workoutTaskSpec 覆盖准备 / 做组 / 休息 / 完成四态", () => {
  const prepare = makeSession();
  const sPrepare = workoutTaskSpec(prepare);
  assert.equal(sPrepare.id, "workout");
  assert.equal(sPrepare.tone, "paused");
  assert.equal(sPrepare.title, "杠铃卧推");
  assert.equal(sPrepare.reading, "00:10");
  assert.equal(sPrepare.subtitle, "准备开做 · 0/2 组");
  assert.equal(sPrepare.progress, 0);
  assert.equal(sPrepare.primary?.label, "立即开始");
  assert.equal(sPrepare.secondary, null);

  const work = sessionReducer(sessionReducer(prepare, { type: "startNow" }), {
    type: "tick",
    seconds: 65,
  });
  const sWork = workoutTaskSpec(work);
  assert.equal(sWork.tone, "fitness");
  assert.equal(sWork.reading, "01:05");
  assert.equal(sWork.subtitle, "第 1/2 组 · 0/2 组");
  assert.equal(sWork.primary?.label, "完成本组");

  const rest = sessionReducer(work, { type: "completeSet" });
  const sRest = workoutTaskSpec(rest);
  assert.equal(sRest.tone, "rest");
  assert.equal(sRest.reading, "01:30");
  assert.equal(sRest.subtitle, "休息中 · 1/2 组");
  assert.equal(sRest.progress, 0.5);
  assert.equal(sRest.primary?.label, "跳过休息");

  const done = sessionReducer(rest, { type: "finish" });
  const sDone = workoutTaskSpec(done);
  assert.equal(sDone.title, "推举日");
  assert.equal(sDone.subtitle, "训练完成 · 1/2 组");
  assert.equal(sDone.primary?.label, "结束训练");
});

test("runTaskSpec 反映进行中 / 暂停 / 自动暂停 / 目标进度", () => {
  const live = runTaskSpec({
    phase: "running",
    elapsedMs: 425_000,
    distanceM: 1_250,
    paceSPerKm: 340,
    autoPaused: false,
    goal: { kind: "distance", km: 5 },
    demo: false,
  });
  assert.equal(live.tone, "fitness");
  assert.equal(live.title, "户外跑");
  assert.equal(live.reading, "7:05");
  assert.equal(live.subtitle, "1.25 km · 5'40\"");
  assert.equal(live.progress, 0.25);
  assert.equal(live.primary?.label, "暂停");
  assert.equal(live.secondary, null);

  const paused = runTaskSpec({
    phase: "paused",
    elapsedMs: 120_000,
    distanceM: 0,
    paceSPerKm: null,
    autoPaused: false,
    goal: { kind: "open" },
    demo: true,
  });
  assert.equal(paused.tone, "paused");
  assert.equal(paused.subtitle, "0.00 km · 已暂停");
  assert.equal(paused.progress, null);
  assert.equal(paused.primary?.label, "继续");

  const auto = runTaskSpec({
    phase: "running",
    elapsedMs: 60_000,
    distanceM: 300,
    paceSPerKm: null,
    autoPaused: true,
    goal: { kind: "open" },
    demo: false,
  });
  assert.equal(auto.tone, "paused");
  assert.equal(auto.subtitle, "0.30 km · 自动暂停");
  assert.equal(auto.primary?.label, "暂停");
});

test("focusTaskSpec 区分专注 / 休息 / 暂停 / 正计时", () => {
  const active = focusTaskSpec({
    mode: "focus",
    status: "running",
    modeLabel: "专注",
    reading: "12:30",
    caption: "第 1 颗 / 共 4 颗",
    remainingMs: 750_000,
    phaseTotalMs: 1_500_000,
    countUp: false,
  });
  assert.equal(active.tone, "focus");
  assert.equal(active.progress, 0.5);
  assert.equal(active.openLabel, "打开番茄钟");
  assert.equal(active.primary?.label, "暂停");
  assert.equal(active.secondary?.label, "结束");
  assert.equal(active.secondary?.accessibilityLabel, "结束这一段");

  const resting = focusTaskSpec({
    mode: "short_break",
    status: "running",
    modeLabel: "短休",
    reading: "04:00",
    remainingMs: 240_000,
    phaseTotalMs: 300_000,
    countUp: false,
  });
  assert.equal(resting.tone, "rest");
  assert.equal(resting.subtitle, "短休");

  const countUp = focusTaskSpec({
    mode: "count_up",
    status: "paused",
    modeLabel: "正计时",
    reading: "08:12",
    remainingMs: 492_000,
    phaseTotalMs: 0,
    countUp: true,
  });
  assert.equal(countUp.tone, "paused");
  assert.equal(countUp.progress, null);
  assert.equal(countUp.primary?.label, "继续");
});

test("floatingTaskOrder 与 resolveSelectedTask 保持顺序并在目标消失时回退", () => {
  const workout = workoutTaskSpec(makeSession());
  const focus = focusTaskSpec({
    mode: "focus",
    status: "running",
    modeLabel: "专注",
    reading: "24:00",
    remainingMs: 1_440_000,
    phaseTotalMs: 1_500_000,
    countUp: false,
  });

  const both = floatingTaskOrder({ focus, workout });
  assert.deepEqual(
    both.map((item) => item.id),
    ["workout", "focus"],
  );

  const selectedFocus = resolveSelectedTask(both, "focus");
  assert.equal(selectedFocus?.active.id, "focus");
  assert.deepEqual(
    selectedFocus?.others.map((item) => item.id),
    ["workout"],
  );

  const fallback = resolveSelectedTask([workout], "focus");
  assert.equal(fallback?.active.id, "workout");
  assert.equal(fallback?.others.length, 0);
  assert.equal(resolveSelectedTask([], "focus"), null);
});

test("floatingTaskBottomOffset 在窄屏与桌面正确叠在底栏 / 输入条 / 周期条之上", () => {
  const base = {
    narrow: true,
    tabBarH: 80,
    homeBar: 12,
    dockEnabled: false,
    dockHeight: 56,
    hasBottomBar: false,
    periodBarH: 44,
  };
  assert.equal(floatingTaskBottomOffset(base), 92);
  assert.equal(
    floatingTaskBottomOffset({ ...base, dockEnabled: true }),
    92 + 56 + FLOAT_STACK_GAP,
  );
  assert.equal(
    floatingTaskBottomOffset({ ...base, dockEnabled: true, hasBottomBar: true }),
    92 + 56 + FLOAT_STACK_GAP + 44 + FLOAT_STACK_GAP,
  );
  assert.equal(
    floatingTaskBottomOffset({ ...base, hasBottomBar: true }),
    92 + 44 + FLOAT_STACK_GAP,
  );

  const desktop = { ...base, narrow: false, homeBar: 0 };
  assert.equal(floatingTaskBottomOffset(desktop), 20);
  // 首次 onLayout 前（dockHeight=56）仍按桌面输入框最小可见顶边 60 让位。
  assert.equal(floatingTaskBottomOffset({ ...desktop, dockEnabled: true, dockHeight: 56 }), 70);
  // 桌面常规实测 86（26 上渐隐 + 44 输入框 + 16 底距）→ 60 + 10 = 70。
  assert.equal(floatingTaskBottomOffset({ ...desktop, dockEnabled: true, dockHeight: 86 }), 70);
  // AI 流式态增高到 126 → 100 + 10 = 110。
  assert.equal(floatingTaskBottomOffset({ ...desktop, dockEnabled: true, dockHeight: 126 }), 110);
});

// 进行中任务悬浮窗的纯投影与几何计算（不 import `nsh`，可用 `node --test` 直测）。
//
// 职责：把力量训练、户外跑步、番茄钟三种沉浸任务的状态统一投成胶囊的展示模型，
// 并与 `AppShell` 共用同一套底部避让公式，避免不同层各自写死偏移导致重叠。

import { formatKm, formatPace, formatRunTime, goalProgress, type RunGoalConfig } from "./run";
import {
  currentExercise,
  formatElapsed,
  primaryAction,
  sessionStats,
  type SessionState,
} from "./sessionMachine";

export type FloatingTaskId = "workout" | "run" | "focus";
export type FloatingTaskTone = "fitness" | "rest" | "paused" | "focus";
export type FloatingTaskIcon = "dumbbell" | "activity" | "timer";

export interface FloatingTaskAction {
  readonly label: string;
  readonly accessibilityLabel: string;
}

export interface FloatingTaskSpec {
  readonly id: FloatingTaskId;
  readonly icon: FloatingTaskIcon;
  readonly tone: FloatingTaskTone;
  readonly title: string;
  readonly subtitle: string;
  readonly reading: string;
  /** 0..1 的确定性进度；自由跑或正计时专注为 `null`（不画假进度条）。 */
  readonly progress: number | null;
  readonly openLabel: string;
  readonly primary: FloatingTaskAction | null;
  readonly secondary: FloatingTaskAction | null;
}

export interface RunFloatInput {
  readonly phase: "running" | "paused";
  readonly elapsedMs: number;
  readonly distanceM: number;
  readonly paceSPerKm: number | null;
  readonly autoPaused: boolean;
  readonly goal: RunGoalConfig;
  readonly demo: boolean;
}

export interface FocusFloatInput {
  readonly mode: "focus" | "short_break" | "long_break" | "count_up";
  readonly status: "running" | "paused";
  readonly modeLabel: string;
  readonly reading: string;
  readonly caption?: string;
  readonly remainingMs: number;
  readonly phaseTotalMs: number;
  readonly countUp: boolean;
}

export interface FloatingTaskOffsetInput {
  readonly narrow: boolean;
  readonly tabBarH: number;
  readonly homeBar: number;
  readonly dockEnabled: boolean;
  readonly dockHeight: number;
  readonly hasBottomBar: boolean;
  readonly periodBarH: number;
}

/** 底部各悬浮行之间的统一竖向间距（与 `AppShell.bottomBarInset` / `MorePanel` 一致）。 */
export const FLOAT_STACK_GAP = 8;
/** 桌面 `AiDock` 外层上内边距（渐变渐隐区），扣除后才是可见输入框顶边。 */
const DESKTOP_DOCK_TOP_PAD = 26;
/** 桌面 `AiDock` 首次 `onLayout` 前的可见顶边兜底（16 底距 + 44 输入框高）。 */
const DESKTOP_DOCK_MIN_TOP = 60;
const DESKTOP_DOCK_GAP = 10;
const DESKTOP_IDLE_BOTTOM = 20;

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function workoutTaskSpec(machine: SessionState): FloatingTaskSpec {
  const stats = sessionStats(machine);
  const exercise = currentExercise(machine);
  const sessionTitle = machine.title.trim() || "力量训练";
  const setsLabel = `${stats.doneSets}/${stats.totalSets} 组`;
  const progress = stats.totalSets > 0 ? clampUnit(stats.doneSets / stats.totalSets) : null;
  const action = primaryAction(machine);

  let tone: FloatingTaskTone = "fitness";
  let reading = formatElapsed(machine.elapsedSec);
  let subtitle = `训练进行中 · ${setsLabel}`;

  if (machine.phase === "prepare") {
    tone = "paused";
    reading = formatElapsed(machine.prepareLeft);
    subtitle = `准备开做 · ${setsLabel}`;
  } else if (machine.phase === "rest") {
    tone = "rest";
    reading = formatElapsed(machine.restLeft);
    subtitle = `休息中 · ${setsLabel}`;
  } else if (machine.phase === "done") {
    tone = "fitness";
    reading = formatElapsed(machine.elapsedSec);
    subtitle = `训练完成 · ${setsLabel}`;
  } else if (exercise !== undefined) {
    subtitle = `第 ${machine.setIndex + 1}/${exercise.sets.length} 组 · ${setsLabel}`;
  }

  return {
    id: "workout",
    icon: "dumbbell",
    tone,
    title: machine.phase === "done" ? sessionTitle : (exercise?.name ?? sessionTitle),
    subtitle,
    reading,
    progress,
    openLabel: `返回训练 ${sessionTitle}`,
    primary: { label: action.label, accessibilityLabel: action.label },
    secondary: null,
  };
}

export function runTaskSpec(input: RunFloatInput): FloatingTaskSpec {
  const paused = input.phase === "paused" || input.autoPaused;
  const pace = formatPace(input.paceSPerKm);
  const parts = [`${formatKm(input.distanceM)} km`];
  if (pace !== "—") parts.push(pace);
  if (input.autoPaused) parts.push("自动暂停");
  else if (input.phase === "paused") parts.push("已暂停");
  else if (input.demo) parts.push("演示");

  return {
    id: "run",
    icon: "activity",
    tone: paused ? "paused" : "fitness",
    title: "户外跑",
    subtitle: parts.join(" · "),
    reading: formatRunTime(input.elapsedMs),
    progress: goalProgress(input.goal, input.distanceM, input.elapsedMs),
    openLabel: "返回户外跑",
    primary:
      input.phase === "paused"
        ? { label: "继续", accessibilityLabel: "继续跑步" }
        : { label: "暂停", accessibilityLabel: "暂停跑步" },
    // 跑步结束在全屏页走 5 秒长按防误触，悬浮窗不放单击结束键。
    secondary: null,
  };
}

export function focusTaskSpec(input: FocusFloatInput): FloatingTaskSpec {
  const paused = input.status === "paused";
  const isBreak = input.mode === "short_break" || input.mode === "long_break";
  const caption = input.caption?.trim() ?? "";
  const progress =
    !input.countUp && input.phaseTotalMs > 0
      ? clampUnit(1 - input.remainingMs / input.phaseTotalMs)
      : null;

  return {
    id: "focus",
    icon: "timer",
    tone: paused ? "paused" : isBreak ? "rest" : "focus",
    title: input.modeLabel,
    subtitle: caption.length > 0 ? caption : paused ? "已暂停" : input.modeLabel,
    reading: input.reading,
    progress,
    openLabel: "打开番茄钟",
    primary: paused
      ? { label: "继续", accessibilityLabel: "继续" }
      : { label: "暂停", accessibilityLabel: "暂停" },
    secondary: { label: "结束", accessibilityLabel: "结束这一段" },
  };
}

export function floatingTaskOrder<T extends { readonly id: FloatingTaskId }>(specs: {
  readonly workout?: T | null;
  readonly run?: T | null;
  readonly focus?: T | null;
}): readonly T[] {
  const ordered: T[] = [];
  if (specs.workout !== null && specs.workout !== undefined) ordered.push(specs.workout);
  if (specs.run !== null && specs.run !== undefined) ordered.push(specs.run);
  if (specs.focus !== null && specs.focus !== undefined) ordered.push(specs.focus);
  return ordered;
}

export function resolveSelectedTask<T extends { readonly id: FloatingTaskId }>(
  tasks: readonly T[],
  selectedId: FloatingTaskId | null,
): { readonly active: T; readonly others: readonly T[] } | null {
  if (tasks.length === 0) return null;
  const active =
    (selectedId !== null ? tasks.find((task) => task.id === selectedId) : undefined) ?? tasks[0];
  return {
    active,
    others: tasks.filter((task) => task.id !== active.id),
  };
}

/** 计算悬浮窗容器距窗口底边的距离：窄屏叠在底栏/输入条/周期条之上，桌面落在输入条之上。 */
export function floatingTaskBottomOffset(input: FloatingTaskOffsetInput): number {
  if (input.narrow) {
    const base =
      input.tabBarH +
      input.homeBar +
      (input.dockEnabled ? input.dockHeight + FLOAT_STACK_GAP : 0);
    return input.hasBottomBar ? base + input.periodBarH + FLOAT_STACK_GAP : base;
  }
  if (!input.dockEnabled) {
    return input.homeBar + DESKTOP_IDLE_BOTTOM;
  }
  const composerTop = Math.max(DESKTOP_DOCK_MIN_TOP, input.dockHeight - DESKTOP_DOCK_TOP_PAD);
  return input.homeBar + composerTop + DESKTOP_DOCK_GAP;
}

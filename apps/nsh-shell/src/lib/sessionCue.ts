// 训练转换事件 → 提示 / 触感（纯函数，不 import nsh，可被 node --test 直测）。
//
// 只有「休息结束 / 进入下一组」这一种转换产生全屏提示与触感提醒；
// 单组完成、整场结束只给手机马达的确认震动（不做整屏抖动）。

import { fmtKg } from "./loadBasis";
import {
  currentExercise,
  currentSet,
  type SessionAction,
  type SessionState,
} from "./sessionMachine";
import type { SessionMoodKey } from "./sessionMood";

export type SessionCueKind = "rest-elapsed" | "rest-skipped" | "next-exercise";

/** 一次全屏提示的纯展示数据（id 由壳在入队时发）。 */
export interface SessionCue {
  readonly kind: SessionCueKind;
  /** 眉题：休息结束 / 下一组 / 下一个动作 */
  readonly eyebrow: string;
  /** 动作名 */
  readonly title: string;
  /** `第 2 / 4 组 · 10 秒后开始` */
  readonly detail: string;
  /** `40 kg × 8 次` / `45 秒` */
  readonly prescription: string;
  /** 读屏播报的整句 */
  readonly announcement: string;
  /** 全屏提示的情绪色：用即将进入的「做组」橙 */
  readonly mood: SessionMoodKey;
}

export interface SessionCueView extends SessionCue {
  readonly id: number;
}

/** 触感种类：与 `lib/runAudio.ts` 的 `HapticKind` 同形，保持纯模块不依赖 nsh。 */
export type SessionHapticKind = "light" | "medium" | "warning" | "success";

/**
 * 状态转换该用哪种触感：
 *
 * - 单组完成（`completeSet` → 休息）：medium 短促一下
 * - 休息自然结束（`tick` 把 rest 推到 prepare）：warning 两下提醒
 * - 手动跳过休息（`skipRest`）：light 轻确认
 * - 整场完成（`completeSet` 把最后一场推到 done）：success（不再叠 medium）
 * - 跳过本组、手动结束训练：不震
 */
export function hapticForTransition(
  prev: SessionState,
  next: SessionState,
  actionType: SessionAction["type"],
): SessionHapticKind | null {
  if (next.phase === "done" && prev.phase !== "done") {
    return actionType === "completeSet" ? "success" : null;
  }
  if (actionType === "completeSet" && prev.phase === "work" && next.phase === "rest") {
    return "medium";
  }
  if (prev.phase === "rest" && next.phase === "prepare") {
    if (actionType === "tick") return "warning";
    if (actionType === "skipRest") return "light";
  }
  return null;
}

function prescriptionOf(set: ReturnType<typeof currentSet>): string {
  if (set === undefined) {
    return "";
  }
  const kg = set.weightKg === null ? null : `${fmtKg(set.weightKg)} kg`;
  if (set.seconds !== null) {
    return kg === null ? `${set.seconds} 秒` : `${kg} · ${set.seconds} 秒`;
  }
  const reps = set.reps === null ? null : `${set.reps} 次`;
  if (kg !== null && reps !== null) {
    return `${kg} × ${reps}`;
  }
  return reps ?? kg ?? "按计划完成";
}

/**
 * 休息结束 / 进入下一组时的全屏提示。
 *
 * 只认 `tick`（休息自然归零）与 `skipRest`（手动跳过）两种动作：
 * 休息中点「上一组（重做）」也会从 rest 回到 prepare，但那不是休息结束，不能弹提示。
 */
export function cueForTransition(
  prev: SessionState,
  next: SessionState,
  actionType: SessionAction["type"],
): SessionCue | null {
  if (prev.phase !== "rest" || next.phase !== "prepare") {
    return null;
  }
  if (actionType !== "tick" && actionType !== "skipRest") {
    return null;
  }
  const exercise = currentExercise(next);
  const set = currentSet(next);
  if (exercise === undefined || set === undefined) {
    return null;
  }
  const switchedExercise = next.exerciseIndex !== prev.exerciseIndex;
  const kind: SessionCueKind = switchedExercise
    ? "next-exercise"
    : actionType === "skipRest"
      ? "rest-skipped"
      : "rest-elapsed";
  const eyebrow = switchedExercise ? "下一个动作" : actionType === "skipRest" ? "下一组" : "休息结束";
  const total = exercise.sets.length;
  const setNo = next.setIndex + 1;
  const warmup = set.kind === "warmup";
  const detail = `${warmup ? "热身组 · " : ""}第 ${setNo} / ${total} 组 · ${next.prepareSec} 秒后开始`;
  const prescription = prescriptionOf(set);
  const title = exercise.name;
  const announcement = `${eyebrow}，${title}，第 ${setNo} 组，共 ${total} 组${
    warmup ? "，热身组" : ""
  }，${prescription}，${next.prepareSec} 秒后开始`;
  return {
    kind,
    eyebrow,
    title,
    detail,
    prescription,
    announcement,
    mood: "act",
  };
}

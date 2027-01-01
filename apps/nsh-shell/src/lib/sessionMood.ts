// 训练计时条 / 全屏提示的「情绪色」表（纯数据，不 import nsh，可被 node --test 直测）。
//
// 颜色按状态对应的情绪挑，而不是复用 danger / warning / success 这些语义色：
// 做组不是错误、休息不是警告。填充是不透明实色，浅色 / 深色模式共用同一套，
// 文字色由 `readableOn` 从填充色推导，测试守住每个色至少 4.5:1。

import { readableOn } from "./contrast";

/** 与 `StageView["kind"]` 一一对应（`act` = 做组中）。 */
export type SessionMoodKey = "prepare" | "act" | "due" | "rest" | "done";

export interface SessionMood {
  readonly key: SessionMoodKey;
  /** 主填充色（计时条底色 / 全屏提示底色） */
  readonly fill: string;
  /** 渐变顶色（全屏提示用；与 `fill` 上的文字色一致达标） */
  readonly fillTop: string;
  /** 压在填充色上的文字 / 图标色 */
  readonly onMood: string;
}

/**
 * 情绪 → 色彩：
 *
 *   prepare 准备开做  冷静、蓄力   蓝
 *   act     做组中    投入、发力   珊瑚橙
 *   due     到点      被提醒       琥珀黄（配深墨字，和橙区分开）
 *   rest    组间休息  恢复、松弛   薄荷青绿（深一档保证白字可读）
 *   done    训练结束  完成、安心   墨绿
 */
const RAW: Readonly<Record<SessionMoodKey, { readonly fill: string; readonly fillTop: string }>> = {
  prepare: { fillTop: "#2563EB", fill: "#1D4ED8" },
  act: { fillTop: "#D0450F", fill: "#C2410C" },
  due: { fillTop: "#FBBF24", fill: "#F59E0B" },
  rest: { fillTop: "#0F766E", fill: "#115E59" },
  done: { fillTop: "#15803D", fill: "#166534" },
};

export const SESSION_MOODS: Readonly<Record<SessionMoodKey, SessionMood>> = {
  prepare: { key: "prepare", ...RAW.prepare, onMood: readableOn(RAW.prepare.fill) },
  act: { key: "act", ...RAW.act, onMood: readableOn(RAW.act.fill) },
  due: { key: "due", ...RAW.due, onMood: readableOn(RAW.due.fill) },
  rest: { key: "rest", ...RAW.rest, onMood: readableOn(RAW.rest.fill) },
  done: { key: "done", ...RAW.done, onMood: readableOn(RAW.done.fill) },
};

export function sessionMood(key: SessionMoodKey): SessionMood {
  return SESSION_MOODS[key];
}

// 番茄钟页的 props 投影。
//
// 只做「状态 → 视图」换算，不发起请求：计时锚点在宿主上侧，壳只做单调显示
// 与命令上抛。「今日 N 轮」与记录来自真实的 `rein.focus` 日程条目，
// 不是演示种子——UI 审计发现过整段演示记录被当成真实历史。

import type { DemoFocusRecord, DemoState } from "./types";
import type { TimerPageProps } from "../pages/TimerPage";
import { MODE_LABEL } from "./fixtures";

export function demoTimerProps(
  state: DemoState,
  focusRecords: readonly DemoFocusRecord[] = [],
): TimerPageProps {
  const phaseTotalMs =
    (state.timer.mode === "focus"
      ? state.timer.cfg.focus
      : state.timer.mode === "short_break"
        ? state.timer.cfg.short
        : state.timer.cfg.long) * 60000;
  const remaining = Math.max(0, state.timer.remainingMs);
  const mm = String(Math.floor(remaining / 60000)).padStart(2, "0");
  const ss = String(Math.floor(remaining / 1000) % 60).padStart(2, "0");
  return {
    modeLabel: MODE_LABEL[state.timer.mode],
    status: state.timer.status,
    remainingLabel: `${mm}:${ss}`,
    remainingMs: remaining,
    phaseTotalMs,
    cycleIndex: state.timer.cycle,
    cycles: state.timer.cfg.cycles,
    configLabel: `专注 ${state.timer.cfg.focus} 分钟 · 短休 ${state.timer.cfg.short} 分钟 · 长休 ${state.timer.cfg.long} 分钟`,
    footnote:
      focusRecords.length > 0
        ? `今日已完成 ${focusRecords.length} 轮专注（来自日程里的真实记录）。计时锚点在宿主侧；壳只做单调显示与命令上抛。`
        : "计时锚点在宿主侧；壳只做单调显示与命令上抛。",
    onCommand: () => undefined,
  };
}

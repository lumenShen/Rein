// 平滑贴底跟随与飞行同步滚动数学（1:1 复刻自 AI-Bulter `features/chat/smooth_scroll.ts`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// - 连续指数平滑贴底跟随：`alpha = 1 - exp(-dt / 95ms)`（~350ms 收敛至 99%），
//   维护浮点 `virtualTop` + 2 帧停滞检测（规避小数 DPI 下的 1px 抖动），距离 < 0.5px 自动休眠；
// - 飞行同步滚动：700ms 沿 `FLIGHT_Y_EASE` 同步滚动到底部，动态追踪增长中的 `scrollHeight`；
// - 回到底部按钮滞回门限：`show >= 120px`、`hide <= 64px`。

import { FLIGHT_DURATION_MS, FLIGHT_Y_EASE, evalCubicBezier } from "./messageFlightMath.ts";

export const SMOOTH_SCROLL_CONSTANTS = {
  followerTauMs: 95,
  settleEpsPx: 0.5,
  stallFrameLimit: 2,
  showButtonThresholdPx: 120,
  hideButtonThresholdPx: 64,
  autoScrollSettleMs: 900,
} as const;

export interface BottomFollowerState {
  readonly virtualTop: number;
  readonly stallFrames: number;
  readonly settled: boolean;
}

/** 推进一帧指数贴底跟随。 */
export function stepBottomFollower(
  state: BottomFollowerState,
  targetTop: number,
  dtMs: number,
  observedTop?: number,
): BottomFollowerState {
  const clampedDt = Math.max(0, Math.min(50, dtMs));
  const diff = targetTop - state.virtualTop;
  if (Math.abs(diff) < SMOOTH_SCROLL_CONSTANTS.settleEpsPx) {
    return { virtualTop: targetTop, stallFrames: 0, settled: true };
  }

  const alpha = 1 - Math.exp(-clampedDt / SMOOTH_SCROLL_CONSTANTS.followerTauMs);
  const nextTop = state.virtualTop + diff * alpha;

  let stallFrames = state.stallFrames;
  if (observedTop !== undefined && Math.abs(observedTop - state.virtualTop) < 0.25) {
    stallFrames += 1;
  } else {
    stallFrames = 0;
  }

  if (
    Math.abs(targetTop - nextTop) < SMOOTH_SCROLL_CONSTANTS.settleEpsPx ||
    stallFrames >= SMOOTH_SCROLL_CONSTANTS.stallFrameLimit
  ) {
    return { virtualTop: targetTop, stallFrames: 0, settled: true };
  }

  return { virtualTop: nextTop, stallFrames, settled: false };
}

/** 计算与消息飞行同步（700ms `FLIGHT_Y_EASE`）的当前滚动位置。 */
export function evalFlightScrollTop(
  startTop: number,
  currentTargetTop: number,
  elapsedMs: number,
  durationMs = FLIGHT_DURATION_MS,
): { readonly scrollTop: number; readonly done: boolean } {
  const p = Math.max(0, Math.min(1, elapsedMs / Math.max(1, durationMs)));
  const eased = evalCubicBezier(p, ...FLIGHT_Y_EASE);
  return {
    scrollTop: startTop + (currentTargetTop - startTop) * eased,
    done: p >= 1,
  };
}

/** 回到底部按钮的滞回显隐判定（show >= 120px, hide <= 64px）。 */
export function nextScrollToBottomVisible(
  currentlyVisible: boolean,
  distanceFromBottomPx: number,
): boolean {
  if (currentlyVisible) {
    return distanceFromBottomPx > SMOOTH_SCROLL_CONSTANTS.hideButtonThresholdPx;
  }
  return distanceFromBottomPx >= SMOOTH_SCROLL_CONSTANTS.showButtonThresholdPx;
}

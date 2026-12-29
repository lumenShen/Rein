// 全局弹性越界与跨层下拉物理（1:1 复刻自 AI-Bulter `ui/motion/overscroll.ts`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。

export const OVERSCROLL_RUBBERBAND = {
  constant: 220,
  resistance: 0.55,
} as const;

export const LAYER_PULL_CONFIG = {
  commitDistancePx: 72,
  commitVelocityPxMs: 0.45,
  minFlickDistancePx: 24,
  wheelAccumulateWindowMs: 200,
  lockMs: 380,
  gestureSlopPx: 6,
  reboundMinMs: 120,
  reboundMaxMs: 300,
} as const;

/** 正向橡皮筋阻尼：`(d * 220) / (220 + 0.55 * d)`。保留符号。 */
export function rubberband(rawDistance: number): number {
  if (rawDistance === 0) return 0;
  const sign = rawDistance < 0 ? -1 : 1;
  const d = Math.abs(rawDistance);
  const { constant, resistance } = OVERSCROLL_RUBBERBAND;
  return sign * ((d * constant) / (constant + resistance * d));
}

/** 逆向橡皮筋：用于回弹中途再次抓起时，从当前视觉偏移反推等效 rawDistance，实现无缝接管。 */
export function inverseRubberband(dampedOffset: number): number {
  if (dampedOffset === 0) return 0;
  const sign = dampedOffset < 0 ? -1 : 1;
  const y = Math.abs(dampedOffset);
  const { constant, resistance } = OVERSCROLL_RUBBERBAND;
  const maxAsymptote = constant / resistance;
  if (y >= maxAsymptote - 0.5) return sign * 100_000;
  return sign * ((y * constant) / (constant - resistance * y));
}

/** 速度匹配回弹时长（120–300ms）。 */
export function overscrollReboundDuration(distancePx: number, velocityPxMs: number): number {
  const raw = Math.abs(distancePx) / Math.max(Math.abs(velocityPxMs), 0.55);
  return Math.max(
    LAYER_PULL_CONFIG.reboundMinMs,
    Math.min(LAYER_PULL_CONFIG.reboundMaxMs, Math.round(raw)),
  );
}

/** 速度匹配贝塞尔控制点 `[0.22, clamp(slope * 0.22, 0.12, 0.92), 0.32, 1]`。 */
export function velocityMatchedBezier(slope: number): readonly [number, number, number, number] {
  const y1 = Math.max(0.12, Math.min(0.92, slope * 0.22));
  return [0.22, y1, 0.32, 1];
}

export type LayerPullStage = "idle" | "pulling" | "armed" | "committed";

export interface LayerPullEvaluation {
  readonly stage: LayerPullStage;
  readonly dampedOffset: number;
  readonly progress: number;
}

/** 判断拖动手势是否达到跨层切换阈值（armed）。 */
export function evaluateLayerPull(rawDistance: number): LayerPullEvaluation {
  const damped = rubberband(rawDistance);
  const absDamped = Math.abs(damped);
  const progress = Math.max(0, Math.min(1, absDamped / LAYER_PULL_CONFIG.commitDistancePx));
  if (absDamped < 0.5) {
    return { stage: "idle", dampedOffset: 0, progress: 0 };
  }
  return {
    stage: absDamped >= LAYER_PULL_CONFIG.commitDistancePx ? "armed" : "pulling",
    dampedOffset: damped,
    progress,
  };
}

/** 松手瞬间判定是否提交跨层切换：已达到 72px 阻尼距离，或满足快速轻甩（raw>=24px 且 v>=0.45px/ms）。 */
export function shouldCommitLayerPull(
  rawDistance: number,
  outwardVelocityPxMs: number,
): boolean {
  const absDamped = Math.abs(rubberband(rawDistance));
  if (absDamped >= LAYER_PULL_CONFIG.commitDistancePx) return true;
  return (
    Math.abs(rawDistance) >= LAYER_PULL_CONFIG.minFlickDistancePx &&
    outwardVelocityPxMs >= LAYER_PULL_CONFIG.commitVelocityPxMs
  );
}

/** 跨层切换共享滚轮锁：吸收触控板惯性余波（380ms），防止一次轻扫连切两层。 */
export class SharedWheelCommitLock {
  private lockedUntilMs = 0;

  isLocked(nowMs: number): boolean {
    return nowMs < this.lockedUntilMs;
  }

  lock(nowMs: number, durationMs = LAYER_PULL_CONFIG.lockMs): void {
    this.lockedUntilMs = Math.max(this.lockedUntilMs, nowMs + durationMs);
  }

  reset(): void {
    this.lockedUntilMs = 0;
  }
}

// ---------------------------------------------------------------------------
// 整页滚动容器的边界橡皮筋（Rubber-banding）：只做 translateY 位移，不做 scale/stretch。
// 手指/鼠标在边界往外拽 + 鼠标滚轮/触控板越过边界共用同一套阻尼曲线。
// ---------------------------------------------------------------------------

export const PAGE_OVERSCROLL = {
  /** 往外拽的手势判定阈值（pt）：小于它交给原生滚动或点击，不抢手势。 */
  gestureSlopPx: 8,
  /** 「已在顶部/底部边界」的判定容差（pt）。 */
  edgeEpsilonPx: 1,
  /** `deltaMode === "lines"` 时每 line 折算的原始点数（Windows 1 格滚轮约 3 lines = 48pt）。 */
  wheelLinePoints: 16,
  /** 最后一次越界滚轮后静默多久开始回弹（ms），与原生 WHEEL_IDLE（150ms）同量级。 */
  wheelIdleMs: 120,
  /** 松手交给弹簧的初速度上限（pt/s），防止极端快甩把弹簧初速推爆。 */
  maxReleaseVelocity: 2400,
} as const;

export interface ScrollEdgeMetrics {
  readonly maxScroll: number;
  readonly atTop: boolean;
  readonly atEnd: boolean;
}

/** 由当前滚动位置与内容/视口高度推出边界状态；内容不足一屏时两端都可拉。 */
export function scrollEdgeMetrics(
  offsetY: number,
  contentHeight: number,
  viewportHeight: number,
  edgeEpsilonPx: number = PAGE_OVERSCROLL.edgeEpsilonPx,
): ScrollEdgeMetrics {
  const maxScroll = Math.max(0, contentHeight - viewportHeight);
  const y = Number.isFinite(offsetY) ? offsetY : 0;
  return {
    maxScroll,
    atTop: y <= edgeEpsilonPx,
    atEnd: y >= maxScroll - edgeEpsilonPx,
  };
}

/** 把 `WheelEvent.delta.y` 归一成原始点数（正数 = 朝列表末尾滚动）。 */
export function normalizeWheelDeltaY(deltaY: number, deltaMode: "points" | "lines"): number {
  if (!Number.isFinite(deltaY)) return 0;
  return deltaMode === "lines" ? deltaY * PAGE_OVERSCROLL.wheelLinePoints : deltaY;
}

/**
 * 一次滚轮事件后的视觉 `translateY`（正 = 顶部下拉内容下移，负 = 底部上推内容上移）。
 *
 * 规则：
 * - 只有越过 `[0, maxScroll]` 的那部分增量才进入拉伸（刚好滚到边界的格子不弹）；
 * - 已处于拉伸状态时往反方向滚，先在原始距离上抵消拉伸，归零前不拉扯内容；
 * - 连续越界用 `inverseRubberband` 累加原始距离再阻尼，避免重复阻尼导致位移非线性塌缩。
 */
export function nextWheelOverscroll(
  currentVisual: number,
  wheelDeltaPoints: number,
  scrollOffset: number,
  maxScroll: number,
): number {
  const max = Math.max(0, maxScroll);
  const pos = Math.max(0, Math.min(max, scrollOffset));
  if (!Number.isFinite(wheelDeltaPoints) || wheelDeltaPoints === 0) return currentVisual;

  if (currentVisual > 0 && wheelDeltaPoints > 0) {
    return rubberband(Math.max(0, inverseRubberband(currentVisual) - wheelDeltaPoints));
  }
  if (currentVisual < 0 && wheelDeltaPoints < 0) {
    return -rubberband(Math.max(0, inverseRubberband(-currentVisual) + wheelDeltaPoints));
  }

  const target = pos + wheelDeltaPoints;
  if (target < 0) {
    const baseRaw = currentVisual > 0 ? inverseRubberband(currentVisual) : 0;
    return rubberband(baseRaw + (pos - target));
  }
  if (target > max) {
    const baseRaw = currentVisual < 0 ? inverseRubberband(-currentVisual) : 0;
    return -rubberband(baseRaw + (target - max));
  }
  return 0;
}

/** 松手初速度（pt/s）有限化与限幅，供 `AnimatedValue.spring` 使用。 */
export function clampSpringVelocity(
  velocityPtPerSec: number,
  maxVelocity: number = PAGE_OVERSCROLL.maxReleaseVelocity,
): number {
  if (!Number.isFinite(velocityPtPerSec)) return 0;
  return Math.max(-maxVelocity, Math.min(maxVelocity, velocityPtPerSec));
}

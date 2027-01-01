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

/** 跨层手势提交时带给切层动画的细节：阻尼后的视觉位移（px）与外甩速度（px/ms）。 */
export interface LayerCommitDetail {
  readonly trigger: "gesture";
  readonly offset_px: number;
  readonly velocity_px_ms: number;
}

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
  /** 起拖判定阈值（pt）：小于它交给点击/子控件，不抢手势。 */
  gestureSlopPx: 8,
  /** 纵向拖拽的横向失败阈值（pt）：横向位移超过它就不激活纵向手势，嵌套横向滚动不受影响。 */
  gestureFailCrossPx: 12,
  /** 「已在顶部/底部边界」的判定容差（pt）。 */
  edgeEpsilonPx: 1,
  /** `deltaMode === "lines"` 时每 line 折算的原始点数（Windows 1 格滚轮约 3 lines = 48pt）。 */
  wheelLinePoints: 16,
  /** 最后一次越界滚轮后静默多久开始回弹（ms），与原生 WHEEL_IDLE（150ms）同量级。 */
  wheelIdleMs: 120,
  /** 松手交给弹簧的初速度上限（pt/s），防止极端快甩把弹簧初速推爆。 */
  maxReleaseVelocity: 2400,
  /** 松手后的惯性滑行每毫秒保留的速度比例（与 nsh-core / UIKit 默认 0.998 一致）。 */
  glideDeceleration: 0.998,
  /** 低于该速度（pt/s）不启动 / 结束惯性滑行。 */
  minGlideVelocity: 50,
  /** 惯性初速度上限（pt/s）。 */
  maxGlideVelocity: 6500,
  /** 松手前最后一段移动超过该时长（ms）视为「按住停顿后松手」，不再带惯性甩出。 */
  releaseHoldMs: 50,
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
 * 保留旧签名：只取视觉位移，不返回预测的原生偏移。
 */
export function nextWheelOverscroll(
  currentVisual: number,
  wheelDeltaPoints: number,
  scrollOffset: number,
  maxScroll: number,
): number {
  return stepWheelScroll(scrollOffset, currentVisual, wheelDeltaPoints, maxScroll).visualOffset;
}

export interface WheelScrollStep {
  /** 原生滚动的预测偏移（始终夹在 `[0, maxScroll]`）。 */
  readonly scrollOffset: number;
  /** 叠加的视觉 `translateY`（正 = 顶部下拉，负 = 底部上推）。 */
  readonly visualOffset: number;
}

/**
 * 滚轮 / 触控板一步：同时推进「预测的原生偏移」和越界视觉位移。
 *
 * 用本地预测偏移而不是等 `onScroll` 回传，保证快速滚到边界的那一格就能立刻产生超伸，
 * 不会因为 JS 侧偏移滞后一帧而看起来「卡一下才弹」。
 */
export function stepWheelScroll(
  scrollOffset: number,
  visualOffset: number,
  wheelDeltaPoints: number,
  maxScroll: number,
): WheelScrollStep {
  const max = Math.max(0, maxScroll);
  const pos = Math.max(0, Math.min(max, scrollOffset));
  const visual = Number.isFinite(visualOffset) ? visualOffset : 0;
  if (!Number.isFinite(wheelDeltaPoints) || wheelDeltaPoints === 0) {
    return { scrollOffset: pos, visualOffset: visual };
  }

  // 已有越界拉伸时反向滚动：先抵消拉伸，原生偏移同步往下/往上走。
  if (visual > 0 && wheelDeltaPoints > 0) {
    const raw = Math.max(0, inverseRubberband(visual) - wheelDeltaPoints);
    return {
      scrollOffset: Math.max(0, Math.min(max, pos + wheelDeltaPoints)),
      visualOffset: rubberband(raw),
    };
  }
  if (visual < 0 && wheelDeltaPoints < 0) {
    const raw = Math.max(0, inverseRubberband(-visual) + wheelDeltaPoints);
    return {
      scrollOffset: Math.max(0, Math.min(max, pos + wheelDeltaPoints)),
      visualOffset: -rubberband(raw),
    };
  }

  const target = pos + wheelDeltaPoints;
  if (target < 0) {
    const baseRaw = visual > 0 ? inverseRubberband(visual) : 0;
    return {
      scrollOffset: 0,
      visualOffset: rubberband(baseRaw + (pos - target)),
    };
  }
  if (target > max) {
    const baseRaw = visual < 0 ? inverseRubberband(-visual) : 0;
    return {
      scrollOffset: max,
      visualOffset: -rubberband(baseRaw + (target - max)),
    };
  }
  return { scrollOffset: target, visualOffset: 0 };
}

/** 松手初速度（pt/s）有限化与限幅，供 `AnimatedValue.spring` 使用。 */
export function clampSpringVelocity(
  velocityPtPerSec: number,
  maxVelocity: number = PAGE_OVERSCROLL.maxReleaseVelocity,
): number {
  if (!Number.isFinite(velocityPtPerSec)) return 0;
  return Math.max(-maxVelocity, Math.min(maxVelocity, velocityPtPerSec));
}

/** 惯性滑行初速度（pt/s）有限化与限幅。 */
export function clampGlideVelocity(velocityPtPerSec: number): number {
  return clampSpringVelocity(velocityPtPerSec, PAGE_OVERSCROLL.maxGlideVelocity);
}

// ---------------------------------------------------------------------------
// 任意位置起拖 + 惯性滑行 + 撞边超伸
// ---------------------------------------------------------------------------

export interface OverscrollDisplay {
  /** 原生 Scroll 偏移（始终夹在 `[0, maxScroll]`）。 */
  readonly nativeOffset: number;
  /** 叠加在内容上的 translateY（正 = 顶部下拉，负 = 底部上推）。 */
  readonly visualOffset: number;
  /** 是否处于越界状态（原始位置在 `[0, maxScroll]` 之外）。 */
  readonly overscrolled: boolean;
}

/**
 * 把「原始滚动位置 raw」（拖拽可直接越界）映射成原生偏移 + 视觉位移：
 * 界内 1:1 滚动；越界部分先过 `rubberband` 阻尼，再以纯 `translateY` 表现。
 */
export function displayForRawPosition(rawOffset: number, maxScroll: number): OverscrollDisplay {
  const max = Math.max(0, maxScroll);
  if (rawOffset < 0) {
    return { nativeOffset: 0, visualOffset: rubberband(-rawOffset), overscrolled: true };
  }
  if (rawOffset > max) {
    return { nativeOffset: max, visualOffset: -rubberband(rawOffset - max), overscrolled: true };
  }
  return { nativeOffset: rawOffset, visualOffset: 0, overscrolled: false };
}

/** 从当前（可能正在回弹的）视觉 translateY 反推等效 raw，用于回弹半路再抓起时无缝接管。 */
export function rawPositionForVisual(
  visualOffset: number,
  scrollOffset: number,
  maxScroll: number,
): number {
  const max = Math.max(0, maxScroll);
  const clamped = Math.max(0, Math.min(max, scrollOffset));
  if (visualOffset > 0.5) return -inverseRubberband(visualOffset);
  if (visualOffset < -0.5) return max + inverseRubberband(-visualOffset);
  return clamped;
}

export interface GlideStep {
  /** 推进后的原始位置。 */
  readonly raw: number;
  /** 推进后的速度（pt/s，正 = 朝列表末尾）；已停下为 0。 */
  readonly velocity: number;
  /** 本轮是否已经结束（自然减速停下，或撞到边界）。 */
  readonly done: boolean;
  /** 撞边瞬间的速度（pt/s，正 = 撞底部，负 = 撞顶部）；未撞边为 0。 */
  readonly edgeVelocity: number;
}

/**
 * 一帧惯性滑行：`v(t) = v0 * decel^dt`，位移取积分 `v0 * (decel^dt - 1) / ln(decel)`。
 *
 * 界内正常减速；一旦本帧会越过边界，就精确解出撞边时刻的速度并返回 `edgeVelocity`，
 * 交给调用方用弹簧把「剩余冲量」转成越界超伸再拉回 0（而不是硬停在边界）。
 */
export function stepGlide(
  rawOffset: number,
  velocity: number,
  dtMs: number,
  maxScroll: number,
  deceleration: number = PAGE_OVERSCROLL.glideDeceleration,
  minVelocity: number = PAGE_OVERSCROLL.minGlideVelocity,
): GlideStep {
  const max = Math.max(0, maxScroll);
  const v = Number.isFinite(velocity) ? velocity : 0;
  const raw = Math.max(0, Math.min(max, Number.isFinite(rawOffset) ? rawOffset : 0));
  if (Math.abs(v) < minVelocity) {
    return { raw, velocity: 0, done: true, edgeVelocity: 0 };
  }
  // 起步时已在界外（例如滑行途中内容缩短）：继续朝外就直接按撞边处理。
  if ((rawOffset < 0 && v < 0) || (rawOffset > max && v > 0)) {
    return { raw, velocity: 0, done: true, edgeVelocity: v };
  }
  const dt = Math.max(0, Math.min(64, Number.isFinite(dtMs) ? dtMs : 16));
  if (dt === 0) {
    return { raw, velocity: v, done: false, edgeVelocity: 0 };
  }
  const r = Math.max(0.9, Math.min(0.9999, deceleration));
  const logR = Math.log(r); // < 0（每毫秒）
  const k = Math.pow(r, dt);
  // 速度统一换算成 pt/ms 再与「每毫秒衰减」积分，结果再换回 pt/s 返回。
  const vMs = v / 1000;
  const next = raw + (vMs * (k - 1)) / logR;
  if (next < 0) {
    const kHit = Math.max(0, Math.min(k, 1 - (raw * logR) / vMs));
    const vHit = vMs * kHit * 1000;
    return {
      raw: 0,
      velocity: 0,
      done: true,
      edgeVelocity: Math.abs(vHit) >= minVelocity ? vHit : 0,
    };
  }
  if (next > max) {
    const kHit = Math.max(0, Math.min(k, 1 + ((max - raw) * logR) / vMs));
    const vHit = vMs * kHit * 1000;
    return {
      raw: max,
      velocity: 0,
      done: true,
      edgeVelocity: Math.abs(vHit) >= minVelocity ? vHit : 0,
    };
  }
  const nextV = vMs * k * 1000;
  const done = Math.abs(nextV) < minVelocity;
  return { raw: next, velocity: done ? 0 : nextV, done, edgeVelocity: 0 };
}

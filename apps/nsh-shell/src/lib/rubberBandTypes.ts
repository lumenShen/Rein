// 整页/主内容区滚动控制器的公共类型与常量（从 rubberBandController.ts 拆出，
// 守住单文件 600 行预算；控制器本体见 rubberBandController.ts）。

import { PanResponder, createAnimatedValue, platform } from "nsh";
import type { ScrollEvent, WheelEvent } from "nsh";
import { PAGE_OVERSCROLL, type LayerCommitDetail, type LayerPullStage } from "./overscroll.ts";

/** 原生滚动节点最小接口：`ScrollRef` 与 `ListRef` 都满足。 */
export interface RubberBandScrollTarget {
  scrollTo(options: { x?: number; y?: number; animated?: boolean }): void;
  scrollToEnd(options?: { animated?: boolean }): void;
}

/**
 * Android 原生 ScrollBox 会在内容可滚动时抢走中段拖拽，松手后的原生 fling 撞边直接硬停
 * （`bounces` 是系统 stretch 缩放）。Android 宿主因此关掉原生滚动输入（`scrollable={false}`），
 * 由控制器用 `scrollTo` 全权驱动任意位置拖拽、惯性与越界超伸；`jsWheel` 同步打开。
 */
export const JS_OWNED_SCROLL = platform?.os === "android";

/** 只让纵向手势激活（横向超过阈值直接失败），避免抢走嵌套横向滚动。 */
export const VERTICAL_PAN_GATE = {
  activeOffsetY: PAGE_OVERSCROLL.gestureSlopPx,
  failOffsetX: PAGE_OVERSCROLL.gestureFailCrossPx,
} as const;

export interface RubberBandScrollHandle {
  scrollTo(options: { x?: number; y?: number; animated?: boolean }): void;
  scrollToEnd(options?: { animated?: boolean }): void;
  /** 停掉进行中的惯性滑行 / 越界回弹。 */
  stopMotion(): void;
}

export interface RubberBandPullOptions {
  /** 顶部越界开始被拉出时触发一次（如预取上一层数据）。 */
  readonly onTopPullStart?: () => void;
  /** 顶部越界达到阈值松手：提交到上一层。 */
  readonly onPullTopCommit?: (detail: LayerCommitDetail) => void;
  readonly onPullTopStageChange?: (stage: LayerPullStage, progress: number) => void;
  /** 底部越界达到阈值松手：提交到下一层（如全部历史上拉回主动服务）。 */
  readonly onPullBottomCommit?: (detail: LayerCommitDetail) => void;
  readonly onPullBottomStageChange?: (stage: LayerPullStage, progress: number) => void;
}

export interface RubberBandControllerOptions extends RubberBandPullOptions {
  readonly onScroll?: (event: ScrollEvent) => void;
  /** 越界视觉位移（正 = 顶部下拉，负 = 底部上推；弹簧回弹期间逐帧报告真实值）。 */
  readonly onOverscrollChange?: (offsetY: number) => void;
  /** 界内滚轮也由 JS 的 `scrollTo` 驱动（用于 `scrollable={false}` 的宿主）。 */
  readonly jsWheel?: boolean;
}

export interface RubberBandController {
  readonly translateY: ReturnType<typeof createAnimatedValue>;
  readonly panHandlers: ReturnType<typeof PanResponder.create>["panHandlers"];
  /** 绑定/解绑原生滚动节点（ScrollRef 或 ListRef）。 */
  attachNode(node: RubberBandScrollTarget | null): void;
  handleScroll(event: ScrollEvent): void;
  handleWheel(event: WheelEvent): void;
  setViewportHeight(height: number): void;
  /** 已知内容高度（Scroll 的内容 View `onLayout`）；List 由 `handleScroll` 首次上报。 */
  setContentHeight(height: number): void;
  handleNativeScrollDragStart(): void;
  stopMotion(): void;
  dispose(): void;
  /** 外部立即滚动后同步本地偏移，避免下一次拖拽从旧值起跳。 */
  syncOffset(y: number): void;
  /** 外部程序化滚动统一入口：先停 JS 动画，再执行，可选同步立即偏移。 */
  externalScroll(run: (node: RubberBandScrollTarget) => void, immediateY?: number): void;
  currentOffset(): number;
  maxScroll(): number;
}

export function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

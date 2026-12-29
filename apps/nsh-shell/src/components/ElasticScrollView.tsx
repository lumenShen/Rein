// 全局弹性越界滚动容器（1:1 复刻自 AI-Bulter `ui/primitives/elastic_scroll.tsx`）：
//
// 结合 NSH 原生 `<Scroll bounces>` + `overscroll.ts` 橡皮筋阻尼 `(d*220)/(220+0.55*d)`、
// 速度匹配回弹（120–300ms）与跨层手势判定（72px armed / 0.45px/ms 轻甩）：
// - 顶部继续下拉 → 进入「负一层」（首页下拉查看全部历史）；
// - 底部继续上拉 → 进入「正一层」（历史列表上拉回首页）；
// 严格尊重系统 `reduceMotion()`。

import {
  Easing,
  PanResponder,
  Scroll,
  View,
  createAnimatedValue,
  reduceMotion,
  signal,
} from "nsh";
import type { JSX, ScrollEvent, ViewStyle } from "nsh";
import {
  evaluateLayerPull,
  overscrollReboundDuration,
  shouldCommitLayerPull,
  velocityMatchedBezier,
  type LayerPullStage,
} from "../lib/overscroll.ts";

export interface LayerCommitDetail {
  readonly trigger: "gesture";
  readonly offset_px: number;
  readonly velocity_px_ms: number;
}

export interface ElasticScrollViewProps {
  readonly style?: ViewStyle;
  readonly contentStyle?: ViewStyle;
  readonly testID?: string;
  /** 顶部跨层下拉达到阈值松手回调（如首页下拉进入全部历史）。 */
  readonly onPullTopCommit?: () => void;
  readonly onPullTopCommitDetail?: (detail: LayerCommitDetail) => void;
  /** 首次下拉越过边缘时预取数据。 */
  readonly onTopPullStart?: () => void;
  /** 顶部下拉状态变化（用于 HintTitle 显示“松手查看历史会话”）。 */
  readonly onPullStageChange?: (stage: LayerPullStage, progress: number) => void;
  /** 底部继续上拉达到阈值松手回调（历史列表上拉回首页）。 */
  readonly onPullBottomCommit?: () => void;
  readonly onPullBottomCommitDetail?: (detail: LayerCommitDetail) => void;
  /** 底部上拉状态变化。 */
  readonly onPullBottomStageChange?: (stage: LayerPullStage, progress: number) => void;
  readonly onScroll?: (event: ScrollEvent) => void;
  readonly children?: JSX.Element;
}

export function ElasticScrollView(props: ElasticScrollViewProps): JSX.Element {
  const translateY = createAnimatedValue(0);
  const atTop = signal(true);
  const atEnd = signal(false);
  let lastStage: LayerPullStage = "idle";
  let lastDampedOffset = 0;
  let direction: "top" | "bottom" | null = null;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const notifyStage = (stage: LayerPullStage, progress: number): void => {
    if (stage !== lastStage || stage !== "idle") {
      lastStage = stage;
      if (direction === "bottom") {
        props.onPullBottomStageChange?.(stage, progress);
      } else {
        props.onPullStageChange?.(stage, progress);
      }
    }
  };

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_evt, gs) => {
      if (Math.abs(gs.dy) <= 6 || Math.abs(gs.dy) <= Math.abs(gs.dx)) return false;
      if (gs.dy > 0 && atTop() && (props.onPullTopCommit !== undefined || props.onPullTopCommitDetail !== undefined)) {
        direction = "top";
        return true;
      }
      if (gs.dy < 0 && atEnd() && (props.onPullBottomCommit !== undefined || props.onPullBottomCommitDetail !== undefined)) {
        direction = "bottom";
        return true;
      }
      return false;
    },
    onPanResponderMove: (_evt, gs) => {
      const raw = direction === "bottom" ? Math.max(0, -gs.dy) : Math.max(0, gs.dy);
      if (direction === "top" && lastDampedOffset === 0 && raw > 2) {
        props.onTopPullStart?.();
      }
      const evalRes = evaluateLayerPull(raw);
      lastDampedOffset = evalRes.dampedOffset;
      if (!reduced()) {
        translateY.set((direction === "bottom" ? -1 : 1) * evalRes.dampedOffset);
      }
      notifyStage(evalRes.stage, evalRes.progress);
    },
    onPanResponderRelease: (_evt, gs) => {
      const raw = direction === "bottom" ? Math.max(0, -gs.dy) : Math.max(0, gs.dy);
      const velocity = Math.abs(gs.vy);
      const committed =
        direction === "bottom"
          ? (props.onPullBottomCommit !== undefined || props.onPullBottomCommitDetail !== undefined) && shouldCommitLayerPull(raw, velocity)
          : (props.onPullTopCommit !== undefined || props.onPullTopCommitDetail !== undefined) && shouldCommitLayerPull(raw, velocity);
      const currentOffset = lastDampedOffset;
      lastDampedOffset = 0;
      const currentDirection = direction;
      direction = null;
      const duration = overscrollReboundDuration(currentOffset, gs.vy);
      const [x1, y1, x2, y2] = velocityMatchedBezier(Math.abs(gs.vy));
      if (reduced()) {
        translateY.set(0);
      } else {
        void translateY.timing(0, { duration, easing: Easing.bezier(x1, y1, x2, y2) });
      }
      notifyStage(committed ? "committed" : "idle", 0);
      if (!committed) return;
      const detail: LayerCommitDetail = {
        trigger: "gesture",
        offset_px: currentOffset,
        velocity_px_ms: velocity,
      };
      if (currentDirection === "bottom") {
        props.onPullBottomCommit?.();
        props.onPullBottomCommitDetail?.(detail);
      } else {
        props.onPullTopCommit?.();
        props.onPullTopCommitDetail?.(detail);
      }
    },
    onPanResponderTerminate: () => {
      direction = null;
      translateY.set(0);
      notifyStage("idle", 0);
    },
  });

  const handleScroll = (event: ScrollEvent): void => {
    atTop.set(event.offset.y <= 1);
    atEnd.set(event.contentSize.height - event.size.height - event.offset.y <= 1);
    props.onScroll?.(event);
  };

  return (
    <Scroll
      testID={props.testID ?? "elastic-scroll"}
      bounces
      onScroll={handleScroll}
      scrollEventThrottle={16}
      style={[{ flexGrow: 1, minHeight: 0 }, props.style]}
    >
      <View
        {...panResponder.panHandlers}
        style={[{ transform: [{ translateY }] }, props.contentStyle]}
      >
        {props.children}
      </View>
    </Scroll>
  );
}

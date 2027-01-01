// 跨层弹性滚动容器（兼容旧 API 的薄封装）：底层已统一为 `RubberBandScrollView`。
//
// 顶部继续下拉 → 上一层（首页下拉进「全部历史」）；底部继续上拉 → 下一层（历史列表上拉回首页）。
// 差异只在跨层提交钩子：越界位移、任意位置起拖、惯性撞边超伸、滚轮越界全部走主滚动系统。
// 跨层阈值沿用 `overscroll.ts`：阻尼位移 ≥72px（或 raw ≥24px 且外甩 ≥0.45px/ms）松手提交。

import type { JSX, ScrollEvent, ViewStyle } from "nsh";
import { RubberBandScrollView, type RubberBandScrollHandle } from "./RubberBandScrollView.tsx";
import type { LayerCommitDetail, LayerPullStage } from "../lib/overscroll.ts";

export type { LayerCommitDetail };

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
  /** 当前越界视觉位移（正 = 顶部下拉，负 = 底部上推；回弹期间逐帧报告真实值）。 */
  readonly onOverscrollChange?: (offsetY: number) => void;
  readonly scrollRef?: (handle: RubberBandScrollHandle | null) => void;
  readonly children?: JSX.Element;
}

export function ElasticScrollView(props: ElasticScrollViewProps): JSX.Element {
  const topCommit =
    props.onPullTopCommit !== undefined || props.onPullTopCommitDetail !== undefined
      ? (detail: LayerCommitDetail) => {
          props.onPullTopCommit?.();
          props.onPullTopCommitDetail?.(detail);
        }
      : undefined;
  const bottomCommit =
    props.onPullBottomCommit !== undefined || props.onPullBottomCommitDetail !== undefined
      ? (detail: LayerCommitDetail) => {
          props.onPullBottomCommit?.();
          props.onPullBottomCommitDetail?.(detail);
        }
      : undefined;

  return (
    <RubberBandScrollView
      testID={props.testID ?? "elastic-scroll"}
      style={{ flexGrow: 1, minHeight: 0, ...props.style }}
      contentStyle={props.contentStyle}
      onScroll={props.onScroll}
      onOverscrollChange={props.onOverscrollChange}
      scrollRef={props.scrollRef}
      onTopPullStart={props.onTopPullStart}
      onPullTopStageChange={props.onPullStageChange}
      onPullTopCommit={topCommit}
      onPullBottomStageChange={props.onPullBottomStageChange}
      onPullBottomCommit={bottomCommit}
    >
      {props.children}
    </RubberBandScrollView>
  );
}

// 整页/主内容区滚动容器（普通 `<Scroll>` 宿主）：任意位置起拖 + 惯性滑行 + 纯位移边界橡皮筋。
//
// 运行时在 `lib/rubberBandController.ts`，本文件只做 `<Scroll>` 接线：
// - 纵向拖拽统一由控制器接管（任意位置起拖 → `scrollTo` 驱动界内滚动 → 越界连续进入
//   `rubberband` 的 `translateY` 位移 → 松手指数减速惯性 → 撞边把速度交给 `SPRING.elastic`
//   超伸再拉回）；滚轮/触控板仍走原生滚动，`onWheel` 只把越界增量转成位移；
// - 跨层下拉/上拉（`onPullTopCommit` / `onPullBottomCommit` 等）也由同一套手势计算阈值；
// - `scrollRef` 句柄暴露 `scrollTo` / `scrollToEnd` / `stopMotion`，外部命令滚动前会先停 JS 惯性。

import { Scroll, View, cleanup } from "nsh";
import type { JSX, ScrollEvent, ScrollRef, ViewStyle } from "nsh";
import { createRubberBandController } from "../lib/rubberBandController.ts";
import {
  JS_OWNED_SCROLL,
  VERTICAL_PAN_GATE,
  type RubberBandPullOptions,
  type RubberBandScrollHandle,
} from "../lib/rubberBandTypes.ts";

export type { RubberBandPullOptions, RubberBandScrollHandle };

export interface RubberBandScrollViewProps extends RubberBandPullOptions {
  readonly class?: string;
  readonly style?: ViewStyle;
  readonly contentStyle?: ViewStyle;
  readonly testID?: string;
  readonly scrollbar?: boolean;
  /** 界内滚轮也由 JS 驱动（宿主 `scrollable={false}` 时用）。 */
  readonly jsWheel?: boolean;
  readonly onScroll?: (event: ScrollEvent) => void;
  /** 当前越界视觉位移（正 = 顶部下拉，负 = 底部上推；回弹期间逐帧报告真实值）。 */
  readonly onOverscrollChange?: (offsetY: number) => void;
  /** 需要命令式滚动（如聊天 scrollToEnd）时接住这个句柄；它会先停掉 JS 惯性再滚。 */
  readonly scrollRef?: (handle: RubberBandScrollHandle | null) => void;
  readonly children?: JSX.Element;
}

export function RubberBandScrollView(props: RubberBandScrollViewProps): JSX.Element {
  const controller = createRubberBandController({
    onScroll: (event) => props.onScroll?.(event),
    onOverscrollChange: (offsetY) => props.onOverscrollChange?.(offsetY),
    onTopPullStart: props.onTopPullStart,
    onPullTopCommit: props.onPullTopCommit,
    onPullTopStageChange: props.onPullTopStageChange,
    onPullBottomCommit: props.onPullBottomCommit,
    onPullBottomStageChange: props.onPullBottomStageChange,
    jsWheel: JS_OWNED_SCROLL || props.jsWheel === true,
  });

  cleanup(() => controller.dispose());

  return (
    <Scroll
      ref={(node: ScrollRef | null) => {
        controller.attachNode(node);
        if (node === null) {
          props.scrollRef?.(null);
          return;
        }
        props.scrollRef?.({
          scrollTo: (options) => {
            controller.externalScroll(
              (target) => target.scrollTo(options),
              options.animated !== true ? options.y : undefined,
            );
          },
          scrollToEnd: (options) => {
            controller.externalScroll((target) => target.scrollToEnd(options));
          },
          stopMotion: controller.stopMotion,
        });
      }}
      testID={props.testID}
      class={props.class}
      style={props.style}
      // 关闭原生 stretch / 系统越界：边界位移统一由控制器里的 translateY 提供。
      bounces={false}
      // Android：关掉原生滚动输入，拖拽（任意位置）与惯性全部由控制器驱动。
      scrollable={!JS_OWNED_SCROLL}
      scrollbar={props.scrollbar}
      scrollEventThrottle={16}
      onScroll={controller.handleScroll}
      // 原生滚动条拖动等外部滚动接管时，停掉 JS 惯性滑行。
      onScrollDragStart={controller.handleNativeScrollDragStart}
      onWheel={controller.handleWheel}
      onLayout={(event) => controller.setViewportHeight(event.bounds.size.height)}
    >
      <View
        {...controller.panHandlers}
        panActivation={JS_OWNED_SCROLL ? VERTICAL_PAN_GATE : undefined}
        testID={props.testID ? `${props.testID}-content` : undefined}
        style={[{ transform: [{ translateY: controller.translateY }] }, props.contentStyle]}
        onLayout={(event) => controller.setContentHeight(event.bounds.size.height)}
      >
        {props.children}
      </View>
    </Scroll>
  );
}

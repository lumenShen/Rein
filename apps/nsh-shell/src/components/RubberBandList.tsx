// 虚拟化 `<List>` 宿主：与 `RubberBandScrollView` 共用同一套拖拽 / 惯性 / 越界 / 跨层物理。
//
// 适配要点：
// - 原生 `List` 仍是虚拟化列表（回收行、`onLoadMoreAtStart`、`initialScrollAtEnd` 全部保留），
//   控制器只通过 `ListRef.scrollTo({ y, animated: false })` 推进偏移；
// - 拖拽把手挂在外层包装 View、每个行包装 View 以及 header/footer/empty 槽位上：
//   Android 的 `ScrollBox` 在边界把拖拽让给内部 JS pan，Windows 首帧由 JS responder 接管，
//   鼠标/手指从任意位置起拖都能驱动滚动并连续进入橡皮筋；
// - 回弹位移 `translateY` 加在外层包装 View 上（整块列表视口偏移出去，不做 scale）；
// - `onPullTopCommit` / `onPullBottomCommit` 与普通容器同一套 72px / 轻甩阈值；
// - `scrollRef` 句柄透传 `scrollToIndex` / `scrollToOffset` / `scrollToEnd` / `stopMotion`，
//   外部命令前先停 JS 惯性，避免 rAF 与程序化滚动打架；
// - List 在首次 `onScroll` 前不报内容高度，控制器先按“无底”放行原生夹紧，首次滚动回报后
//   就能准确识别底部越界（顶部越界不依赖内容高度，起手即生效）。

import { List, View, cleanup } from "nsh";
import type { JSX, ListProps, ListRef, ListSlot, ScrollEvent, ViewStyle } from "nsh";
import { createRubberBandController } from "../lib/rubberBandController.ts";
import {
  JS_OWNED_SCROLL,
  VERTICAL_PAN_GATE,
  type RubberBandPullOptions,
  type RubberBandScrollHandle,
} from "../lib/rubberBandTypes.ts";

export interface RubberBandListHandle extends RubberBandScrollHandle {
  scrollToOffset(options: { offset: number; animated?: boolean }): void;
  scrollToIndex(options: {
    index: number;
    animated?: boolean;
    viewPosition?: number;
    viewOffset?: number;
  }): void;
  measureScrollPosition(): Promise<{ index: number; offset: number } | null>;
}

export type RubberBandListProps<T> = Omit<
  ListProps<T>,
  "each" | "onScroll" | "onScrollDragStart" | "onScrollDragEnd" | "ref" | "bounces" | "children"
> &
  RubberBandPullOptions & {
    /** 只接受数组（与 `List` 的数组重载一致，保证 TS 能从 `each` 正确推断出行类型）。 */
    readonly each: readonly T[];
    readonly onScroll?: (event: ScrollEvent) => void;
    readonly onOverscrollChange?: (offsetY: number) => void;
    /** 界内滚轮也由 JS 驱动（宿主禁用原生滚动时用）。 */
    readonly jsWheel?: boolean;
    /** 外层包装 View 的样式（包裹 List 并承载 translateY 位移）。 */
    readonly wrapperStyle?: ViewStyle;
    readonly scrollRef?: (handle: RubberBandListHandle | null) => void;
    readonly children: (item: () => T, index: () => number) => JSX.Element;
  };

export function RubberBandList<T>(props: RubberBandListProps<T>): JSX.Element {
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
  let listNode: ListRef | null = null;

  cleanup(() => controller.dispose());

  const runListCommand = (run: (node: ListRef) => void, immediateOffset?: number): void => {
    controller.stopMotion();
    if (immediateOffset !== undefined) controller.syncOffset(immediateOffset);
    if (listNode !== null) run(listNode);
  };

  const wrapInteractive = (node: JSX.Element): JSX.Element => (
    <View
      {...controller.panHandlers}
      panActivation={JS_OWNED_SCROLL ? VERTICAL_PAN_GATE : undefined}
      style={{ width: "100%" }}
    >
      {node}
    </View>
  );

  const wrapSlot = (slot: ListSlot | undefined): ListSlot | undefined => {
    if (slot === undefined) return undefined;
    if (typeof slot === "function") {
      return () => wrapInteractive(slot());
    }
    return wrapInteractive(slot);
  };

  const {
    each,
    keyExtractor,
    children,
    onScroll: _onScroll,
    onOverscrollChange: _onOverscrollChange,
    onTopPullStart: _onTopPullStart,
    onPullTopCommit: _onPullTopCommit,
    onPullTopStageChange: _onPullTopStageChange,
    onPullBottomCommit: _onPullBottomCommit,
    onPullBottomStageChange: _onPullBottomStageChange,
    jsWheel: _jsWheel,
    scrollRef: _scrollRef,
    wrapperStyle,
    style,
    header,
    footer,
    empty,
    ...rest
  } = props;

  return (
    <View
      {...controller.panHandlers}
      panActivation={JS_OWNED_SCROLL ? VERTICAL_PAN_GATE : undefined}
      style={[
        { flexGrow: 1, minHeight: 0, width: "100%" },
        wrapperStyle,
        { transform: [{ translateY: controller.translateY }] },
      ]}
      onLayout={(event) => controller.setViewportHeight(event.bounds.size.height)}
    >
      <List<T>
        {...rest}
        testID={props.testID}
        each={each}
        keyExtractor={keyExtractor}
        style={style}
        bounces={false}
        scrollable={!JS_OWNED_SCROLL}
        scrollEventThrottle={16}
        onScroll={controller.handleScroll}
        onScrollDragStart={controller.handleNativeScrollDragStart}
        onWheel={controller.handleWheel}
        header={wrapSlot(header)}
        footer={wrapSlot(footer)}
        empty={wrapSlot(empty)}
        ref={(node: ListRef | null) => {
          listNode = node;
          controller.attachNode(node);
          if (node === null) {
            props.scrollRef?.(null);
            return;
          }
          props.scrollRef?.({
            scrollTo: (options) => {
              runListCommand(
                (target) => target.scrollTo(options),
                options.animated !== true ? options.y : undefined,
              );
            },
            scrollToEnd: (options) => {
              runListCommand((target) => target.scrollToEnd(options));
            },
            scrollToOffset: (options) => {
              runListCommand(
                (target) => target.scrollToOffset(options),
                options.animated !== true ? options.offset : undefined,
              );
            },
            scrollToIndex: (options) => {
              runListCommand((target) => target.scrollToIndex(options));
            },
            measureScrollPosition: () =>
              listNode !== null ? listNode.measureScrollPosition() : Promise.resolve(null),
            stopMotion: controller.stopMotion,
          });
        }}
      >
        {(item, index) => wrapInteractive(children(item, index))}
      </List>
    </View>
  );
}

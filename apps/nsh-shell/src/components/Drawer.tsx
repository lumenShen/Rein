// 抽屉（底部 Sheet）的共用件：材质、拖动条、下拉关闭。
//
// ## 为什么统一在这里
//
// 程序里有四处「从底部升起来的一层」：动作详情抽屉、心率抽屉、日程/动作详情浮层
// （`Panels.Inspector`）、番茄钟的「安排专注」（`FocusPlanSheet`）。原来各自写一套
// `glassBg` + `glassKeyShadow` + `backdropFilter`：
//
//   - 底色是 72% 半透明的玻璃，底下的动作名、卡片、GIF 全透上来，抽屉自己的文字
//     压在一层花底上——读不清，也看不出「这是一层浮在上面的东西」；
//   - 低档位（手机默认）根本没有背景模糊，72% 半透明底只剩一层更脏的灰
//     （`docs/performance.md` §13 的 8 ms 就是这么换来的）；
//   - 顶上那根 36×5 的把手只是个装饰，拖不动。
//
// 现在统一成「纯色淡灰 + 层级投影 + 能拖的把手」，见 `sheetSurface()` 与
// `createDrawerDrag()`。
//
// ## 怎么用
//
// ```tsx
// const drag = createDrawerDrag({ onDismiss: () => props.onClose?.() });
// <View style={[sheetSurface(), { ...面板自己的度量 }, drag.panelStyle()]}
//       onLayout={drag.onLayout}>
//   <DrawerGrabber drag={drag} />
//   ...内容...
// </View>
// ```
//
// 注意：`createDrawerDrag()` 里的信号是在**组件体里**创建的，所以抽屉本身必须
// 只创建一次（见 `docs/design/workout-immersive.md` §7.1）——放进每秒重跑的
// getter 里，拖动会在一秒后被打断。

import { PanResponder, View, createAnimatedValue, reduceMotion, signal } from "nsh";
import type { JSX, TouchProps, ViewStyle } from "nsh";
import { palette } from "../theme";
import { IOS27_METRICS } from "../ui/ios27/metrics.ts";

/** 抽屉的材质：纯色淡灰底 + 层级投影（**不带** `backdropFilter`）。 */
export { sheetSurface } from "../ui/surfaces";

/** 拖过面板高度的这个比例就关掉；不够就弹回去。 */
const DISMISS_RATIO = 0.28;
/** 甩出去的速度（pt/ms）：比按比例更快，手指一甩就关。 */
const DISMISS_VELOCITY = 0.9;
/** 松手后弹回的长度（ms）。 */
const SPRING_MS = 170;
/** 关掉的那一段（ms）：面板滑出屏幕，再真的关。 */
const EXIT_MS = 160;
/** 量不到高度时（极端布局）的兜底阈值。 */
const FALLBACK_DISMISS_PX = 96;
/** 下滑小于这个距离不算拖动，免得一点手抖就把面板拽歪。 */
const DRAG_START_PX = 4;

export interface DrawerDrag {
  /** 面板的附加样式：`transform: translateY(手势位移)`。 */
  readonly panelStyle: () => ViewStyle;
  /** 展开在把手（或任意拖动区）上的手势处理器。 */
  readonly handlers: TouchProps;
  /** 面板的 `onLayout`：量高度，判定「拖过 28%」。 */
  readonly onLayout: (event: { bounds: { size: { width: number; height: number } } }) => void;
  /** 正在被拖（给内容做轻微降透明度之类的反馈用）。 */
  readonly dragging: () => boolean;
}

/**
 * 抽屉的下拉关闭。
 *
 * 行为照 iOS 的 sheet：跟手往下走，松手时「拖过 28% 高度」或「甩得够快」就关掉，
 * 否则弹回原位。往上拖不跟手（抽屉没有更高的档位），所以位移只取正值。
 */
export function createDrawerDrag(options: {
  readonly onDismiss?: (() => void) | undefined;
}): DrawerDrag {
  const offset = createAnimatedValue(0);
  const height = signal(0);
  const dragging = signal(false);
  const closing = signal(false);

  /** 松手后弹回原位；系统开启「减弱动态效果」时直接落位，不做回弹动画。 */
  const settleBack = (): void => {
    if (reduceMotion()) {
      offset.set(0);
      return;
    }
    void offset.timing(0, { duration: SPRING_MS });
  };

  /** 关掉：先滑出屏幕，再让外面把抽屉卸载（减弱动态效果时直接卸载）。 */
  const dismiss = (): void => {
    if (closing() || options.onDismiss === undefined) {
      settleBack();
      return;
    }
    if (reduceMotion()) {
      options.onDismiss?.();
      offset.set(0);
      return;
    }
    closing.set(true);
    const distance = height() > 0 ? height() + 24 : 320;
    void offset.timing(distance, { duration: EXIT_MS }).then(() => {
      options.onDismiss?.();
      // 下一次打开的起点必须是 0：`If` 卸载再挂载时面板已经回到原位。
      offset.set(0);
      closing.set(false);
    });
  };

  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => options.onDismiss !== undefined,
    onMoveShouldSetPanResponder: (_event, gesture) =>
      options.onDismiss !== undefined &&
      gesture.dy > DRAG_START_PX &&
      gesture.dy > Math.abs(gesture.dx),
    onPanResponderGrant: () => dragging.set(true),
    onPanResponderMove: (_event, gesture) => {
      if (closing()) {
        return;
      }
      offset.set(Math.max(0, gesture.dy));
    },
    onPanResponderRelease: (_event, gesture) => {
      dragging.set(false);
      if (closing()) {
        return;
      }
      const threshold = height() > 0 ? height() * DISMISS_RATIO : FALLBACK_DISMISS_PX;
      if (gesture.dy > threshold || gesture.vy > DISMISS_VELOCITY) {
        dismiss();
        return;
      }
      settleBack();
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
      if (!closing()) {
        settleBack();
      }
    },
    // 手指还在把手上时不要被别人抢走：抢走就等于拖动中途被弹回。
    onPanResponderTerminationRequest: () => false,
  });

  return {
    panelStyle: () => ({ transform: [{ translateY: offset }] }),
    handlers: responder.panHandlers,
    onLayout: (event) => height.set(event.bounds.size.height),
    dragging: () => dragging(),
  };
}

/** 把手的高度：36×5 的视觉块外面再套一圈，手指好按（命中区高 28）。 */
const GRABBER_H = 28;

export interface DrawerGrabberProps {
  readonly drag: DrawerDrag;
  /** 顶部留白：抽屉自己已经有 `paddingTop` 时传 0。 */
  readonly marginTop?: number;
  readonly testID?: string;
}

/**
 * 顶部拖动条。
 *
 * 视觉还是那根 36×5 的把手，但**整条 28pt 高的横带都能拖**——5pt 的细条本来
 * 就按不住，那才是「拖动条拖不动」的真正原因。
 */
export function DrawerGrabber(props: DrawerGrabberProps): JSX.Element {
  const c = () => palette();
  const bar: ViewStyle = {
    width: IOS27_METRICS.sheetGrabberW,
    height: IOS27_METRICS.sheetGrabberH,
    borderRadius: IOS27_METRICS.sheetGrabberRadius,
    backgroundColor: c().sheetGrabber,
  };
  return (
    <View
      {...props.drag.handlers}
      testID={props.testID ?? "sheet-grabber"}
      accessibilityLabel="向下拖动关闭"
      class="items-center justify-center"
      style={{
        width: "100%",
        height: GRABBER_H,
        marginTop: props.marginTop ?? 0,
        flexShrink: 0,
      }}
    >
      <View style={bar} />
    </View>
  );
}

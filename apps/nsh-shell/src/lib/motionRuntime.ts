// 浮层动效的运行时：把 `./motion` 的数值接到 NSH 的动画值上。
//
// 分工和玻璃材质一致：
// - `./motion` 只算数值，不 import `nsh`，能被 `node --test` 直接断言；
// - 这个文件碰 `nsh`（`createAnimatedValue` / `effect` / `reduceMotion` / `signal`），
//   负责「什么时候开始、什么时候卸载、减弱动态效果时怎么办」。
//
// ## 一个进度，两个方向
//
// 每一层只有一个 `AnimatedValue`（`progress`：0 = 完全收起，1 = 完全展开）。
// 展开是 `progress.timing(1, …)`，收回是 `progress.timing(0, …)`。好处是**可打断**：
// 展开到一半点关闭，`timing(0)` 从当前值接着走，不会先跳回起点再消失（这是
// `README.md` 里「没有可打断过渡」缺口的根因——原来每个组件各写一套
// `enter.timing(1)`，反向时只能卸载重建）。
//
// ## 什么时候卸载
//
// 收完才卸载：`progress` 到 0 之后把 `mounted` 置 false。所以调用方要写
//
// ```tsx
// <If when={presence.mounted()}>
//   <View style={[base, presence.panelStyle()]}>…</View>
// </If>
// ```
//
// 而不是 `<If when={props.view.open}>`——后者在状态翻转的同一帧就卸载，动画没有
// 载体。渲染期读的数据要跟着 `mounted` 一起留住，用 `holdLast()`：
//
// ```tsx
// const view = holdLast(() => props.view, presence.mounted);
// ```
//
// ## 数据消失得比动画快
//
// 有些面板的「打开」标志和**数据**是同一个状态：`inspector` 一关，`props.inspector`
// 直接变成 `undefined`，此时连 `holdLast()` 也留不住内容（它留得住空壳，留不住
// 已经被清空的选中项）。这类面板用 `presence.dismiss(commit)`：先播收回，收完
// 再 `commit()` 去改状态——
//
// ```tsx
// onClose={() => presence.dismiss(() => props.actions.onCloseInspector())}
// ```
//
// 这样动画期间数据还在，卸载发生在最后一帧之后。

import { Easing, createAnimatedValue, effect, reduceMotion, signal, untracked } from "nsh";
import type { AnimatedValue, TransformStep, ViewStyle } from "nsh";
import { palette } from "../theme";
import { layerMotion, originFor, type LayerAnchor, type LayerKind } from "./motion";

export interface PresenceOptions {
  /** 目标态（反应式 getter：`() => props.view.open`）。 */
  readonly open: () => boolean;
  /** 层的类型，决定时长、曲线与起始缩放。默认 `popover`。 */
  readonly kind?: LayerKind;
  /** 缩放锚点（语义值）。量到触发键后改用 `origin`。 */
  readonly anchor?: LayerAnchor;
  /**
   * 缩放锚点的覆盖值（反应式）：量到触发键与面板的矩形后用
   * `originForRects()` 算出来的百分比串。返回 `undefined` 时用 `anchor`。
   */
  readonly origin?: () => string | undefined;
  /** 收完（已卸载）之后调用：可以在这里做「清空选中项」这类收尾。 */
  readonly onExited?: () => void;
}

export interface Presence {
  /** 目标态（面板该不该打开）。 */
  readonly open: () => boolean;
  /** 是否还挂在树上：展开中、展开完成、收回中都为 true。 */
  readonly mounted: () => boolean;
  /** 正在收回（用于让内容降透明度、禁掉指针）。 */
  readonly closing: () => boolean;
  /** 0..1 的进度。需要额外联动（如遮罩、并列元素）时读它。 */
  readonly progress: AnimatedValue;
  /** 面板的附加样式：`opacity` + `transform` + `transformOrigin`。`opacityTo` 是展开完的目标不透明度（默认 1）。 */
  readonly panelStyle: (opacityTo?: number) => ViewStyle;
  /** 遮罩的样式（`hasScrim()` 为 false 时是空对象，别渲染它）。 */
  readonly scrimStyle: () => ViewStyle;
  /** 这一层要不要遮罩。 */
  readonly hasScrim: () => boolean;
  /** 先播收回、再 `commit()`（给「关掉即丢数据」的面板用）。 */
  readonly dismiss: (commit: () => void) => void;
  /** 立刻回到收起态并卸载（路由切换、窗口重建时用）。 */
  readonly reset: () => void;
}

/** 不透明度爬升点的下限：`interpolate` 的 inputRange 必须严格递增。 */
const MIN_RAMP = 0.001;

/**
 * 创建一个浮层的进出场。
 *
 * 必须在**组件体里**创建一次（信号与动画值活在组件体里）。放进每秒重跑的
 * getter 里，每次重画都会新建一个进度值，动画会被打断（同 `createDrawerDrag`）。
 */
export function createPresence(options: PresenceOptions): Presence {
  const kind: LayerKind = options.kind ?? "popover";
  const motion = layerMotion(kind);
  const progress = createAnimatedValue(0);
  const mounted = signal(false);
  const closing = signal(false);
  // `dismiss()` 期间目标态还是开着的，不能让观察 `open` 的 effect 又展开一遍。
  let dismissing = false;
  /** 动画代次：反向（收回被展开打断）时旧的回调作废。 */
  let token = 0;

  const reduce = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const originOf = (): string => {
    const measured = options.origin === undefined ? undefined : options.origin();
    return measured ?? originFor(options.anchor);
  };

  // 曲线走 `Easing.bezier()` 的对象形式：`timing` 的类型也接受四元组，但对象形式是
  // `Easing` 模块的正式出口，原生侧解析路径最短（`TaskFloatWindow` 等既有动画都用对象形式）。
  const curve = (points: readonly [number, number, number, number]) =>
    Easing.bezier(points[0], points[1], points[2], points[3]);

  const enter = (mine: number): void => {
    closing.set(false);
    mounted.set(true);
    if (reduce()) {
      progress.set(1);
      return;
    }
    // 从当前进度接着走：展开到一半被打断时不会跳回 0。
    void progress.timing(1, { duration: motion.enterMs, easing: curve(motion.enterCurve) }).then(() => {
      if (mine === token) closing.set(false);
    });
  };

  /**
   * 收回；`after` 在最后一帧之后跑（默认是 `onExited`，`dismiss()` 用它提交状态）。
   * 卸载与「解除收回态」都只做一次，且只在代次还对得上时做。
   */
  const exit = (mine: number, after?: () => void): void => {
    const settle = (): void => {
      if (mine !== token) return;
      mounted.set(false);
      closing.set(false);
      dismissing = false;
      if (after !== undefined) after();
      else options.onExited?.();
    };
    closing.set(true);
    if (reduce()) {
      progress.set(0);
      settle();
      return;
    }
    void progress.timing(0, { duration: motion.exitMs, easing: curve(motion.exitCurve) }).then(settle);
  };

  // 创建时就开着（例如路由直接落到一个已经展开的层）：直接以终值出现，不从 0 开始
  // 演一遍——用户没看到「打开」，动画只会像卡了一下。`effect` 是否在挂载时同步跑一次
  // 不写在这里赌，自己兜住。
  if (options.open()) {
    mounted.set(true);
    progress.set(1);
  }

  effect(() => {
    const open = options.open();
    // 自己写 `mounted` / `closing` 不该再触发自己（否则每次展开都会重新计一次时）。
    const isMounted = untracked(() => mounted());
    if (open) {
      if (dismissing) return;
      enter(++token);
      return;
    }
    if (!isMounted) return;
    exit(++token);
  });

  const panelStyle = (opacityTo = 1): ViewStyle => {
    const target = Math.min(1, Math.max(0, opacityTo));
    const ramp = Math.min(1, Math.max(MIN_RAMP, motion.opacityAt));
    const opacity =
      ramp >= 1
        ? progress.interpolate({ inputRange: [0, 1], outputRange: [0, target] })
        : progress.interpolate({ inputRange: [0, ramp, 1], outputRange: [0, target, target] });
    const transform: TransformStep[] = [];
    if (motion.shiftFrom !== 0) {
      transform.push({
        translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [motion.shiftFrom, 0] }),
      });
    }
    if (motion.scaleFrom !== 1) {
      transform.push({
        scale: progress.interpolate({ inputRange: [0, 1], outputRange: [motion.scaleFrom, 1] }),
      });
    }
    return {
      opacity,
      ...(transform.length > 0 ? { transform } : {}),
      transformOrigin: originOf(),
      // 收回过程不再吃指针：最后 150–200 ms 里菜单还能被点到是最难受的 bug。
      pointerEvents: closing() ? "none" : "auto",
    };
  };

  const hasScrim = (): boolean => motion.scrimAlpha > 0;

  const scrimStyle = (): ViewStyle => {
    if (!hasScrim()) return {};
    return {
      position: "absolute",
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      backgroundColor: palette().sheetScrim,
      opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0, motion.scrimAlpha] }),
      pointerEvents: closing() ? "none" : "auto",
    };
  };

  return {
    open: () => options.open(),
    mounted: () => mounted(),
    closing: () => closing(),
    progress,
    panelStyle,
    scrimStyle,
    hasScrim,
    dismiss: (commit: () => void) => {
      if (!untracked(() => mounted())) {
        commit();
        return;
      }
      dismissing = true;
      exit(++token, commit);
    },
    reset: () => {
      token += 1;
      dismissing = false;
      progress.set(0);
      closing.set(false);
      mounted.set(false);
    },
  };
}

/**
 * 留住最后一个「有值」的数据，直到 `keep()` 变 false。
 *
 * 收纳面板、历史搜索这类面板的数据一直都在（`items` / `view` 不随开关消失），
 * 但详情浮层、选择器之类一关就把选中项清掉——收回的那 150–200 ms 里面板还在
 * 画，读不到数据就会崩或闪成空白。这个包装把「最后一次读到的值」留在闭包里：
 *
 * ```tsx
 * const view = holdLast(() => props.view, presence.mounted);
 * ```
 *
 * `keep()` 通常是 `presence.mounted`：收完（卸载）之后它返回 `undefined`，
 * 与「没数据」的语义一致。
 */
export function holdLast<T>(read: () => T | undefined, keep: () => boolean): () => T | undefined {
  let last: T | undefined;
  return () => {
    const next = read();
    if (next !== undefined && next !== null) {
      last = next;
      return next;
    }
    return keep() ? last : undefined;
  };
}

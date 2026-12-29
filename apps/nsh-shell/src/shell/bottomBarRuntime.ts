// 底栏 presence 运行时：把 `bottomBar.ts` 的动效表接到 NSH 的 `AnimatedValue` 上。
//
// 复用与 `lib/motionRuntime.ts` 相同的「一个进度、两个方向」模型：
// - 进度 `progress`：0 = 完全收起，1 = 完全展开；展开 / 收回都是 `progress.timing`；
// - **可打断**：收回中途重新显示时从当前进度继续到 1（`timing` 从当前值起步），
//   并用 `token` 让旧收回回调失效，绝不把已经重新打开的底栏卸载掉；
// - **收完才卸载**：`open` 变 false 只把 `closing` 置 true 并启动收回，`progress` 到 0
//   之后才把 `mounted` 置 false。调用方必须挂在 `presence.mounted()` 上，而不是 `open` 上；
// - **首次挂载不播伪入场**：创建时 `open() === true` 直接把 `progress` 落在 1、`mounted` 落在 true，
//   启动首屏 / 冷启动恢复出的底栏原地出现，后续显隐与增删才播动画；
// - **减弱动态效果**：`panelStyle` 只去掉位移与缩放，保留柔和淡变，`mounted` 生命周期不变；
// - **退场不吃指针**：`closing()` 为 true 时返回 `pointerEvents: "none"`（否则调用方自行保留基础值）。

import { Easing, createAnimatedValue, effect, reduceMotion, signal, untracked } from "nsh";
import type { AnimatedValue, TransformStep, ViewStyle } from "nsh";
import { BOTTOM_BAR_MOTION, type BottomBarMotionVariant } from "./bottomBar.ts";

export interface BottomBarPresenceOptions {
  /** 目标显隐（反应式 getter）。 */
  readonly open: () => boolean;
  /** `bar`（整条底栏）或 `item`（底栏内部的按钮 / 胶囊子件），默认 `bar`。 */
  readonly variant?: BottomBarMotionVariant;
  /** 退场动画收完、`mounted` 置 false 之后调用（供收尾与验收时序观测）。 */
  readonly onExited?: () => void;
}

export interface BottomBarPresence {
  readonly open: () => boolean;
  readonly mounted: () => boolean;
  readonly closing: () => boolean;
  readonly progress: AnimatedValue;
  /**
   * 面板附加样式（`opacity` + `transform` + `transformOrigin`）。
   * 收回时额外给 `pointerEvents: "none"`；展开时不写 `pointerEvents`，保留调用方基础值。
   */
  readonly panelStyle: () => ViewStyle;
}

const MIN_RAMP = 0.001;

export function createBottomBarPresence(options: BottomBarPresenceOptions): BottomBarPresence {
  const variant = options.variant ?? "bar";
  const spec = BOTTOM_BAR_MOTION[variant];
  const progress = createAnimatedValue(0);
  const mounted = signal(false);
  const closing = signal(false);
  /** 动画代次：方向反转时旧 promise 回调作废。 */
  let token = 0;

  const reduce = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const curve = (points: readonly [number, number, number, number]) =>
    Easing.bezier(points[0], points[1], points[2], points[3]);

  const enter = (mine: number): void => {
    closing.set(false);
    mounted.set(true);
    // 不在这里按 reduce 直接 `progress.set(1)`：减弱动态效果保留 opacity 淡变，
    // 位移与缩放在 `panelStyle` 里去掉即可（仍是可打断的同一进度）。
    void progress
      .timing(1, { duration: spec.enterMs, easing: curve(spec.enterCurve) })
      .then(() => {
        if (mine === token) closing.set(false);
      });
  };

  const exit = (mine: number): void => {
    closing.set(true);
    void progress
      .timing(0, { duration: spec.exitMs, easing: curve(spec.exitCurve) })
      .then(() => {
        if (mine !== token) return;
        mounted.set(false);
        closing.set(false);
        options.onExited?.();
      });
  };

  // 冷启动 / 首次挂载已处于显示态：直接落终值，不演一遍入场。
  let lastOpen = options.open();
  if (lastOpen) {
    mounted.set(true);
    progress.set(1);
  }

  effect(() => {
    const open = options.open();
    if (open === lastOpen) return;
    lastOpen = open;
    const isMounted = untracked(() => mounted());
    if (open) {
      enter(++token);
      return;
    }
    if (!isMounted) return;
    exit(++token);
  });

  const panelStyle = (): ViewStyle => {
    const ramp = Math.min(0.999, Math.max(MIN_RAMP, spec.opacityAt));
    const opacity = progress.interpolate({
      inputRange: [0, ramp, 1],
      outputRange: [0, 1, 1],
    });
    const pointer = closing() ? { pointerEvents: "none" as const } : {};
    if (reduce()) {
      return { opacity, ...pointer };
    }
    const transform: TransformStep[] = [
      { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [spec.shiftY, 0] }) },
      { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [spec.scaleFrom, 1] }) },
    ];
    return {
      opacity,
      transform,
      transformOrigin: variant === "bar" ? "50% 100%" : "50% 50%",
      ...pointer,
    };
  };

  return {
    open: () => options.open(),
    mounted: () => mounted(),
    closing: () => closing(),
    progress,
    panelStyle,
  };
}

// 上一层 / 下一层切层入场动画容器（1:1 复刻 AI-Bulter `ui/motion/layer_transition.ts`）：
//
// - 进入历史（to_history）：上层内容从上方 -64px 落位并淡入（同轴向下）；
// - 回到首页（to_home）：首页从下方 +64px 上升并淡入（同轴向上）；
// - 退场层不再保留（NSH 路由切换卸载旧页），仅播放入场层的位移 + 透明度；
// - 严格执行 `planLayerTransition` 的时长、曲线与减弱动态效果降级。

import { Easing, View, cleanup, createAnimatedValue, effect, reduceMotion } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import {
  planLayerTransition,
  type LayerTransitionDirection,
  type LayerTransitionTrigger,
} from "../lib/layerTransition";

export interface LayerTransitionViewProps {
  readonly direction: LayerTransitionDirection;
  readonly trigger?: LayerTransitionTrigger;
  readonly offsetPx?: number;
  readonly velocityPxMs?: number;
  readonly style?: ViewStyle;
  readonly children?: JSX.Element;
}

/** 解析 `cubic-bezier(x1, y1, x2, y2)` 字符串为四元组；解析失败回退 ease-out。 */
export function parseCubicBezier(
  value: string,
): readonly [number, number, number, number] {
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(value.trim());
  if (!match) return [0.16, 1, 0.3, 1];
  const parts = match[1].split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) {
    return [0.16, 1, 0.3, 1];
  }
  return [parts[0], parts[1], parts[2], parts[3]];
}

export function LayerTransitionView(props: LayerTransitionViewProps): JSX.Element {
  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const plan = planLayerTransition({
    direction: props.direction,
    trigger: props.trigger ?? "gesture",
    offset_px: props.offsetPx ?? 0,
    velocity_px_ms: props.velocityPxMs ?? 0,
    reduced_motion: reduced(),
  });

  const translateY = createAnimatedValue(plan.enter.from_y_px);
  const opacity = createAnimatedValue(plan.enter.from_opacity);
  let delayTimer: ReturnType<typeof setTimeout> | null = null;

  const startOpacity = (): void => {
    if (plan.enter.transform_duration_ms === 0) {
      opacity.set(plan.enter.to_opacity);
      return;
    }
    const curve = parseCubicBezier(plan.enter.opacity_easing);
    void opacity.timing(plan.enter.to_opacity, {
      duration: plan.enter.opacity_duration_ms,
      easing: Easing.bezier(curve[0], curve[1], curve[2], curve[3]),
    });
  };

  effect(() => {
    if (reduced() || plan.enter.transform_duration_ms === 0) {
      translateY.set(0);
      opacity.set(1);
      return;
    }
    const curve = parseCubicBezier(plan.enter.transform_easing);
    void translateY.timing(plan.enter.to_y_px, {
      duration: plan.enter.transform_duration_ms,
      easing: Easing.bezier(curve[0], curve[1], curve[2], curve[3]),
    });
    if (plan.enter.opacity_delay_ms > 0) {
      delayTimer = setTimeout(() => {
        delayTimer = null;
        startOpacity();
      }, plan.enter.opacity_delay_ms);
    } else {
      startOpacity();
    }
  });

  cleanup(() => {
    translateY.stop();
    opacity.stop();
    if (delayTimer !== null) {
      clearTimeout(delayTimer);
      delayTimer = null;
    }
  });

  return (
    <View
      style={[
        { flexGrow: 1, flexShrink: 1, minHeight: 0, transform: [{ translateY }], opacity },
        props.style,
      ]}
    >
      {props.children}
    </View>
  );
}

// 临界阻尼流式气泡容器（1:1 复刻自 AI-Bulter `features/chat/animated_bubble.tsx`）。
//
// - 流式生成时以临界阻尼弹簧（ω=19，零过冲、速度连续）驱动横向 `clipPath: inset(...)`；
// - 历史静止消息（`animate=false`）自动休眠，不挂载 rAF、不写内联裁切；
// - 严格尊重 `reduceMotion()`。

import { View, cleanup, effect, reduceMotion, signal } from "nsh";
import type { JSX, ViewProps, ViewStyle } from "nsh";
import {
  buildBubbleClipPath,
  stepCriticallyDamped,
  type BubbleSpringAxis,
} from "../../lib/animatedBubble.ts";

export interface AnimatedBubbleProps {
  /** 是否开启流式弹簧缩放；历史消息传 false 进入空闲休眠。 */
  readonly animate: boolean;
  readonly align: "left" | "right";
  readonly radiusCss?: string;
  readonly style?: ViewStyle;
  readonly children: JSX.Element;
}

export function AnimatedBubble(props: AnimatedBubbleProps): JSX.Element {
  const clipPath = signal<string | undefined>(undefined);
  let widthAxis: BubbleSpringAxis = { current: 0, velocity: 0, target: 0 };
  let initialized = false;
  let rafId: number | null = null;
  let lastFrameMs = 0;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const radius = () =>
    props.radiusCss ?? (props.align === "right" ? "22px 22px 8px 22px" : "20px");

  const stopRaf = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  };

  const startRaf = (): void => {
    if (rafId !== null || typeof requestAnimationFrame !== "function") return;
    lastFrameMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    const tick = (nowMs: number): void => {
      rafId = null;
      const dt = Math.max(0, Math.min(0.05, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      const res = stepCriticallyDamped(widthAxis, dt);
      widthAxis = res.axis;
      clipPath.set(
        res.settled
          ? undefined
          : buildBubbleClipPath(widthAxis.current, widthAxis.target, props.align, radius()),
      );
      if (!res.settled && props.animate) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  };

  effect(() => {
    if (!props.animate || reduced()) {
      stopRaf();
      clipPath.set(undefined);
    }
  });

  cleanup(stopRaf);

  const onLayout: NonNullable<ViewProps["onLayout"]> = (e) => {
    const measuredW = e.bounds.size.width;
    if (measuredW <= 0) return;
    if (!props.animate || reduced()) {
      widthAxis = { current: measuredW, velocity: 0, target: measuredW };
      initialized = true;
      clipPath.set(undefined);
      return;
    }
    if (!initialized) {
      initialized = true;
      widthAxis = { current: Math.max(24, measuredW * 0.72), velocity: 0, target: measuredW };
      clipPath.set(buildBubbleClipPath(widthAxis.current, widthAxis.target, props.align, radius()));
      startRaf();
      return;
    }
    if (Math.abs(measuredW - widthAxis.target) > 0.5) {
      widthAxis = { ...widthAxis, target: measuredW };
      startRaf();
    }
  };

  return (
    <View
      onLayout={onLayout}
      style={[
        props.style,
        clipPath() !== undefined ? { clipPath: clipPath() } : undefined,
      ]}
    >
      {props.children}
    </View>
  );
}

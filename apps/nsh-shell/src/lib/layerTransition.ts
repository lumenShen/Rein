// 上一层 / 下一层（主动服务 ↔ 全部历史）切层动画规划
// （1:1 复刻自 AI-Bulter `ui/motion/layer_transition.ts` 与 `curves.ts`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// 设计原则（同轴视差 + 错峰交叉淡化）：
// - 历史在上方、主动服务在下方，两层永远朝同一个垂直方向运动；
// - 退场层从当前位置继续同向多走一段并淡出；
// - 入场层从同方向很近的位置（64px）落位并淡入，不从 ±100% 整屏外飞入；
// - 入场透明度延迟起步，避免两页文字同位置重叠出双影；
// - 手势快甩时按松手速度换算起步斜率，第一帧速度接上手速。

import { clamp } from "../ui/format.ts";

export const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
export const EASE_IN = "cubic-bezier(0.7, 0, 0.84, 0)";
export const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";

export const DURATION_INSTANT = 120;
export const DURATION_QUICK = 180;
export const DURATION_SMOOTH = 280;

/** 按初速度匹配起步斜率的收尾缓动。 */
export function velocityMatchedEasing(slope: number): string {
  const x1 = 0.22;
  const y1 = Math.min(0.92, Math.max(0.12, slope * x1));
  return `cubic-bezier(${x1}, ${y1.toFixed(3)}, 0.32, 1)`;
}

/** 收尾时长：按「剩余距离 ÷ 当前速度」估算，再夹到 140–300ms。 */
export function settleDuration(distance: number, velocityPxPerMs: number): number {
  const speed = Math.max(Math.abs(velocityPxPerMs), 0.55);
  const raw = Math.abs(distance) / speed;
  return Math.min(300, Math.max(140, raw));
}

export type LayerTransitionDirection = "to_history" | "to_home";
export type LayerTransitionTrigger = "gesture" | "wheel" | "button";

export const LAYER_TRANSITION = {
  /** 入场层同向起步偏移（px）。 */
  enter_offset_px: 64,
  /** 退场层在现有位移之外额外同向漂移的距离（px）。 */
  exit_travel_px: 96,
  enter_opacity_delay_ms: 0,
  enter_opacity_ms: DURATION_QUICK,
  exit_opacity_ms: 200,
  flick_min_velocity_px_ms: 0.3,
  flick_min_ms: 200,
  flick_max_ms: 280,
  reduced_opacity_ms: DURATION_INSTANT,
  reduced_enter_delay_ms: 20,
} as const;

export interface LayerTransitionInput {
  readonly direction: LayerTransitionDirection;
  readonly trigger: LayerTransitionTrigger;
  /** 提交瞬间当前层已被拉出的位移大小（非负 px）。 */
  readonly offset_px: number;
  /** 朝切层运动方向的释放速度（非负 px/ms）。 */
  readonly velocity_px_ms: number;
  readonly reduced_motion: boolean;
}

export interface LayerMotionTrack {
  readonly from_y_px: number;
  readonly to_y_px: number;
  readonly from_opacity: number;
  readonly to_opacity: number;
  readonly transform_duration_ms: number;
  readonly transform_easing: string;
  readonly opacity_duration_ms: number;
  readonly opacity_delay_ms: number;
  readonly opacity_easing: string;
}

export interface LayerTransitionPlan {
  readonly direction: LayerTransitionDirection;
  /** 整体运动方向符号：进历史向下（+1），回首页向上（-1）。 */
  readonly sign: 1 | -1;
  readonly enter: LayerMotionTrack;
  readonly exit: LayerMotionTrack;
  readonly total_duration_ms: number;
}

function nonNegative(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function planLayerTransition(input: LayerTransitionInput): LayerTransitionPlan {
  const sign: 1 | -1 = input.direction === "to_history" ? 1 : -1;
  if (input.reduced_motion) {
    const total =
      LAYER_TRANSITION.reduced_enter_delay_ms + LAYER_TRANSITION.reduced_opacity_ms;
    return {
      direction: input.direction,
      sign,
      enter: {
        from_y_px: 0,
        to_y_px: 0,
        from_opacity: 0,
        to_opacity: 1,
        transform_duration_ms: 0,
        transform_easing: EASE_OUT,
        opacity_duration_ms: LAYER_TRANSITION.reduced_opacity_ms,
        opacity_delay_ms: LAYER_TRANSITION.reduced_enter_delay_ms,
        opacity_easing: EASE_OUT,
      },
      exit: {
        from_y_px: 0,
        to_y_px: 0,
        from_opacity: 1,
        to_opacity: 0,
        transform_duration_ms: 0,
        transform_easing: EASE_OUT,
        opacity_duration_ms: LAYER_TRANSITION.reduced_opacity_ms,
        opacity_delay_ms: 0,
        opacity_easing: EASE_OUT,
      },
      total_duration_ms: total,
    };
  }

  const offsetPx = nonNegative(input.offset_px);
  const velocityPxMs = nonNegative(input.velocity_px_ms);
  const isFlick =
    input.trigger === "gesture" &&
    velocityPxMs >= LAYER_TRANSITION.flick_min_velocity_px_ms;

  let transformDurationMs: number = DURATION_SMOOTH;
  let transformEasing: string = EASE_OUT;
  if (isFlick) {
    const duration = settleDuration(
      LAYER_TRANSITION.enter_offset_px + offsetPx * 0.5,
      velocityPxMs,
    );
    transformDurationMs = clamp(
      duration,
      LAYER_TRANSITION.flick_min_ms,
      LAYER_TRANSITION.flick_max_ms,
    );
    const slope =
      (velocityPxMs * transformDurationMs) / LAYER_TRANSITION.enter_offset_px;
    transformEasing = velocityMatchedEasing(slope);
  }

  const totalDurationMs = Math.max(
    transformDurationMs,
    LAYER_TRANSITION.enter_opacity_delay_ms + LAYER_TRANSITION.enter_opacity_ms,
    LAYER_TRANSITION.exit_opacity_ms,
  );

  return {
    direction: input.direction,
    sign,
    enter: {
      from_y_px: -sign * LAYER_TRANSITION.enter_offset_px,
      to_y_px: 0,
      from_opacity: 0,
      to_opacity: 1,
      transform_duration_ms: transformDurationMs,
      transform_easing: transformEasing,
      opacity_duration_ms: LAYER_TRANSITION.enter_opacity_ms,
      opacity_delay_ms: LAYER_TRANSITION.enter_opacity_delay_ms,
      opacity_easing: EASE_OUT,
    },
    exit: {
      from_y_px: 0,
      to_y_px: sign * LAYER_TRANSITION.exit_travel_px,
      from_opacity: 1,
      to_opacity: 0,
      transform_duration_ms: transformDurationMs,
      transform_easing: transformEasing,
      opacity_duration_ms: LAYER_TRANSITION.exit_opacity_ms,
      opacity_delay_ms: 0,
      opacity_easing: EASE_OUT,
    },
    total_duration_ms: totalDurationMs,
  };
}

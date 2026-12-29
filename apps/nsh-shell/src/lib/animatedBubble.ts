// 气泡流式缩放临界阻尼弹簧引擎（1:1 复刻自 AI-Bulter `features/chat/animated_bubble.tsx`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// - 解析临界阻尼弹簧 `ω = 19`（零过冲，~0.3s 达到 97.8%，流式频繁改目标时速度连续不卡顿）；
// - 横向用 `clip-path: inset(... round ...)` 避免每帧触发布局重排；
// - 停稳阈值 `SETTLE_POS_EPS_PX = 0.2`、`SETTLE_VEL_EPS_PX_S = 1`、`MAX_FRAME_DT_S = 0.05`。

export const BUBBLE_SPRING = {
  omega: 19,
  settlePosEpsPx: 0.2,
  settleVelEpsPxS: 1.0,
  maxFrameDtS: 0.05,
} as const;

export interface BubbleSpringAxis {
  readonly current: number;
  readonly velocity: number;
  readonly target: number;
}

/** 临界阻尼弹簧单步解析积分（速度连续，零过冲）。 */
export function stepCriticallyDamped(
  axis: BubbleSpringAxis,
  dtS: number,
  omega = BUBBLE_SPRING.omega,
): { readonly axis: BubbleSpringAxis; readonly settled: boolean } {
  const dt = Math.max(0, Math.min(BUBBLE_SPRING.maxFrameDtS, dtS));
  const x0 = axis.current - axis.target;
  const v0 = axis.velocity;

  if (
    Math.abs(x0) <= BUBBLE_SPRING.settlePosEpsPx &&
    Math.abs(v0) <= BUBBLE_SPRING.settleVelEpsPxS
  ) {
    return {
      axis: { current: axis.target, velocity: 0, target: axis.target },
      settled: true,
    };
  }

  if (dt <= 0) {
    return { axis, settled: false };
  }

  const exp = Math.exp(-omega * dt);
  const a = x0;
  const b = v0 + omega * x0;
  const x = axis.target + exp * (a + b * dt);
  const v = exp * (b - omega * (a + b * dt));

  const settled =
    Math.abs(x - axis.target) <= BUBBLE_SPRING.settlePosEpsPx &&
    Math.abs(v) <= BUBBLE_SPRING.settleVelEpsPxS;

  if (settled) {
    return {
      axis: { current: axis.target, velocity: 0, target: axis.target },
      settled: true,
    };
  }

  return {
    axis: { current: x, velocity: v, target: axis.target },
    settled: false,
  };
}

/**
 * 计算横向 `clip-path: inset(...)` 串：
 * - 助手气泡（左对齐）：裁右侧 `max(0, targetW - currentW)`；
 * - 用户气泡（右对齐）：裁左侧 `max(0, targetW - currentW)`。
 */
export function buildBubbleClipPath(
  currentW: number,
  targetW: number,
  align: "left" | "right",
  radiusCss: string,
): string | undefined {
  const diff = Math.max(0, targetW - currentW);
  if (diff <= 0.25) return undefined;
  const d = diff.toFixed(2);
  if (align === "right") {
    return `inset(0px 0px 0px ${d}px round ${radiusCss})`;
  }
  return `inset(0px ${d}px 0px 0px round ${radiusCss})`;
}

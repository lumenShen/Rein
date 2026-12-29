// 消息飞行过渡轨迹数学（1:1 复刻自 AI-Bulter `features/chat/message_flight_math.ts`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// - 双轴独立缓动构成自然弧线（700ms）：
//   X 轴 `cubic-bezier(0.33, 1, 0.68, 1)`（ease-out，先向右领跑）
//   Y 轴 `cubic-bezier(0.65, 0, 0.35, 1)`（ease-in-out，柔和上浮）
// - 中段微抬缩放 `scale = 1 + 0.02 * sin(π * progress)`；
// - 胶囊圆角与几何尺寸随进度插值，支持逐帧重测目标矩形（跟踪滚动/切层位移）。

export const FLIGHT_DURATION_MS = 700;
export const FLIGHT_X_EASE = [0.33, 1, 0.68, 1] as const;
export const FLIGHT_Y_EASE = [0.65, 0, 0.35, 1] as const;
export const FLIGHT_LIFT_AMPLITUDE = 0.02;
export const TARGET_STABLE_FRAMES = 2;
export const FLIGHT_WAIT_TIMEOUT_MS = 2600;

export interface FlightRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface FlightFrame {
  readonly progress: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly borderRadius: number;
  readonly bottomRightRadius: number;
  readonly bgMix: number;
}

/** 精确求值 1D 三次贝塞尔曲线 `B(t)`（Newton-Raphson + 二分兜底）。 */
export function evalCubicBezier(
  tInput: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const x = Math.max(0, Math.min(1, tInput));
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const sampleX = (u: number): number => {
    const inv = 1 - u;
    return 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u;
  };
  const sampleDX = (u: number): number => {
    const inv = 1 - u;
    return 3 * inv * inv * x1 + 6 * inv * u * (x2 - x1) + 3 * u * u * (1 - x2);
  };
  const sampleY = (u: number): number => {
    const inv = 1 - u;
    return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u;
  };

  let u = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - x;
    if (Math.abs(err) < 1e-6) return sampleY(u);
    const d = sampleDX(u);
    if (Math.abs(d) < 1e-6) break;
    u = Math.max(0, Math.min(1, u - err / d));
  }

  let lo = 0;
  let hi = 1;
  u = x;
  for (let i = 0; i < 12; i++) {
    const cur = sampleX(u);
    if (Math.abs(cur - x) < 1e-6) break;
    if (cur < x) lo = u;
    else hi = u;
    u = (lo + hi) * 0.5;
  }
  return sampleY(u);
}

/** 计算飞行进度 `p ∈ [0, 1]` 下幽灵气泡的实时几何与变形参数。 */
export function computeFlightFrame(
  origin: FlightRect,
  target: FlightRect,
  rawProgress: number,
): FlightFrame {
  const p = Math.max(0, Math.min(1, rawProgress));
  const ex = evalCubicBezier(p, ...FLIGHT_X_EASE);
  const ey = evalCubicBezier(p, ...FLIGHT_Y_EASE);
  const em = ey; // 形态过渡跟随 ease-in-out

  const x = origin.left + (target.left - origin.left) * ex;
  const y = origin.top + (target.top - origin.top) * ey;
  const width = origin.width + (target.width - origin.width) * em;
  const height = origin.height + (target.height - origin.height) * em;
  const scale = 1 + FLIGHT_LIFT_AMPLITUDE * Math.sin(Math.PI * p);

  // 圆角从输入胶囊 28px 变形为用户气泡 22px（右下角 8px）
  const borderRadius = 28 + (22 - 28) * em;
  const bottomRightRadius = 28 + (8 - 28) * em;

  return {
    progress: p,
    x,
    y,
    width,
    height,
    scale,
    borderRadius,
    bottomRightRadius,
    bgMix: em,
  };
}

export interface FlightAttachment {
  readonly name: string;
  readonly kind: "image" | "file";
  readonly image_count?: number;
  readonly preview_url?: string | null;
}

export interface FlightPoint {
  readonly x: number;
  readonly y: number;
}

export function flight_attachment_kind(attachment: {
  readonly kind?: string | null;
}): "image" | "file" {
  return attachment.kind === "image" ? "image" : "file";
}

export function attachmentsMatch(
  a: readonly FlightAttachment[],
  b: readonly FlightAttachment[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (item, index) =>
      item.name === b[index].name &&
      item.kind === b[index].kind &&
      (item.image_count ?? 0) === (b[index].image_count ?? 0),
  );
}

export function rectsClose(
  a: FlightRect | null,
  b: FlightRect | null,
  tolerancePx = 0.5,
): boolean {
  if (a === null || b === null) return a === b;
  return (
    Math.abs(a.left - b.left) <= tolerancePx &&
    Math.abs(a.top - b.top) <= tolerancePx &&
    Math.abs(a.width - b.width) <= tolerancePx &&
    Math.abs(a.height - b.height) <= tolerancePx
  );
}

export function isRectInViewport(
  rect: FlightRect,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.left + rect.width > 0 &&
    rect.top + rect.height > 0 &&
    rect.left < viewportWidth &&
    rect.top < viewportHeight
  );
}

/** 点沿 X/Y 独立贝塞尔缓动插值（与原版 `flight_position` 一致）。 */
export function flightPosition(
  from: FlightPoint,
  to: FlightPoint,
  rawProgress: number,
): FlightPoint {
  const p = Math.max(0, Math.min(1, rawProgress));
  const ex = evalCubicBezier(p, ...FLIGHT_X_EASE);
  const ey = evalCubicBezier(p, ...FLIGHT_Y_EASE);
  return {
    x: from.x + (to.x - from.x) * ex,
    y: from.y + (to.y - from.y) * ey,
  };
}

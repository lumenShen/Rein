// 选中胶囊物理引擎（1:1 复刻自 AI-Bulter `ui/motion/pill_physics.ts`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// 核心效果：
// - 按压时副轴微膨胀（+2.5px）；
// - 拖拽超过 8px 进入 1:1 擦洗：前缘紧跟手指，后缘经 0.1s 线性斜坡追赶，超伸走橡皮筋；
// - 副轴厚度随指速动态变化：<= 20px/s 饱满（+2.5px），>= 120px/s 纤细拉长（-2.5px）；
// - 松手按 Apple 动量（deceleration = 0.992）投影落位项，再把速度交接给非对称欠阻尼边弹簧
//   （前缘 ω=24 ζ=0.64 更快，后缘 ω=18 ζ=0.62 稍松 → 标志性 Q 弹拉伸回弹）。

export type PillPhase = "idle" | "pressed" | "dragging" | "snapping";

export const PILL_CONSTANTS = {
  scrubThresholdPx: 8,
  followDurationS: 0.1,
  heightExpandPx: 2.5,
  heightSlimPx: 2.5,
  speedSlowPxS: 20,
  speedFastPxS: 120,
  maxHandoffVelocity: 1800,
  rubberbandMaxRatio: 0.4,
  rubberbandConstant: 0.55,
  momentumDeceleration: 0.992,
  velocityGraceS: 0.025,
  velocityTauS: 0.045,
  leadingOmega: 24,
  leadingZeta: 0.64,
  trailingOmega: 18,
  trailingZeta: 0.62,
  centerOmega: 20,
  centerZeta: 0.64,
  heightActiveOmega: 22,
  heightActiveZeta: 1.0,
  heightReleaseOmega: 20,
  heightReleaseZeta: 0.72,
  settlePosEps: 0.25,
  settleVelEps: 1.5,
} as const;

export interface PillSlot {
  readonly start: number;
  readonly size: number;
}

export interface Spring1D {
  x: number;
  v: number;
}

export interface PillState {
  phase: PillPhase;
  activeIndex: number;
  startEdge: Spring1D;
  endEdge: Spring1D;
  heightOffset: Spring1D;
  targetStart: number;
  targetEnd: number;
  targetHeightOffset: number;
  leadingSide: "start" | "end" | "center";
  dragOriginAxis: number;
  dragLastAxis: number;
  dragVelocity: number;
  dragIdleS: number;
}

/** 单步解析欠阻尼/临界阻尼二阶弹簧积分（速度连续，任意时刻可打断）。 */
export function stepSpring1D(
  s: Spring1D,
  target: number,
  omega: number,
  zeta: number,
  dt: number,
): Spring1D {
  const clampedDt = Math.max(0, Math.min(0.05, dt));
  if (clampedDt <= 0) return { ...s };
  const x0 = s.x - target;
  const v0 = s.v;

  if (Math.abs(zeta - 1) < 1e-4) {
    // 临界阻尼：e^(-ωt) * (x0 + (v0 + ω*x0)*t)
    const exp = Math.exp(-omega * clampedDt);
    const a = x0;
    const b = v0 + omega * x0;
    const x = target + exp * (a + b * clampedDt);
    const v = exp * (b - omega * (a + b * clampedDt));
    return { x, v };
  }

  if (zeta < 1) {
    // 欠阻尼（Q 弹回弹）
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const exp = Math.exp(-zeta * omega * clampedDt);
    const cos = Math.cos(wd * clampedDt);
    const sin = Math.sin(wd * clampedDt);
    const c1 = x0;
    const c2 = (v0 + zeta * omega * x0) / wd;
    const x = target + exp * (c1 * cos + c2 * sin);
    const v =
      exp *
      ((-zeta * omega * c1 + wd * c2) * cos + (-zeta * omega * c2 - wd * c1) * sin);
    return { x, v };
  }

  // 过阻尼
  const r = omega * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * omega + r;
  const r2 = -zeta * omega - r;
  const c1 = (v0 - r2 * x0) / (r1 - r2);
  const c2 = x0 - c1;
  const e1 = Math.exp(r1 * clampedDt);
  const e2 = Math.exp(r2 * clampedDt);
  return {
    x: target + c1 * e1 + c2 * e2,
    v: c1 * r1 * e1 + c2 * r2 * e2,
  };
}

/** 橡皮筋拉伸阻尼，超出 `maxStretch` 渐近收敛。 */
export function pillRubberband(distance: number, maxStretch: number): number {
  if (maxStretch <= 0 || distance === 0) return 0;
  const sign = distance < 0 ? -1 : 1;
  const d = Math.abs(distance);
  const c = PILL_CONSTANTS.rubberbandConstant;
  return sign * ((d * maxStretch * c) / (maxStretch + d * c));
}

/** 根据拖拽速度（px/s）计算副轴厚度偏移（慢速饱满 +2.5px → 高速纤细 -2.5px）。 */
export function targetHeightOffsetForSpeed(absVelocityPxS: number): number {
  const { speedSlowPxS, speedFastPxS, heightExpandPx, heightSlimPx } = PILL_CONSTANTS;
  if (absVelocityPxS <= speedSlowPxS) return heightExpandPx;
  if (absVelocityPxS >= speedFastPxS) return -heightSlimPx;
  const t = (absVelocityPxS - speedSlowPxS) / (speedFastPxS - speedSlowPxS);
  return heightExpandPx + t * (-heightSlimPx - heightExpandPx);
}

/** Apple UIScrollView 动量投影：返回停稳位置。 */
export function projectMomentum(position: number, velocityPxS: number): number {
  const d = PILL_CONSTANTS.momentumDeceleration;
  return position + (velocityPxS / 1000) * (d / (1 - d));
}

/** 在槽位列表中找中心最接近 `axisPos` 的索引。 */
export function nearestSlotIndex(slots: readonly PillSlot[], axisPos: number): number {
  if (slots.length === 0) return 0;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < slots.length; i++) {
    const center = slots[i].start + slots[i].size * 0.5;
    const dist = Math.abs(axisPos - center);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function createPillState(slots: readonly PillSlot[], activeIndex: number): PillState {
  const idx = Math.max(0, Math.min(slots.length - 1, activeIndex));
  const slot = slots[idx] ?? { start: 0, size: 0 };
  return {
    phase: "idle",
    activeIndex: idx,
    startEdge: { x: slot.start, v: 0 },
    endEdge: { x: slot.start + slot.size, v: 0 },
    heightOffset: { x: 0, v: 0 },
    targetStart: slot.start,
    targetEnd: slot.start + slot.size,
    targetHeightOffset: 0,
    leadingSide: "center",
    dragOriginAxis: slot.start + slot.size * 0.5,
    dragLastAxis: slot.start + slot.size * 0.5,
    dragVelocity: 0,
    dragIdleS: 0,
  };
}

/** 外部 activeIndex 切换（点击或路由变化）：以非对称弹簧飞向新槽位。 */
export function snapPillToIndex(
  state: PillState,
  slots: readonly PillSlot[],
  nextIndex: number,
  handoffVelocity = 0,
): PillState {
  const idx = Math.max(0, Math.min(slots.length - 1, nextIndex));
  const slot = slots[idx];
  if (slot === undefined) return state;
  const clampedVel = Math.max(
    -PILL_CONSTANTS.maxHandoffVelocity,
    Math.min(PILL_CONSTANTS.maxHandoffVelocity, handoffVelocity),
  );
  const currentCenter = (state.startEdge.x + state.endEdge.x) * 0.5;
  const targetCenter = slot.start + slot.size * 0.5;
  const dir = targetCenter - currentCenter;
  const leadingSide: PillState["leadingSide"] =
    Math.abs(dir) < 1 ? "center" : dir > 0 ? "end" : "start";

  return {
    ...state,
    phase: "snapping",
    activeIndex: idx,
    startEdge: { x: state.startEdge.x, v: state.startEdge.v + clampedVel * 0.35 },
    endEdge: { x: state.endEdge.x, v: state.endEdge.v + clampedVel * 0.35 },
    targetStart: slot.start,
    targetEnd: slot.start + slot.size,
    targetHeightOffset: 0,
    leadingSide,
  };
}

/** 按下开始：进入 pressed 态，副轴膨胀 +2.5px。 */
export function pressPill(state: PillState, axisPos: number): PillState {
  return {
    ...state,
    phase: "pressed",
    targetHeightOffset: PILL_CONSTANTS.heightExpandPx,
    dragOriginAxis: axisPos,
    dragLastAxis: axisPos,
    dragVelocity: 0,
    dragIdleS: 0,
  };
}

/** 指针移动：超过 8px 进入 1:1 擦洗，应用橡皮筋超伸与速度联动厚度。 */
export function movePill(
  state: PillState,
  slots: readonly PillSlot[],
  axisPos: number,
  dt: number,
): PillState {
  if (slots.length === 0) return state;
  const clampedDt = Math.max(1 / 240, Math.min(0.05, dt));
  const deltaFromOrigin = axisPos - state.dragOriginAxis;
  const isDragging =
    state.phase === "dragging" || Math.abs(deltaFromOrigin) >= PILL_CONSTANTS.scrubThresholdPx;

  if (!isDragging) return state;

  const instVel = (axisPos - state.dragLastAxis) / clampedDt;
  const blendedVel = state.dragVelocity * 0.45 + instVel * 0.55;
  const currentSlot = slots[state.activeIndex] ?? slots[0];
  const pillW = currentSlot.size;
  const minBound = slots[0].start;
  const lastSlot = slots[slots.length - 1];
  const maxBound = lastSlot.start + lastSlot.size;

  const desiredCenter = axisPos;
  let desiredStart = desiredCenter - pillW * 0.5;
  let desiredEnd = desiredCenter + pillW * 0.5;

  // 边界橡皮筋超伸（最大 0.40 * itemWidth）
  const maxStretch = pillW * PILL_CONSTANTS.rubberbandMaxRatio;
  if (desiredStart < minBound) {
    const over = minBound - desiredStart;
    const damped = pillRubberband(over, maxStretch);
    desiredStart = minBound - damped;
    desiredEnd = minBound + pillW - damped * 0.35;
  } else if (desiredEnd > maxBound) {
    const over = desiredEnd - maxBound;
    const damped = pillRubberband(over, maxStretch);
    desiredEnd = maxBound + damped;
    desiredStart = maxBound - pillW + damped * 0.35;
  }

  // 前缘紧跟，后缘按 0.1s 斜坡追赶
  const alpha = Math.min(1, clampedDt / PILL_CONSTANTS.followDurationS);
  const movingForward = blendedVel >= 0;
  const nextStart = movingForward
    ? state.startEdge.x + (desiredStart - state.startEdge.x) * alpha
    : desiredStart;
  const nextEnd = movingForward
    ? desiredEnd
    : state.endEdge.x + (desiredEnd - state.endEdge.x) * alpha;

  return {
    ...state,
    phase: "dragging",
    startEdge: { x: nextStart, v: (nextStart - state.startEdge.x) / clampedDt },
    endEdge: { x: nextEnd, v: (nextEnd - state.endEdge.x) / clampedDt },
    targetStart: desiredStart,
    targetEnd: desiredEnd,
    targetHeightOffset: targetHeightOffsetForSpeed(Math.abs(blendedVel)),
    leadingSide: movingForward ? "end" : "start",
    dragLastAxis: axisPos,
    dragVelocity: blendedVel,
    dragIdleS: 0,
  };
}

/** 松手：按动量投影目标槽位，并交接速度给非对称弹簧。返回新状态与落位索引。 */
export function releasePill(
  state: PillState,
  slots: readonly PillSlot[],
): { readonly state: PillState; readonly targetIndex: number } {
  if (slots.length === 0) return { state: { ...state, phase: "idle" }, targetIndex: 0 };
  if (state.phase !== "dragging") {
    const snapped = snapPillToIndex(state, slots, state.activeIndex, 0);
    return { state: snapped, targetIndex: state.activeIndex };
  }
  const currentCenter = (state.startEdge.x + state.endEdge.x) * 0.5;
  const projected = projectMomentum(currentCenter, state.dragVelocity);
  const targetIndex = nearestSlotIndex(slots, projected);
  const next = snapPillToIndex(state, slots, targetIndex, state.dragVelocity);
  return { state: next, targetIndex };
}

/** 推进一帧动画；返回 `{ state, settled }`。 */
export function stepPillFrame(
  state: PillState,
  dt: number,
): { readonly state: PillState; readonly settled: boolean } {
  if (state.phase === "idle") return { state, settled: true };

  const clampedDt = Math.max(0, Math.min(0.05, dt));
  const hOmega =
    state.phase === "snapping"
      ? PILL_CONSTANTS.heightReleaseOmega
      : PILL_CONSTANTS.heightActiveOmega;
  const hZeta =
    state.phase === "snapping"
      ? PILL_CONSTANTS.heightReleaseZeta
      : PILL_CONSTANTS.heightActiveZeta;

  if (state.phase === "pressed") {
    const heightOffset = stepSpring1D(
      state.heightOffset,
      state.targetHeightOffset,
      hOmega,
      hZeta,
      clampedDt,
    );
    return { state: { ...state, heightOffset }, settled: false };
  }

  if (state.phase === "dragging") {
    const idleS = state.dragIdleS + clampedDt;
    const decayedVel =
      idleS > PILL_CONSTANTS.velocityGraceS
        ? state.dragVelocity * Math.exp(-clampedDt / PILL_CONSTANTS.velocityTauS)
        : state.dragVelocity;
    const heightOffset = stepSpring1D(
      state.heightOffset,
      targetHeightOffsetForSpeed(Math.abs(decayedVel)),
      hOmega,
      hZeta,
      clampedDt,
    );
    return {
      state: { ...state, dragIdleS: idleS, dragVelocity: decayedVel, heightOffset },
      settled: false,
    };
  }

  // snapping: 非对称边弹簧
  const startIsLead = state.leadingSide === "start";
  const endIsLead = state.leadingSide === "end";
  const sOmega = startIsLead
    ? PILL_CONSTANTS.leadingOmega
    : endIsLead
      ? PILL_CONSTANTS.trailingOmega
      : PILL_CONSTANTS.centerOmega;
  const sZeta = startIsLead
    ? PILL_CONSTANTS.leadingZeta
    : endIsLead
      ? PILL_CONSTANTS.trailingZeta
      : PILL_CONSTANTS.centerZeta;
  const eOmega = endIsLead
    ? PILL_CONSTANTS.leadingOmega
    : startIsLead
      ? PILL_CONSTANTS.trailingOmega
      : PILL_CONSTANTS.centerOmega;
  const eZeta = endIsLead
    ? PILL_CONSTANTS.leadingZeta
    : startIsLead
      ? PILL_CONSTANTS.trailingZeta
      : PILL_CONSTANTS.centerZeta;

  const startEdge = stepSpring1D(state.startEdge, state.targetStart, sOmega, sZeta, clampedDt);
  const endEdge = stepSpring1D(state.endEdge, state.targetEnd, eOmega, eZeta, clampedDt);
  const heightOffset = stepSpring1D(state.heightOffset, 0, hOmega, hZeta, clampedDt);

  const settled =
    Math.abs(startEdge.x - state.targetStart) < PILL_CONSTANTS.settlePosEps &&
    Math.abs(startEdge.v) < PILL_CONSTANTS.settleVelEps &&
    Math.abs(endEdge.x - state.targetEnd) < PILL_CONSTANTS.settlePosEps &&
    Math.abs(endEdge.v) < PILL_CONSTANTS.settleVelEps &&
    Math.abs(heightOffset.x) < 0.1 &&
    Math.abs(heightOffset.v) < 0.5;

  if (settled) {
    return {
      state: {
        ...state,
        phase: "idle",
        startEdge: { x: state.targetStart, v: 0 },
        endEdge: { x: state.targetEnd, v: 0 },
        heightOffset: { x: 0, v: 0 },
      },
      settled: true,
    };
  }

  return {
    state: { ...state, startEdge, endEdge, heightOffset },
    settled: false,
  };
}

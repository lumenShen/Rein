// 2.5D 点光源场的 NSH 运行时桥接。
//
// 驱动 `LightFieldEngine` 的 rAF 循环（所有光衰减到 0 后自动休眠），
// 并把每个注册受光面的 2-slot + emit 结果推送到各自独立的 `signal<ReceiverLightState>`，
// 避免触发整棵 UI 树重绘。减弱动态效果开启时自动静默。

import { reduceMotion, signal } from "nsh";
import {
  EMPTY_RECEIVER_LIGHT,
  LightFieldEngine,
  type EmitLightOptions,
  type LightGroup,
  type LightRect,
  type ReceiverLightState,
} from "./lightField.ts";

const engine = new LightFieldEngine();
const receiverSignals = new Map<string, ReturnType<typeof signal<ReceiverLightState>>>();
let rafHandle: number | null = null;
let receiverCounter = 1;

function isMotionReduced(): boolean {
  try {
    return reduceMotion() === true;
  } catch {
    return false;
  }
}

function now(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function tick(): void {
  rafHandle = null;
  const snapshot = engine.step(now());
  for (const [id, state] of snapshot) {
    const sig = receiverSignals.get(id);
    if (sig === undefined) continue;
    const prev = sig();
    if (prev !== undefined && !prev.active && !state.active) continue;
    sig.set(state);
  }
  if (engine.hasActiveLights()) {
    rafHandle = requestAnimationFrame(tick);
  }
}

function ensureRunning(): void {
  if (rafHandle !== null) return;
  if (typeof requestAnimationFrame !== "function") return;
  rafHandle = requestAnimationFrame(tick);
}

export interface LightReceiverHandle {
  readonly id: string;
  readonly state: () => ReceiverLightState;
  readonly updateRect: (rect: LightRect, group?: LightGroup) => void;
  readonly dispose: () => void;
}

/** 为一块液态玻璃注册受光面句柄。 */
export function createLightReceiver(
  explicitId?: string,
  group: LightGroup = "global",
): LightReceiverHandle {
  const id = explicitId ?? `lf-recv-${receiverCounter++}`;
  const stateSig = signal<ReceiverLightState>(EMPTY_RECEIVER_LIGHT);
  receiverSignals.set(id, stateSig);
  engine.registerReceiver(id, { left: 0, top: 0, width: 0, height: 0 }, group);

  return {
    id,
    state: () => stateSig(),
    updateRect: (rect, nextGroup) => {
      engine.updateReceiver(id, rect, nextGroup);
    },
    dispose: () => {
      engine.unregisterReceiver(id);
      receiverSignals.delete(id);
    },
  };
}

/** 开始一个连续跟踪点光源（例如按钮/胶囊按住拖动）。 */
export function startPointerLight(options: EmitLightOptions): number | null {
  if (isMotionReduced()) return null;
  const id = engine.startContinuous(options, now());
  ensureRunning();
  return id;
}

/** 移动连续点光源位置。 */
export function movePointerLight(lightId: number | null, x: number, y: number): void {
  if (lightId === null) return;
  engine.moveContinuous(lightId, x, y);
  ensureRunning();
}

/** 结束连续点光源并进入 220ms 二次衰减。 */
export function releasePointerLight(lightId: number | null): void {
  if (lightId === null) return;
  engine.releaseContinuous(lightId, now());
  ensureRunning();
}

/** 在指定屏幕位置发射一次 200ms 起势 + 380ms 衰减的脉冲光。 */
export function emitLightPulse(options: EmitLightOptions): void {
  if (isMotionReduced()) return;
  engine.emitPulse(options, now());
  ensureRunning();
}

/** 把 `ReceiverLightState` 转成 WGSL 着色器的 4 组 `vec4f` uniform。 */
export function lightStateToUniforms(
  state: ReceiverLightState,
  dark: boolean,
): {
  readonly light0: readonly [number, number, number, number];
  readonly light1: readonly [number, number, number, number];
  readonly lightBleed: readonly [number, number, number, number];
  readonly emitLight: readonly [number, number, number, number];
} {
  return {
    light0: [state.slot0.localX, state.slot0.localY, state.slot0.intensity, state.slot0.rimRadius],
    light1: [state.slot1.localX, state.slot1.localY, state.slot1.intensity, state.slot1.rimRadius],
    lightBleed: [
      state.slot0.bleedRadius,
      state.slot1.bleedRadius,
      dark ? 0.9 : 0.78,
      dark ? 0.2 : 0.1,
    ],
    emitLight: [
      state.emit.localX,
      state.emit.localY,
      state.emit.intensity,
      dark ? 0.95 : 0.7,
    ],
  };
}

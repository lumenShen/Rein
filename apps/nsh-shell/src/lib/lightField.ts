// 全局 2.5D 点光源联动引擎（1:1 复刻自 AI-Bulter `ui/motion/light_field.ts`）。
//
// 纯数学模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// ## 模型
// - 每个液态玻璃面（receiver）注册自己的屏幕矩形与 `lightGroup`（`"global"` 或 `"modal"`）；
// - 交互控件（emitter）在按下/拖拽时发射连续点光源，抬手或键盘触发时发射脉冲光；
// - 引擎按时间推进包络（attack 200ms smoothstep、decay 380ms pow 2.2、continuous release 220ms 二次衰减）；
// - 为每个 receiver 筛选至多 2 个最强邻近光源（`maxSlots = 2`），同源发射路由到 `emit` 自发光层，
//   不向自身边框过曝；所有光衰减到 `intensityEpsilon` 以下自动休眠。

export type LightGroup = "global" | "modal";

export interface LightRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface LightFieldConfig {
  readonly maxSlots: number;
  readonly pulseAttackMs: number;
  readonly pulseDecayMs: number;
  readonly pulseDecayPower: number;
  readonly continuousReleaseMs: number;
  readonly defaultRimRadiusPx: number;
  readonly defaultBleedRadiusPx: number;
  readonly cullPaddingPx: number;
  readonly intensityEpsilon: number;
}

export const DEFAULT_LIGHT_FIELD_CONFIG: LightFieldConfig = {
  maxSlots: 2,
  pulseAttackMs: 200,
  pulseDecayMs: 380,
  pulseDecayPower: 2.2,
  continuousReleaseMs: 220,
  defaultRimRadiusPx: 220,
  defaultBleedRadiusPx: 260,
  cullPaddingPx: 24,
  intensityEpsilon: 0.005,
};

export interface LightSlotOutput {
  readonly localX: number;
  readonly localY: number;
  readonly intensity: number;
  readonly rimRadius: number;
  readonly bleedRadius: number;
}

export interface ReceiverLightState {
  readonly slot0: LightSlotOutput;
  readonly slot1: LightSlotOutput;
  readonly emit: {
    readonly localX: number;
    readonly localY: number;
    readonly intensity: number;
  };
  readonly active: boolean;
}

export const EMPTY_LIGHT_SLOT: LightSlotOutput = {
  localX: 0,
  localY: 0,
  intensity: 0,
  rimRadius: DEFAULT_LIGHT_FIELD_CONFIG.defaultRimRadiusPx,
  bleedRadius: DEFAULT_LIGHT_FIELD_CONFIG.defaultBleedRadiusPx,
};

export const EMPTY_RECEIVER_LIGHT: ReceiverLightState = {
  slot0: EMPTY_LIGHT_SLOT,
  slot1: EMPTY_LIGHT_SLOT,
  emit: { localX: 0, localY: 0, intensity: 0 },
  active: false,
};

export interface EmitLightOptions {
  readonly x: number;
  readonly y: number;
  readonly intensity?: number;
  readonly rimRadius?: number;
  readonly bleedRadius?: number;
  readonly group?: LightGroup;
  readonly sourceId?: string | null;
}

interface ActiveLight {
  readonly id: number;
  readonly kind: "continuous" | "pulse";
  x: number;
  y: number;
  readonly baseIntensity: number;
  readonly rimRadius: number;
  readonly bleedRadius: number;
  readonly group: LightGroup;
  readonly sourceId: string | null;
  readonly createdAt: number;
  releasedAt: number | null;
  releaseIntensity: number;
}

interface RegisteredReceiver {
  readonly id: string;
  group: LightGroup;
  rect: LightRect;
}

/** Smoothstep `t²(3 - 2t)`，输入自动夹紧到 `[0, 1]`。 */
export function smoothstep01(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

/** 逆 Hermite smoothstep 距离衰减：`(1 - t)²(1 + 2t)`，0 处为 1，>= radius 处为 0。 */
export function inverseHermiteAttenuation(distance: number, radius: number): number {
  if (radius <= 0) return 0;
  const t = Math.max(0, Math.min(1, distance / radius));
  const inv = 1 - t;
  return inv * inv * (1 + 2 * t);
}

/** 点到矩形的最短欧氏距离（点在矩形内返回 0）。 */
export function pointToRectDistance(px: number, py: number, rect: LightRect): number {
  const dx = Math.max(rect.left - px, 0, px - (rect.left + rect.width));
  const dy = Math.max(rect.top - py, 0, py - (rect.top + rect.height));
  return Math.hypot(dx, dy);
}

/** 计算单个光源在 `nowMs` 时刻的瞬时强度（0..baseIntensity）。 */
export function evaluateLightEnvelope(
  light: {
    readonly kind: "continuous" | "pulse";
    readonly baseIntensity: number;
    readonly createdAt: number;
    readonly releasedAt: number | null;
    readonly releaseIntensity: number;
  },
  nowMs: number,
  config: LightFieldConfig = DEFAULT_LIGHT_FIELD_CONFIG,
): number {
  const elapsed = Math.max(0, nowMs - light.createdAt);
  if (light.kind === "pulse") {
    if (elapsed <= config.pulseAttackMs) {
      return light.baseIntensity * smoothstep01(elapsed / Math.max(1, config.pulseAttackMs));
    }
    const decayElapsed = elapsed - config.pulseAttackMs;
    if (decayElapsed >= config.pulseDecayMs) return 0;
    const progress = decayElapsed / Math.max(1, config.pulseDecayMs);
    return light.baseIntensity * Math.pow(1 - progress, config.pulseDecayPower);
  }

  // continuous: 快速起势（与 pulse attack 共用平滑），释放后 220ms 二次衰减 `(1 - t)²`
  const attackGain =
    elapsed < config.pulseAttackMs
      ? smoothstep01(elapsed / Math.max(1, config.pulseAttackMs))
      : 1;
  if (light.releasedAt === null) {
    return light.baseIntensity * attackGain;
  }
  const relElapsed = Math.max(0, nowMs - light.releasedAt);
  if (relElapsed >= config.continuousReleaseMs) return 0;
  const rem = 1 - relElapsed / Math.max(1, config.continuousReleaseMs);
  return light.releaseIntensity * rem * rem;
}

export class LightFieldEngine {
  private readonly config: LightFieldConfig;
  private readonly receivers = new Map<string, RegisteredReceiver>();
  private readonly lights = new Map<number, ActiveLight>();
  private nextLightId = 1;

  constructor(config: Partial<LightFieldConfig> = {}) {
    this.config = { ...DEFAULT_LIGHT_FIELD_CONFIG, ...config };
  }

  registerReceiver(id: string, rect: LightRect, group: LightGroup = "global"): void {
    this.receivers.set(id, { id, group, rect });
  }

  updateReceiver(id: string, rect: LightRect, group?: LightGroup): void {
    const existing = this.receivers.get(id);
    if (existing === undefined) {
      this.receivers.set(id, { id, group: group ?? "global", rect });
      return;
    }
    existing.rect = rect;
    if (group !== undefined) existing.group = group;
  }

  unregisterReceiver(id: string): void {
    this.receivers.delete(id);
  }

  /** 开始一个连续跟踪光源（例如 pointerdown / touchstart）。返回 lightId。 */
  startContinuous(options: EmitLightOptions, nowMs: number): number {
    const id = this.nextLightId++;
    this.lights.set(id, {
      id,
      kind: "continuous",
      x: options.x,
      y: options.y,
      baseIntensity: Math.max(0, Math.min(1.5, options.intensity ?? 0.9)),
      rimRadius: options.rimRadius ?? this.config.defaultRimRadiusPx,
      bleedRadius: options.bleedRadius ?? this.config.defaultBleedRadiusPx,
      group: options.group ?? "global",
      sourceId: options.sourceId ?? null,
      createdAt: nowMs,
      releasedAt: null,
      releaseIntensity: options.intensity ?? 0.9,
    });
    return id;
  }

  /** 更新连续光源的屏幕坐标。 */
  moveContinuous(lightId: number, x: number, y: number): void {
    const light = this.lights.get(lightId);
    if (light === undefined || light.releasedAt !== null) return;
    light.x = x;
    light.y = y;
  }

  /** 释放连续光源，进入 220ms 二次衰减。 */
  releaseContinuous(lightId: number, nowMs: number): void {
    const light = this.lights.get(lightId);
    if (light === undefined || light.releasedAt !== null) return;
    light.releaseIntensity = evaluateLightEnvelope(light, nowMs, this.config);
    light.releasedAt = nowMs;
  }

  /** 发射一次性脉冲光（点击抬手 / 键盘激活）。 */
  emitPulse(options: EmitLightOptions, nowMs: number): number {
    const id = this.nextLightId++;
    this.lights.set(id, {
      id,
      kind: "pulse",
      x: options.x,
      y: options.y,
      baseIntensity: Math.max(0, Math.min(1.5, options.intensity ?? 0.85)),
      rimRadius: options.rimRadius ?? this.config.defaultRimRadiusPx,
      bleedRadius: options.bleedRadius ?? this.config.defaultBleedRadiusPx,
      group: options.group ?? "global",
      sourceId: options.sourceId ?? null,
      createdAt: nowMs,
      releasedAt: null,
      releaseIntensity: 0,
    });
    return id;
  }

  /** 是否仍有未完全衰减的活跃光源（用于 rAF 自动休眠）。 */
  hasActiveLights(): boolean {
    return this.lights.size > 0;
  }

  /** 推进一帧，清理已衰减光源并计算所有受光面的 2-slot + emit 输出。 */
  step(nowMs: number): Map<string, ReceiverLightState> {
    const live: Array<{ readonly light: ActiveLight; readonly intensity: number }> = [];
    for (const [id, light] of this.lights) {
      const intensity = evaluateLightEnvelope(light, nowMs, this.config);
      if (intensity < this.config.intensityEpsilon && (light.kind === "pulse" || light.releasedAt !== null)) {
        if (light.kind === "pulse" && nowMs - light.createdAt < this.config.pulseAttackMs) {
          live.push({ light, intensity });
        } else {
          this.lights.delete(id);
        }
      } else {
        live.push({ light, intensity });
      }
    }

    const out = new Map<string, ReceiverLightState>();
    for (const receiver of this.receivers.values()) {
      const { rect } = receiver;
      if (rect.width <= 0 || rect.height <= 0 || live.length === 0) {
        out.set(receiver.id, EMPTY_RECEIVER_LIGHT);
        continue;
      }

      const candidates: Array<{ readonly score: number; readonly slot: LightSlotOutput }> = [];
      let emitX = 0;
      let emitY = 0;
      let emitIntensity = 0;

      for (const { light, intensity } of live) {
        if (light.group !== receiver.group) continue;
        if (intensity < this.config.intensityEpsilon) continue;

        const localX = light.x - rect.left;
        const localY = light.y - rect.top;

        // 同源发射：路由到自发光层，不向自身边框过曝
        if (light.sourceId !== null && light.sourceId === receiver.id) {
          if (intensity > emitIntensity) {
            emitX = localX;
            emitY = localY;
            emitIntensity = intensity;
          }
          continue;
        }

        const maxRadius = Math.max(light.rimRadius, light.bleedRadius) + this.config.cullPaddingPx;
        const dist = pointToRectDistance(light.x, light.y, rect);
        if (dist > maxRadius) continue;

        const score = intensity * inverseHermiteAttenuation(dist, Math.max(light.rimRadius, light.bleedRadius));
        if (score < this.config.intensityEpsilon) continue;

        candidates.push({
          score,
          slot: {
            localX,
            localY,
            intensity,
            rimRadius: light.rimRadius,
            bleedRadius: light.bleedRadius,
          },
        });
      }

      candidates.sort((a, b) => b.score - a.score);
      const slot0 = candidates[0]?.slot ?? EMPTY_LIGHT_SLOT;
      const slot1 = candidates[1]?.slot ?? EMPTY_LIGHT_SLOT;
      const active = slot0.intensity > 0 || slot1.intensity > 0 || emitIntensity > 0;
      out.set(receiver.id, {
        slot0,
        slot1,
        emit: { localX: emitX, localY: emitY, intensity: emitIntensity },
        active,
      });
    }

    return out;
  }
}

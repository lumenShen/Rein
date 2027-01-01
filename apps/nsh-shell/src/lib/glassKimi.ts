// Kimi / AI-Bulter 液态玻璃材质预设（1:1 复刻自 `AI-Bulter/app/src/ui/primitives/liquid_glass_math.ts`
// 与 `liquid_glass.tsx`、`视觉指导标准.md §2`）。
//
// 四组唯一合法预设（`KIMI_GLASS_PRESETS`）：
// - `surface`：通用玻璃面，10px 高斯模糊、0.10/0.20min 折射、渐变着色 22%；
// - `capsule`：胶囊 / 圆钮 / 底栏 / AI 输入条，4px 轻高斯模糊、0.24/0.38min 强凸透镜折射、
//              极轻底色（预设 8%，调用角色：顶栏圆钮 0.52、底栏/输入条 0.44）；
// - `card`：浮层卡片（Alert / Menu / Sheet / Inspector），10px 高斯模糊、0.10/0.15min 折射、
//           均匀着色（预设 16%，浮层角色 0.78）+ 浅色顶部 22px 重力光泽；
// - `bar`：贴边渐进玻璃条，24px 渐进 4 级模糊、0.10/0.15min 折射、渐变着色 32%。
//
// 所有浮动面共享同一方向性 1px 高光描边（-40°、衰减 3.0、可选上亮下暗环境偏置）与
// 同一亮暗着色基底（浅色 `rgb(255,255,255)`，深色 `rgb(40,40,40)`）。

/** 浮动面：唯一走液态玻璃材质的四类语义角色（内容面板 `panel` 不吃玻璃）。 */
export type KimiSurface = "key" | "bar" | "sheet" | "pill";

/** 与 AI-Bulter `LiquidGlassVariant` 1:1 对应的四组预设名。 */
export type LiquidGlassVariant = "surface" | "capsule" | "card" | "bar";

export type LiquidGlassBlurMode = "gaussian" | "progressive";
export type LiquidGlassTintMode = "subtle" | "gradient" | "uniform";

/**
 * 统一折射参数（pt）：所有走折射层的 `GlassSurface` 固定使用，不再按短边比例缩放。
 *
 * 数值取原 44pt 胶囊（`capsule` 预设 0.24 / 0.38 × 44）的取值并保留一位小数：
 * 折射带宽 10.6pt、最大位移 16.7pt。`refractionHeightRatio` /
 * `refractionAmountRatio` 仅保留给旧的比例路径与对照工具。
 */
export const GLASS_REFRACTION_BAND_PT = 10.6;
export const GLASS_REFRACTION_AMOUNT_PT = 16.7;

export interface LiquidGlassPresetConfig {
  readonly blurRadius: number;
  readonly blurMode: LiquidGlassBlurMode;
  readonly saturation: number;
  readonly refractionHeightRatio: number;
  readonly refractionAmountRatio: number;
  readonly depthEffect: number;
  readonly tintMode: LiquidGlassTintMode;
  readonly tintAlpha: number;
  readonly highlightAngle: number;
  readonly highlightFalloff: number;
  readonly ambientHighlight: boolean;
  readonly gravitySheen: boolean;
  readonly edgeSoften: number;
}

/**
 * 与 `AI-Bulter/app/src/ui/primitives/liquid_glass_math.ts` 完全逐项一致的预设表。
 */
export const KIMI_GLASS_PRESETS: Readonly<Record<LiquidGlassVariant, LiquidGlassPresetConfig>> = {
  surface: {
    blurRadius: 10,
    blurMode: "gaussian",
    saturation: 1.5,
    refractionHeightRatio: 0.1,
    refractionAmountRatio: 0.2,
    depthEffect: 1.0,
    tintMode: "gradient",
    tintAlpha: 0.22,
    highlightAngle: -40,
    highlightFalloff: 3.0,
    ambientHighlight: true,
    gravitySheen: false,
    edgeSoften: 0,
  },
  capsule: {
    blurRadius: 4,
    blurMode: "gaussian",
    saturation: 1.5,
    refractionHeightRatio: 0.24,
    refractionAmountRatio: 0.38,
    depthEffect: 1.0,
    tintMode: "subtle",
    tintAlpha: 0.08,
    highlightAngle: -40,
    highlightFalloff: 3.0,
    ambientHighlight: true,
    gravitySheen: false,
    edgeSoften: 0,
  },
  card: {
    blurRadius: 10,
    blurMode: "gaussian",
    saturation: 1.5,
    refractionHeightRatio: 0.1,
    refractionAmountRatio: 0.15,
    depthEffect: 1.0,
    tintMode: "uniform",
    tintAlpha: 0.16,
    highlightAngle: -40,
    highlightFalloff: 3.0,
    ambientHighlight: true,
    gravitySheen: true,
    edgeSoften: 0,
  },
  bar: {
    blurRadius: 24,
    blurMode: "progressive",
    saturation: 1.5,
    refractionHeightRatio: 0.1,
    refractionAmountRatio: 0.15,
    depthEffect: 1.0,
    tintMode: "gradient",
    tintAlpha: 0.32,
    highlightAngle: -40,
    highlightFalloff: 3.0,
    ambientHighlight: false,
    gravitySheen: false,
    edgeSoften: 0,
  },
};

export interface GlassRolePreset {
  readonly variant: LiquidGlassVariant;
  readonly tintMode: LiquidGlassTintMode;
  readonly tintAlpha: number;
}

/**
 * 唯一合法角色映射（1:1 对照 `AI-Bulter` 视觉指导标准 §2）：
 * - `key`（顶栏圆钮 / CircleButton）→ `capsule` · `subtle` · `tintAlpha 0.52`；
 * - `bar` / `pill`（底栏胶囊 / AI 输入条 / 悬浮条）→ `capsule` · `subtle` · `tintAlpha 0.44`；
 * - `sheet`（Alert / Menu / Sheet / Inspector）→ `card` · `uniform` · `tintAlpha 0.78`。
 */
export const GLASS_ROLE_PRESETS: Readonly<Record<KimiSurface, GlassRolePreset>> = {
  key: { variant: "capsule", tintMode: "subtle", tintAlpha: 0.52 },
  bar: { variant: "capsule", tintMode: "subtle", tintAlpha: 0.44 },
  pill: { variant: "capsule", tintMode: "subtle", tintAlpha: 0.44 },
  sheet: { variant: "card", tintMode: "uniform", tintAlpha: 0.78 },
};

export interface GlassPresetOverrides {
  readonly variant?: LiquidGlassVariant;
  readonly tintMode?: LiquidGlassTintMode;
  readonly tintAlpha?: number;
  readonly blurRadius?: number;
  readonly gravitySheen?: boolean;
}

export interface ResolvedGlassPreset extends LiquidGlassPresetConfig {
  readonly variant: LiquidGlassVariant;
  readonly tintBaseRgb: string;
  readonly rimBaseAlpha: number;
  readonly rimPeakAlpha: number;
}

/**
 * 解析最终材质预设：默认按 `kind` 落入 `GLASS_ROLE_PRESETS`，若调用方显式指定
 * `variant`（如 `capsule` / `card` / `surface` / `bar`）则直接以 `KIMI_GLASS_PRESETS[variant]` 为基准。
 */
export function resolveGlassPreset(
  kind: KimiSurface,
  dark: boolean,
  overrides: GlassPresetOverrides = {},
): ResolvedGlassPreset {
  const role = GLASS_ROLE_PRESETS[kind];
  const variant = overrides.variant ?? role.variant;
  const base = KIMI_GLASS_PRESETS[variant];
  const useRoleDefaults = overrides.variant === undefined;
  return {
    ...base,
    variant,
    blurRadius: overrides.blurRadius ?? base.blurRadius,
    tintMode: overrides.tintMode ?? (useRoleDefaults ? role.tintMode : base.tintMode),
    tintAlpha: overrides.tintAlpha ?? (useRoleDefaults ? role.tintAlpha : base.tintAlpha),
    gravitySheen: overrides.gravitySheen ?? base.gravitySheen,
    tintBaseRgb: dark ? "rgb(40,40,40)" : "rgb(255,255,255)",
    rimBaseAlpha: dark ? 0.12 : 0.18,
    rimPeakAlpha: dark ? 0.34 : 0.62,
  };
}

/** 描边（方向性高光）：`top` 受光峰值，`ring` 整圈底亮，`bottom` 下缘衰减参考。 */
export interface KimiRim {
  readonly top: number;
  readonly ring: number;
  readonly bottom: number;
  /** 高光方向（度）。与 AI-Bulter 一致为 -40°（右上弧受光）。 */
  readonly angle: number;
  /** 高光锐度：`pow(|dot(n, dir)|, falloff)`，与 AI-Bulter 一致为 3.0。 */
  readonly falloff: number;
  /** 是否叠加单侧上亮下暗环境偏置（`ny <= 0 ? 1 : 1 - 0.52 * ny`）。 */
  readonly ambient: boolean;
}

/** 内阴影：深色 `inset 0 4px 24px rgb(0 0 0 / 0.10)`，浅色极轻顶缘内高光。 */
export interface KimiInner {
  readonly alpha: number;
  readonly blur: number;
  readonly offsetY: number;
}

export interface KimiShadow {
  readonly contact: string | null;
  readonly ambient: string | null;
  readonly hairline: string;
}

export interface KimiTone {
  readonly tintAlpha: number;
  readonly rim: KimiRim;
  readonly inner: KimiInner;
  readonly sheenAlpha: number;
  readonly saturation: number;
  readonly blurScale: number;
  readonly blurMax: number;
  readonly renderScale?: number;
  readonly shadow: KimiShadow;
}

const DARK: KimiTone = {
  tintAlpha: 0.44,
  rim: { top: 0.34, ring: 0.12, bottom: 0.12, angle: -40, falloff: 3.0, ambient: true },
  inner: { alpha: 0.1, blur: 24, offsetY: 4 },
  sheenAlpha: 0,
  saturation: 1.5,
  blurScale: 1.0,
  blurMax: 16,
  shadow: {
    contact: null,
    ambient: null,
    hairline: "0 0 0 0.5px rgba(255,255,255,0.08)",
  },
};

const LIGHT: KimiTone = {
  tintAlpha: 0.44,
  rim: { top: 0.62, ring: 0.18, bottom: 0.18, angle: -40, falloff: 3.0, ambient: true },
  inner: { alpha: 0.22, blur: 2, offsetY: 1 },
  sheenAlpha: 0,
  saturation: 1.5,
  blurScale: 1.0,
  blurMax: 16,
  shadow: {
    contact: "0 1px 4px rgba(16,24,40,0.05)",
    ambient: "0 4px 20px -4px rgba(16,24,40,0.10)",
    hairline: "0 0 0 0.5px rgba(16,24,40,0.06)",
  },
};

/** 深浅 → 一套基础材质参数（与 AI-Bulter `liquid_glass.tsx` / `liquid_glass_math.ts` 一致）。 */
export function kimiTone(dark: boolean): KimiTone {
  return dark ? DARK : LIGHT;
}

const INNER_BLUR_DARK: Readonly<Record<KimiSurface, number>> = {
  key: 20,
  bar: 24,
  sheet: 24,
  pill: 24,
};

const INNER_BLUR_LIGHT: Readonly<Record<KimiSurface, number>> = {
  key: 2,
  bar: 2,
  sheet: 2,
  pill: 2,
};

/** 该面的内阴影/内高光：深色 10% 黑内影，浅色 22% 顶缘内高光。 */
export function kimiInner(surface: KimiSurface, dark: boolean): KimiInner {
  const tone = kimiTone(dark);
  const blur = dark ? INNER_BLUR_DARK[surface] : INNER_BLUR_LIGHT[surface];
  return { alpha: tone.inner.alpha, blur, offsetY: tone.inner.offsetY };
}

/** 折射带（兼容旧调用方）：capsule 比例 `0.24 / 0.38`。 */
export function kimiBand(refract: number): number {
  return Math.max(0, refract) * (0.24 / 0.38);
}

/**
 * 已知短边时按 AI-Bulter `capsule` 预设算折射（点）：带高 24% × minDim、位移 38% × minDim。
 */
export function kimiRefraction(shortSide: number): { readonly height: number; readonly amount: number } {
  const side = Number.isFinite(shortSide) ? Math.max(0, shortSide) : 0;
  const preset = KIMI_GLASS_PRESETS.capsule;
  return {
    height: Math.max(2, side * preset.refractionHeightRatio),
    amount: Math.max(3, side * preset.refractionAmountRatio),
  };
}

/** 采样数：32 / 16 / 8（对应 1× / 2× / 4× 除数，用于无 `backdropFilter` 时的自撒采样盘）。 */
export function kimiTaps(divisor: 1 | 2 | 4): number {
  return divisor === 4 ? 8 : divisor === 2 ? 16 : 32;
}

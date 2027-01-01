// 玻璃的**折射层**：一段 WGSL 与它的 uniforms。
//
// ## 为什么需要这一层
//
// `backdropFilter` 只能模糊，画不出「玻璃把边缘的东西折进来」这件事。
// NSH 的 `<Shader>` 可以读取背后的画面（`sample_backdrop(uv)`），且支持原生 `renderScale`
// 与 Android 零拷贝 `TextureView` 呈现。通过**凸透镜向内折射**（沿 `-sdf_round_box_normal`
// 向盒内弯曲）并把模糊核采样夹在 `[pad, 1 - pad]` 内，所有采样点严格落在盒子内部：
//
// 1. **零越界扩框开销**：不再依赖 `<ShaderEffect maxSampleOffset>`，省去 2×–4.4× 的越界截屏与
//    弃片像素，并在 Android 上解锁零拷贝 `TextureView`；
// 2. **预计算 12-tap 黄金角 Vogel 盘**：每像素仅 1 次 `cos/sin` 与多项式径向高斯权重，
//    循环内零超越函数（消除原先每像素 96 次 `sqrt/cos/sin/exp`）；
// 3. **无色散**：玻璃不画 RGB 分离的彩边。0.21 之前边缘还会各做 1 次红 / 蓝偏移采样，
//    但 1px 宽的三色边在深色背景上不读作「厚玻璃」，只读作色差故障，整条采样路径已删除：
//    边缘纹理读取从 14 次降到 12 次（2× 档 10 → 8、4× 档 7 → 5）；
// 4. **自适应 `renderScale`**：结合 `divisor` 与端侧 DPI 自动缩放着色器像素网格
//    （桌面 `1.0 / 0.5 / 0.35`，移动端 `0.5 / 0.35 / 0.25`）。
//
// ## 写这个文件的三个硬约束（都来自 NSH 的着色器接口）
//
// 1. `shade` 的签名必须**恰好**是 `fn shade(uv: vec2f) -> vec4f`；
// 2. 颜色是**直通 alpha 的 sRGB**，`sample_backdrop` 返回的也是；返回前会裁到 0..1；
// 3. `struct Uniforms` 最多 4096 字节，成员只能用 `f32 / i32 / u32 / vec2f /
//    vec3f / vec4f / array<vec4f, N>`。所以颜色一律走 `vec4f`，开关走 `f32`
//    （`bool` 不能当 uniform）。

import { GLASS_RADIUS, glassBlurRadius, type GlassDivisor, type GlassSurfaceKind } from "./glass";
import { clamp } from "../ui/format";
import { GLASS_REFRACTION_WGSL } from "./glassShaderWgsl";

export {
  GLASS_LARGE_AMOUNT_RATIO,
  GLASS_LARGE_DEPTH_SCALE,
  GLASS_LARGE_MIN_DIM_END,
  GLASS_LARGE_MIN_DIM_START,
  GLASS_REFRACTION_WGSL,
} from "./glassShaderWgsl";

export interface GlassRefractionInput {
  readonly kind: GlassSurfaceKind;
  readonly divisor: GlassDivisor;
  readonly dark: boolean;
  /** 是否移动端（高 DPR 手机使用更激进的 `renderScale`，仍保持 1.5×+ 等效像素密度）。 */
  readonly mobile?: boolean;
  /** 玻璃色（`glassBg` 压过透明度的版本，带 alpha）。 */
  readonly tint: string;
  /** 取不到背景时压住的实色（`glassSolid`）：绝不画成透明的洞。 */
  readonly solid: string;
  /** 按下 / 选中色（`iosSel`）与其强度 0..1。 */
  readonly press: string;
  readonly pressAmount: number;
  /** 高光 / 整圈 / 顶部镜面，来自 `glassKimi.kimiTone()`。 */
  readonly rimTop: string;
  readonly rimBottom: string;
  readonly sheen: string;
  /** 圆角半径（点）。圆角在着色器里按 SDF 裁，不靠 `borderRadius`。 */
  readonly radius: number;
  /** 背景模糊半径（点），已经过分辨率除数。 */
  readonly blur: number;
  /** 边缘位移强度（点）。0 关掉折射，只剩模糊玻璃。 */
  readonly refract: number;
  /** 模糊核的采样数。除数越大越少：这是这个材质的核心性能旋钮之一。 */
  readonly taps: number;
  /**
   * 饱和度提振系数。0 = 用通用玻璃的 `mix(1.45,1.25,dark)`；搜索胶囊传 1.5
   * （Kimi 的 ColorMatrix 就是 1.5×，比通用玻璃更艳）。
   */
  readonly sat?: number;
  /** 方向性高光角度（度）。0 = 用通用玻璃的「上亮下暗」三条内描边。 */
  readonly rimAngle?: number;
  /** 方向性高光锐度（`pow(|dot(n,dir)|, falloff)`）。0 = 同上，走通用路径。 */
  readonly rimFalloff?: number;
  /** 方向性高光是否叠加单侧上亮下暗环境偏置（AI-Bulter `ambientHighlight`）。 */
  readonly rimAmbient?: boolean;
  /** 内阴影色（含 α）。不传 = 不画。 */
  readonly innerColor?: string;
  /** 内阴影模糊半径（点）。 */
  readonly innerBlur?: number;
  /** 内阴影垂直偏移（点）。 */
  readonly innerOffset?: number;
  /** 模糊半径 → 采样核的折算比例。 */
  readonly blurScale?: number;
  /** 折算后的采样核上限（点）。 */
  readonly blurMax?: number;
  /** 固定折射带高度（点）。与 `refractAmount` 同时 > 0 时优先于比例参数。 */
  readonly refractBand?: number;
  /** 固定最大折射位移（点）。与 `refractBand` 成对使用；不传 = 走比例 / 旧 `refract` 路径。 */
  readonly refractAmount?: number;
  /** AI-Bulter 精确 SDF 折射带占短边比例（capsule 0.24 / card 0.10 / surface 0.10）。 */
  readonly refractHeightRatio?: number;
  /** AI-Bulter 精确 SDF 最大折射位移占短边比例（capsule 0.38 / card 0.15 / surface 0.20）。 */
  readonly refractAmountRatio?: number;
  /** AI-Bulter 径向深度透镜偏置（默认 1.0）。 */
  readonly depthEffect?: number;
  /** 着色模式：`0` = subtle/uniform，`1` = gradient（顶部→中点 0.6/0.35→透明）。 */
  readonly tintMode?: number;
  /** 是否开启 AI-Bulter `card` 浅色顶部 22px 重力柔光光泽。 */
  readonly gravitySheen?: boolean;
  /** 覆盖 `renderScale`。 */
  readonly renderScale?: number;
  /**
   * 背景已经由一层 `backdropFilter` 模糊过了（真高斯）：着色器只做折射，
   * 不再自己撒采样盘。这是零颗粒的那条路，也是唯一和 Kimi 同构的构造。
   */
  readonly blurPass?: boolean;
  /**
   * Android 窄屏外壳玻璃：背景由整屏的 capture provider 一次拍好再分发，
   * 不让 Java 为这个面单独拍一张（见 `docs/performance.md` §17）。着色器本身不变。
   */
  readonly sharedBackdrop?: boolean;
  /**
   * 可选共享采图分组名：缺省归外壳默认组；整屏浮层（如动作库）传独立组名，
   * 原生端只把同组 provider 的截帧分发给同组 consumer，防止壳与浮层互相串帧。
   */
  readonly captureGroup?: string;
}

export interface GlassRefractionPlan {
  /** 直接交给 `<Shader source>` 的 WGSL。 */
  readonly source: string;
  /** 交给 `<Shader uniforms>` 的值，键必须与 `struct Uniforms` 的成员一一对应。 */
  readonly uniforms: Readonly<Record<string, number | string | readonly number[]>>;
  /** 交给 `<Shader renderScale>` 的渲染缩放系数（0..1]。 */
  readonly renderScale: number;
  /** 向内折射 + UV 夹紧不再需要盒外采样，固定为 0。 */
  readonly maxSampleOffset: number;
}

/** 每个表面类型的默认折射强度（点）：越大的面，边缘透镜要越宽才看得出来。 */
const REFRACT_POINTS: Readonly<Record<GlassSurfaceKind, number>> = {
  key: 7,
  bar: 9,
  // 内容卡片（`panel`）铺满整列，边缘紧贴布局线，不画折射。
  panel: 0,
  sheet: 12,
  // 搜索胶囊：Kimi 是「短边 20%」，62pt 主胶囊 → 12.4pt，取 12。
  // 更矮的胶囊（如 30pt 搜索框）调用方用 `pillRefraction()` 自己算。
  pill: 12,
};

/** 预计算 Vogel 盘模糊核采样数：1× 12、2× 8、4× 5。 */
const TAPS_BY_DIVISOR: Readonly<Record<GlassDivisor, number>> = { 1: 12, 2: 8, 4: 5 };

/** 桌面端 `<Shader renderScale>`：1× 保持原生发丝锐度，2×/4× 降分辨率成倍减负。 */
const DESKTOP_RENDER_SCALE: Readonly<Record<GlassDivisor, number>> = { 1: 1.0, 2: 0.5, 4: 0.35 };

/** 移动端（3× DPR 手机）`<Shader renderScale>`：兼顾高刷（120–180 fps）与圆角镜面清晰度。 */
const MOBILE_RENDER_SCALE: Readonly<Record<GlassDivisor, number>> = { 1: 0.5, 2: 0.35, 4: 0.25 };

/**
 * 单 pass 螺旋核的有效模糊上限（点）。
 *
 * 按 0.5× 收敛并夹在 `[2, 14]`，同时配合径向多项式高斯权重与 IGN 相位抖动，
 * 既保持液态玻璃的通透度，又消除离散重影。
 */
function shaderBlurRadius(blur: number, scale = 0.42, max = 10): number {
  if (!Number.isFinite(blur) || blur <= 0) return 2;
  return clamp(Math.round(blur * scale), 2, Math.max(2, max));
}

/**
 * 档位 + 表面类型 + 除数 → 一组可直接交给 `<Shader>` 的计划。
 *
 * 纯函数：同样的输入永远给同样的 WGSL、uniforms 与 `renderScale`，测试可以逐项断言
 * （`tests/glass-refraction.test.mjs`）。
 */
/**
 * 标记注释：让 native 端认出「外壳共用背景采图」的消费者（`GlassSurface`
 * 在 Android 窄屏上把它追加到 WGSL 末尾；`nsh-platform-android` 的
 * `encode.rs` 从它的输入掩码里去掉 `Backdrop`，改由 provider 分发，见
 * `docs/performance.md` §17）。只是注释，着色器本身逐字不变。
 */
export const GLASS_CAPTURE_CONSUMER_MARK = "// nsh:capture-consumer";

/**
 * 透明采图提供者的 WGSL：自身完全透明，只保留对 `sample_backdrop` 的读取，
 * 让 Java 每帧只为它拍一张覆盖整条外壳区域的背景（`docs/performance.md` §17）。
 */
export const GLASS_CAPTURE_PROVIDER_WGSL = `// nsh:capture-provider
// 逆 Hermite smoothstep 距离衰减：(1 - t)²(1 + 2t)。
fn inv_hermite(dist: f32, radius: f32) -> f32 {
  if (radius <= 0.001) { return 0.0; }
  let t = clamp(dist / radius, 0.0, 1.0);
  let inv = 1.0 - t;
  return inv * inv * (1.0 + 2.0 * t);
}

fn shade(uv: vec2f) -> vec4f {
  let b = sample_backdrop(uv);
  return vec4f(b.r * 0.0, b.g * 0.0, b.b * 0.0, b.a * 0.0);
}
`;

function normalizeCaptureGroup(group?: string): string {
  return group?.trim() ?? "";
}

/** 构造 consumer 标记注释（缺省返回默认外壳标记，非空则带 `:group` 隔离）。 */
export function glassCaptureConsumerMark(group?: string): string {
  const name = normalizeCaptureGroup(group);
  return name.length > 0 ? `${GLASS_CAPTURE_CONSUMER_MARK}:${name}` : GLASS_CAPTURE_CONSUMER_MARK;
}

/** 构造透明采图 provider WGSL（缺省返回默认外壳 WGSL，非空则带 `:group` 隔离）。 */
export function glassCaptureProviderWgsl(group?: string): string {
  const name = normalizeCaptureGroup(group);
  if (name.length === 0) return GLASS_CAPTURE_PROVIDER_WGSL;
  return GLASS_CAPTURE_PROVIDER_WGSL.replace(
    "// nsh:capture-provider",
    `// nsh:capture-provider:${name}`,
  );
}

export function glassRefractionPlan(input: GlassRefractionInput): GlassRefractionPlan {
  const radius = clamp(input.radius, 0, 64);
  const rawBlur = input.blur > 0 ? input.blur : glassBlurRadius(GLASS_RADIUS[input.kind], input.divisor);
  const blur = shaderBlurRadius(rawBlur, input.blurScale ?? 0.42, input.blurMax ?? 10);
  const refract = clamp(input.refract, 0, 24);
  const taps = clamp(input.taps > 0 ? input.taps : refractionTaps(input.divisor), 1, 32);
  return {
    source: input.sharedBackdrop
      ? GLASS_REFRACTION_WGSL + "\n" + glassCaptureConsumerMark(input.captureGroup) + "\n"
      : GLASS_REFRACTION_WGSL,
    uniforms: {
      tint: input.tint,
      solid: input.solid,
      press: input.press,
      rimTop: input.rimTop,
      rimBottom: input.rimBottom,
      sheen: input.sheen,
      radius,
      blur,
      refract,
      taps,
      pressAmount: clamp(input.pressAmount, 0, 1),
      dark: input.dark ? 1 : 0,
      inner: input.innerColor ?? "rgba(0,0,0,0)",
      sat: clamp(input.sat ?? 0, 0, 3),
      rimAngle: clamp(input.rimAngle ?? 0, -360, 360),
      rimFalloff: clamp(input.rimFalloff ?? 0, 0, 8),
      rimAmbient: input.rimAmbient === true ? 1 : 0,
      innerBlur: clamp(input.innerBlur ?? 0, 0, 48),
      innerOffset: clamp(input.innerOffset ?? 0, -48, 48),
      refractBand: clamp(input.refractBand ?? 0, 0, 96),
      refractAmount: clamp(input.refractAmount ?? 0, 0, 96),
      refractHeightRatio: clamp(input.refractHeightRatio ?? 0, 0, 0.5),
      refractAmountRatio: clamp(input.refractAmountRatio ?? 0, 0, 0.8),
      depthEffect: clamp(input.depthEffect ?? 0, -2, 2),
      tintMode: clamp(input.tintMode ?? 0, 0, 1),
      gravitySheen: input.gravitySheen === true ? 1 : 0,
      blurPass: input.blurPass === true ? 1 : 0,
      light0: [0, 0, 0, 220],
      light1: [0, 0, 0, 220],
      lightBleed: [260, 260, input.dark ? 0.9 : 0.78, input.dark ? 0.2 : 0.1],
      emitLight: [0, 0, 0, input.dark ? 0.95 : 0.7],
    },
    renderScale: input.renderScale ?? refractionRenderScale(input.divisor, input.mobile === true),
    maxSampleOffset: 0,
  };
}

/** 该表面类型的默认折射强度（点）。`panel` 为 0：内容卡片不画折射。 */
export function refractionFor(kind: GlassSurfaceKind): number {
  return REFRACT_POINTS[kind] ?? 0;
}

/** 除数 → 采样数。设置页脚注把它写出来，用户可以自己权衡。 */
export function refractionTaps(divisor: GlassDivisor): number {
  return TAPS_BY_DIVISOR[divisor] ?? 8;
}

/** 除数 + 端侧 → `<Shader renderScale>`：移动端高 DPR 用更低比例兼顾 120–180 fps 与清晰度。 */
export function refractionRenderScale(divisor: GlassDivisor, mobile = false): number {
  const table = mobile ? MOBILE_RENDER_SCALE : DESKTOP_RENDER_SCALE;
  return table[divisor] ?? (mobile ? 0.35 : 0.5);
}


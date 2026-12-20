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
  /** 内阴影色（含 α）。不传 = 不画。 */
  readonly innerColor?: string;
  /** 内阴影模糊半径（点）。 */
  readonly innerBlur?: number;
  /** 内阴影垂直偏移（点）。 */
  readonly innerOffset?: number;
  /** 模糊半径 → 采样核的折算比例。通用玻璃 0.42，胶囊 0.66（要更糊）。 */
  readonly blurScale?: number;
  /** 折算后的采样核上限（点）。通用玻璃 10，胶囊 12。 */
  readonly blurMax?: number;
  /**
   * 折射带高度（点）。0 = 沿用 `refract * 2`（本仓既有四个表面的口径）。
   * 搜索胶囊按 Kimi 的比例传 `refract * 0.5`：带高 10%、位移 20%，
   * 这样只有最外一圈被折，而不是整块玻璃变成放大镜。
   */
  readonly refractBand?: number;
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
}

export interface GlassRefractionPlan {
  /** 直接交给 `<Shader source>` 的 WGSL。 */
  readonly source: string;
  /** 交给 `<Shader uniforms>` 的值，键必须与 `struct Uniforms` 的成员一一对应。 */
  readonly uniforms: Readonly<Record<string, number | string>>;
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
 * 极致优化的液态玻璃折射 WGSL：
 *
 * ① 12 点预计算黄金角 Vogel 盘（循环内零 `sqrt/cos/sin/exp`）
 * ② 凸透镜向内折射（`-sdf_round_box_normal`）+ 安全 UV 夹紧（零越界透明边、无需 `maxSampleOffset`）
 * ③ 无色散：不采样红 / 蓝偏移，边缘只有模糊核本身那几次读取
 * ④ 饱和度提振、实色兜底、玻璃底色、顶部镜面、菲涅尔弧面高光、上下内描边与按压态。
 */
export const GLASS_REFRACTION_WGSL = `
struct Uniforms {
  tint: vec4f,
  solid: vec4f,
  press: vec4f,
  rimTop: vec4f,
  rimBottom: vec4f,
  sheen: vec4f,
  inner: vec4f,
  radius: f32,
  blur: f32,
  refract: f32,
  taps: f32,
  pressAmount: f32,
  dark: f32,
  sat: f32,
  rimAngle: f32,
  rimFalloff: f32,
  innerBlur: f32,
  innerOffset: f32,
  refractBand: f32,
  blurPass: f32,
}

// 预计算 32 点黄金角 Vogel 盘：(cos(i * golden) * sqrt(i + 0.5), sin(i * golden) * sqrt(i + 0.5), i + 0.5)
//
// 12 点只够 10pt 以下的核：半径一过 14pt，盘面就开始稀疏，压在高频内容（正文、
// 图标）上会出现肉眼可见的「沙粒」。24 点把同一半径的方差压到一半
// （网页对照里文字区 σ：12 点 7.3 → 24 点 3.6 → 48 点 2.4）。
const VOGEL_32 = array<vec3f, 32>(
  vec3f(0.707107, 0.000000, 0.5),
  vec3f(-0.903089, 0.827303, 1.5),
  vec3f(0.138232, -1.575085, 2.5),
  vec3f(1.138285, 1.484691, 3.5),
  vec3f(-2.088893, -0.369496, 4.5),
  vec3f(1.978782, -1.258739, 5.5),
  vec3f(-0.661864, 2.462100, 6.5),
  vec3f(-1.262246, -2.430378, 7.5),
  vec3f(2.738569, 1.000121, 8.5),
  vec3f(-2.849024, 1.176036, 9.5),
  vec3f(1.373418, -2.934914, 10.5),
  vec3f(1.014921, 3.235728, 11.5),
  vec3f(-3.058984, -1.772744, 12.5),
  vec3f(3.588536, -0.788930, 13.5),
  vec3f(-2.190028, 3.115089, 14.5),
  vec3f(-0.505947, -3.904359, 15.5),
  vec3f(3.106019, 2.617756, 16.5),
  vec3f(-4.179728, 0.172845, 17.5),
  vec3f(3.048791, -3.033954, 18.5),
  vec3f(-0.203976, 4.411167, 19.5),
  vec3f(-2.900934, -3.476288, 20.5),
  vec3f(4.595400, 0.618305, 21.5),
  vec3f(-3.893673, 2.709116, 22.5),
  vec3f(1.063975, -4.729477, 23.5),
  vec3f(2.460920, 4.294633, 24.5),
  vec3f(-4.810863, -1.534796, 25.5),
  vec3f(4.673141, -2.159110, 26.5),
  vec3f(-2.024521, 4.837490, 27.5),
  vec3f(-1.806841, -5.023478, 28.5),
  vec3f(4.807809, 2.526850, 29.5),
  vec3f(-5.340266, 1.407677, 30.5),
  vec3f(3.035444, -4.720813, 31.5),
);

// 圆角矩形的有符号距离：盒内为负，边缘为 0，盒外为正。
fn sdf_round_box(p: vec2f, ext: vec2f, r: f32) -> f32 {
  let q = abs(p) - ext + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}

// 圆角矩形的解析外法线：平直边垂直于边、圆角沿半径朝外，避免宽胶囊上出现横向拉扯。
fn sdf_round_box_normal(p: vec2f, ext: vec2f, r: f32) -> vec2f {
  let w = abs(p) - ext + vec2f(r);
  let s = vec2f(select(-1.0, 1.0, p.x >= 0.0), select(-1.0, 1.0, p.y >= 0.0));
  let q = max(w, vec2f(0.0));
  let l = length(q);
  var m = vec2f(0.0);
  if (max(w.x, w.y) > 0.0 && l > 1e-5) {
    m = q / l;
  } else if (w.x > w.y) {
    m = vec2f(1.0, 0.0);
  } else {
    m = vec2f(0.0, 1.0);
  }
  return s * m;
}

// 轻量交错梯度噪声（IGN）：把有限采样的离散重影打散成均匀柔焦。
fn ign_phase(pixel: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(pixel, vec2f(0.06711056, 0.00583715)))) * 6.2831853;
}

fn boost_saturation(rgb: vec3f, amount: f32) -> vec3f {
  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3f(luma), rgb, amount), vec3f(0.0), vec3f(1.0));
}

// 预计算 Vogel 盘模糊 + 凸透镜向内折射。返回直通 alpha 的平均色。
fn sample_glass(
  center: vec2f,
  shift_uv: vec2f,
  blur_points: f32,
  inv_size: vec2f,
  uv_min: vec2f,
  uv_max: vec2f,
  phase: f32,
) -> vec4f {
  let count = u32(clamp(uniforms.taps, 1.0, 32.0));
  let n = f32(count);
  let inv_n = 1.0 / n;
  let radius_scale = blur_points * inverseSqrt(n);
  let cp = cos(phase) * radius_scale;
  let sp = sin(phase) * radius_scale;
  let base_uv = clamp(center + shift_uv, uv_min, uv_max);

  var vogel = VOGEL_32;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i: u32 = 0u; i < 32u; i = i + 1u) {
    if (i >= count) { break; }
    let v = vogel[i];
    let off = vec2f(v.x * cp - v.y * sp, v.x * sp + v.y * cp) * inv_size;
    // 多项式径向高斯近似：(1 - 0.65 * r²)²，零 exp 开销且中心聚焦柔和。
    let wb = 1.0 - 0.65 * (v.z * inv_n);
    let w = wb * wb;
    let m = sample_backdrop(clamp(base_uv + off, uv_min, uv_max));
    let wa = w * m.a;
    acc = acc + vec4f(m.rgb * wa, wa);
    wsum = wsum + w;
  }
  if (acc.a <= 0.0001 || wsum <= 0.0001) {
    return vec4f(0.0);
  }
  let alpha = acc.a / wsum;
  return vec4f(acc.rgb / acc.a, alpha);
}

fn shade(uv: vec2f) -> vec4f {
  let size = max(nsh.size, vec2f(1.0));
  let inv_size = vec2f(1.0) / size;
  let ext = size * 0.5;
  let r = clamp(uniforms.radius, 0.0, min(ext.x, ext.y));
  let p = (uv - 0.5) * size;

  let d = sdf_round_box(p, ext, r);

  // 圆角外侧一律透明，抗锯齿宽度随实际渲染缩放走。
  let eff_scale = max(nsh.scale, 1.0);
  let aa = 0.75 / eff_scale;
  let mask = 1.0 - smoothstep(-aa, aa, d);
  if (mask <= 0.0) {
    return vec4f(0.0);
  }

  // 凸透镜向内折射：沿 SDF 内法线做平滑二次衰减，内侧斜率为 0 无折痕，且采样点严格留在盒内。
  let band = select(max(uniforms.refract * 2.0, 1.0), uniforms.refractBand, uniforms.refractBand > 0.0);
  let t = clamp(1.0 - (-d) / band, 0.0, 1.0);
  let edge = t * t;
  let inward = -sdf_round_box_normal(p, ext, r) * uniforms.refract * edge;
  let shift = inward * inv_size;

  let uv_min = vec2f(0.5) / max(size * eff_scale, vec2f(1.0));
  let uv_max = vec2f(1.0) - uv_min;
  // 两条路：
  //  · blurPass = 1：底下已经有一层 backdropFilter 做过真高斯，这里只做折射位移，
  //    一次采样就够——零颗粒、也是唯一能在观感上和 Kimi（RenderEffect 真高斯）对齐的走法；
  //  · blurPass = 0：平台没有 backdropFilter（如 Android 12 以下），退回自撒采样盘。
  var behind = vec4f(0.0);
  if (uniforms.blurPass > 0.5) {
    behind = sample_backdrop(clamp(uv + shift, uv_min, uv_max));
  } else {
    let phase = ign_phase(uv * size * eff_scale);
    behind = sample_glass(uv, shift, uniforms.blur, inv_size, uv_min, uv_max, phase);
  }
  let sat = select(mix(1.45, 1.25, uniforms.dark), uniforms.sat, uniforms.sat > 0.0);
  let vibrant = boost_saturation(behind.rgb, sat);

  // 背景取不到（alpha 0，例如超出窗口边缘）时压回实色兜底，绝不画成透明的洞。
  var under = mix(uniforms.solid.rgb, vibrant, behind.a);
  // 内阴影必须画在**染色之前**：它属于玻璃的「体」，染色是玻璃的「面」。
  // 压在染色之上时 10% 黑会整层盖上去（实机对照里顶部被压暗 5/255，
  // 与截图里「顶部比中部亮 15/255」正好相反）；先压暗再染色，效果被染色的
  // 68% 不透明度稀释到 3%，正好是 Kimi 那种「几乎看不见但摸得到」的暗角。
  if (uniforms.innerBlur > 0.0) {
    let ds = sdf_round_box(p - vec2f(0.0, uniforms.innerOffset), ext, r);
    let g = exp(-(ds * ds) / max(2.0 * uniforms.innerBlur * uniforms.innerBlur, 0.001));
    under = mix(under, uniforms.inner.rgb, g * uniforms.inner.a);
  }
  let glass = mix(under, uniforms.tint.rgb, uniforms.tint.a);

  // 顶部镜面：上亮下暗，中段衰减到透明。
  let sheen = uniforms.sheen.a * (1.0 - smoothstep(0.0, 0.56, uv.y));
  var surface = mix(glass, uniforms.sheen.rgb, sheen);

  // 外缘菲涅尔已移除：Kimi 的边缘只有 1px 方向性描边，再叠一道 4.5pt 的弧形高光
  // 会在圆弧上糊出一条宽亮带，看起来像「塑料倒角」，不像玻璃。

  // 上下两条内描边（倒角），叠加极细的全周发丝边让左右圆弧也清晰收口。
  let rim = 1.0 - smoothstep(0.0, 1.25, -d);
  if (uniforms.rimFalloff > 0.5) {
    // 方向性高光（Kimi 胶囊）：整圈一条弱边打底，受光侧按 SDF 法线点乘 35°
    // 方向补亮。falloff=3 让亮部只落在最外 1px，粉不到内侧。
    let dir = vec2f(cos(radians(uniforms.rimAngle)), sin(radians(uniforms.rimAngle)));
    let nrm = sdf_round_box_normal(p, ext, r);
    let lobe = pow(abs(dot(nrm, dir)), uniforms.rimFalloff);
    let ring = 1.0 - smoothstep(0.0, 1.0 / eff_scale, -d);
    surface = mix(surface, uniforms.rimBottom.rgb, ring * uniforms.rimBottom.a);
    surface = mix(surface, uniforms.rimTop.rgb, ring * lobe * uniforms.rimTop.a);
  } else {
    let side_span = max(r, 1.0);
    let top_side = 1.0 - smoothstep(0.0, side_span, p.y + ext.y);
    let bottom_side = 1.0 - smoothstep(0.0, side_span, ext.y - p.y);
    surface = mix(surface, uniforms.rimBottom.rgb, rim * 0.25 * uniforms.rimBottom.a);
    surface = mix(surface, uniforms.rimTop.rgb, rim * top_side * uniforms.rimTop.a);
    surface = mix(surface, uniforms.rimBottom.rgb, rim * bottom_side * uniforms.rimBottom.a);
  }

  // 深色玻璃在底部收一点，压住整片发灰。
  surface = surface * (1.0 - uniforms.dark * 0.05 * smoothstep(0.4, 1.0, uv.y));

  // 按下 / 选中态。
  surface = mix(surface, uniforms.press.rgb, uniforms.press.a * clamp(uniforms.pressAmount, 0.0, 1.0));

  return vec4f(surface, mask);
}
`;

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
fn shade(uv: vec2f) -> vec4f {
  let b = sample_backdrop(uv);
  return vec4f(b.r * 0.0, b.g * 0.0, b.b * 0.0, b.a * 0.0);
}
`;

export function glassRefractionPlan(input: GlassRefractionInput): GlassRefractionPlan {
  const radius = clamp(input.radius, 0, 64);
  const rawBlur = input.blur > 0 ? input.blur : glassBlurRadius(GLASS_RADIUS[input.kind], input.divisor);
  const blur = shaderBlurRadius(rawBlur, input.blurScale ?? 0.42, input.blurMax ?? 10);
  const refract = clamp(input.refract, 0, 24);
  const taps = clamp(input.taps > 0 ? input.taps : refractionTaps(input.divisor), 1, 32);
  return {
    source: input.sharedBackdrop ? GLASS_REFRACTION_WGSL + "\n" + GLASS_CAPTURE_CONSUMER_MARK + "\n" : GLASS_REFRACTION_WGSL,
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
      rimAngle: clamp(input.rimAngle ?? 0, 0, 360),
      rimFalloff: clamp(input.rimFalloff ?? 0, 0, 8),
      innerBlur: clamp(input.innerBlur ?? 0, 0, 48),
      innerOffset: clamp(input.innerOffset ?? 0, -48, 48),
      refractBand: clamp(input.refractBand ?? 0, 0, 96),
      blurPass: input.blurPass === true ? 1 : 0,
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


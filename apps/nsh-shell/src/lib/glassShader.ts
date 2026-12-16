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
// 3. **解耦双采样色散**：色散仅在玻璃边缘额外做 2 次红/蓝偏移采样（不再把整个模糊循环乘 3×），
//    把边缘纹理读取从 72 次压到 14 次（2× 档 10 次、4× 档 7 次）；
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
  /** 上缘 / 下缘 / 顶部镜面，来自 `glossTone()`。 */
  readonly rimTop: string;
  readonly rimBottom: string;
  readonly sheen: string;
  /** 圆角半径（点）。圆角在着色器里按 SDF 裁，不靠 `borderRadius`。 */
  readonly radius: number;
  /** 背景模糊半径（点），已经过分辨率除数。 */
  readonly blur: number;
  /** 边缘位移强度（点）。0 关掉折射，只剩模糊玻璃。 */
  readonly refract: number;
  /** 色散强度（采样位移的百分比，0..0.5）。 */
  readonly aberration: number;
  /** 模糊核的采样数。除数越大越少：这是这个材质的核心性能旋钮之一。 */
  readonly taps: number;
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
};

/** 预计算 Vogel 盘模糊核采样数：1× 12、2× 8、4× 5（边缘色散解耦为额外 2 次采样）。 */
const TAPS_BY_DIVISOR: Readonly<Record<GlassDivisor, number>> = { 1: 12, 2: 8, 4: 5 };

/** 桌面端 `<Shader renderScale>`：1× 保持原生发丝锐度，2×/4× 降分辨率成倍减负。 */
const DESKTOP_RENDER_SCALE: Readonly<Record<GlassDivisor, number>> = { 1: 1.0, 2: 0.5, 4: 0.35 };

/** 移动端（3× DPR 手机）`<Shader renderScale>`：兼顾高刷（120–180 fps）与圆角镜面清晰度。 */
const MOBILE_RENDER_SCALE: Readonly<Record<GlassDivisor, number>> = { 1: 0.5, 2: 0.35, 4: 0.25 };

/**
 * 色散强度：仅在最外缘（`edge = t²`）生效，约 1px 左右彩边，
 * 既能体现真实厚玻璃棱镜感，又不至于出现三色分离的故障感。
 */
const ABERRATION = 0.1;

/**
 * 单 pass 螺旋核的有效模糊上限（点）。
 *
 * 按 0.5× 收敛并夹在 `[2, 14]`，同时配合径向多项式高斯权重与 IGN 相位抖动，
 * 既保持液态玻璃的通透度，又消除离散重影。
 */
function shaderBlurRadius(blur: number): number {
  if (!Number.isFinite(blur) || blur <= 0) return 2;
  return clamp(Math.round(blur * 0.42), 2, 10);
}

/**
 * 极致优化的液态玻璃折射 WGSL：
 *
 * ① 12 点预计算黄金角 Vogel 盘（循环内零 `sqrt/cos/sin/exp`）
 * ② 凸透镜向内折射（`-sdf_round_box_normal`）+ 安全 UV 夹紧（零越界透明边、无需 `maxSampleOffset`）
 * ③ 边缘色散解耦为 2 次独立红/蓝采样（边缘总采样数从 72 降至 14/10/7）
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
  radius: f32,
  blur: f32,
  refract: f32,
  aberration: f32,
  taps: f32,
  pressAmount: f32,
  dark: f32,
}

// 预计算 12 点黄金角 Vogel 盘：(cos(i * golden) * sqrt(i + 0.5), sin(i * golden) * sqrt(i + 0.5), i + 0.5)
const VOGEL_12 = array<vec3f, 12>(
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

// 预计算 Vogel 盘模糊 + 凸透镜向内折射 + 边缘解耦双采样色散。返回直通 alpha 的平均色。
fn sample_glass(
  center: vec2f,
  shift_uv: vec2f,
  blur_points: f32,
  inv_size: vec2f,
  uv_min: vec2f,
  uv_max: vec2f,
  dispersion: f32,
  edge: f32,
  phase: f32,
) -> vec4f {
  let count = u32(clamp(uniforms.taps, 1.0, 12.0));
  let n = f32(count);
  let inv_n = 1.0 / n;
  let radius_scale = blur_points * inverseSqrt(n);
  let cp = cos(phase) * radius_scale;
  let sp = sin(phase) * radius_scale;
  let base_uv = clamp(center + shift_uv, uv_min, uv_max);

  var vogel = VOGEL_12;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i: u32 = 0u; i < 12u; i = i + 1u) {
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
  var rgb = acc.rgb / acc.a;
  let alpha = acc.a / wsum;

  // 解耦边缘色散：仅在玻璃最外缘多做 2 次红/蓝偏移采样，避免把整个模糊循环乘 3×。
  if (dispersion > 0.001) {
    let disp_vec = shift_uv * (dispersion * 1.6);
    let rs = sample_backdrop(clamp(base_uv + disp_vec, uv_min, uv_max));
    let bs = sample_backdrop(clamp(base_uv - disp_vec, uv_min, uv_max));
    let blend = clamp(edge * 0.45, 0.0, 0.45);
    let rc = select(rgb.r, mix(rgb.r, rs.r, blend), rs.a > 0.001);
    let bc = select(rgb.b, mix(rgb.b, bs.b, blend), bs.a > 0.001);
    rgb = vec3f(rc, rgb.g, bc);
  }
  return vec4f(rgb, alpha);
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
  let band = max(uniforms.refract * 2.0, 1.0);
  let t = clamp(1.0 - (-d) / band, 0.0, 1.0);
  let edge = t * t;
  let inward = -sdf_round_box_normal(p, ext, r) * uniforms.refract * edge;
  let shift = inward * inv_size;
  let dispersion = uniforms.aberration * edge;

  let uv_min = vec2f(0.5) / max(size * eff_scale, vec2f(1.0));
  let uv_max = vec2f(1.0) - uv_min;
  let phase = ign_phase(uv * size * eff_scale);
  let behind = sample_glass(uv, shift, uniforms.blur, inv_size, uv_min, uv_max, dispersion, edge, phase);
  let vibrant = boost_saturation(behind.rgb, mix(1.45, 1.25, uniforms.dark));

  // 背景取不到（alpha 0，例如超出窗口边缘）时压回实色兜底，绝不画成透明的洞。
  let under = mix(uniforms.solid.rgb, vibrant, behind.a);
  let glass = mix(under, uniforms.tint.rgb, uniforms.tint.a);

  // 顶部镜面：上亮下暗，中段衰减到透明。
  let sheen = uniforms.sheen.a * (1.0 - smoothstep(0.0, 0.56, uv.y));
  var surface = mix(glass, uniforms.sheen.rgb, sheen);

  // 外缘菲涅尔内高光（略宽于发丝描边，增强液态玻璃的边缘弧面厚度）。
  let fresnel = (1.0 - smoothstep(0.0, 4.5, -d)) * edge;
  surface = mix(surface, uniforms.sheen.rgb, fresnel * mix(0.28, 0.16, uniforms.dark));

  // 上下两条内描边（倒角），叠加极细的全周发丝边让左右圆弧也清晰收口。
  let rim = 1.0 - smoothstep(0.0, 1.25, -d);
  let side_span = max(r, 1.0);
  let top_side = 1.0 - smoothstep(0.0, side_span, p.y + ext.y);
  let bottom_side = 1.0 - smoothstep(0.0, side_span, ext.y - p.y);
  surface = mix(surface, uniforms.rimBottom.rgb, rim * 0.25 * uniforms.rimBottom.a);
  surface = mix(surface, uniforms.rimTop.rgb, rim * top_side * uniforms.rimTop.a);
  surface = mix(surface, uniforms.rimBottom.rgb, rim * bottom_side * uniforms.rimBottom.a);

  // 深色玻璃在底部收一点，压住整片发灰。
  surface = surface * (1.0 - uniforms.dark * 0.05 * smoothstep(0.4, 1.0, uv.y));

  // 按下 / 选中态。
  surface = mix(surface, uniforms.press.rgb, uniforms.press.a * clamp(uniforms.pressAmount, 0.0, 1.0));

  return vec4f(surface, mask);
}
`;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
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
fn shade(uv: vec2f) -> vec4f {
  let b = sample_backdrop(uv);
  return vec4f(b.r * 0.0, b.g * 0.0, b.b * 0.0, b.a * 0.0);
}
`;

export function glassRefractionPlan(input: GlassRefractionInput): GlassRefractionPlan {
  const radius = clamp(input.radius, 0, 64);
  const rawBlur = input.blur > 0 ? input.blur : glassBlurRadius(GLASS_RADIUS[input.kind], input.divisor);
  const blur = shaderBlurRadius(rawBlur);
  const refract = clamp(input.refract, 0, 24);
  const taps = clamp(input.taps > 0 ? input.taps : refractionTaps(input.divisor), 1, 12);
  const aberration = clamp(input.aberration, 0, 0.5);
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
      aberration,
      taps,
      pressAmount: clamp(input.pressAmount, 0, 1),
      dark: input.dark ? 1 : 0,
    },
    renderScale: refractionRenderScale(input.divisor, input.mobile === true),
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

/** 色散强度。设置页将来可调时不改测试。 */
export function defaultAberration(): number {
  return ABERRATION;
}

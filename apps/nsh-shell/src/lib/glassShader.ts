// 玻璃的**折射层**：一段 WGSL 与它的 uniforms。
//
// ## 为什么需要这一层
//
// `backdropFilter` 只能模糊，画不出「玻璃把边缘的东西折进来」这件事。以前的「高档」
// 用一条顶部渐变 + 两条内描边**假装**折射（`glass.ts` 的 `liquidSheen()`），那是高光，
// 不是折射：背景里的字经过玻璃边缘仍然是直的，只是糊了一层。
//
// NSH 0.8.1 的着色器可以读**背后的画面**（`sample_backdrop(uv)`），并且允许按
// `maxSampleOffset` 采到盒子外面。于是可以真的做三件事：
//
// 1. **边缘位移**：按到圆角矩形边缘的距离把采样点往外推——玻璃边缘像一片厚透镜，
//    背景在靠近边缘处被「吸」进来一点。采样点落在盒子外，所以边缘看到的不是自己，
//    而是旁边的像素。
// 2. **色散**：R / G / B 三个通道用略微不同的位移采样，边缘会出现一两个像素的彩边。
//    真实玻璃就是这样，纯模糊永远做不出这个。
// 3. **镜面与描边**：上缘高光、下缘倒角、顶部渐亮——这三样仍然要画，但它们现在是
//    **叠加在折射结果上**，而不是替代折射。
//
// ## 为什么用空的 `<ShaderEffect>` 背景层，而不是包住子节点
//
// 边缘折射需要采样到盒子**外面**，`ShaderEffect` 的 `maxSampleOffset` 会把背后的纹理
// 扩到盒子外；`<Shader>` 没有该属性，越界采样会变透明。
//
// 但如果把子节点直接放进 `<ShaderEffect>` 并调 `sample_content(uv)`，子节点每次光标闪烁、
// 打字、hover、滚动都要触发整块离屏渲染 + GPU 回读 + 哈希 + 重新上传，还会损失原生文字清晰度
// 并在切换档位时卸载重建 `<Input>`。改为把**空的 `<ShaderEffect>`** 作为绝对定位背景层铺在
// 普通 `<View>` 底部、不调 `sample_content`：只读 `sample_backdrop(uv)`，零子节点回读，
// 文本/输入/滚动/命中测试全部保持原生路径，切换档位或窄宽屏也不卸载子节点。
//
// ## 为什么模糊也放在着色器里
//
// 同时开 `backdropFilter` 会把背景糊两次（半径叠加），观感像磨砂塑料而不是玻璃，
// 而且要多付一遍全屏采样。着色器用自己的黄金角螺旋核做多次采样，一次 pass 同时完成
// 模糊、位移、色散、叠加。所以**折射层不开 `backdropFilter`**——这也是它比中档贵的
// 地方，代价写在 `taps` 上，由设置页的「分辨率除数」调（12 / 9 / 6 次采样）。
//
// ## 与 `glass.ts` / `glassRuntime.ts` 的分工
//
// - `glass.ts`：档位 → 底色 / 投影 / 滤镜串（纯函数）；
// - `glassShader.ts`（本文件）：折射层的 WGSL + uniforms（纯函数，不 import `nsh`，
//   能被 `node --test` 直接断言）；
// - `glassRuntime.ts`：能力探测、降级链、把两者接到组件上；
// - `components/Glass.tsx`：真正渲染 `<Shader>` 的地方。
//
// ## 写这个文件的三个硬约束（都来自 NSH 的着色器接口）
//
// 1. `shade` 的签名必须**恰好**是 `fn shade(uv: vec2f) -> vec4f`；
// 2. 颜色是**直通 alpha 的 sRGB**，`sample_backdrop` 返回的也是；返回前会裁到 0..1；
// 3. `struct Uniforms` 最多 4096 字节，成员只能用 `f32 / i32 / u32 / vec2f /
//    vec3f / vec4f / array<vec4f, N>`。所以颜色一律走 `vec4f`，开关走 `f32`
//    （`bool` 不能当 uniform）。
//
// ## 降级
//
// 着色器不可用（终端、关掉了着色器特性的构建、没有 GPU 的机器）时**不挂**这个层，
// 由 `glass()` 退回背景模糊或不透明底。纪律是「宁可少一层质感，也不能画一块透明的洞」：
// 背景取不到 alpha 时，着色器用 `solid` 兜底，绝不返回全透明。

import { GLASS_RADIUS, glassBlurRadius, type GlassDivisor, type GlassSurfaceKind } from "./glass";

export interface GlassRefractionInput {
  readonly kind: GlassSurfaceKind;
  readonly divisor: GlassDivisor;
  readonly dark: boolean;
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
  /** 模糊核的采样数。除数越大越少：这是这个材质唯一的性能旋钮。 */
  readonly taps: number;
}

export interface GlassRefractionPlan {
  /** 直接交给 `<Shader source>` 的 WGSL。 */
  readonly source: string;
  /** 交给 `<Shader uniforms>` 的值，键必须与 `struct Uniforms` 的成员一一对应。 */
  readonly uniforms: Readonly<Record<string, number | string>>;
  /** 交给 `<Shader maxSampleOffset>`：模糊与位移都要采样到盒子外面。 */
  readonly maxSampleOffset: number;
}

/** 每个表面类型的默认折射强度（点）：越大的面，边缘透镜要越宽才看得出来。 */
const REFRACT_POINTS: Readonly<Record<GlassSurfaceKind, number>> = {
  key: 7,
  bar: 9,
  // 内容卡片（`panel`）铺满整列，边缘紧贴布局线，位移会把邻居的内容折进来——
  // 那不是玻璃，那是错位。所以面板不画折射，只保留模糊层。
  panel: 0,
  sheet: 12,
};

/** 模糊核采样数：1× 24、2× 16、4× 10。因平坦中段不做三通道重复采样，总纹理读取反而低于旧版 12×3。 */
const TAPS_BY_DIVISOR: Readonly<Record<GlassDivisor, number>> = { 1: 24, 2: 16, 4: 10 };

/**
 * 色散强度：仅在最外缘（`edge = t²`）生效，约 1px 左右彩边，
 * 既能体现真实厚玻璃棱镜感，又不至于出现三色分离的故障感。
 */
const ABERRATION = 0.1;

/**
 * 单 pass 螺旋核的有效模糊上限（点）。
 *
 * CSS `backdropFilter` 是双 pass 可分离高斯，半径 30px 也平滑；单 pass 24-tap 螺旋核
 * 半径过大时，高对比文字会分裂成离散重影。按 0.5× 收敛并夹在 `[2, 14]`，同时配合
 * 高斯径向权重，既保持液态玻璃的通透度，又彻底消除文字重影。
 */
function shaderBlurRadius(blur: number): number {
  if (!Number.isFinite(blur) || blur <= 0) return 2;
  return clamp(Math.round(blur * 0.5), 2, 14);
}

/**
 * 折射层的 WGSL。
 *
 * 结构：先按圆角矩形 SDF 算「到边缘的距离」，再依次做
 * ① 采样背景（螺旋核模糊 + 边缘位移 + 三通道色散）
 * ② 压上玻璃色与实色兜底
 * ③ 叠顶部镜面与上下内描边
 * ④ 叠按下 / 选中色
 * ⑤ 用 SDF 裁出圆角并做一像素抗锯齿。
 *
 * 所有偏移都在**点**上算，再除以 `nsh.size` 换成 uv——这样同一个材质在 1× / 2× /
 * 3× 屏上的观感一致，不会因为像素密度不同而厚薄不一。
 *
 * 采样次数是重点：每个 tap 只调 3 次 `sample_backdrop`（R、G、B 各一次，alpha 取
 * 中间那次），不是 4 次。12 个 tap 就是 36 次采样，除数 4 时降到 18 次。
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

// 一束黄金角螺旋核（Vogel disk）：采样数少时比十字核更无方向性条纹。
fn spiral_offset(i: f32, n: f32, radius: f32, phase: f32) -> vec3f {
  let angle = i * 2.39996323 + phase;
  let rn = sqrt((i + 0.5) / max(n, 1.0));
  let dist = rn * radius;
  return vec3f(cos(angle) * dist, sin(angle) * dist, rn);
}

// 轻量交错梯度噪声（IGN）：把有限采样的离散重影打散成均匀柔焦。
fn ign_phase(pixel: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(pixel, vec2f(0.06711056, 0.00583715)))) * 6.2831853;
}

fn boost_saturation(rgb: vec3f, amount: f32) -> vec3f {
  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3f(luma), rgb, amount), vec3f(0.0), vec3f(1.0));
}

// 背景采样：高斯加权螺旋核模糊 + 边缘位移 + 色散。返回**直通 alpha** 的平均色。
// 中段色散为 0 时只采一次（省掉 2/3 纹理读取）；通道采样落在窗口外时回退到中心通道，
// 避免窗口底边出现暗青色镶边。
fn sample_glass(center: vec2f, shift_uv: vec2f, blur_points: f32, size: vec2f, dispersion: f32, phase: f32) -> vec4f {
  let n = clamp(uniforms.taps, 1.0, 32.0);
  let has_disp = dispersion > 0.001;
  let shift_r = shift_uv * (1.0 + dispersion);
  let shift_b = shift_uv * (1.0 - dispersion);
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i = 0.0; i < 32.0; i = i + 1.0) {
    if (i >= n) { break; }
    let s = spiral_offset(i, n, blur_points, phase);
    let o = s.xy / size;
    // 高斯径向权重：中心权重高、外圈平滑衰减，消除硬边缘散景与重影。
    let w = exp(-2.2 * s.z * s.z);
    let m = sample_backdrop(center + o + shift_uv);
    let wa = w * m.a;
    if (has_disp) {
      let rs = sample_backdrop(center + o * (1.0 + dispersion) + shift_r);
      let bs = sample_backdrop(center + o * (1.0 - dispersion) + shift_b);
      let rc = select(m.r, rs.r, rs.a > 0.001);
      let bc = select(m.b, bs.b, bs.a > 0.001);
      acc = acc + vec4f(rc * wa, m.g * wa, bc * wa, wa);
    } else {
      acc = acc + vec4f(m.rgb * wa, wa);
    }
    wsum = wsum + w;
  }
  if (acc.a <= 0.0001 || wsum <= 0.0001) {
    return vec4f(0.0);
  }
  return vec4f(acc.rgb / acc.a, acc.a / wsum);
}

fn shade(uv: vec2f) -> vec4f {
  let size = max(nsh.size, vec2f(1.0));
  let ext = size * 0.5;
  let r = clamp(uniforms.radius, 0.0, min(ext.x, ext.y));
  let p = (uv - 0.5) * size;

  let d = sdf_round_box(p, ext, r);

  // 圆角外侧与 overflow 区域一律透明，抗锯齿宽度随显示缩放走。
  let aa = 0.75 / max(nsh.scale, 1.0);
  let mask = 1.0 - smoothstep(-aa, aa, d);
  if (mask <= 0.0) {
    return vec4f(0.0);
  }

  // 边缘透镜位移：沿 SDF 外法线做平滑二次衰减，内侧斜率为 0，无折痕接缝。
  let band = max(uniforms.refract * 2.0, 1.0);
  let t = clamp(1.0 - (-d) / band, 0.0, 1.0);
  let edge = t * t;
  let outward = sdf_round_box_normal(p, ext, r) * uniforms.refract * edge;
  let shift = outward / size;
  let dispersion = uniforms.aberration * edge;

  let phase = ign_phase(uv * size * max(nsh.scale, 1.0));
  let behind = sample_glass(uv, shift, uniforms.blur, size, dispersion, phase);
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
 * 纯函数：同样的输入永远给同样的 WGSL 与 uniforms，测试可以逐项断言
 * （`tests/glass-refraction.test.mjs`）。`taps` 与 `maxSampleOffset` 是性能契约：
 * `maxSampleOffset` 必须覆盖「模糊半径 + 折射位移」，否则边缘会采样到图外被当成透明。
 */
export function glassRefractionPlan(input: GlassRefractionInput): GlassRefractionPlan {
  const radius = clamp(input.radius, 0, 64);
  const rawBlur = input.blur > 0 ? input.blur : glassBlurRadius(GLASS_RADIUS[input.kind], input.divisor);
  const blur = shaderBlurRadius(rawBlur);
  const refract = clamp(input.refract, 0, 24);
  const taps = clamp(input.taps > 0 ? input.taps : refractionTaps(input.divisor), 1, 32);
  const aberration = clamp(input.aberration, 0, 0.5);
  return {
    source: GLASS_REFRACTION_WGSL,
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
    // 覆盖色散后的模糊半径 + 折射位移，再留 2pt 抗锯齿余量。
    maxSampleOffset: Math.ceil((blur + refract) * (1 + aberration) + 2),
  };
}

/** 该表面类型的默认折射强度（点）。`panel` 为 0：内容卡片不画折射。 */
export function refractionFor(kind: GlassSurfaceKind): number {
  return REFRACT_POINTS[kind] ?? 0;
}

/** 除数 → 采样数。设置页脚注把它写出来，用户可以自己权衡。 */
export function refractionTaps(divisor: GlassDivisor): number {
  return TAPS_BY_DIVISOR[divisor] ?? 16;
}

/** 色散强度。设置页将来可调时不改测试。 */
export function defaultAberration(): number {
  return ABERRATION;
}

// 液态玻璃折射层的 WGSL 源码（从 glassShader.ts 拆出，守住单文件 600 行预算）。
// 参数与接线见 glassShader.ts 的 glassRefractionPlan。

/**
 * 大容器折射衰减（方案 A）。
 *
 * 固定折射为 10.6pt 带宽 / 16.7pt 位移时，位移大于带宽会让边缘采样在带内折返，
 * 大容器长长的直边会露出约 1.8× 的背景放大。短边 ≤ 62pt 的圆键 / 胶囊保持原值；
 * 短边从 62pt 到 140pt 平滑衰减：位移压到 `band × 0.2`（约 2.12pt），
 * `depthEffect` 同时降到 25%，避免大 Sheet / 工具栏上出现放大的边缘带。
 */
export const GLASS_LARGE_MIN_DIM_START = 62;
export const GLASS_LARGE_MIN_DIM_END = 140;
export const GLASS_LARGE_AMOUNT_RATIO = 0.2;
export const GLASS_LARGE_DEPTH_SCALE = 0.25;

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
  rimAmbient: f32,
  innerBlur: f32,
  innerOffset: f32,
  refractBand: f32,
  refractAmount: f32,
  refractHeightRatio: f32,
  refractAmountRatio: f32,
  depthEffect: f32,
  tintMode: f32,
  gravitySheen: f32,
  blurPass: f32,
  light0: vec4f,
  light1: vec4f,
  lightBleed: vec4f,
  emitLight: vec4f,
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

// 逆 Hermite smoothstep 距离衰减：(1 - t)²(1 + 2t)。
fn inv_hermite(dist: f32, radius: f32) -> f32 {
  if (radius <= 0.001) { return 0.0; }
  let t = clamp(dist / radius, 0.0, 1.0);
  let inv = 1.0 - t;
  return inv * inv * (1.0 + 2.0 * t);
}

// Kimi / AI-Bulter 圆弧折射映射：circleMap(x) = 1 - sqrt(1 - x²)。
fn circle_map(x: f32) -> f32 {
  let c = clamp(x, 0.0, 1.0);
  return 1.0 - sqrt(max(0.0, 1.0 - c * c));
}

fn shade(uv: vec2f) -> vec4f {
  let size = max(nsh.size, vec2f(1.0));
  let inv_size = vec2f(1.0) / size;
  let ext = size * 0.5;
  let min_dim = min(size.x, size.y);
  let max_r = min_dim * 0.5;
  let r = clamp(uniforms.radius, 0.0, max_r);
  let p = (uv - 0.5) * size;

  let d = sdf_round_box(p, ext, r);

  // 圆角外侧一律透明，抗锯齿宽度随实际渲染缩放走。
  let eff_scale = max(nsh.scale, 1.0);
  let aa = 0.75 / eff_scale;
  let mask = 1.0 - smoothstep(-aa, aa, d);
  if (mask <= 0.0) {
    return vec4f(0.0);
  }

  // 凸透镜向内折射：
  // 1. 固定点值（refractBand / refractAmount，当前统一为 10.6pt / 16.7pt）优先；
  // 2. 否则走 AI-Bulter 精确比例公式（refractHeightRatio / refractAmountRatio × minDim）；
  // 两条都配合 circleMap + depthEffect，采样点严格向内弯曲，不越出元素边界；
  // 3. 都未传时回退到定长 refract 兼容路径。
  var shift = vec2f(0.0);
  var band_px = 0.0;
  var amount_px = 0.0;
  var large_t = 0.0;
  if (uniforms.refractBand > 0.0 && uniforms.refractAmount > 0.0) {
    band_px = uniforms.refractBand;
    amount_px = uniforms.refractAmount;
    // 短边 > 62pt 开始衰减：位移从固定值平滑压到 band * 0.2，避免带内折返放大。
    large_t = smoothstep(${GLASS_LARGE_MIN_DIM_START.toFixed(1)}, ${GLASS_LARGE_MIN_DIM_END.toFixed(1)}, min_dim);
    amount_px = mix(amount_px, min(amount_px, band_px * ${GLASS_LARGE_AMOUNT_RATIO.toFixed(3)}), large_t);
  } else if (uniforms.refractHeightRatio > 0.0 && uniforms.refractAmountRatio > 0.0) {
    band_px = max(1.0, uniforms.refractHeightRatio * min_dim);
    amount_px = max(0.0, uniforms.refractAmountRatio * min_dim);
  }
  if (band_px > 0.0 && amount_px > 0.0) {
    let band = band_px;
    let amount = amount_px;
    if (-d < band) {
      let clamped_sd = min(d, 0.0);
      let edge_progress = clamp(1.0 - (-clamped_sd) / band, 0.0, 1.0);
      let norm_d = circle_map(edge_progress);
      let grad_r = min(r * 1.5, max_r);
      var g = sdf_round_box_normal(p, ext, grad_r);
      let depth = mix(uniforms.depthEffect, uniforms.depthEffect * ${GLASS_LARGE_DEPTH_SCALE.toFixed(3)}, large_t);
      if (depth != 0.0) {
        let c_len = length(p);
        if (c_len > 1e-4) {
          g = g + depth * (p / c_len);
        }
      }
      let g_len = length(g);
      if (g_len > 1e-6) {
        g = g / g_len;
      } else {
        g = vec2f(0.0);
      }
      shift = (-g * amount * norm_d) * inv_size;
    }
  } else if (uniforms.refract > 0.0) {
    let band = select(max(uniforms.refract * 2.0, 1.0), uniforms.refractBand, uniforms.refractBand > 0.0);
    let t = clamp(1.0 - (-d) / band, 0.0, 1.0);
    let edge = t * t;
    let inward = -sdf_round_box_normal(p, ext, r) * uniforms.refract * edge;
    shift = inward * inv_size;
  }

  let uv_min = vec2f(0.5) / max(size * eff_scale, vec2f(1.0));
  let uv_max = vec2f(1.0) - uv_min;
  // 两条路：
  //  · blurPass = 1：底下已经有一层 backdropFilter 做过真高斯，这里只做折射位移与单次饱和提振；
  //  · blurPass = 0：平台没有 backdropFilter（如 Android 12 以下或共享采图），退回自撒采样盘。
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
  // 深色柔和内阴影（inset 0 4px 24px rgba(0,0,0,0.10)）画在染色之前，属于玻璃体块暗角。
  if (uniforms.innerBlur > 2.5 && uniforms.inner.a > 0.001) {
    let ds = sdf_round_box(p - vec2f(0.0, uniforms.innerOffset), ext, r);
    let g = exp(-(ds * ds) / max(2.0 * uniforms.innerBlur * uniforms.innerBlur, 0.001));
    under = mix(under, uniforms.inner.rgb, g * uniforms.inner.a);
  }

  // 着色层：tintMode = 0 均匀/轻着色，tintMode = 1 垂直三段渐变（1.0 → 0.6/0.35 → 0.0）。
  var tint_alpha = uniforms.tint.a;
  if (uniforms.tintMode > 0.5) {
    let mid_factor = select(0.6, 0.35, uniforms.dark > 0.5);
    let grad = select(
      mix(mid_factor, 0.0, clamp((uv.y - 0.5) * 2.0, 0.0, 1.0)),
      mix(1.0, mid_factor, clamp(uv.y * 2.0, 0.0, 1.0)),
      uv.y <= 0.5,
    );
    tint_alpha = tint_alpha * grad;
  }
  var surface = mix(under, uniforms.tint.rgb, tint_alpha);

  // 浅色顶部 1–2px 极轻内高光（AI-Bulter buildGlassShadow: inset 0 1px 2px rgb(255 255 255 / 0.22)）。
  if (uniforms.dark < 0.5 && uniforms.innerBlur > 0.0 && uniforms.innerBlur <= 2.5 && uniforms.inner.a > 0.001) {
    let top_bevel = 1.0 - smoothstep(0.0, max(uniforms.innerBlur, 1.0), p.y + ext.y);
    surface = mix(surface, uniforms.inner.rgb, top_bevel * uniforms.inner.a);
  }

  // AI-Bulter card 专属顶部 22px 重力渐变柔光（仅浅色，opacity 0.55）；capsule 不叠此层，保持清透。
  if (uniforms.gravitySheen > 0.5 && uniforms.dark < 0.5) {
    let y_px = uv.y * size.y;
    let sheen_h = min(22.0, size.y);
    if (y_px < sheen_h) {
      let u = clamp(y_px / max(sheen_h, 1.0), 0.0, 1.0);
      let gs_rgb = mix(vec3f(0.992, 0.992, 0.992), vec3f(0.933, 0.933, 0.976), sin(u * 3.1415926));
      let gs_a = 0.55 * 0.85 * pow(1.0 - u, 1.45);
      surface = mix(surface, gs_rgb, gs_a);
    }
  } else if (uniforms.sheen.a > 0.001) {
    let sheen = uniforms.sheen.a * (1.0 - smoothstep(0.0, 0.56, uv.y));
    surface = mix(surface, uniforms.sheen.rgb, sheen);
  }

  // 方向性 1px 高光描边（AI-Bulter: -40° / falloff 3.0 / ambient 单侧顶偏置 / 1 logical px）。
  if (uniforms.rimFalloff > 0.5) {
    let dir = vec2f(cos(radians(uniforms.rimAngle)), sin(radians(uniforms.rimAngle)));
    let nrm = sdf_round_box_normal(p, ext, r);
    var spec = pow(abs(dot(nrm, dir)), uniforms.rimFalloff);
    if (uniforms.rimAmbient > 0.5) {
      let top_bias = select(1.0 - 0.52 * nrm.y, 1.0, nrm.y <= 0.0);
      spec = spec * top_bias;
    }
    let ring = 1.0 - smoothstep(max(0.0, 1.0 - aa), 1.0 + aa, -d);
    let rim_a = clamp(
      uniforms.rimBottom.a + (uniforms.rimTop.a - uniforms.rimBottom.a) * spec,
      0.0,
      1.0,
    );
    surface = mix(surface, uniforms.rimTop.rgb, ring * rim_a);
  } else {
    let rim = 1.0 - smoothstep(0.0, 1.25, -d);
    let side_span = max(r, 1.0);
    let top_side = 1.0 - smoothstep(0.0, side_span, p.y + ext.y);
    let bottom_side = 1.0 - smoothstep(0.0, side_span, ext.y - p.y);
    surface = mix(surface, uniforms.rimBottom.rgb, rim * 0.25 * uniforms.rimBottom.a);
    surface = mix(surface, uniforms.rimTop.rgb, rim * top_side * uniforms.rimTop.a);
    surface = mix(surface, uniforms.rimBottom.rgb, rim * bottom_side * uniforms.rimBottom.a);
  }

  // 按下 / 选中态。
  surface = mix(surface, uniforms.press.rgb, uniforms.press.a * clamp(uniforms.pressAmount, 0.0, 1.0));

  // 2.5D 点光源联动：邻近边框亮环（1.5px）+ 内部柔光漫射 + 同源发射闪光。
  if (uniforms.light0.z > 0.001 || uniforms.light1.z > 0.001 || uniforms.emitLight.z > 0.001) {
    let pixel = uv * size;
    let point_ring = 1.0 - smoothstep(0.0, 1.5, -d);
    var rim_glow = 0.0;
    var bleed_glow = 0.0;
    if (uniforms.light0.z > 0.001) {
      let d0 = length(pixel - uniforms.light0.xy);
      rim_glow = rim_glow + inv_hermite(d0, uniforms.light0.w) * uniforms.light0.z;
      bleed_glow = bleed_glow + inv_hermite(d0, uniforms.lightBleed.x) * uniforms.light0.z;
    }
    if (uniforms.light1.z > 0.001) {
      let d1 = length(pixel - uniforms.light1.xy);
      rim_glow = rim_glow + inv_hermite(d1, uniforms.light1.w) * uniforms.light1.z;
      bleed_glow = bleed_glow + inv_hermite(d1, uniforms.lightBleed.y) * uniforms.light1.z;
    }
    var emit_glow = 0.0;
    if (uniforms.emitLight.z > 0.001) {
      let de = length(pixel - uniforms.emitLight.xy);
      let core = inv_hermite(de, 36.0) * uniforms.emitLight.w;
      let halo = inv_hermite(de, 120.0) * (uniforms.emitLight.w * 0.35);
      emit_glow = (core + halo) * uniforms.emitLight.z;
    }
    let rim_a = clamp(point_ring * rim_glow * uniforms.lightBleed.z, 0.0, 1.0);
    let bleed_a = clamp(bleed_glow * uniforms.lightBleed.w, 0.0, 1.0);
    let emit_a = clamp(emit_glow, 0.0, 1.0);
    // 内部漫射走 screen 混合；深色下边框与自发光走 plus-lighter 提亮。
    surface = vec3f(1.0) - (vec3f(1.0) - surface) * (1.0 - bleed_a);
    if (uniforms.dark > 0.5) {
      surface = min(surface + vec3f(rim_a + emit_a), vec3f(1.0));
    } else {
      surface = mix(surface, vec3f(1.0), clamp(rim_a + emit_a, 0.0, 1.0));
    }
  }

  return vec4f(surface, mask);
}
`;

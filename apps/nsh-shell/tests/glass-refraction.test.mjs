// 玻璃折射层与能力降级纯函数回归测试。
//
// 守住 WGSL 契约、`struct Uniforms` 键对齐、`maxSampleOffset` 上界、
// `panel` 不画折射、采样数随除数变化、滤镜语法校验（含 `px` 单位）以及三档降级矩阵。

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "..", specifier);
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const glass = await import("../src/lib/glass.ts");
const shader = await import("../src/lib/glassShader.ts");

const { GLASS_RADIUS, glassFilter, isValidGlassFilter, resolveGlassTier } = glass;
const {
  GLASS_LARGE_AMOUNT_RATIO,
  GLASS_LARGE_DEPTH_SCALE,
  GLASS_LARGE_MIN_DIM_END,
  GLASS_LARGE_MIN_DIM_START,
  GLASS_REFRACTION_WGSL,
  glassRefractionPlan,
  refractionFor,
  refractionRenderScale,
  refractionTaps,
} = shader;

function baseInput(overrides = {}) {
  return {
    kind: "bar",
    divisor: 1,
    dark: false,
    tint: "rgba(248,248,248,0.28)",
    solid: "#f4f5f7",
    press: "rgba(120,120,128,0.16)",
    pressAmount: 0,
    rimTop: "rgba(255,255,255,0.72)",
    rimBottom: "rgba(0,0,0,0.1)",
    sheen: "rgba(255,255,255,0.58)",
    radius: 24,
    blur: GLASS_RADIUS.bar,
    refract: refractionFor("bar"),
    taps: refractionTaps(1),
    ...overrides,
  };
}

test("WGSL 满足 NSH 入口签名，仅读取 sample_backdrop，使用预计算 Vogel 盘、circle_map 与向内折射", () => {
  assert.ok(GLASS_REFRACTION_WGSL.includes("fn shade(uv: vec2f) -> vec4f"));
  assert.ok(GLASS_REFRACTION_WGSL.includes("sample_backdrop("));
  assert.ok(!GLASS_REFRACTION_WGSL.includes("sample_content("));
  assert.ok(GLASS_REFRACTION_WGSL.includes("sdf_round_box_normal("));
  assert.ok(GLASS_REFRACTION_WGSL.includes("fn circle_map("), "必须包含 AI-Bulter 精确圆弧折射映射 circle_map");
  assert.ok(GLASS_REFRACTION_WGSL.includes("refractHeightRatio"), "必须支持按短边比例计算折射带");
  assert.ok(GLASS_REFRACTION_WGSL.includes("depthEffect"), "必须支持径向深度透镜偏置 depthEffect");
  assert.ok(GLASS_REFRACTION_WGSL.includes("VOGEL_32"), "采样盘必须是 32 点：12 点在 16pt 核上会出颗粒");
  assert.ok(GLASS_REFRACTION_WGSL.includes("-sdf_round_box_normal("));
});

test("折射层无色散：WGSL 不采样红 / 蓝偏移，plan 里没有色散旋钮", () => {
  assert.ok(!GLASS_REFRACTION_WGSL.includes("dispersion"), "着色器里不应再有色散采样");
  assert.ok(!GLASS_REFRACTION_WGSL.includes("aberration"), "不应再有 aberration uniform");
  assert.ok(!GLASS_REFRACTION_WGSL.includes("select(rgb.r"), "不应再按 RGB 通道分离采样结果");
  const plan = glassRefractionPlan(baseInput());
  assert.equal("aberration" in plan.uniforms, false);
  // 色散原本在边缘额外加 2 次采样：删掉后边缘读取只剩模糊核本身（12 / 8 / 5）。
  assert.equal(refractionTaps(1) + 2, 14);
});

test("glassRefractionPlan 的 uniform 键与 WGSL struct Uniforms 成员一一对应", () => {
  const match = GLASS_REFRACTION_WGSL.match(/struct\s+Uniforms\s*\{([\s\S]*?)\}/u);
  assert.ok(match !== null, "缺少 struct Uniforms");
  const fields = match[1]
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/u, "").trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split(":")[0].trim())
    .sort();
  const plan = glassRefractionPlan(baseInput());
  assert.deepEqual(Object.keys(plan.uniforms).sort(), fields);
  assert.equal(plan.source, GLASS_REFRACTION_WGSL);
});

test("panel 不画折射；key / bar / sheet 的默认折射强度递增", () => {
  assert.equal(refractionFor("panel"), 0);
  assert.ok(refractionFor("key") > 0);
  assert.ok(refractionFor("bar") > refractionFor("key"));
  assert.ok(refractionFor("sheet") > refractionFor("bar"));
});

test("采样数与 renderScale 随除数单调下降，且向内折射无需盒外扩框（maxSampleOffset = 0）", () => {
  assert.equal(refractionTaps(1), 12);
  assert.equal(refractionTaps(2), 8);
  assert.equal(refractionTaps(4), 5);

  const p1 = glassRefractionPlan(baseInput({ divisor: 1, blur: 0, taps: 0 }));
  const p2 = glassRefractionPlan(baseInput({ divisor: 2, blur: 0, taps: 0 }));
  const p4 = glassRefractionPlan(baseInput({ divisor: 4, blur: 0, taps: 0 }));

  assert.equal(p1.uniforms.taps, 12);
  assert.equal(p2.uniforms.taps, 8);
  assert.equal(p4.uniforms.taps, 5);
  assert.equal(p1.maxSampleOffset, 0);
  assert.equal(p2.maxSampleOffset, 0);
  assert.equal(p4.maxSampleOffset, 0);

  // 桌面与移动端 renderScale 均随除数单调下降，且移动端更省像素。
  assert.ok(p1.renderScale > p2.renderScale);
  assert.ok(p2.renderScale > p4.renderScale);
  assert.ok(refractionRenderScale(1, true) < refractionRenderScale(1, false));
  assert.ok(refractionRenderScale(2, true) < refractionRenderScale(2, false));
  assert.ok(refractionRenderScale(4, true) < refractionRenderScale(4, false));
  for (const mobile of [false, true]) {
    for (const d of [1, 2, 4]) {
      const s = refractionRenderScale(d, mobile);
      assert.ok(s > 0 && s <= 1, `renderScale 越界: ${s}`);
    }
  }
});

test("isValidGlassFilter 接受 glassFilter 生成的全部滤镜串（含 px 单位）并拒绝未知函数", () => {
  for (const tier of ["blur", "liquid"]) {
    for (const divisor of [1, 2, 4]) {
      for (const dark of [false, true]) {
        const filter = glassFilter(tier, 24, divisor, dark);
        assert.equal(typeof filter, "string");
        assert.ok(isValidGlassFilter(filter), `应接受滤镜串：${filter}`);
      }
    }
  }
  assert.equal(isValidGlassFilter(""), false);
  assert.equal(isValidGlassFilter("drop-shadow(0 0 4px red)"), false);
  assert.equal(isValidGlassFilter("blur(12em)"), false);
});

test("resolveGlassTier 覆盖三档 × 背景滤镜 × 折射着色器完整降级矩阵", () => {
  assert.equal(resolveGlassTier("low", true, true), "opaque");
  assert.equal(resolveGlassTier("low", false, false), "opaque");

  assert.equal(resolveGlassTier("medium", true, true), "blur");
  assert.equal(resolveGlassTier("medium", true, false), "blur");
  assert.equal(resolveGlassTier("medium", false, true), "opaque");
  assert.equal(resolveGlassTier("medium", false, false), "opaque");

  assert.equal(resolveGlassTier("high", true, true), "liquid");
  assert.equal(resolveGlassTier("high", true, false), "blur");
  assert.equal(resolveGlassTier("high", false, true), "liquid");
  assert.equal(resolveGlassTier("high", false, false), "opaque");
});

test("胶囊折射层（AI-Bulter capsule 预设）：-40°/3.0 方向性高光、0.24/0.38 折射、depthEffect 1.0、4px 轻模糊", () => {
  const plan = glassRefractionPlan(
    baseInput({
      kind: "pill",
      refract: refractionFor("pill"),
      blur: GLASS_RADIUS.pill,
      sat: 1.5,
      rimAngle: -40,
      rimFalloff: 3,
      rimAmbient: true,
      innerColor: "rgba(0,0,0,0.1)",
      innerBlur: 24,
      innerOffset: 4,
      blurScale: 1.0,
      blurMax: 16,
      renderScale: 1.0,
      refractHeightRatio: 0.24,
      refractAmountRatio: 0.38,
      depthEffect: 1.0,
      gravitySheen: false,
    }),
  );
  assert.equal(plan.uniforms.blur, 4, "AI-Bulter capsule 预设模糊半径为 4px");
  assert.equal(plan.uniforms.refractHeightRatio, 0.24);
  assert.equal(plan.uniforms.refractAmountRatio, 0.38);
  assert.equal(plan.uniforms.depthEffect, 1.0);
  assert.equal(plan.uniforms.gravitySheen, 0, "capsule 不叠顶部重力光泽");
  assert.equal(plan.uniforms.sat, 1.5);
  assert.equal(plan.uniforms.rimAngle, -40);
  assert.equal(plan.uniforms.rimFalloff, 3);
  assert.equal(plan.uniforms.rimAmbient, 1);
  assert.equal(plan.uniforms.innerBlur, 24);
  assert.equal(plan.uniforms.innerOffset, 4);
  assert.equal(plan.uniforms.inner, "rgba(0,0,0,0.1)");
  assert.equal(plan.maxSampleOffset, 0, "向内折射不该回退成盒外扩框");
});

test("通用表面不传比例参数时，保留通用路径兼容默认值", () => {
  const plan = glassRefractionPlan(baseInput());
  assert.equal(plan.uniforms.rimFalloff, 0, "0 = 走通用「上亮下暗」内描边分支");
  assert.equal(plan.uniforms.innerBlur, 0, "0 = 不画内阴影");
  assert.equal(plan.uniforms.sat, 0, "0 = 用 mix(1.45,1.25,dark)");
  assert.equal(plan.uniforms.inner, "rgba(0,0,0,0)");
  assert.equal(plan.uniforms.refractBand, 0, "0 = 沿用 refracted*2 的老口径");
  assert.equal(plan.uniforms.refractAmount, 0);
  assert.equal(plan.uniforms.refractHeightRatio, 0);
  assert.equal(plan.uniforms.refractAmountRatio, 0);
  assert.equal(plan.uniforms.gravitySheen, 0);
});

test("固定折射参数（10.6pt 带宽 / 16.7pt 位移）优先于短边比例参数", () => {
  const plan = glassRefractionPlan(
    baseInput({
      kind: "sheet",
      refractBand: 10.6,
      refractAmount: 16.7,
      refractHeightRatio: 0.24,
      refractAmountRatio: 0.38,
    }),
  );
  assert.equal(plan.uniforms.refractBand, 10.6);
  assert.equal(plan.uniforms.refractAmount, 16.7);
  assert.ok(
    GLASS_REFRACTION_WGSL.includes("uniforms.refractBand > 0.0 && uniforms.refractAmount > 0.0"),
    "WGSL 必须让固定点值分支优先于比例分支",
  );
  assert.ok(GLASS_REFRACTION_WGSL.includes("band_px = uniforms.refractBand"));
  assert.ok(GLASS_REFRACTION_WGSL.includes("amount_px = uniforms.refractAmount"));
});

test("大容器衰减（方案 A）：短边 >62pt 平滑把位移压到 band*0.2，depthEffect 降到 25%", () => {
  assert.equal(GLASS_LARGE_MIN_DIM_START, 62);
  assert.equal(GLASS_LARGE_MIN_DIM_END, 140);
  assert.equal(GLASS_LARGE_AMOUNT_RATIO, 0.2);
  assert.equal(GLASS_LARGE_DEPTH_SCALE, 0.25);
  assert.ok(GLASS_REFRACTION_WGSL.includes("smoothstep(62.0, 140.0, min_dim)"));
  assert.ok(GLASS_REFRACTION_WGSL.includes("band_px * 0.200"));
  assert.ok(GLASS_REFRACTION_WGSL.includes("uniforms.depthEffect * 0.250"));
});

test("真高斯路径：blurPass=1 时只留 1 次采样，且不再走自撒盘", () => {
  const plan = glassRefractionPlan(
    baseInput({ kind: "pill", refract: refractionFor("pill"), blurPass: true, taps: 1 }),
  );
  assert.equal(plan.uniforms.blurPass, 1);
  assert.equal(plan.uniforms.taps, 1, "背景已经模糊好，只差一次位移采样");
  assert.ok(GLASS_REFRACTION_WGSL.includes("uniforms.blurPass > 0.5"));
  assert.ok(
    GLASS_REFRACTION_WGSL.includes("behind = sample_backdrop(clamp(uv + shift"),
    "真高斯档必须直接采背景，不能进采样盘",
  );
});

test("没有 backdropFilter 的平台：blurPass=0，退回 32 点自撒盘", () => {
  const plan = glassRefractionPlan(baseInput({ kind: "bar", blurPass: false }));
  assert.equal(plan.uniforms.blurPass, 0);
  assert.equal(plan.uniforms.taps, refractionTaps(1));
});

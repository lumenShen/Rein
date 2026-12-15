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
const { GLASS_REFRACTION_WGSL, defaultAberration, glassRefractionPlan, refractionFor, refractionTaps } = shader;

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
    aberration: defaultAberration(),
    taps: refractionTaps(1),
    ...overrides,
  };
}

test("WGSL 满足 NSH 入口签名，仅读取 sample_backdrop（不回读子节点 sample_content）", () => {
  assert.ok(GLASS_REFRACTION_WGSL.includes("fn shade(uv: vec2f) -> vec4f"));
  assert.ok(GLASS_REFRACTION_WGSL.includes("sample_backdrop("));
  assert.ok(!GLASS_REFRACTION_WGSL.includes("sample_content("));
  assert.ok(GLASS_REFRACTION_WGSL.includes("sdf_round_box_normal("));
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

test("采样数与 maxSampleOffset 随除数单调下降且覆盖色散后最大偏移", () => {
  assert.equal(refractionTaps(1), 24);
  assert.equal(refractionTaps(2), 16);
  assert.equal(refractionTaps(4), 10);

  const p1 = glassRefractionPlan(baseInput({ divisor: 1, blur: 0, taps: 0 }));
  const p2 = glassRefractionPlan(baseInput({ divisor: 2, blur: 0, taps: 0 }));
  const p4 = glassRefractionPlan(baseInput({ divisor: 4, blur: 0, taps: 0 }));

  assert.equal(p1.uniforms.taps, 24);
  assert.equal(p2.uniforms.taps, 16);
  assert.equal(p4.uniforms.taps, 10);
  assert.ok(p1.maxSampleOffset > p2.maxSampleOffset);
  assert.ok(p2.maxSampleOffset > p4.maxSampleOffset);

  for (const plan of [p1, p2, p4]) {
    const blur = Number(plan.uniforms.blur);
    const refract = Number(plan.uniforms.refract);
    const aberration = Number(plan.uniforms.aberration);
    assert.ok(plan.maxSampleOffset >= (blur + refract) * (1 + aberration));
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

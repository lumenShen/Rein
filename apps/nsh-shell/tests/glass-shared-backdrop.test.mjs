// 外壳玻璃「共用背景采图」的 JS 契约（docs/performance.md §17）。
//
// 高画质（液态玻璃）在 120 Hz 手机上掉帧的根因是每个玻璃面每帧各自在 Java 里
// 拍一张背景：一屏 6–10 个面 = 6–10 次 GPU 往返 + CPU 回读（高档滚动 26.8–38.6 ms
// UI 线程，而低档同树只要 1 ms）。修复不让画质降档，而是：
// - 整条外壳有一个透明采图提供者（GLASS_CAPTURE_PROVIDER_WGSL）；
// - 外壳玻璃面的着色器只追加一个标记注释（GLASS_CAPTURE_CONSUMER_MARK），
//   原生端认出后不再让 Java 为它单独拍图，改从提供者那张图里切出各自的矩形。
//
// 这里钉住标记与着色器本身逐字不变（观感不能变）。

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
    return nextResolve(specifier);
  },
});

const shader = await import("../src/lib/glassShader.ts");
const {
  GLASS_CAPTURE_CONSUMER_MARK,
  GLASS_CAPTURE_PROVIDER_WGSL,
  GLASS_REFRACTION_WGSL,
  glassCaptureConsumerMark,
  glassCaptureProviderWgsl,
  glassRefractionPlan,
  refractionFor,
  refractionTaps,
} = shader;

function baseInput(overrides = {}) {
  return {
    kind: "bar",
    divisor: 4,
    dark: false,
    tint: "rgba(248,248,248,0.28)",
    solid: "#f4f5f7",
    press: "rgba(120,120,128,0.16)",
    pressAmount: 0,
    rimTop: "rgba(255,255,255,0.72)",
    rimBottom: "rgba(0,0,0,0.1)",
    sheen: "rgba(255,255,255,0.58)",
    radius: 24,
    blur: 10,
    refract: refractionFor("bar"),
    taps: refractionTaps(4),
    ...overrides,
  };
}

test("共享背景采图只追加标记注释：同一折射着色器、同一套参数，观感不变", () => {
  const normal = glassRefractionPlan(baseInput({ sharedBackdrop: false }));
  const shared = glassRefractionPlan(baseInput({ sharedBackdrop: true }));

  assert.equal(normal.source, GLASS_REFRACTION_WGSL);
  assert.equal(shared.source, GLASS_REFRACTION_WGSL + "\n" + GLASS_CAPTURE_CONSUMER_MARK + "\n");
  assert.equal(GLASS_CAPTURE_CONSUMER_MARK, "// nsh:capture-consumer");
  assert.deepEqual(shared.uniforms, normal.uniforms);
  assert.equal(shared.renderScale, normal.renderScale);
  assert.equal(shared.maxSampleOffset, normal.maxSampleOffset);
});

test("采图提供者读取背景但输出完全透明", () => {
  assert.match(GLASS_CAPTURE_PROVIDER_WGSL, /\/\/ nsh:capture-provider/u);
  assert.match(GLASS_CAPTURE_PROVIDER_WGSL, /fn shade\(uv: vec2f\) -> vec4f/u);
  assert.match(GLASS_CAPTURE_PROVIDER_WGSL, /sample_backdrop\(uv\)/u);
  assert.match(GLASS_CAPTURE_PROVIDER_WGSL, /vec4f\(b\.r \* 0\.0, b\.g \* 0\.0, b\.b \* 0\.0, b\.a \* 0\.0\)/u);
});

test("captureGroup 隔离标记只追加分组后缀，不改变着色器参数与输出", () => {
  const shellPlan = glassRefractionPlan(baseInput({ sharedBackdrop: true }));
  const scopedPlan = glassRefractionPlan(
    baseInput({ sharedBackdrop: true, captureGroup: "exercise-library" }),
  );
  const blankGroupPlan = glassRefractionPlan(
    baseInput({ sharedBackdrop: true, captureGroup: "   " }),
  );

  assert.equal(glassCaptureConsumerMark(), "// nsh:capture-consumer");
  assert.equal(glassCaptureConsumerMark("exercise-library"), "// nsh:capture-consumer:exercise-library");
  assert.equal(blankGroupPlan.source, shellPlan.source);
  assert.equal(
    scopedPlan.source,
    GLASS_REFRACTION_WGSL + "\n// nsh:capture-consumer:exercise-library\n",
  );
  assert.deepEqual(scopedPlan.uniforms, shellPlan.uniforms);
  assert.equal(scopedPlan.renderScale, shellPlan.renderScale);

  const scopedProvider = glassCaptureProviderWgsl("exercise-library");
  assert.equal(glassCaptureProviderWgsl(), GLASS_CAPTURE_PROVIDER_WGSL);
  assert.equal(glassCaptureProviderWgsl("  "), GLASS_CAPTURE_PROVIDER_WGSL);
  assert.match(scopedProvider, /^\/\/ nsh:capture-provider:exercise-library\r?\n/u);
  assert.match(scopedProvider, /sample_backdrop\(uv\)/u);
  assert.match(scopedProvider, /vec4f\(b\.r \* 0\.0, b\.g \* 0\.0, b\.b \* 0\.0, b\.a \* 0\.0\)/u);
});

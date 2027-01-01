// 玻璃材质引擎的回归测试。
//
// 这个文件守两类东西：
//
// 1. **档位语义**。低档必须是不透明实色、中档必须有滤镜但没有镜面、高档两者都有。
//    以前「关掉模糊」是一行按平台的三元表达式，肉眼看不出它坏了；现在三档就是三份
//    断言，谁把 `low` 改成半透明，这里立刻红。
// 2. **光泽的亮度关系**。光泽是一白一暗两条边，压在浅色主体上很容易白上白、
//    压在近黑主体上黑上看不见。这些是「肉眼很难复检」的数值，只能由测试守：
//    上缘一定比底色亮、下缘一定比底色暗、所有透明度落在 [0.06, 0.82]。
//
// 测试直接 import `src/lib/glass.ts`：它不依赖 NSH 运行时（`theme.ts` 依赖
// `colorScheme()`，所以那个测试只能读源码）。

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
const contrast = await import("../src/lib/contrast.ts");

const {
  GLASS_RADIUS,
  coerceDivisor,
  divisorFromChoiceId,
  frameRimShadow,
  frameShadow,
  glassBlurRadius,
  glassFilter,
  glassSurface,
  glassTierFor,
  glossTone,
  parseGlassPreferences,
  qualityFromChoiceId,
  resolveTintColor,
  serializeGlassPreferences,
} = glass;
const { blendOver, contrastRatio, parseColor, relativeLuminance } = contrast;

/** 浅色的玻璃底（`glassBg` 叠在窗口渐变上的等效实色）。 */
const LIGHT_BASE = "#f4f5f7";
const DARK_BASE = "#2b2b2f";

const COLORS = {
  glassBg: "rgba(248,248,248,0.72)",
  glassSolid: LIGHT_BASE,
  glassPress: "rgba(120,120,128,0.16)",
  glassHairline: "rgba(0,0,0,0.10)",
  glassShadow: "0 0 0 0.5px rgba(0,0,0,0.10), 0 8px 15px rgba(0,0,0,0.06)",
  glassKeyShadow: "0 0 0 0.5px rgba(0,0,0,0.10), 0 8px 18px rgba(0,0,0,0.10)",
};

const DARK_COLORS = {
  ...COLORS,
  glassBg: "rgba(44,44,46,0.72)",
  glassSolid: DARK_BASE,
  glassHairline: "rgba(255,255,255,0.12)",
};

function material(overrides) {
  return glassSurface({
    tier: "liquid",
    divisor: 1,
    kind: "key",
    dark: false,
    colors: COLORS,
    ...overrides,
  });
}

/** 把 `rgba(...)` 合成到给定底色上，返回 `[r,g,b]`。 */
function over(color, base) {
  const parsed = parseColor(color);
  const backdrop = parseColor(base);
  assert.ok(parsed !== null, `无法解析 ${color}`);
  assert.ok(backdrop !== null, `无法解析 ${base}`);
  return blendOver(parsed.rgb, parsed.alpha, backdrop.rgb);
}

/* ───────── 档位 ───────── */

test("档位映射：低 → 不透明，中 → 模糊，高 → 液态玻璃", () => {
  assert.equal(glassTierFor("low", true), "opaque");
  assert.equal(glassTierFor("medium", true), "blur");
  assert.equal(glassTierFor("high", true), "liquid");
});

test("画不了背景滤镜时一律退到不透明（哪怕用户选了高档）", () => {
  assert.equal(glassTierFor("medium", false), "opaque");
  assert.equal(glassTierFor("high", false), "opaque");
});

test("低档是实色底：没有 backdropFilter / 镜面渐变，外框改用统一 frameShadow 发丝边", () => {
  const surface = material({ tier: "opaque" });
  assert.equal(surface.backgroundColor, LIGHT_BASE);
  assert.equal(surface.backdropFilter, undefined);
  assert.equal(surface.backgroundImage, undefined);
  // 低档不透明底也要和浮动玻璃共用同一套外框发丝边 / 接触影 / 环境影，不再用旧黑色环。
  for (const kind of ["key", "bar", "sheet", "pill"]) {
    const light = material({ tier: "opaque", kind });
    assert.equal(
      light.boxShadow,
      frameShadow({ kind, dark: false, colors: COLORS }),
      `${kind} 低档浅色外框应统一到 frameShadow`,
    );
    assert.ok(light.boxShadow.includes("rgba(16,24,40,0.06)"));
    assert.ok(light.boxShadow.includes("0 1px 4px"));
    assert.ok(light.boxShadow.includes("0 4px 20px"));
    assert.ok(!light.boxShadow.includes("inset"), "低档不补内高光");
    assert.ok(!light.boxShadow.includes("rgba(0,0,0,0.10)"));

    const dark = material({ tier: "opaque", kind, dark: true, colors: DARK_COLORS });
    assert.equal(dark.backgroundColor, DARK_BASE);
    assert.equal(dark.boxShadow, "0 0 0 0.5px rgba(255,255,255,0.08)");
  }
});

test("旧 CSS 玻璃面统一走最多参数的 glass(\"bar\") 材质，不再各自硬编码 backdrop", () => {
  const files = [
    "../src/components/Rail.tsx",
    "../src/components/Panels.tsx",
    "../src/components/Tooltip.tsx",
    "../src/ui/ios27/Popover.tsx",
    "../src/ui/ios27/ScrollEdgeEffect.tsx",
    "../src/pages/session/surface.ts",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(source.includes('glass("bar")'), `${file} 应统一使用 glass("bar") 材质`);
  }
  for (const file of [
    "../src/components/Rail.tsx",
    "../src/components/Panels.tsx",
    "../src/components/Tooltip.tsx",
    "../src/ui/ios27/Popover.tsx",
    "../src/ui/ios27/ScrollEdgeEffect.tsx",
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(!source.includes("glassBackdrop("), `${file} 不应再使用旧 glassBackdrop`);
  }
});

test("按下态在三个档位都换成 iosSel 底", () => {
  for (const tier of ["opaque", "blur", "liquid"]) {
    const surface = material({ tier, pressed: true });
    assert.equal(surface.backgroundColor, COLORS.glassPress, `${tier} 的按下态不对`);
  }
});

test("浮动面在「背景模糊」与「液态玻璃」两档是同一套材质（Kimi 只有一种玻璃）", () => {
  // 旧实现把 blur / liquid 分成两套图层，结果设置页换一档、同一个键长得不一样。
  // 现在两档只差「有没有折射着色器」（由 `GlassSurface` 决定），CSS 出来必须完全一致。
  const blur = material({ tier: "blur", kind: "bar" });
  const liquid = material({ tier: "liquid", kind: "bar" });
  assert.deepEqual(liquid, blur);
});

test("浮动面（AI-Bulter capsule / card 预设）：4px/10px 高斯模糊、角色着色透明度、CSS 档 1px 方向性内高光", () => {
  const bar = material({ tier: "liquid", kind: "bar" });
  assert.equal(bar.backgroundColor, "rgba(255,255,255,0.44)", "bar / pill 走 AI-Bulter capsule 0.44 白底");
  assert.equal(bar.backdropFilter, "saturate(150%) blur(4px)");
  assert.equal(bar.backgroundImage, undefined, "capsule 不叠顶部重力光泽，保持清透");
  assert.ok(bar.boxShadow.includes("0 1px 4px"), "浅色需要接触影");
  assert.ok(bar.boxShadow.includes("0 4px 20px"), "浅色需要环境影");
  assert.ok(bar.boxShadow.includes(frameRimShadow(false)), "中档 / CSS 回退必须补上与折射 rim 同源的 1px 内高光");
  assert.ok(bar.boxShadow.includes("inset 0 0 0 1px rgba(255,255,255,0.18)"));
  assert.ok(bar.boxShadow.includes("inset -1px 1px 0 rgba(255,255,255,0.537)"));

  const key = material({ tier: "liquid", kind: "key" });
  assert.equal(key.backgroundColor, "rgba(255,255,255,0.52)", "key 走 AI-Bulter CircleButton 0.52 白底");
  assert.equal(key.backdropFilter, "saturate(150%) blur(4px)");

  const sheet = material({ tier: "liquid", kind: "sheet" });
  assert.equal(sheet.backgroundColor, "rgba(255,255,255,0.78)", "sheet 走 AI-Bulter card 0.78 均匀底");
  assert.equal(sheet.backdropFilter, "saturate(150%) blur(10px)");
  assert.ok(
    typeof sheet.backgroundImage === "string" && sheet.backgroundImage.startsWith("linear-gradient("),
    "浅色 card / sheet 需保留顶部重力柔光光泽",
  );
});

test("CSS 内高光与折射 rim 同源：浅 .62/.18、深 .34/.12，方向 -40°（右上）", () => {
  assert.equal(frameRimShadow(false), "inset 0 0 0 1px rgba(255,255,255,0.18), inset -1px 1px 0 rgba(255,255,255,0.537)");
  assert.equal(frameRimShadow(true), "inset 0 0 0 1px rgba(255,255,255,0.12), inset -1px 1px 0 rgba(255,255,255,0.25)");
});

test("tint 接入染色：替换中性白 / 深灰基底，透明度仍跟随角色 tintAlpha", () => {
  const tinted = material({ tier: "blur", kind: "bar", tint: "#0088ff" });
  assert.equal(tinted.backgroundColor, "rgba(0,136,255,0.44)");
  const darkTinted = material({ tier: "blur", kind: "bar", dark: true, colors: DARK_COLORS, tint: "rgba(255,59,48,0.5)" });
  assert.equal(darkTinted.backgroundColor, "rgba(255,59,48,0.44)");
  const invalid = material({ tier: "blur", kind: "bar", tint: "not-a-color" });
  assert.equal(invalid.backgroundColor, "rgba(255,255,255,0.44)");
  assert.equal(resolveTintColor("#ff3b30", "rgb(255,255,255)"), "rgb(255,59,48)");
  assert.equal(resolveTintColor(null, "rgb(40,40,40)"), "rgb(40,40,40)");
});

test("深色不投外影，只留半像素发丝边 + CSS 内高光；着色基底 rgb(40,40,40) 按角色透明", () => {
  const expected = {
    key: "rgba(40,40,40,0.52)",
    bar: "rgba(40,40,40,0.44)",
    pill: "rgba(40,40,40,0.44)",
    sheet: "rgba(40,40,40,0.78)",
  };
  for (const kind of ["key", "bar", "sheet", "pill"]) {
    const s = material({ tier: "liquid", kind, dark: true, colors: DARK_COLORS });
    assert.equal(
      s.boxShadow,
      `${frameShadow({ kind, dark: true, colors: DARK_COLORS })}, ${frameRimShadow(true)}`,
      `${kind} 深色不该有外投影，只留发丝边 + 内高光`,
    );
    assert.ok(s.boxShadow.startsWith("0 0 0 0.5px rgba(255,255,255,0.08)"));
    assert.ok(s.boxShadow.includes("inset"));
    assert.equal(s.backgroundColor, expected[kind], `${kind} 深色着色应与 AI-Bulter 角色一致`);
  }
});

test("内容面板（panel）用标准材质：不叠浮动玻璃的镜面，也不挂 backdropFilter", () => {
  // Apple HIG《Materials》：玻璃只属于浮在内容之上的功能层；Kimi / AI-Bulter 也是这么分的。
  const panelBlur = material({ tier: "blur", kind: "panel" });
  assert.equal(panelBlur.backgroundColor, COLORS.glassBg);
  assert.equal(panelBlur.backdropFilter, undefined);

  const panelLiquid = material({ tier: "liquid", kind: "panel" });
  assert.equal(panelLiquid.backdropFilter, undefined);
  assert.equal(panelLiquid.backgroundColor, COLORS.glassBg, "内容层不能跟着高档换染色");
  assert.equal(panelLiquid.backgroundImage, undefined, "内容层不该出现镜面渐变");
  assert.ok(!panelLiquid.boxShadow.includes("inset"), "内容层不该出现倒角内描边");
  assert.equal(panelLiquid.boxShadow, panelBlur.boxShadow);

  // 按下态仍然在 panel 上生效
  assert.equal(material({ tier: "liquid", kind: "panel", pressed: true }).backgroundColor, COLORS.glassPress);

  // 功能层（浮动控制面）才吃玻璃：模糊只挂在它们身上
  for (const kind of ["key", "bar", "sheet", "pill"]) {
    for (const tier of ["blur", "liquid"]) {
      const floating = material({ tier, kind });
      assert.ok(typeof floating.backdropFilter === "string" && floating.backdropFilter.includes("blur("), kind);
    }
  }
});

/* ───────── 分辨率除数 ───────── */

test("除数把模糊半径按 1/1、1/2、1/4 缩小", () => {
  assert.equal(glassBlurRadius(24, 1), 24);
  assert.equal(glassBlurRadius(24, 2), 12);
  assert.equal(glassBlurRadius(24, 4), 6);
});

test("模糊半径有上下限：不会小于 2px，也不会超过 48px", () => {
  assert.equal(glassBlurRadius(1, 4), 2);
  assert.equal(glassBlurRadius(400, 1), 48);
  // 非法输入按「条」的默认半径算，不产出 NaN
  assert.ok(Number.isFinite(glassBlurRadius(Number.NaN, 2)));
});

test("滤镜串里能看见除数带来的半径变化", () => {
  const full = material({ tier: "blur", kind: "sheet", divisor: 1 });
  const half = material({ tier: "blur", kind: "sheet", divisor: 2 });
  assert.ok(full.backdropFilter.includes(`blur(${GLASS_RADIUS.sheet}px)`), full.backdropFilter);
  assert.ok(half.backdropFilter.includes(`blur(${Math.round(GLASS_RADIUS.sheet / 2)}px)`), half.backdropFilter);
});

test("不透明档位没有滤镜：除数不生效", () => {
  assert.equal(glassFilter("opaque", 24, 1, false), undefined);
  assert.equal(glassFilter("opaque", 24, 4, true), undefined);
});

/* ───────── 方向性高光与染色（Kimi） ───────── */

test("方向性高光：与 AI-Bulter 一致为 -40° / falloff 3.0 / ambient，且受光峰值强于整圈", () => {
  for (const dark of [false, true]) {
    const { rim } = kimiTone(dark);
    const where = dark ? "深色" : "浅色";
    assert.ok(rim.top > rim.ring, `${where}：受光侧应强于整圈`);
    assert.equal(rim.top, dark ? 0.34 : 0.62, `${where}：峰值应与 AI-Bulter 一致`);
    assert.equal(rim.ring, dark ? 0.12 : 0.18, `${where}：底亮应与 AI-Bulter 一致`);
    assert.equal(rim.angle, -40, `${where}：光源角度应与 AI-Bulter 一致（-40°）`);
    assert.equal(rim.falloff, 3.0, `${where}：高光锐度应与 AI-Bulter 一致（3.0）`);
    assert.equal(rim.ambient, true, `${where}：开启单侧上亮下暗环境偏置`);
  }
});

test("恒定染色在深色上微抬底色、在浅色上保持清透不压暗", () => {
  const darkSurface = glassSurface({ tier: "liquid", divisor: 1, kind: "bar", dark: true, colors: DARK_COLORS });
  const darkLifted = over(darkSurface.backgroundColor, "#000000");
  const darkAvg = (darkLifted[0] + darkLifted[1] + darkLifted[2]) / 3;
  assert.ok(darkAvg >= 15 && darkAvg <= 22, `深色 0.44 叠加纯黑应≈18，实际 ${darkAvg.toFixed(1)}`);

  const lightSurface = glassSurface({ tier: "liquid", divisor: 1, kind: "bar", dark: false, colors: COLORS });
  const lightLifted = over(lightSurface.backgroundColor, "#f2f2f7");
  const lightAvg = (lightLifted[0] + lightLifted[1] + lightLifted[2]) / 3;
  assert.ok(lightAvg >= 244, `浅色 0.44 白底叠加 #f2f2f7 不应压暗，实际 ${lightAvg.toFixed(1)}`);
});

/* ───────── 设置项 ───────── */

test("设置序列化 / 解析是一个闭环", () => {
  for (const quality of ["low", "medium", "high"]) {
    for (const divisor of [1, 2, 4]) {
      const parsed = parseGlassPreferences(serializeGlassPreferences({ quality, divisor }));
      assert.deepEqual(parsed, { quality, divisor });
    }
  }
});

test("坏掉的设置一律返回 null，由调用方用平台默认值", () => {
  assert.equal(parseGlassPreferences(null), null);
  assert.equal(parseGlassPreferences(""), null);
  assert.equal(parseGlassPreferences("{"), null);
  assert.equal(parseGlassPreferences("null"), null);
  assert.equal(parseGlassPreferences('{"quality":"ultra","divisor":2}'), null);
  assert.equal(parseGlassPreferences('{"divisor":2}'), null);
});

test("除数缺失 / 非法时退回 2，但档位仍然认", () => {
  assert.deepEqual(parseGlassPreferences('{"quality":"high"}'), { quality: "high", divisor: 2 });
  assert.deepEqual(parseGlassPreferences('{"quality":"low","divisor":3}'), { quality: "low", divisor: 2 });
});

test("coerceDivisor 只接受 1 / 2 / 4", () => {
  assert.equal(coerceDivisor(1), 1);
  assert.equal(coerceDivisor(4), 4);
  assert.equal(coerceDivisor(3), 2);
  assert.equal(coerceDivisor("4"), 2);
  assert.equal(coerceDivisor(undefined), 2);
});

test("设置页的选择项 id 能双向映射", () => {
  for (const quality of ["low", "medium", "high"]) {
    assert.equal(qualityFromChoiceId(`glass-${quality}`), quality);
  }
  for (const divisor of [1, 2, 4]) {
    assert.equal(divisorFromChoiceId(`divisor-${divisor}`), divisor);
  }
  assert.equal(qualityFromChoiceId("light"), null);
  assert.equal(divisorFromChoiceId("divisor-3"), null);
});

/* ───────── AI-Bulter KIMI_GLASS_PRESETS 1:1 对齐 ───────── */

const {
  GLASS_REFRACTION_AMOUNT_PT,
  GLASS_REFRACTION_BAND_PT,
  GLASS_ROLE_PRESETS,
  KIMI_GLASS_PRESETS,
  kimiInner,
  kimiRefraction,
  kimiTaps,
  kimiTone,
} = await import("../src/lib/glassKimi.ts");

test("统一折射参数固定为 10.6pt / 16.7pt（44pt 胶囊的 0.24 / 0.38 取整）", () => {
  assert.equal(GLASS_REFRACTION_BAND_PT, 10.6);
  assert.equal(GLASS_REFRACTION_AMOUNT_PT, 16.7);
});

function pill(overrides = {}) {
  return glassSurface({ tier: "liquid", divisor: 1, kind: "pill", dark: true, colors: DARK_COLORS, ...overrides });
}

test("KIMI_GLASS_PRESETS 与 AI-Bulter 四组预设逐字段完全一致", () => {
  assert.deepEqual(KIMI_GLASS_PRESETS.surface, {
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
  });
  assert.deepEqual(KIMI_GLASS_PRESETS.capsule, {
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
  });
  assert.deepEqual(KIMI_GLASS_PRESETS.card, {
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
  });
  assert.deepEqual(KIMI_GLASS_PRESETS.bar, {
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
  });
  assert.equal(GLASS_ROLE_PRESETS.key.tintAlpha, 0.52);
  assert.equal(GLASS_ROLE_PRESETS.pill.tintAlpha, 0.44);
  assert.equal(GLASS_ROLE_PRESETS.bar.tintAlpha, 0.44);
  assert.equal(GLASS_ROLE_PRESETS.sheet.tintAlpha, 0.78);
});

test("胶囊深色不投外影，只留 0.5px 8% 白发丝边 + 内高光；浅色补接触影 + 环境影", () => {
  const darkPill = pill({ divisor: 1 });
  assert.equal(darkPill.boxShadow, `0 0 0 0.5px rgba(255,255,255,0.08), ${frameRimShadow(true)}`);
  assert.ok(darkPill.boxShadow.includes("inset"), "深色 CSS 档同样需要 1px 内高光");

  const lightPill = pill({ dark: false, colors: COLORS });
  assert.ok(lightPill.boxShadow.includes("0 1px 4px"), lightPill.boxShadow);
  assert.ok(lightPill.boxShadow.includes("0 4px 20px -4px"), lightPill.boxShadow);
  assert.ok(lightPill.boxShadow.includes(frameRimShadow(false)));
});

test("胶囊模糊为 4px、卡片为 10px，饱和度 150%，所有除数滤镜串均有效", () => {
  assert.equal(pill({ divisor: 1 }).backdropFilter, "saturate(150%) blur(4px)");
  assert.equal(pill({ divisor: 2 }).backdropFilter, "saturate(150%) blur(2px)");
  assert.equal(pill({ kind: "sheet", divisor: 1 }).backdropFilter, "saturate(150%) blur(10px)");
  assert.equal(pill({ kind: "sheet", divisor: 2 }).backdropFilter, "saturate(150%) blur(5px)");
  for (const divisor of [1, 2, 4]) {
    const filter = pill({ divisor }).backdropFilter;
    assert.ok(glass.isValidGlassFilter(filter), filter);
  }
});

test("参数表：深色 10% 黑内影，浅色 22% 顶缘内高光，且浅色高光峰值强于深色", () => {
  const dark = kimiTone(true);
  const light = kimiTone(false);
  assert.equal(dark.inner.alpha, 0.1);
  assert.equal(light.inner.alpha, 0.22);
  const key = kimiInner("key", true);
  const sheet = kimiInner("sheet", true);
  assert.ok(key.blur <= sheet.blur);
  assert.ok(light.rim.top > dark.rim.top);
});

test("胶囊折射带按 AI-Bulter 0.24 / 0.38 随短边缩放，且不低于下界", () => {
  const p = kimiRefraction(62);
  assert.ok(Math.abs(p.height - 62 * 0.24) < 1e-9, String(p.height));
  assert.ok(Math.abs(p.amount - 62 * 0.38) < 1e-9, String(p.amount));
  const tiny = kimiRefraction(10);
  assert.ok(tiny.height >= 2 && tiny.amount >= 3);
  assert.deepEqual(kimiRefraction(Number.NaN), { height: 2, amount: 3 });
});

test("浮动面的采样数随除数下降，但 1× 必须 ≥ 32", () => {
  assert.equal(kimiTaps(1), 32);
  assert.equal(kimiTaps(2), 16);
  assert.equal(kimiTaps(4), 8);
  assert.ok(kimiTaps(1) > kimiTaps(2) && kimiTaps(2) > kimiTaps(4));
});

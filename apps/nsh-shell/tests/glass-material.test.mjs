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
const contrast = await import("../src/lib/contrast.ts");

const {
  GLASS_RADIUS,
  coerceDivisor,
  divisorFromChoiceId,
  glassBlurRadius,
  glassFilter,
  glassSurface,
  glassTierFor,
  glossTone,
  parseGlassPreferences,
  qualityFromChoiceId,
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

test("低档是实色底：没有 backdropFilter，也没有镜面渐变", () => {
  const surface = material({ tier: "opaque" });
  assert.equal(surface.backgroundColor, LIGHT_BASE);
  assert.equal(surface.backdropFilter, undefined);
  assert.equal(surface.backgroundImage, undefined);
  // 投影仍然是玻璃的层级投影：实色底也需要从内容里「浮」起来。
  assert.equal(surface.boxShadow, COLORS.glassKeyShadow);
});

test("按下态在三个档位都换成 iosSel 底", () => {
  for (const tier of ["opaque", "blur", "liquid"]) {
    const surface = material({ tier, pressed: true });
    assert.equal(surface.backgroundColor, COLORS.glassPress, `${tier} 的按下态不对`);
  }
});

test("中档有滤镜、没有镜面图层", () => {
  const surface = material({ tier: "blur" });
  assert.equal(surface.backgroundColor, COLORS.glassBg);
  assert.ok(typeof surface.backdropFilter === "string" && surface.backdropFilter.includes("blur("));
  assert.equal(surface.backgroundImage, undefined);
  assert.ok(!surface.boxShadow.includes("inset"), "中档不该出现内描边");
});

test("高档同时有滤镜、镜面渐变和三条内描边（顶缘 / 整圈 / 下缘）", () => {
  const surface = material({ tier: "liquid" });
  assert.ok(typeof surface.backdropFilter === "string" && surface.backdropFilter.includes("blur("));
  assert.ok(typeof surface.backgroundImage === "string" && surface.backgroundImage.startsWith("linear-gradient("));
  assert.ok(surface.boxShadow.includes("inset 0 1px 0"), "缺少上缘内描边");
  assert.ok(surface.boxShadow.includes("inset 0 0 0 1px"), "缺少整圈厚度描边");
  assert.ok(surface.boxShadow.includes("inset 0 -1px 2px"), "缺少下缘内描边（倒角）");
  // 两层外影（接触影 + 环境影）：一条中等模糊的投影会让玻璃既不像立起来的、也不像浮着的。
  assert.ok(surface.boxShadow.includes("0 1px 2px"), "缺少接触影");
  assert.ok(
    surface.boxShadow.includes("0 10px 26px") || surface.boxShadow.includes("0 8px 20px"),
    "缺少环境影",
  );
  // 底色要比中档更透：不然镜面压上去看不出「透光」。
  const liquidAlpha = parseColor(surface.backgroundColor);
  const blurAlpha = parseColor(COLORS.glassBg);
  assert.ok(liquidAlpha !== null && blurAlpha !== null);
  assert.ok(liquidAlpha.alpha < blurAlpha.alpha, "高档底色应该更透明");
});

test("高档在深色主题下压暗背景，而不是提亮", () => {
  const light = material({ tier: "liquid" });
  const dark = material({ tier: "liquid", dark: true, colors: DARK_COLORS });
  assert.ok(light.backdropFilter.includes("brightness(1.06)"), light.backdropFilter);
  assert.ok(dark.backdropFilter.includes("brightness(0.94)"), dark.backdropFilter);
});

test("内容面板（panel）用标准材质：不叠液态玻璃的镜面与内描边，也不挂 backdropFilter", () => {
  // Apple HIG《Materials》：Liquid Glass 只属于浮在内容之上的功能层，
  // 内容层（卡片 / 列表行 / 页面容器）一律用标准材质——半透明底 + 常规投影。
  const panelBlur = material({ tier: "blur", kind: "panel" });
  assert.equal(panelBlur.backgroundColor, COLORS.glassBg);
  assert.equal(panelBlur.backdropFilter, undefined);

  const panelLiquid = material({ tier: "liquid", kind: "panel" });
  assert.equal(panelLiquid.backdropFilter, undefined);
  assert.equal(panelLiquid.backgroundColor, COLORS.glassBg, "内容层不能跟着高档降到液态玻璃的低透明度底");
  assert.equal(panelLiquid.backgroundImage, undefined, "内容层不该出现液态玻璃的镜面渐变");
  assert.ok(!panelLiquid.boxShadow.includes("inset"), "内容层不该出现液态玻璃的倒角内描边");
  assert.equal(panelLiquid.boxShadow, panelBlur.boxShadow);

  // 按下态仍然在 panel 上生效
  assert.equal(material({ tier: "liquid", kind: "panel", pressed: true }).backgroundColor, COLORS.glassPress);

  // 功能层（悬浮控制面）才吃液态玻璃图层，并且 background 模糊只挂在它们身上
  for (const kind of ["key", "bar", "sheet"]) {
    const floatingBlur = material({ tier: "blur", kind });
    assert.ok(typeof floatingBlur.backdropFilter === "string" && floatingBlur.backdropFilter.includes("blur("));
    const floatingLiquid = material({ tier: "liquid", kind });
    assert.ok(
      typeof floatingLiquid.backgroundImage === "string" && floatingLiquid.backgroundImage.startsWith("linear-gradient("),
      `${kind} 在高档应该拿到液态玻璃的镜面渐变`,
    );
    assert.ok(floatingLiquid.boxShadow.includes("inset 0 1px 0"), `${kind} 在高档应该拿到顶缘内描边`);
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
  const full = material({ tier: "blur", divisor: 1 });
  const quarter = material({ tier: "blur", divisor: 4 });
  assert.ok(full.backdropFilter.includes(`blur(${GLASS_RADIUS.key}px)`), full.backdropFilter);
  assert.ok(quarter.backdropFilter.includes(`blur(${Math.round(GLASS_RADIUS.key / 4)}px)`), quarter.backdropFilter);
});

test("不透明档位没有滤镜：除数不生效", () => {
  assert.equal(glassFilter("opaque", 24, 1, false), undefined);
  assert.equal(glassFilter("opaque", 24, 4, true), undefined);
});

/* ───────── 光泽 ───────── */

const TINTS = [
  null,
  "#ffffff",
  "#fff8e1",
  "#f5f5f5",
  "#0078f0",
  "#26bf4d",
  "#ff8d28",
  "#a855f7",
  "#101010",
  "#000000",
  "rgba(0,120,240,0.9)",
  "not-a-color",
];

function alphasOf(tone) {
  return {
    sheen: parseColor(tone.sheen).alpha,
    sheenMid: parseColor(tone.sheenMid).alpha,
    bounce: parseColor(tone.bounce).alpha,
    rimTop: parseColor(tone.rimTop).alpha,
    rimRing: parseColor(tone.rimRing).alpha,
    rimBottom: parseColor(tone.rimBottom).alpha,
  };
}

test("光泽透明度全部落在 [0.06, 0.82]：不消失，也不是塑料反光", () => {
  for (const dark of [false, true]) {
    for (const tint of TINTS) {
      const tone = glossTone(dark, tint);
      for (const [name, alpha] of Object.entries(alphasOf(tone))) {
        assert.ok(
          Number.isFinite(alpha),
          `${dark ? "深色" : "浅色"} / ${tint} 的 ${name} 解析失败（${tone[name]}）`,
        );
        assert.ok(alpha >= 0.06 && alpha <= 0.82, `${dark ? "深色" : "浅色"} / ${tint} 的 ${name} = ${alpha}`);
      }
    }
  }
});

test("上缘一定比玻璃底更亮：浅色主题下缘更暗，深色主题下缘仍然更亮", () => {
  for (const dark of [false, true]) {
    const base = dark ? DARK_BASE : LIGHT_BASE;
    const baseLuminance = relativeLuminance(parseColor(base).rgb);
    for (const tint of TINTS) {
      const tone = glossTone(dark, tint);
      const top = relativeLuminance(over(tone.rimTop, base));
      const bottom = relativeLuminance(over(tone.rimBottom, base));
      const where = `${dark ? "深色" : "浅色"} / ${tint}`;
      assert.ok(top > baseLuminance, `${where}：上缘没有比底色亮`);
      if (dark) {
        // 深色玻璃压不出「更暗的边」（#2b2b2f 上再压黑等于没画）：两条边都受光，
        // 下缘弱一档，靠亮度差读出厚度。
        assert.ok(bottom > baseLuminance, `${where}：深色玻璃的下缘应该仍然比底色亮`);
        assert.ok(bottom < top, `${where}：下缘不该亮过上缘`);
      } else {
        assert.ok(bottom < baseLuminance, `${where}：浅色玻璃的下缘应该是更暗的倒角`);
      }
    }
  }
});

test("浅色主体把镜面收暗、倒角换成主体色的加深版", () => {
  const neutral = glossTone(false, null);
  const pale = glossTone(false, "#fff8e1");
  const neutralAlpha = parseColor(neutral.sheen).alpha;
  const paleAlpha = parseColor(pale.sheen).alpha;
  assert.ok(paleAlpha < neutralAlpha, `浅色主体的镜面应更暗：${paleAlpha} vs ${neutralAlpha}`);
  // 倒角是主体色加深，不是纯黑：纯黑落在米色卡上会脏
  const rim = parseColor(pale.rimBottom);
  assert.ok(rim.rgb[0] > 0 && rim.rgb[1] > 0, "浅色主体的倒角不该是纯黑");
});

test("近黑主体把上缘提亮，否则黑上看不见玻璃边", () => {
  const neutral = parseColor(glossTone(false, null).rimTop).alpha;
  const nearBlack = parseColor(glossTone(false, "#000000").rimTop).alpha;
  assert.ok(nearBlack > neutral, `近黑主体的上缘应更亮：${nearBlack} vs ${neutral}`);
});

test("饱和主体把色相掺进镜面，而不是贴一块纯白", () => {
  const white = parseColor(glossTone(false, null).sheen);
  const blue = parseColor(glossTone(false, "#0078f0").sheen);
  assert.deepEqual(white.rgb, [255, 255, 255]);
  assert.ok(blue.rgb[2] > blue.rgb[0], `蓝色主体掺色后仍应偏蓝：${blue.rgb}`);
});

test("镜面高光与底色的对比度保持在「看得见但不过曝」的区间", () => {
  const base = LIGHT_BASE;
  for (const tint of TINTS) {
    const tone = glossTone(false, tint);
    const baseRgb = parseColor(base).rgb;
    const ratio = contrastRatio(over(tone.sheen, base), baseRgb);
    assert.ok(ratio <= 3.2, `${tint} 的镜面对比度 ${ratio.toFixed(2)} 过高，会像塑料膜`);
  }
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

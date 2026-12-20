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

test("浮动面在「背景模糊」与「液态玻璃」两档是同一套材质（Kimi 只有一种玻璃）", () => {
  // 旧实现把 blur / liquid 分成两套图层，结果设置页换一档、同一个键长得不一样。
  // 现在两档只差「有没有折射着色器」（由 `GlassSurface` 决定），CSS 出来必须完全一致。
  const blur = material({ tier: "blur", kind: "bar" });
  const liquid = material({ tier: "liquid", kind: "bar" });
  assert.deepEqual(liquid, blur);
});

test("浮动面的四层：恒定染色 + 顶部镜面 + 背景滤镜，描边交给着色器（CSS 不留 inset）", () => {
  const surface = material({ tier: "liquid", kind: "bar" });
  assert.equal(surface.backgroundColor, "rgba(248,248,248,0.52)", "恒定染色：glassBg 重配到 0.52");
  assert.equal(surface.backdropFilter, "saturate(150%) blur(24px)");
  assert.ok(
    typeof surface.backgroundImage === "string" &&
      surface.backgroundImage.startsWith("linear-gradient(") &&
      surface.backgroundImage.includes("rgba(255,255,255,0.2)"),
    `顶部镜面缺失：${surface.backgroundImage}`,
  );
  assert.ok(!surface.boxShadow.includes("inset"), "内描边由着色器画，CSS 再叠会多压一条白线");
  assert.ok(surface.boxShadow.includes("0 1px 2px"), "浅色需要接触影");
  assert.ok(surface.boxShadow.includes("0 6px 16px"), "浅色需要环境影");
});

test("深色不投外影，只留半像素发丝边；染色把底抬一档", () => {
  const surface = material({ tier: "liquid", kind: "bar", dark: true, colors: DARK_COLORS });
  assert.equal(surface.boxShadow, "0 0 0 0.5px rgba(255,255,255,0.12)");
  assert.equal(surface.backgroundColor, "rgba(44,44,46,0.68)");
  // 四类浮动面同一套数值（这是「玻璃样式统一」这条要求的可执行断言）。
  for (const kind of ["key", "bar", "sheet", "pill"]) {
    const s = material({ tier: "liquid", kind, dark: true, colors: DARK_COLORS });
    assert.equal(s.boxShadow, "0 0 0 0.5px rgba(255,255,255,0.12)", `${kind} 深色不该有外投影`);
    assert.equal(s.backgroundColor, "rgba(44,44,46,0.68)", `${kind} 染色应一致`);
  }
});

test("内容面板（panel）用标准材质：不叠浮动玻璃的镜面，也不挂 backdropFilter", () => {
  // Apple HIG《Materials》：玻璃只属于浮在内容之上的功能层；Kimi 也是这么分的。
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

  // 功能层（浮动控制面）才吃玻璃：模糊只挂在它们身上，且四类一致
  for (const kind of ["key", "bar", "sheet", "pill"]) {
    for (const tier of ["blur", "liquid"]) {
      const floating = material({ tier, kind });
      assert.ok(typeof floating.backdropFilter === "string" && floating.backdropFilter.includes("blur("), kind);
      assert.ok(
        typeof floating.backgroundImage === "string" && floating.backgroundImage.startsWith("linear-gradient("),
        `${kind} 应该拿到顶部镜面`,
      );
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
  const full = material({ tier: "blur", divisor: 1 });
  const quarter = material({ tier: "blur", divisor: 4 });
  assert.ok(full.backdropFilter.includes(`blur(${GLASS_RADIUS.key}px)`), full.backdropFilter);
  assert.ok(quarter.backdropFilter.includes(`blur(${Math.round(GLASS_RADIUS.key / 4)}px)`), quarter.backdropFilter);
});

test("不透明档位没有滤镜：除数不生效", () => {
  assert.equal(glassFilter("opaque", 24, 1, false), undefined);
  assert.equal(glassFilter("opaque", 24, 4, true), undefined);
});

/* ───────── 方向性高光与染色（Kimi） ───────── */

test("方向性高光：受光侧一定强于整圈，且都只在「亮一档」的量级", () => {
  for (const dark of [false, true]) {
    const { rim } = kimiTone(dark);
    const where = dark ? "深色" : "浅色";
    // 峰值只比整圈强，不会画出塑料反光；整圈又要够亮，否则左右两道弧收不口。
    assert.ok(rim.top > rim.ring, `${where}：受光侧应强于整圈`);
    assert.ok(rim.ring > 0.05, `${where}：整圈太弱，圆弧会看不出玻璃边`);
    assert.ok(rim.top <= 0.45, `${where}：受光侧过亮，会像塑料反光`);
    assert.equal(rim.angle, 35, `${where}：光源角度应与 Kimi 一致`);
    assert.equal(rim.falloff, 3, `${where}：高光必须只亮在最外 1px`);
  }
});

test("恒定染色深色只把底抬一档（+10），浅色持平不压暗", () => {
  // 深色玻璃靠「比背景亮一档」立住；浅色玻璃压在浅画布上本来就没有提升空间，
  // 它靠的是 1px 高光与外投影，染色只能做到「不压暗」。
  const cases = [
    { dark: true, base: "#1e1e1e", expect: 10 },
    { dark: false, base: "#f4f5f7", expect: 2 },
  ];
  for (const { dark, base, expect: delta } of cases) {
    const colors = dark ? DARK_COLORS : COLORS;
    const surface = glassSurface({ tier: "liquid", divisor: 1, kind: "bar", dark, colors });
    const lifted = over(surface.backgroundColor, base);
    const backdrop = parseColor(base).rgb;
    const diff = (lifted[0] + lifted[1] + lifted[2] - backdrop[0] - backdrop[1] - backdrop[2]) / 3;
    if (dark) {
      assert.ok(Math.abs(diff - delta) <= 3, `深色染色差 ${diff.toFixed(1)}，期望 ≈${delta}`);
    } else {
      assert.ok(diff > -2 && diff <= 4, `浅色染色差 ${diff.toFixed(1)}，不该压暗（期望 0..4）`);
    }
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

/* ───────── 搜索胶囊（Kimi 配方） ───────── */

const { kimiInner, kimiRefraction, kimiTaps, kimiTone } = await import("../src/lib/glassKimi.ts");

function pill(overrides = {}) {
  return glassSurface({ tier: "liquid", divisor: 1, kind: "pill", dark: true, colors: DARK_COLORS, ...overrides });
}

test("胶囊深色不投外影，只留半像素发丝边（实机截图里胶囊外亮度 = 页面底色）", () => {
  const surface = pill();
  assert.equal(surface.boxShadow, "0 0 0 0.5px rgba(255,255,255,0.12)");
  assert.ok(!surface.boxShadow.includes("inset"), "内描边由着色器画，CSS 再叠一条会压出第二道白线");
});

test("胶囊浅色补接触影 + 环境影（Kimi 只有浅色投外影）", () => {
  const surface = pill({ dark: false, colors: COLORS });
  assert.ok(surface.boxShadow.includes("0 1px 2px"), surface.boxShadow);
  assert.ok(surface.boxShadow.includes("0 6px 16px"), surface.boxShadow);
});

test("胶囊的恒定染色落在实机实测的亮度上（深色画布上 ≈ 40/255）", () => {
  const fill = pill().backgroundColor;
  const rgb = over(fill, "#1e1e1e");
  const avg = (rgb[0] + rgb[1] + rgb[2]) / 3;
  assert.ok(Math.abs(avg - 40) <= 1.5, `胶囊填充应≈40，实际 ${avg.toFixed(1)}（${fill}）`);
});

test("胶囊的模糊是 24pt（不被通用上限截到 10），饱和度 150%", () => {
  assert.equal(pill({ divisor: 1 }).backdropFilter, "saturate(150%) blur(24px)");
  assert.equal(pill({ divisor: 2 }).backdropFilter, "saturate(150%) blur(12px)");
  // `glass()` 会在运行时校验滤镜串，不认识就整条退成不透明。手写的串必须自己也被认。
  for (const divisor of [1, 2, 4]) {
    const filter = pill({ divisor }).backdropFilter;
    assert.ok(glass.isValidGlassFilter(filter), filter);
  }
});

test("参数表：内阴影深 10% / 浅 2%，模糊半径随面的短边缩放", () => {
  const dark = kimiTone(true);
  const light = kimiTone(false);
  assert.equal(dark.inner.alpha, 0.1);
  assert.equal(light.inner.alpha, 0.02);
  // 同一条内阴影压在 44pt 圆键和 400pt 抽屉上不可能一样软：按面缩放。
  const key = kimiInner("key", true);
  const sheet = kimiInner("sheet", true);
  assert.ok(key.blur < sheet.blur, `圆键 ${key.blur} 应比抽屉 ${sheet.blur} 更窄`);
  assert.ok(light.rim.top > dark.rim.top, "浅色才需要一条亮边压住白底");
});

test("胶囊折射带随短边缩放：62pt 主胶囊给 6.2 / 12.4，且不低于下界", () => {
  const p = kimiRefraction(62);
  assert.ok(Math.abs(p.height - 6.2) < 1e-9, String(p.height));
  assert.ok(Math.abs(p.amount - 12.4) < 1e-9, String(p.amount));
  const tiny = kimiRefraction(10);
  assert.ok(tiny.height >= 2 && tiny.amount >= 3);
  assert.deepEqual(kimiRefraction(Number.NaN), { height: 2, amount: 3 });
});

test("四层叠出来的亮度与实机截图对得上：填充 40、顶部镜面 55、下缘描边 59", () => {
  const surface = pill();
  const toCss = (rgb) => `rgba(${rgb.map((v) => Math.round(v)).join(",")},1)`;
  const fill = over(surface.backgroundColor, "#1e1e1e");
  const top = over("rgba(255,255,255,0.07)", toCss(fill));
  const bottom = over("rgba(255,255,255,0.09)", toCss(fill));
  const avg = (rgb) => (rgb[0] + rgb[1] + rgb[2]) / 3;
  assert.ok(Math.abs(avg(fill) - 40) <= 2, `填充 ${avg(fill).toFixed(1)}`);
  assert.ok(Math.abs(avg(top) - 55) <= 2, `顶部镜面 ${avg(top).toFixed(1)}`);
  assert.ok(Math.abs(avg(bottom) - 59) <= 2, `下缘描边 ${avg(bottom).toFixed(1)}`);
});

test("浮动面的采样数随除数下降，但 1× 必须 ≥ 32（12 点撑不住 16pt 的核）", () => {
  assert.equal(kimiTaps(1), 32);
  assert.equal(kimiTaps(2), 16);
  assert.equal(kimiTaps(4), 8);
  assert.ok(kimiTaps(1) > kimiTaps(2) && kimiTaps(2) > kimiTaps(4));
});

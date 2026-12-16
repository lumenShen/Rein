// 玻璃材质引擎（纯函数，不 import `nsh`）。
//
// ## 为什么单独成文件
//
// 壳里的「玻璃」是唯一一个同时被 **性能**、**可读性** 与 **色彩** 三个方向拉扯的材质。
// 以前它散在二十多个组件里，每处各写一遍 `glassBg + glassShadow + backdropFilter`：
//
// - Android 真机上背景模糊单帧 30–46 ms（`docs/performance.md` §13），唯一的
//   关法是在 `theme.glassBlur()` 里按平台返回 `undefined`。可它是**模块加载时**
//   求值的（`const GLASS_BLUR = glassBlur(24)`），后来想做成设置项也改不动；
// - 没人说得清「低档位」该长什么样：没有模糊的 72% 半透明底，压在高对比内容上
//   就是一层脏灰；
// - 光泽写死成白色：压在浅色主体上（白卡、米色卡）几乎是看不见的一条，压在
//   深色主体上又过亮，像贴了一张塑料膜。
//
// 这里把「档位 + 分辨率除数 + 明暗 + 主体色 → 一组 style」收敛成纯函数，
// 组件只挑表面类型（圆键 / 条 / 面板 / 抽屉）。纯函数的好处是能被
// `node --test` 直接断言（`tests/glass-material.test.mjs`）——光泽的透明度
// 区间、边缘对比度这类「肉眼很难复检」的数值必须由测试守住。
//
// ## 三个档位
//
// | 档位 | 背景 | 背景滤镜 | 额外图层 |
// |---|---|---|---|
// | `low`    | **不透明**底色（`glassSolid`） | 无 | 无 |
// | `medium` | 半透明 `glassBg` | `saturate + blur` | 无 |
// | `high`   | 更低透明度的底色（让背景透进来） | `saturate + brightness + blur` | 顶部镜面渐变 + 上下内描边（倒角） |
//
// `high` 的额外图层是「液态玻璃」的全部可见内容：顶部一层由亮到透明的镜面，
// 再加**三条**内描边——顶缘的一条强高光、整圈的一层厚度、下缘的一条倒角。
// 只加白边在浅色底上等于没画，只有上下两条边又会让左右两条边看着像贴纸
// （见 `glossTone()` 与 `liquidShadow()` 的注释）。外影分「接触影 + 环境影」两层，
// 一条中等模糊的投影会让玻璃既不像立起来的、也不像浮着的。
//
// ## 分层：Liquid Glass 只属于功能层
//
// Apple HIG《Materials》要求 Liquid Glass 浮在内容之上、只用于控件与导航这类
// **功能层**；「Don't use Liquid Glass in the content layer」——内容层元素改用
// **标准材质**（半透明底，不带镜面渐变与倒角高光）。所以表面类型 `panel`
// （内容卡片、列表行、页面容器）在 `medium` 与 `high` 档一律是标准材质：
// `glassBg` 底 + 常规投影，不叠逐卡 `backdropFilter`、不画镜面、不画内描边。
// 只有 `key` / `bar` / `sheet` 这三类悬浮控制面才吃 `high` 的液态玻璃图层。
//
// ## 分辨率除数
//
// NSH 没有把「离屏采样比例」暴露给壳，`backdropFilter` 只收滤镜串。所以除数
// 作用在**模糊核**上：`半径 / 除数`。语义上它等价于「背景按 1/N 的粒度采样」：
// 除数越大越省电、背景越清透（24px → 6px）。这一点在设置页的脚注里写清楚，
// 不把它说成「真的按 1/N 渲染再放大」。

import { blendOver, parseColor, relativeLuminance, type Rgb } from "./contrast";

/** 画面档位。`low` = 不透明，`medium` = 模糊，`high` = 液态玻璃。 */
export type GlassQuality = "low" | "medium" | "high";

/** 分辨率除数：1 = 全采样，2 / 4 = 逐级减半。 */
export type GlassDivisor = 1 | 2 | 4;

/** 解析档位之后的实际材质（降级后可能低于用户选的那一档）。 */
export type GlassTier = "opaque" | "blur" | "liquid";

/** 表面类型：只影响投影强弱与默认模糊半径。 */
export type GlassSurfaceKind = "key" | "bar" | "panel" | "sheet";

/** 材质要用到的调色板子集。 */
export interface GlassColors {
  /** 半透明玻璃底（`medium` / `high` 用）。 */
  readonly glassBg: string;
  /** 不透明玻璃底（`low` 用）：没有模糊时必须是实色，半透明就是一层脏灰。 */
  readonly glassSolid: string;
  /** 按下 / 选中时的底（`iosSel`）。 */
  readonly glassPress: string;
  /** 玻璃发丝描边。 */
  readonly glassHairline: string;
  /** 悬浮投影（条 / 面板）。 */
  readonly glassShadow: string;
  /** 独立圆键的投影。 */
  readonly glassKeyShadow: string;
}

export interface GlassMaterialInput {
  readonly tier: GlassTier;
  readonly divisor: GlassDivisor;
  readonly kind: GlassSurfaceKind;
  /** 覆盖该表面类型的默认模糊半径（原型里范围是 18–30px）。 */
  readonly radius?: number;
  readonly dark: boolean;
  readonly colors: GlassColors;
  /** 按下 / 选中：底色换成 `glassPress`，其余材质不变。 */
  readonly pressed?: boolean;
  /**
   * 主体色（当前卡片的来源色 / 强调色）。
   *
   * 只用来给光泽「定调」：饱和色会往镜面里掺一点同色相，浅色主体会换一条
   * 更深的倒角，近黑主体会把上缘提亮。**不**改变底色，否则每张卡的玻璃
   * 浓淡不一，看起来像五种不同的材质。
   */
  readonly tint?: string | null;
}

export interface GlassSurface {
  readonly backgroundColor: string;
  readonly backgroundImage?: string;
  readonly boxShadow: string;
  readonly backdropFilter?: string;
}

/** 各族表面的默认模糊半径（与原型 `blur(18–30px)` 对齐）。 */
export const GLASS_RADIUS: Readonly<Record<GlassSurfaceKind, number>> = {
  key: 20,
  bar: 24,
  panel: 18,
  sheet: 30,
};

/** 设置项可选的除数。顺序即设置页里的排列顺序。 */
export const GLASS_DIVISORS: readonly GlassDivisor[] = [1, 2, 4];

/** 除数的硬边界：模糊半径不会低于 2px（再小就不像玻璃了）也不会超过 48px。 */
const MIN_RADIUS = 2;
const MAX_RADIUS = 48;

/** 光泽透明度的硬边界：上限防「塑料反光」，下限防「完全看不见」。 */
const MAX_GLOSS_ALPHA = 0.82;
const MIN_GLOSS_ALPHA = 0.06;

/**
 * 用户档位 → 实际材质。
 *
 * `backdropFilter` 都表达不出来的时候（`canUseBackdropFilter === false`）直接退到
 * 不透明：宁可少一层质感，也不能给用户一块「半透明但没模糊」的脏玻璃。
 */
export function glassTierFor(quality: GlassQuality, canUseBackdropFilter: boolean): GlassTier {
  if (quality === "low") return "opaque";
  if (!canUseBackdropFilter) return "opaque";
  return quality === "high" ? "liquid" : "blur";
}

/**
 * 结合背景滤镜与 GPU 折射着色器能力的完整档位解析：
 * - `low` → `opaque`
 * - `medium` → 有 `backdropFilter` 则 `blur`，否则 `opaque`
 * - `high` → 有折射着色器则 `liquid`；仅有 `backdropFilter` 则降级 `blur`；均无则 `opaque`
 */
export function resolveGlassTier(
  quality: GlassQuality,
  canUseBackdropFilter: boolean,
  canUseRefraction: boolean,
): GlassTier {
  if (quality === "low") return "opaque";
  if (quality === "high" && canUseRefraction) return "liquid";
  if (!canUseBackdropFilter) return "opaque";
  return "blur";
}

/** 渲染器接受的 `backdropFilter` 语法（与 `glassFilter()` 生成的函数与单位一致）。 */
const GLASS_FILTER_SYNTAX =
  /^(?:saturate|brightness|contrast|blur)\(\d+(?:\.\d+)?(?:%|px)?\)(?: (?:saturate|brightness|contrast|blur)\(\d+(?:\.\d+)?(?:%|px)?\))*$/u;

export function isValidGlassFilter(filter: string): boolean {
  return GLASS_FILTER_SYNTAX.test(filter);
}

/** 分辨率除数 → 实际模糊半径。除数越大，采样粒度越粗、开销越低、背景越清透。 */
export function glassBlurRadius(base: number, divisor: GlassDivisor): number {
  const safeBase = Number.isFinite(base) && base > 0 ? base : GLASS_RADIUS.bar;
  const safeDivisor = divisor === 4 ? 4 : divisor === 2 ? 2 : 1;
  return Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, Math.round(safeBase / safeDivisor)));
}

/**
 * 背景滤镜串。
 *
 * 只生成渲染器已经在用的那几个函数（`saturate` / `brightness` / `blur`），
 * 并且函数顺序固定为「先饱和、再提亮、最后模糊」——模糊放在最后，
 * 前面两档色彩变化才不会在降采样时被抹平。`blur` 一定存在：没有它就不是玻璃。
 */
export function glassFilter(tier: GlassTier, base: number, divisor: GlassDivisor, dark: boolean): string | undefined {
  if (tier === "opaque") return undefined;
  const radius = glassBlurRadius(base, divisor);
  if (tier === "blur") return `saturate(180%) blur(${radius}px)`;
  // `high`：先把背景提亮/压暗一档，玻璃才有「透光」而不是「蒙一层灰」。
  return dark
    ? `saturate(160%) brightness(0.94) blur(${radius}px)`
    : `saturate(180%) brightness(1.06) blur(${radius}px)`;
}

/** 一束光泽的四个色标 + 三条边（上缘 / 整圈 / 下缘）。 */
export interface GlassGloss {
  /** 顶部镜面（渐变起点）。 */
  readonly sheen: string;
  /** 镜面衰减到几乎透明的中段。 */
  readonly sheenMid: string;
  /** 底部反光：玻璃下缘把光弹回来的一点点亮。 */
  readonly bounce: string;
  /** 上缘内描边（`inset 0 1px 0`）：受光最强的一条。 */
  readonly rimTop: string;
  /** 整圈内描边（`inset 0 0 0 1px`）：玻璃的厚度本身，比上缘弱一档。 */
  readonly rimRing: string;
  /** 下缘内倒角（`inset 0 -1px 1px`）：浅色底上的那条**深色倒角**。 */
  readonly rimBottom: string;
}

function toCss(rgb: Rgb, alpha: number): string {
  const clamped = Math.min(1, Math.max(0, alpha));
  return `rgba(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])},${Number(clamped.toFixed(3))})`;
}

/**
 * 把一个颜色换成给定 alpha（解析不了就原样返回）。
 *
 * 折射层要把 `glassBg` / `iosSel` 这类带 alpha 的令牌重新配一个 alpha，而它拿到的
 * 只是字符串。放在这里是因为「只认 `#rrggbb` 与 `rgb()` / `rgba()`」这条规则必须与
 * 材质引擎共享——两处各写一个正则，迟早会对同一个令牌给出不同答案。
 */
export function colorWithAlpha(color: string, alpha: number): string {
  const parsed = parseColor(color);
  if (parsed === null) return color;
  return toCss(parsed.rgb, alpha);
}

function mixRgb(from: Rgb, to: Rgb, t: number): Rgb {
  const k = Math.min(1, Math.max(0, t));
  return [
    from[0] + (to[0] - from[0]) * k,
    from[1] + (to[1] - from[1]) * k,
    from[2] + (to[2] - from[2]) * k,
  ];
}

/** 颜色的彩度（max - min，0–255）。白 / 灰 / 黑都是 0。 */
export function chromaOf(color: Rgb): number {
  return Math.max(color[0], color[1], color[2]) - Math.min(color[0], color[1], color[2]);
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

function clampAlpha(value: number): number {
  return Math.min(MAX_GLOSS_ALPHA, Math.max(MIN_GLOSS_ALPHA, value));
}

/**
 * 主体色 → 一束光泽。
 *
 * 三条规则，全部来自「一块玻璃压在什么颜色的东西上」这个场景：
 *
 * 1. **一白一暗两条边**。只有白边时，压在浅色主体（白卡、米色卡）上几乎看不见
 *    边缘，玻璃会「化」进背景；所以浅色主题下缘用一条深色倒角，深色主题下缘
 *    用比上缘弱一档的白边。两条边的亮度差本身就是「厚度」。
 * 2. **饱和主体掺色相**。纯白镜面压在饱和色卡上像贴纸；把镜面往主体色里掺
 *    28%（浅色）/ 34%（深色），高光就属于这块卡，而不是浮在它上面。
 * 3. **极端亮度单独处理**。近白主体（L ≥ 0.66）把镜面压暗、倒角换成主体色
 *    的加深版，否则白上白；近黑主体（L ≤ 0.06）把上缘提亮，否则黑上看不见。
 *
 * 所有透明度都夹在 `[0.06, 0.82]`：低于下限等于没画，高于上限是塑料膜。
 */
export function glossTone(dark: boolean, tint?: string | null): GlassGloss {
  // 基线：浅色玻璃的镜面本来就比底色亮，深色玻璃的镜面要收着。
  let sheenAlpha = dark ? 0.22 : 0.58;
  let sheenMidAlpha = dark ? 0.05 : 0.1;
  let bounceAlpha = dark ? 0.1 : 0.2;
  let rimTopAlpha = dark ? 0.3 : 0.72;
  // 整圈那条边：比上缘弱，浅色取「薄薄一层白」，深色取「更弱的一层白」（深色玻璃
  // 四周都受光，只是上缘更亮）。它的作用是让左右两条边也看得出玻璃有厚度——
  // 只有上下两条内描边时，圆键看着像贴在背景上的贴纸。
  let rimRingAlpha = dark ? 0.18 : 0.34;
  // 深色玻璃不能用黑色倒角：#2b2b2f 上再压一条黑线等于没画。深色玻璃的两条边
  // 都是「受光」的，只是下缘弱一档；浅色玻璃才是经典的一白一暗（上亮下暗）。
  let rimBottomRgb = dark ? WHITE : BLACK;
  let rimBottomAlpha = dark ? 0.14 : 0.1;
  let sheenRgb = WHITE;

  const subject = tint === undefined || tint === null ? null : parseColor(tint);
  if (subject !== null) {
    const luminance = relativeLuminance(subject.rgb);
    const chroma = chromaOf(subject.rgb);
    // 规则 2：饱和主体掺色相。
    if (chroma >= 48) {
      sheenRgb = mixRgb(WHITE, subject.rgb, dark ? 0.34 : 0.28);
      // 整圈那条边跟着镜面掺一点，否则白圈压在饱和色玻璃上会「浮」出来一圈。
      rimRingAlpha *= dark ? 0.9 : 0.8;
    }
    // 规则 3：浅色主体 —— 镜面收暗、倒角换成主体色的加深版。
    if (luminance >= 0.66) {
      sheenAlpha *= 0.62;
      sheenMidAlpha *= 0.7;
      rimRingAlpha *= 0.8;
      if (dark) {
        // 深色玻璃 + 浅色主体：下缘取主体色偏白的一点反光，亮度介于上缘与底色之间。
        rimBottomRgb = mixRgb(WHITE, subject.rgb, 0.35);
        rimBottomAlpha = 0.18;
      } else {
        rimBottomRgb = mixRgb(subject.rgb, BLACK, 0.45);
        rimBottomAlpha = 0.22;
      }
    }
    // 规则 3：近黑主体 —— 上缘提亮。
    if (luminance <= 0.06) {
      rimTopAlpha = dark ? 0.42 : 0.82;
      rimRingAlpha = Math.max(rimRingAlpha, dark ? 0.24 : 0.42);
      bounceAlpha = Math.max(bounceAlpha, 0.14);
    }
  }

  return {
    sheen: toCss(sheenRgb, clampAlpha(sheenAlpha)),
    sheenMid: toCss(sheenRgb, clampAlpha(sheenMidAlpha)),
    bounce: toCss(WHITE, clampAlpha(bounceAlpha)),
    rimTop: toCss(WHITE, clampAlpha(rimTopAlpha)),
    rimRing: toCss(sheenRgb, clampAlpha(rimRingAlpha)),
    rimBottom: toCss(rimBottomRgb, clampAlpha(rimBottomAlpha)),
  };
}

/**
 * 液态玻璃的投影：三条内描边 + 发丝描边 + 两层外影。
 *
 * 为什么要分两层外影，而不是原来的一条 `0 8px 15px`：
 *
 * 1. **接触影**（`0 1px 2px`）：贴着下缘、几乎不扩散。它让玻璃边缘「咬住」背景，
 *    没有它，再深的环境影也会让控件看着在飘。
 * 2. **环境影**（`0 10px 26px`）：更远、更散、更低。它说明这块玻璃浮在内容之上，
 *    圆键 / 抽屉比条 / 面板高一档（同样的圆角下，圆键面积小、需要更深的影才压得住）。
 *
 * 只有一条中等模糊的投影时玻璃像贴纸；只有内描边时它又像画在背景上——两者同时
 * 存在（视频里那圈圆键就是这样）才有「一块有厚度的玻璃浮着」的观感。
 *
 * 内描边三条各管一件事：
 * - `inset 0 1px 0 rimTop`：顶缘受光最强的一条，1px（0.5px 在高分屏上会被抗锯齿抹成灰）；
 * - `inset 0 0 0 1px rimRing`：整圈厚度，弱一档，让左右两条边也看得见玻璃边；
 * - `inset 0 -1px 2px rimBottom`：下缘倒角，浅色主题是暗线、深色主题是更弱的一条亮线。
 */
function liquidShadow(input: GlassMaterialInput, gloss: GlassGloss): string {
  return liquidFrameShadow({ kind: input.kind, dark: input.dark, colors: input.colors, gloss });
}

/**
 * 液态玻璃的外框投影（导出给折射层用）。
 *
 * 高档走 `<Shader>` 折射时，玻璃位图由着色器画，但**阴影仍挂在 `<Shader>` 自己的
 * 盒子上**（见 `GlassSurface.tsx` 的渲染结构注释）。那一路如果沿用
 * `glassKeyShadow` / `glassShadow` 这两个「一条中等模糊」的令牌，就会和 CSS 那一档
 * 长得不一样：一半设备上是视频里那种有厚度的玻璃，另一半是贴纸。所以这里把同一份
 * 分层阴影给出去，两档共用一套数值。
 */
export function liquidFrameShadow(input: {
  readonly kind: GlassSurfaceKind;
  readonly dark: boolean;
  readonly colors: GlassColors;
  readonly gloss: GlassGloss;
}): string {
  const key = input.kind === "key" || input.kind === "sheet";
  const contact = input.dark ? "0 1px 2px rgba(0,0,0,0.45)" : "0 1px 2px rgba(0,0,0,0.10)";
  const ambient = key
    ? input.dark
      ? "0 10px 26px rgba(0,0,0,0.42)"
      : "0 10px 26px rgba(0,0,0,0.12)"
    : input.dark
      ? "0 8px 20px rgba(0,0,0,0.34)"
      : "0 8px 20px rgba(0,0,0,0.08)";
  return [
    `inset 0 1px 0 ${input.gloss.rimTop}`,
    `inset 0 0 0 1px ${input.gloss.rimRing}`,
    `inset 0 -1px 2px ${input.gloss.rimBottom}`,
    `0 0 0 0.5px ${input.colors.glassHairline}`,
    contact,
    ambient,
  ].join(", ");
}

/** 液态玻璃的底色：把 `glassBg` 的透明度压下来，让背景真的透进来。 */
export function liquidBase(colors: GlassColors, dark: boolean): string {
  return colorWithAlpha(colors.glassBg, dark ? 0.4 : 0.46);
}

/**
 * 液态玻璃的镜面渐变：顶部亮、中段几乎透明、下缘回一点光。
 *
 * 角度是 168° 而不是 180°：视频里的圆键高光偏左上，正上方的渐变会让整块玻璃
 * 看起来是「从上往下打光」的塑料，斜一点才像环境光从左上打过来。
 */
export function liquidSheen(gloss: GlassGloss): string {
  return `linear-gradient(168deg, ${gloss.sheen} 0%, ${gloss.sheenMid} 46%, rgba(255,255,255,0) 64%, ${gloss.bounce} 100%)`;
}

/**
 * 折射层用的底色：比 `liquidBase` 再低一点，因为背景已经被着色器采样过一遍，
 * 再压一层 46% 的灰会把折射看没了。取不到背景时仍由 `glassSolid` 兜底
 * （见 `glassShader.ts` 的 `solid` uniform）。
 */
export function refractionTint(colors: GlassColors, dark: boolean): string {
  return colorWithAlpha(colors.glassBg, dark ? 0.32 : 0.42);
}

/**
 * 材质主函数：档位 + 除数 + 明暗 + 主体色 → 可直接展开进 `style` 的一组值。
 *
 * 返回的键永远包含 `backgroundColor` 与 `boxShadow`；`backdropFilter` /
 * `backgroundImage` 只在该档位需要时出现。组件不要自己再拼 `glassBg`，
 * 否则「低档位要实色」这条规则会在某一个组件上悄悄失守。
 */
export function glassSurface(input: GlassMaterialInput): GlassSurface {
  const shadow =
    input.kind === "key" || input.kind === "sheet"
      ? input.colors.glassKeyShadow
      : input.colors.glassShadow;
  if (input.tier === "opaque") {
    return {
      backgroundColor: input.pressed === true ? input.colors.glassPress : input.colors.glassSolid,
      boxShadow: shadow,
    };
  }
  // 内容层（`panel`）= 标准材质，不是液态玻璃（HIG《Materials》）。
  // 半透明 `glassBg` 底 + 常规投影，足够托住内容又保持可读；不画液态玻璃的
  // 镜面渐变与倒角内描边，也不挂逐卡 `backdropFilter`（卡片直接落在平滑渐变
  // 窗口底上，不悬浮于滚动内容之上；省去的实时模糊面能把滚动页从 ~20 个压到 3–6 个）。
  if (input.kind === "panel") {
    return {
      backgroundColor: input.pressed === true ? input.colors.glassPress : input.colors.glassBg,
      boxShadow: shadow,
    };
  }
  const base = input.radius ?? GLASS_RADIUS[input.kind];
  const blurFilter = glassFilter("blur", base, input.divisor, input.dark);
  if (input.tier === "blur") {
    return {
      backgroundColor: input.pressed === true ? input.colors.glassPress : input.colors.glassBg,
      boxShadow: shadow,
      ...(blurFilter === undefined ? {} : { backdropFilter: blurFilter }),
    };
  }
  const gloss = glossTone(input.dark, input.tint);
  const liquidFilter = glassFilter("liquid", base, input.divisor, input.dark);
  // 注意：`backdropFilter` 在悬浮控制面上**保留**。有折射层时它被折射层取代（见
  // `glassRuntime.glassRefraction()`），没有折射层时它就是高档的兜底——
  // 一份 CSS 渐变镜面 + 背景模糊，仍然比不透明底好看，也仍然是「玻璃」。
  return {
    backgroundColor: input.pressed === true ? input.colors.glassPress : liquidBase(input.colors, input.dark),
    backgroundImage: liquidSheen(gloss),
    boxShadow: liquidShadow(input, gloss),
    ...(liquidFilter === undefined ? {} : { backdropFilter: liquidFilter }),
  };
}

/* ───────── 设置项 ───────── */

export interface GlassPreferences {
  readonly quality: GlassQuality;
  readonly divisor: GlassDivisor;
}

/** 持久化键：带 `v1`，结构改动时换键名，旧值留着不读。 */
export const GLASS_STORAGE_KEY = "rein.glass.v1";

/** 档位的选择项 id。`onChoice` 只拿到字符串，所以 id 必须自带语义。 */
export function choiceIdForQuality(quality: GlassQuality): string {
  return `glass-${quality}`;
}

export function choiceIdForDivisor(divisor: GlassDivisor): string {
  return `divisor-${divisor}`;
}

export function qualityFromChoiceId(id: string): GlassQuality | null {
  if (id === "glass-low") return "low";
  if (id === "glass-medium") return "medium";
  if (id === "glass-high") return "high";
  return null;
}

export function divisorFromChoiceId(id: string): GlassDivisor | null {
  if (id === "divisor-1") return 1;
  if (id === "divisor-2") return 2;
  if (id === "divisor-4") return 4;
  return null;
}

export function glassQualityLabel(quality: GlassQuality): string {
  if (quality === "low") return "低 · 不透明";
  if (quality === "medium") return "中 · 背景模糊";
  return "高 · 液态玻璃";
}

export function glassDivisorLabel(divisor: GlassDivisor): string {
  return `${divisor}×`;
}

export function glassTierLabel(tier: GlassTier): string {
  if (tier === "opaque") return "不透明底";
  if (tier === "blur") return "背景模糊";
  return "液态玻璃";
}

/**
 * 解析持久化的设置。
 *
 * 返回 `null` 表示「没有可用值，调用方用默认」——包括读不到、JSON 坏了、
 * 字段不在允许集合里。**不抛异常、也不猜一个中间值**：设置页的值会直接被
 * 用户看见，猜错比缺失更糟。
 */
export function parseGlassPreferences(raw: string | null): GlassPreferences | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const quality = record.quality;
  const divisor = record.divisor;
  const qualityOk = quality === "low" || quality === "medium" || quality === "high";
  const divisorOk = divisor === 1 || divisor === 2 || divisor === 4;
  if (!qualityOk) return null;
  // 除数缺失时退回 2：档位是用户明确选过的，除数没有就取「省一档」的默认。
  return { quality: quality as GlassQuality, divisor: divisorOk ? (divisor as GlassDivisor) : 2 };
}

export function serializeGlassPreferences(prefs: GlassPreferences): string {
  return JSON.stringify({ quality: prefs.quality, divisor: prefs.divisor });
}

/** 把任意数值收敛到合法除数：存储被手改过时不能让它变成 `NaN`。 */
export function coerceDivisor(value: unknown): GlassDivisor {
  return value === 4 ? 4 : value === 2 ? 2 : value === 1 ? 1 : 2;
}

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
// ## 档位只决定「能不能画」
//
// | 档位 | 材质 |
// |---|---|
// | `low` | **不透明**底色（`glassSolid`）+ 常规投影 |
// | `medium` | 半透明染色 + `saturate(150%) blur()` |
// | `high` | 同上；折射着色器可用时再叠折射层（`GlassSurface` 决定） |
//
// 旧实现把 `medium` / `high` 画成两套不同图层，结果「设置页换一档，同一个键长得
// 不一样」。现在**浮动玻璃只有一种材质**（Kimi 风格，见 `glassKimi.ts`）：
// 恒定染色 + 顶部镜面 + 1px 方向性高光 + 轻内阴影 + 深色不投外影。
// 两档的差别只剩「有没有折射着色器」，CSS 出来的东西必须逐字段相同
// （`tests/glass-material.test.mjs` 有一条 `deepEqual` 守着）。
//
// ## 分层：玻璃只属于功能层
//
// Apple HIG《Materials》要求玻璃浮在内容之上、只用于控件与导航这类**功能层**；
// 「Don't use Liquid Glass in the content layer」——内容层元素改用**标准材质**。
// 所以表面类型 `panel`（内容卡片、列表行、页面容器）一律是 `glassBg` 底 +
// 常规投影：不挂逐卡 `backdropFilter`、不画镜面。只有 `key` / `bar` / `sheet` /
// `pill` 这四类浮动面才吃玻璃（四类的差别只有模糊半径与内阴影的软度）。
//
// ## 分辨率除数
//
// NSH 没有把「离屏采样比例」暴露给壳，`backdropFilter` 只收滤镜串。所以除数
// 作用在**模糊核**上：`半径 / 除数`。语义上它等价于「背景按 1/N 的粒度采样」：
// 除数越大越省电、背景越清透（24px → 6px）。这一点在设置页的脚注里写清楚，
// 不把它说成「真的按 1/N 渲染再放大」。

import { parseColor, type Rgb } from "./contrast";
import {
  KIMI_GLASS_PRESETS,
  kimiTone,
  resolveGlassPreset,
  type KimiSurface,
  type LiquidGlassTintMode,
  type LiquidGlassVariant,
} from "./glassKimi";

/** 画面档位。`low` = 不透明，`medium` = 模糊，`high` = 液态玻璃。 */
export type GlassQuality = "low" | "medium" | "high";

/** 分辨率除数：1 = 全采样，2 / 4 = 逐级减半。 */
export type GlassDivisor = 1 | 2 | 4;

/** 解析档位之后的实际材质（降级后可能低于用户选的那一档）。 */
export type GlassTier = "opaque" | "blur" | "liquid";

/** 表面类型：只影响投影强弱与默认模糊半径。`pill` 是搜索胶囊（见 `glassPill.ts`）。 */
export type GlassSurfaceKind = "key" | "bar" | "panel" | "sheet" | "pill";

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
  /** 主体色（当前卡片的来源色 / 强调色）。 */
  readonly tint?: string | null;
  /** 可选覆盖 AI-Bulter 液态玻璃预设（surface / capsule / card / bar）。 */
  readonly variant?: LiquidGlassVariant;
  /** 可选覆盖着色模式（subtle / gradient / uniform）。 */
  readonly tintMode?: LiquidGlassTintMode;
  /** 可选覆盖着色透明度（0..1）。 */
  readonly tintAlpha?: number;
  /** 可选覆盖浅色顶部 22px 重力光泽开关。 */
  readonly gravitySheen?: boolean;
}

export interface GlassSurface {
  readonly backgroundColor: string;
  readonly backgroundImage?: string;
  readonly boxShadow: string;
  readonly backdropFilter?: string;
}

/** 各族表面的默认模糊半径（1:1 对照 AI-Bulter `KIMI_GLASS_PRESETS`：capsule 4px、card 10px）。 */
export const GLASS_RADIUS: Readonly<Record<GlassSurfaceKind, number>> = {
  key: KIMI_GLASS_PRESETS.capsule.blurRadius,
  bar: KIMI_GLASS_PRESETS.capsule.blurRadius,
  panel: 18,
  sheet: KIMI_GLASS_PRESETS.card.blurRadius,
  pill: KIMI_GLASS_PRESETS.capsule.blurRadius,
};

/** 设置项可选的除数。顺序即设置页里的排列顺序。 */
export const GLASS_DIVISORS: readonly GlassDivisor[] = [1, 2, 4];

/** 除数的硬边界：模糊半径不会低于 2px（再小就不像玻璃了）也不会超过 48px。 */
const MIN_RADIUS = 2;
const MAX_RADIUS = 48;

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

function toCss(rgb: Rgb, alpha: number): string {
  const clamped = Math.min(1, Math.max(0, alpha));
  return `rgba(${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])},${Number(clamped.toFixed(3))})`;
}

/**
 * 把一个颜色换成给定 alpha（解析不了就原样返回）。
 *
 * 折射层与 Kimi 材质都要把 `glassBg` / `iosSel` 这类带 alpha 的令牌重新配一个
 * alpha，而它们拿到的只是字符串。放在这里是因为「只认 `#rrggbb` 与
 * `rgb()` / `rgba()`」这条规则必须与材质引擎共享——两处各写一个正则，迟早会对
 * 同一个令牌给出不同答案。
 */
export function colorWithAlpha(color: string, alpha: number): string {
  const parsed = parseColor(color);
  if (parsed === null) return color;
  return toCss(parsed.rgb, alpha);
}

/**
 * 把可选的 `tint`（主体色 / 强调色 / 来源色）解析成 rgb 基色。
 *
 * `tint` 只决定「换成什么颜色」，透明度仍由各表面角色的 `tintAlpha` 统一控制；
 * 无法解析时回落到中性白 / 深灰基底，绝不产出非法颜色串。
 */
export function resolveTintColor(tint: string | null | undefined, fallback: string): string {
  if (typeof tint !== "string" || tint.length === 0) return fallback;
  const parsed = parseColor(tint);
  if (parsed === null) return fallback;
  return `rgb(${Math.round(parsed.rgb[0])},${Math.round(parsed.rgb[1])},${Math.round(parsed.rgb[2])})`;
}

/**
 * 浮动面的外框投影（导出给折射层用）。
 *
 * 高档走 `<Shader>` 折射时，玻璃位图由着色器画，但**阴影仍挂在 `<Shader>` 自己的
 * 盒子上**（见 `GlassSurface.tsx` 的渲染结构注释）。所以 CSS 档与折射档必须共用
 * 同一份数值，否则一半设备上是有厚度的玻璃、另一半是贴纸。
 *
 * Kimi 的规则：**深色不投外影**（实测胶囊外亮度与页面底色完全一致），只留半像素
 * 发丝边收口；浅色才补接触影 + 环境影。内描边不在这里——它由着色器 / `backgroundImage`
 * 画，再叠 `inset` 会在玻璃位图外面多压一条白线。
 */
export function frameShadow(input: {
  readonly kind: GlassSurfaceKind;
  readonly dark: boolean;
  readonly colors: GlassColors;
}): string {
  const tone = kimiTone(input.dark);
  const parts: string[] = [tone.shadow.hairline];
  if (tone.shadow.ambient !== null) parts.push(tone.shadow.ambient);
  if (tone.shadow.contact !== null) parts.push(tone.shadow.contact);
  return parts.join(", ");
}

/**
 * CSS 档（中档 / 无着色器的高档回退）的 1px 方向性内高光，等效着色器 rim：
 * 整圈 `rim.ring` + 朝右上（-40°）的 `rim.top` 峰值。
 *
 * 两层白色叠加后的顶部峰值按 `1 - (1 - ring)(1 - directional) = top` 反推，
 * 使 CSS 档与折射档的峰值透明度一致（浅 .62 / 深 .34，整圈 .18 / .12）。
 */
export function frameRimShadow(dark: boolean): string {
  const { rim } = kimiTone(dark);
  const directional = Number((1 - (1 - rim.top) / (1 - rim.ring)).toFixed(3));
  return [
    `inset 0 0 0 1px rgba(255,255,255,${rim.ring})`,
    `inset -1px 1px 0 rgba(255,255,255,${directional})`,
  ].join(", ");
}

/**
 * 材质主函数：档位 + 除数 + 明暗 → 可直接展开进 `style` 的一组值。
 *
 * 返回的键永远包含 `backgroundColor` 与 `boxShadow`；`backdropFilter` /
 * `backgroundImage` 只在该档位需要时出现。组件不要自己再拼 `glassBg`，
 * 否则「低档位要实色」这条规则会在某一个组件上悄悄失守。
 *
 * 三类材质：
 *
 * | 档位 | 材质 |
 * |---|---|
 * | `opaque`（低档 / 没有背景滤镜） | 实色 `glassSolid` + 常规投影 |
 * | `panel`（内容卡片） | 半透明 `glassBg`，标准材质，不画镜面、不挂模糊 |
 * | 其余浮动面（`key` / `bar` / `sheet` / `pill`） | Kimi 浮动玻璃：恒定染色 + 顶部镜面 + 背景滤镜 |
 */
export function glassSurface(input: GlassMaterialInput): GlassSurface {
  // 内容层（`panel`）= 标准材质，不是浮动玻璃（HIG《Materials》，Kimi 也这么分）。
  // 半透明 `glassBg` 底 + 常规投影，足够托住内容又保持可读；不画镜面、不挂逐卡
  // `backdropFilter`（省去的实时模糊面能把滚动页从 ~20 个压到 3–6 个）。
  if (input.kind === "panel") {
    return {
      backgroundColor:
        input.pressed === true
          ? input.colors.glassPress
          : input.tier === "opaque"
            ? input.colors.glassSolid
            : input.colors.glassBg,
      boxShadow: input.colors.glassShadow,
    };
  }
  // 所有浮动玻璃（含低档不透明底）共用同一套外框发丝边 / 接触影 / 环境影。
  const outerShadow = frameShadow({ kind: input.kind, dark: input.dark, colors: input.colors });
  if (input.tier === "opaque") {
    return {
      backgroundColor: input.pressed === true ? input.colors.glassPress : input.colors.glassSolid,
      boxShadow: outerShadow,
    };
  }
  const preset = resolveGlassPreset(input.kind as KimiSurface, input.dark, {
    variant: input.variant,
    tintMode: input.tintMode,
    tintAlpha: input.tintAlpha,
    blurRadius: input.radius,
    gravitySheen: input.gravitySheen,
  });
  const radius = glassBlurRadius(preset.blurRadius, input.divisor);
  const baseRgb = resolveTintColor(input.tint, preset.tintBaseRgb);
  const tintBg =
    input.pressed === true
      ? input.colors.glassPress
      : colorWithAlpha(baseRgb, preset.tintAlpha);
  const gradientBg =
    input.pressed !== true && preset.tintMode === "gradient"
      ? `linear-gradient(180deg, ${colorWithAlpha(baseRgb, preset.tintAlpha)} 0%, ${colorWithAlpha(
          baseRgb,
          preset.tintAlpha * (input.dark ? 0.35 : 0.6),
        )} 50%, ${colorWithAlpha(baseRgb, 0)} 100%)`
      : undefined;
  const gravitySheen =
    preset.gravitySheen && !input.dark
      ? "linear-gradient(180deg, rgba(253,253,253,0.47) 0%, rgba(237,237,249,0.20) 14%, rgba(253,253,253,0) 26%)"
      : undefined;
  const bgImage = gradientBg ?? gravitySheen;
  return {
    backgroundColor: gradientBg !== undefined ? "transparent" : tintBg,
    ...(bgImage !== undefined ? { backgroundImage: bgImage } : {}),
    // 中档 / CSS 回退档补上与折射着色器同源的 1px 方向性内高光。
    boxShadow: `${outerShadow}, ${frameRimShadow(input.dark)}`,
    backdropFilter: `saturate(${Math.round(preset.saturation * 100)}%) blur(${radius}px)`,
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

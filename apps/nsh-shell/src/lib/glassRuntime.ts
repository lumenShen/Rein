// 玻璃材质的运行时：把用户设置（信号）、持久化、能力探测与降级接到纯引擎上。
//
// 和 `./glass` 的分工：
// - `glass.ts` 只算材质，不 import `nsh`，能被 `node --test` 直接断言；
// - 这个文件碰 `nsh`（`signal` / `Storage` / `platform` / `colorScheme`），
//   负责「用户选了什么」和「这台机器能不能画」。
//
// ## 降级链
//
// ```
// 用户档位           能力                实际材质
//   low   ───────────────────────────→ 不透明底
//   medium ── 无背景滤镜 ─────────────→ 不透明底
//          └─ 有背景滤镜 ────────────→ 背景模糊
//   high  ── 无背景滤镜 ─────────────→ 不透明底
//          └─ 有 ── 滤镜串被拒 ──────→ 不透明底
//                  └─ 通过 ─────────→ 液态玻璃
// ```
//
// 为什么「滤镜串被拒」也要退：渲染器遇到不认识的滤镜会**整条丢掉**，结果是一层
// 半透明但没有模糊的玻璃——比不透明底更难看，也更难归因。宁可自己先退。
//
// ## 关于 GPU / Vulkan
//
// NSH 的渲染器是 wgpu（`nsh-gpu`），Windows / Android 上由它挑 Vulkan / DX12 后端；
// 壳**拿不到**后端名，也开不了自己的着色器（`ext/*` 里只有 JNI 与网络，没有图形面）。
// 所以这里能诚实说的是：材质由渲染器的 GPU 合成路径完成，后端选择权在 wgpu。
// `glassCapability().label` 就按这个口径写，不假装探测到了 Vulkan。

import { Storage, colorScheme, platform, shadersAvailable, signal } from "nsh";
import { palette } from "../theme";
import {
  GLASS_RADIUS,
  GLASS_STORAGE_KEY,
  coerceDivisor,
  colorWithAlpha,
  glassBlurRadius,
  glassFilter,
  glassSurface,
  frameShadow,
  glassTierLabel,
  isValidGlassFilter,
  parseGlassPreferences,
  resolveGlassTier,
  resolveTintColor,
  serializeGlassPreferences,
  type GlassColors,
  type GlassDivisor,
  type GlassPreferences,
  type GlassQuality,
  type GlassSurface,
  type GlassSurfaceKind,
  type GlassTier,
} from "./glass";
import { glassCaptureActive } from "./glassCapture";
import {
  GLASS_REFRACTION_AMOUNT_PT,
  GLASS_REFRACTION_BAND_PT,
  kimiInner,
  kimiTaps,
  kimiTone,
  resolveGlassPreset,
  type KimiSurface,
  type LiquidGlassTintMode,
  type LiquidGlassVariant,
} from "./glassKimi";
import {
  glassRefractionPlan,
  refractionFor,
  refractionTaps,
  type GlassRefractionPlan,
} from "./glassShader";

function platformKey(): string {
  const raw = platform === undefined || platform === null ? "" : platform.os;
  return typeof raw === "string" ? raw.toLowerCase() : "";
}

const MOBILE_OS: ReadonlySet<string> = new Set(["android", "ios"]);
const NATIVE_OS: ReadonlySet<string> = new Set(["android", "ios", "windows", "macos", "linux"]);

/**
 * 着色器是否可用。
 *
 * `shadersAvailable()` 是响应式的，但它在第一个着色器挂载失败时才翻成 false
 * （浏览器没有 WebGL 2 的情况）。所以这里只在**平台没有着色器**时提前返回 false，
 * 其余交给运行时自己报。终端没有渲染器，直接排除。
 */
function shadersReady(): boolean {
  const os = platformKey();
  if (os === "") return false;
  if (platform.idiom === "terminal") return false;
  try {
    return shadersAvailable() === true;
  } catch {
    return false;
  }
}

/**
 * 默认档位：手机从「低」起步，桌面 / 笔记本默认「高」。
 *
 * 手机的依据是 `docs/performance.md` §13：同一台真机上 `backdropFilter` 让滚动
 * 单帧从 8 ms 涨到 30–46 ms。现在有了档位，用户想开模糊 / 液态玻璃可以自己开，
 * 但默认值不能把已经贴住 120 Hz 的列表推回 30 fps。
 */
export function defaultGlassQuality(): GlassQuality {
  return MOBILE_OS.has(platformKey()) ? "low" : "high";
}

/** 默认除数：手机 2×（省一半采样），桌面 1×（全分辨率）。 */
export function defaultGlassDivisor(): GlassDivisor {
  return MOBILE_OS.has(platformKey()) ? 2 : 1;
}

/** 用户选的档位。设置页改它，所有读 `glass()` 的组件会跟着重画。 */
export const glassQuality = signal<GlassQuality>(defaultGlassQuality());

/** 用户选的除数。只影响 `medium` / `high`。 */
export const glassDivisor = signal<GlassDivisor>(defaultGlassDivisor());

export type GlassBackend = "gpu" | "browser" | "unknown";

export interface GlassCapability {
  /** `gpu` = 原生 wgpu 合成；`browser` = 浏览器合成器；`unknown` = 认不出的运行时。 */
  readonly backend: GlassBackend;
  /** 能不能画背景滤镜。认不出的运行时按「不能」处理，直接走不透明底。 */
  readonly backdropFilter: boolean;
  /** 能不能画 GPU 折射层（`<Shader>`）。 */
  readonly refraction: boolean;
  /** 一句可以直接显示在设置页里的说明。 */
  readonly label: string;
}

/**
 * 画得出 `backdropFilter` 的平台。
 *
 * 这不是猜的，是 NSH 文档逐平台列的口径：iOS / macOS / Android 把它画成系统模糊，
 * Windows 与 Web 画全部滤镜，**Linux 与 GPUI 一个都不画**。旧的实现把 Linux 也算进
 * `NATIVE_OS`，于是 Linux 上会得到一层「半透明但没有模糊」的脏灰——正好是低档
 * 想避免的那种。
 */
const BACKDROP_OS: ReadonlySet<string> = new Set(["ios", "macos", "android", "windows"]);

/** Android 的背景模糊从 12（API 31）才有；更早的版本会静默不画。 */
const ANDROID_BACKDROP_API = 31;

/**
 * 背景滤镜能力。
 *
 * 这是一个**平台级**判断，不是对 GPU 的真实探测：壳没有读取渲染后端的 API。
 * 认不出平台（空串）时返回 `false` —— 不透明底在任何后端上都不会出错，
 * 而「半透明 + 没模糊」会。
 */
export function glassCapability(): GlassCapability {
  const os = platformKey();
  if (os === "android") {
    const api = Number.parseInt(platform.version, 10);
    if (Number.isFinite(api) && api < ANDROID_BACKDROP_API) {
      return {
        backend: "gpu",
        backdropFilter: false,
        refraction: shadersReady(),
        label: `Android API ${api}：12 以下不画背景模糊，折射走 GPU 着色器`,
      };
    }
    return {
      backend: "gpu",
      backdropFilter: true,
      refraction: shadersReady(),
      label: "GPU 合成（wgpu，Vulkan）",
    };
  }
  if (BACKDROP_OS.has(os)) {
    return {
      backend: "gpu",
      backdropFilter: true,
      refraction: shadersReady(),
      label: os === "windows" ? "GPU 合成（wgpu，DX12）" : "GPU 合成（wgpu）",
    };
  }
  if (os === "web") {
    return {
      backend: "browser",
      backdropFilter: true,
      // Web 上 NSH 把着色器翻成 GLSL 跑 WebGL 2；没有 WebGL 2 的浏览器会在第一个
      // 着色器挂载时把 `shadersAvailable()` 翻成 false，这里读的就是那个值。
      refraction: shadersReady(),
      label: shadersReady() ? "浏览器合成器（WebGL 2 折射）" : "浏览器合成器",
    };
  }
  if (NATIVE_OS.has(os)) {
    // Linux / GPUI：wgpu 在，但背景滤镜不画。折射仍是可用的。
    return {
      backend: "gpu",
      backdropFilter: false,
      refraction: shadersReady(),
      label: os === "linux" ? "GPU 合成（不画背景模糊，折射走着色器）" : "GPU 合成",
    };
  }
  return { backend: "unknown", backdropFilter: false, refraction: false, label: "未识别的渲染后端" };
}

/** 最近一次自动降级的原因；`null` = 没有降级。 */
let fallbackReason: string | null = null;

export function glassFallbackReason(): string | null {
  return fallbackReason;
}

function degrade(reason: string): GlassTier {
  fallbackReason = reason;
  return "opaque";
}

/**
 * 当前实际材质。
 *
 * 三档的降级链（高层次在低层次之上，逐级退）：
 *
 * ```
 * 低 ──────────────────────────────────────────→ 不透明底
 * 中 ── 画不了背景滤镜 ────────────────────────→ 不透明底
 *      └─ 能画 ────────────────────────────────→ 背景模糊
 * 高 ── 能画折射（着色器） ────────────────────→ 折射层（模糊也由着色器做）
 *      ├─ 画不了折射、能画背景滤镜 ────────────→ 背景模糊（降一级，不报错）
 *      └─ 都画不了 ────────────────────────────→ 不透明底
 * ```
 *
 * 「画不了折射」不是错误，只是这台机器没有 GPU 着色器：设置页仍显示当前实际
 * 材质（「背景模糊」），用户看得出高档没完整生效，但界面不会因此变脏。
 *
 * 用户选低档时**清掉**降级原因——那是主动选择，不是降级。
 */
/**
 * 用户选的档位在这台机器上解析出来的材质。
 *
 * 不因滚动/动画临时改变：用户选的画质档位必须原样保持（120 fps 要在不降档的
 * 前提下从运行时管线里省出来，见 `docs/performance.md` §17）。
 */
export function glassTier(): GlassTier {
  return resolveUserGlassTier();
}

/** 用户选的档位在这台机器上解析出来的材质（设置页状态文案也用它）。 */
function resolveUserGlassTier(): GlassTier {
  const quality = glassQuality();
  if (quality === "low") {
    fallbackReason = null;
    return "opaque";
  }
  const capability = glassCapability();
  const tier = resolveGlassTier(quality, capability.backdropFilter, capability.refraction);
  if (tier === "opaque") {
    return degrade(capability.refraction ? "这台机器画不了背景模糊" : "当前运行时不支持背景滤镜与着色器");
  }
  fallbackReason = null;
  return tier;
}

/**
 * 折射层是否真的会画。
 *
 * 和 `glassTier()` 分开：前者回答「当前材质档位」，这里回答「要不要挂 `<ShaderEffect>`」。
 * 只有高档 + 着色器可用才挂——中档用系统合成的背景模糊更便宜。
 */
export function glassRefracts(): boolean {
  return glassQuality() === "high" && glassCapability().refraction;
}

function glassColors(): GlassColors {
  const c = palette();
  return {
    glassBg: c.glassBg,
    glassSolid: c.glassSolid,
    glassPress: c.iosSel,
    glassHairline: c.glassHairline,
    glassShadow: c.glassShadow,
    glassKeyShadow: c.glassKeyShadow,
  };
}

export interface GlassOptions {
  /** 覆盖该表面类型的默认模糊半径。 */
  readonly radius?: number;
  /** 按下 / 选中：底色换成 `iosSel`，材质不变。 */
  readonly pressed?: boolean;
  /** 主体色：替换中性白 / 深灰基底（来源色 / 强调色），透明度仍由角色 `tintAlpha` 决定。不传就是中性玻璃。 */
  readonly tint?: string | null;
  /** 可选覆盖 AI-Bulter 液态玻璃预设（surface / capsule / card / bar）。 */
  readonly variant?: LiquidGlassVariant;
  /** 可选覆盖着色模式（subtle / gradient / uniform）。 */
  readonly tintMode?: LiquidGlassTintMode;
  /** 可选覆盖着色不透明度（0..1）。 */
  readonly tintAlpha?: number;
  /** 可选覆盖浅色顶部 22px 重力柔光开关。 */
  readonly gravitySheen?: boolean;
  /**
   * 外壳玻璃：在 Android 窄屏上让整屏 provider 的一次背景采图分发到这个面
   * （`docs/performance.md` §17）。着色器与观感不变，只是不再由 Java 单独拍图。
   */
  readonly sharedBackdrop?: boolean;
  /** 可选共享采图分组名（见 `GlassRefractionInput.captureGroup`）。 */
  readonly captureGroup?: string;
}

/**
 * 取一组玻璃 style，直接展开进 `style`：
 *
 * ```tsx
 * <View style={{ ...glass("key"), height: 48 }} />
 * ```
 *
 * 每次调用都会读 `palette()` / `colorScheme()` / `glassQuality()`，所以在组件
 * 渲染期调用就会自动订阅这三个信号——设置页一改，工具栏、Tab Bar、浮条一起重画。
 * **不要**再写 `const GLASS_BLUR = ...` 这种模块级常量：那正是以前改设置不生效的原因。
 */
export function glass(kind: GlassSurfaceKind = "panel", opts: GlassOptions = {}): GlassSurface {
  const divisor = coerceDivisor(glassDivisor());
  const input = {
    tier: "opaque" as GlassTier,
    divisor,
    kind,
    radius: opts.radius ?? GLASS_RADIUS[kind],
    dark: colorScheme() === "dark",
    colors: glassColors(),
    pressed: opts.pressed === true,
    tint: opts.tint ?? null,
    variant: opts.variant,
    tintMode: opts.tintMode,
    tintAlpha: opts.tintAlpha,
    gravitySheen: opts.gravitySheen,
  };
  const tier = glassTier();
  // `glass()` 产出的是 CSS 材质（供 `panel` 或未走折射层的面使用）；Linux / Android < 12
  // 等支持着色器但不画 `backdropFilter` 的平台，纯 CSS 面必须保持不透明，避免半透明脏灰。
  const cssTier: GlassTier = tier !== "opaque" && !glassCapability().backdropFilter ? "opaque" : tier;
  try {
    const surface = glassSurface({ ...input, tier: cssTier });
    if (cssTier !== "opaque" && surface.backdropFilter !== undefined && !isValidGlassFilter(surface.backdropFilter)) {
      const quiet = degrade(`滤镜串不被渲染器接受：${surface.backdropFilter}`);
      return glassSurface({ ...input, tier: quiet });
    }
    return surface;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return glassSurface({ ...input, tier: degrade(`材质计算失败：${reason}`) });
  }
}

/**
 * 折射层的计划；`null` = 这一面不画折射，调用方照常用 `glass()` 的 style。
 *
 * 只在三件事同时成立时返回计划：
 *
 * 1. 用户选了高档；
 * 2. 这台机器的着色器可用（`shadersAvailable()`）；
 * 3. 这个表面类型值得画（`panel` 是 0——内容卡片铺满整列，位移会把邻居折进来）。
 *
 * 返回的 `frame` 是折射层的盒子样式：底色与投影仍然来自 `glass()`，但
 * **不带 `backdropFilter` 与 `backgroundImage`**——模糊由着色器做，镜面由着色器画，
 * 再叠一份 CSS 渐变会把两层高光叠成一团。`borderRadius` 保留：它决定命中测试与
 * 子节点的裁剪，着色器的圆角 SDF 与它取同一个值。
 */
export function glassRefraction(
  kind: GlassSurfaceKind,
  radius: number,
  opts: GlassOptions = {},
): {
  source: string;
  uniforms: GlassRefractionPlan["uniforms"];
  renderScale: number;
  maxSampleOffset: number;
  frame: GlassSurface;
  /** 真高斯层：有它时 `GlassSurface` 会在着色器**下面**先铺一层 `backdropFilter`。 */
  blurFilter?: string;
} | null {
  if (!glassRefracts()) return null;
  const refract = refractionFor(kind);
  if (refract <= 0) return null;
  try {
    const divisor = coerceDivisor(glassDivisor());
    const dark = colorScheme() === "dark";
    const mobile = MOBILE_OS.has(platformKey());
    const colors = glassColors();
    const surfaceKind = kind as KimiSurface;
    const preset = resolveGlassPreset(surfaceKind, dark, {
      variant: opts.variant,
      tintMode: opts.tintMode,
      tintAlpha: opts.tintAlpha,
      blurRadius: opts.radius,
      gravitySheen: opts.gravitySheen,
    });
    const tone = kimiTone(dark);
    const blurPass = glassCapability().backdropFilter && !glassCaptureActive();
    const blurPx = glassBlurRadius(preset.blurRadius, divisor);
    const inner = kimiInner(surfaceKind, dark);
    const baseRgb = resolveTintColor(opts.tint, preset.tintBaseRgb);
    const plan = glassRefractionPlan({
      kind,
      divisor,
      dark,
      mobile,
      tint: colorWithAlpha(baseRgb, preset.tintAlpha),
      solid: colors.glassSolid,
      press: colors.glassPress,
      pressAmount: opts.pressed === true ? 1 : 0,
      rimTop: colorWithAlpha("#ffffff", preset.rimPeakAlpha),
      rimBottom: colorWithAlpha("#ffffff", preset.rimBaseAlpha),
      sheen: "rgba(255,255,255,0)",
      radius: Math.max(0, radius),
      blur: blurPx,
      refract,
      taps: blurPass ? 1 : kimiTaps(divisor),
      sharedBackdrop: blurPass ? false : opts.sharedBackdrop === true,
      captureGroup: opts.captureGroup,
      sat: preset.saturation,
      rimAngle: preset.highlightAngle,
      rimFalloff: preset.highlightFalloff,
      rimAmbient: preset.ambientHighlight,
      innerColor: colorWithAlpha(dark ? "#000000" : "#ffffff", inner.alpha),
      innerBlur: inner.blur,
      innerOffset: inner.offsetY,
      blurScale: tone.blurScale,
      blurMax: tone.blurMax,
      blurPass,
      renderScale: blurPass ? 1 : tone.renderScale,
      // 折射边距 / 位移固定为 10.6pt / 16.7pt，不再随组件短边和预设比例变化。
      refractBand: GLASS_REFRACTION_BAND_PT,
      refractAmount: GLASS_REFRACTION_AMOUNT_PT,
      refractHeightRatio: 0,
      refractAmountRatio: 0,
      depthEffect: preset.depthEffect,
      tintMode: preset.tintMode === "gradient" ? 1 : 0,
      gravitySheen: preset.gravitySheen,
    });
    const shadow = frameShadow({ kind, dark, colors });
    return {
      source: plan.source,
      uniforms: plan.uniforms,
      renderScale: plan.renderScale,
      maxSampleOffset: plan.maxSampleOffset,
      ...(blurPass
        ? {
            // 真高斯层只做模糊，饱和度（1.5×）由着色器单次提振，避免 1.5×1.5 双重过饱和。
            blurFilter: `blur(${blurPx}px)`,
          }
        : {}),
      frame: {
        backgroundColor: "transparent",
        boxShadow: shadow,
      },
    };
  } catch (error) {
    // 折射层的计算失败不该让玻璃整个消失：退回 CSS 材质，并记下降级原因。
    const reason = error instanceof Error ? error.message : String(error);
    fallbackReason = `折射层计算失败，已退回 CSS 材质：${reason}`;
    return null;
  }
}

/**
 * 只取背景滤镜串，给「底色不能换」的浮层用（左一栏、整屏历史面板这类跟三栏布局
 * 绑死的面）。它们的底色是布局的一部分，硬换成 `glassSolid` 会破坏三栏的关系；
 * 但档位为低时同样不该画模糊，所以滤镜要跟着档位走。
 */
export function glassBackdrop(base: number): string | undefined {
  // 注意：这里**不能**因为 `glassRefracts()` 就返回 undefined。这个函数是给
  // 「底色是布局的一部分、不会走 `GlassSurface`」的面（左一栏、整屏历史面板）用的，
  // 它们没有折射层，模糊只能靠 `backdropFilter`。真正叠了折射层的面自己不带滤镜
  // （`glassRefraction()` 的 frame 里没有 `backdropFilter`），两边互不干扰。
  const tier = glassTier();
  if (tier === "opaque" || !glassCapability().backdropFilter) return undefined;
  const filter = glassFilter(tier, base, coerceDivisor(glassDivisor()), colorScheme() === "dark");
  return filter !== undefined && isValidGlassFilter(filter) ? filter : undefined;
}

/** 设置页的一句话状态：「当前：液态玻璃（折射） · GPU 合成…」/「当前：不透明底（自动降级：…）」。 */
export function glassStatusLabel(): string {
  // 不读 `glassTier()`：滚动暂停只是临时的，文案要一直说用户档位在这台机器上的真实材质。
  const tier = resolveUserGlassTier();
  const capability = glassCapability();
  if (fallbackReason !== null) {
    return `当前：${glassTierLabel(tier)}（自动降级：${fallbackReason}）`;
  }
  if (tier === "opaque") {
    return glassQuality() === "low"
      ? "当前：不透明底（低档位，不画背景滤镜）"
      : "当前：不透明底";
  }
  if (tier === "liquid") {
    const divisor = coerceDivisor(glassDivisor());
    return `当前：液态玻璃（折射 ${refractionTaps(divisor)} 次采样） · ${capability.label}`;
  }
  if (glassQuality() === "high") {
    // 高档但画不了折射：如实说清是退到哪一层，不假装还在画液态玻璃。
    return `当前：背景模糊（高档的折射层不可用：这台机器没有 GPU 着色器） · ${capability.label}`;
  }
  return `当前：${glassTierLabel(tier)} · ${capability.label}`;
}

/** 除数脚注：把「24px → 12px」这种可核对的事实写出来，而不是只说省电。 */
export function glassSamplingNote(divisor: GlassDivisor): string {
  const base = GLASS_RADIUS.bar;
  const radius = Math.max(2, Math.round(base / divisor));
  return `${base}px 模糊按 1/${divisor} 计（实际 ${radius}px）`;
}

/** 应用一组设置：写信号 + 落盘 + 清降级原因。 */
export function applyGlassPreferences(prefs: GlassPreferences): void {
  glassQuality.set(prefs.quality);
  glassDivisor.set(coerceDivisor(prefs.divisor));
  fallbackReason = null;
  saveGlassPreferences(prefs);
}

/** 落盘。存储不可用（网页隐私模式等）时静默失败：设置仍在本会话生效。 */
export function saveGlassPreferences(prefs?: GlassPreferences): void {
  const value = serializeGlassPreferences(prefs ?? { quality: glassQuality(), divisor: glassDivisor() });
  try {
    void Promise.resolve(Storage.setItem(GLASS_STORAGE_KEY, value)).catch(() => undefined);
  } catch {
    // 存储不可用不是错误路径：壳照样按当前信号渲染。
  }
}

/**
 * 启动时读一次设置。
 *
 * 读不到 / 解析失败 → 保持平台默认，**不覆盖**成某个兜底值：手机上的默认值
 * 是「低」，桌面是「高」，写死一个反而会让手机默认开模糊。
 */
export async function loadGlassPreferences(): Promise<void> {
  let raw: string | null = null;
  try {
    raw = await Storage.getItem(GLASS_STORAGE_KEY);
  } catch {
    raw = null;
  }
  const prefs = parseGlassPreferences(raw);
  if (prefs === null) return;
  glassQuality.set(prefs.quality);
  glassDivisor.set(coerceDivisor(prefs.divisor));
  fallbackReason = null;
}

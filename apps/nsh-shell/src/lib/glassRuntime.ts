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

import { Storage, colorScheme, platform, signal } from "nsh";
import { palette } from "../theme";
import {
  GLASS_RADIUS,
  GLASS_STORAGE_KEY,
  coerceDivisor,
  glassFilter,
  glassSurface,
  glassTierFor,
  glassTierLabel,
  parseGlassPreferences,
  serializeGlassPreferences,
  type GlassColors,
  type GlassDivisor,
  type GlassPreferences,
  type GlassQuality,
  type GlassSurface,
  type GlassSurfaceKind,
  type GlassTier,
} from "./glass";

function platformKey(): string {
  const raw = platform === undefined || platform === null ? "" : platform.os;
  return typeof raw === "string" ? raw.toLowerCase() : "";
}

const MOBILE_OS: ReadonlySet<string> = new Set(["android", "ios"]);
const NATIVE_OS: ReadonlySet<string> = new Set(["android", "ios", "windows", "macos", "linux"]);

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
  /** 一句可以直接显示在设置页里的说明。 */
  readonly label: string;
}

/**
 * 背景滤镜能力。
 *
 * 这是一个**平台级**判断，不是对 GPU 的真实探测：壳没有读取渲染后端的 API。
 * 认不出平台（空串）时返回 `false` —— 不透明底在任何后端上都不会出错，
 * 而「半透明 + 没模糊」会。
 */
export function glassCapability(): GlassCapability {
  const os = platformKey();
  if (NATIVE_OS.has(os)) {
    return {
      backend: "gpu",
      backdropFilter: true,
      label:
        os === "android" || os === "windows"
          ? "GPU 合成（wgpu，Vulkan / DX12 可用时）"
          : "GPU 合成（wgpu）",
    };
  }
  if (os === "web") {
    return { backend: "browser", backdropFilter: true, label: "浏览器合成器" };
  }
  return { backend: "unknown", backdropFilter: false, label: "未识别的渲染后端" };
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
 * 读 `glassQuality()` 与能力探测；用户选低档时**清掉**降级原因——那是主动选择，
 * 不是降级，设置页不应该显示「自动降级」。
 */
export function glassTier(): GlassTier {
  const quality = glassQuality();
  if (quality === "low") {
    fallbackReason = null;
    return "opaque";
  }
  const capability = glassCapability();
  if (!capability.backdropFilter) {
    return degrade("当前运行时不支持背景滤镜");
  }
  return glassTierFor(quality, true);
}

/** 渲染器接受的滤镜函数（和 `glassFilter()` 生成的集合一致）。 */
const FILTER_SYNTAX =
  /^(?:saturate|brightness|contrast|blur)\(\d+(?:\.\d+)?%?\)(?: (?:saturate|brightness|contrast|blur)\(\d+(?:\.\d+)?%?\))*$/u;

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
  /** 主体色：给光泽定调（来源色 / 强调色）。不传就是中性玻璃。 */
  readonly tint?: string | null;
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
  };
  const tier = glassTier();
  try {
    const surface = glassSurface({ ...input, tier });
    if (tier !== "opaque" && surface.backdropFilter !== undefined && !FILTER_SYNTAX.test(surface.backdropFilter)) {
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
 * 只取背景滤镜串，给「底色不能换」的浮层用（左一栏、整屏历史面板这类跟三栏布局
 * 绑死的面）。它们的底色是布局的一部分，硬换成 `glassSolid` 会破坏三栏的关系；
 * 但档位为低时同样不该画模糊，所以滤镜要跟着档位走。
 */
export function glassBackdrop(base: number): string | undefined {
  if (glassTier() === "opaque") return undefined;
  const filter = glassFilter(glassTier(), base, coerceDivisor(glassDivisor()), colorScheme() === "dark");
  return filter !== undefined && FILTER_SYNTAX.test(filter) ? filter : undefined;
}

/** 设置页的一句话状态：「当前：液态玻璃 · GPU 合成…」/「当前：不透明底（自动降级：…）」。 */
export function glassStatusLabel(): string {
  const tier = glassTier();
  const capability = glassCapability();
  if (fallbackReason !== null) {
    return `当前：${glassTierLabel(tier)}（自动降级：${fallbackReason}）`;
  }
  if (tier === "opaque") {
    return glassQuality() === "low"
      ? "当前：不透明底（低档位，不画背景滤镜）"
      : "当前：不透明底";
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

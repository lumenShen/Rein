// Apple iOS 27 手机端 UI 壳纯布局算法（零 NSH 运行时依赖，可在 `node --test` 直测）。
//
// 1:1 对照 `Apple iOS 27 UI Kit.sketch` 的 `Toolbars` / `Tab Bars` / `System` 规范：
// - 顶部导航键统一 44pt（单圆键 44×44、多键水平玻璃胶囊组、Prominent 蓝色玻璃主键、Back 胶囊）；
// - 对称标题轨道测算，确保 320–440pt 屏宽下居中标题永不偏心且 ≥68pt；
// - 大标题（34pt Bold）随滚动偏移平滑收敛到 54pt 行内标题（17pt Semibold）。

import type { ToolbarButtonView } from "../../view";

/** iOS 27 顶部工具栏标准键尺寸（pt）：1:1 对照 `Toolbars / Buttons / 44pt`。 */
export const MOBILE_NAV_KEY = 44;
/** 水平玻璃胶囊组内的单键槽位（36×36，左右各 4pt 外壳内边距，键间距 6pt）。 */
export const MOBILE_GROUP_INNER = 36;
export const MOBILE_GROUP_PAD_X = 4;
export const MOBILE_GROUP_GAP = 6;
/** 独立玻璃元素之间的间距（pt）。 */
export const MOBILE_NAV_GAP = 8;
/** 返回胶囊在带短标题时预留的额外文案宽（pt）。 */
export const MOBILE_BACK_LABEL_EXTRA = 34;
/** 行内居中标题字号（pt，SF Pro Semibold 17）。 */
export const MOBILE_TITLE_FONT = 17;
/** 为居中标题保底留出的最小宽度（4 个中文字）。 */
export const MOBILE_MIN_TITLE_WIDTH = 68;
/** 大标题开始收敛与完全收进顶栏的滚动偏移（pt）。 */
export const LARGE_TITLE_FADE_START = 16;
export const LARGE_TITLE_FADE_END = 42;

export type MobileNavCluster =
  | { readonly kind: "back"; readonly button: ToolbarButtonView }
  | { readonly kind: "prominent"; readonly button: ToolbarButtonView }
  | { readonly kind: "single"; readonly button: ToolbarButtonView }
  | { readonly kind: "group"; readonly buttons: readonly ToolbarButtonView[] };

/**
 * 按 iOS 27 `Toolbars` 规则将一侧按钮分组：
 * - `back` 独占一颗返回胶囊；
 * - `primary` 独占一颗 Prominent 蓝色染色玻璃圆键；
 * - 连续 2–3 颗普通动作键自动合成为一颗 `Horizontal Group` 液态玻璃胶囊；
 * - 单颗普通动作键渲染为 44×44 独立玻璃圆键。
 */
export function groupMobileNavButtons(
  buttons: readonly ToolbarButtonView[],
): readonly MobileNavCluster[] {
  const clusters: MobileNavCluster[] = [];
  let pendingPlain: ToolbarButtonView[] = [];

  const flushPlain = (): void => {
    if (pendingPlain.length === 0) return;
    if (pendingPlain.length === 1) {
      clusters.push({ kind: "single", button: pendingPlain[0] });
    } else {
      clusters.push({ kind: "group", buttons: pendingPlain });
    }
    pendingPlain = [];
  };

  for (const button of buttons) {
    if (button.variant === "back") {
      flushPlain();
      clusters.push({ kind: "back", button });
      continue;
    }
    if (button.variant === "primary") {
      flushPlain();
      clusters.push({ kind: "prominent", button });
      continue;
    }
    pendingPlain.push(button);
  }
  flushPlain();
  return clusters;
}

/** 计算单个分组占用的水平宽度（pt）。 */
export function mobileNavClusterWidth(
  cluster: MobileNavCluster,
  backIconOnly: boolean,
): number {
  if (cluster.kind === "back") {
    return backIconOnly ? MOBILE_NAV_KEY : MOBILE_NAV_KEY + MOBILE_BACK_LABEL_EXTRA;
  }
  if (cluster.kind === "group") {
    const n = cluster.buttons.length;
    return MOBILE_GROUP_PAD_X * 2 + n * MOBILE_GROUP_INNER + Math.max(0, n - 1) * MOBILE_GROUP_GAP;
  }
  return MOBILE_NAV_KEY;
}

/** 计算一侧按钮区总宽度（pt）。 */
export function mobileNavSideWidth(
  clusters: readonly MobileNavCluster[],
  backIconOnly: boolean,
): number {
  if (clusters.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < clusters.length; i += 1) {
    if (i > 0) total += MOBILE_NAV_GAP;
    total += mobileNavClusterWidth(clusters[i], backIconOnly);
  }
  return total;
}

export interface MobileNavMetrics {
  readonly leadClusters: readonly MobileNavCluster[];
  readonly toolClusters: readonly MobileNavCluster[];
  readonly hideBackLabel: boolean;
  readonly sideWidth: number;
  readonly titleGap: number;
}

/**
 * 算清对称标题轨道：两侧按较宽一边等宽留位，保证标题几何中心严格对齐视口中线；
 * 320pt 窄屏空间紧张时自动收起返回胶囊文案（只留 44×44 返回圆键），守住标题最小 68pt。
 */
export function measureMobileNavBar(input: {
  readonly availableWidth: number;
  readonly gutter: number;
  readonly lead: readonly ToolbarButtonView[];
  readonly tools: readonly ToolbarButtonView[];
}): MobileNavMetrics {
  const leadClusters = groupMobileNavButtons(input.lead);
  const toolClusters = groupMobileNavButtons(input.tools);
  const titleGap = input.availableWidth <= 340 ? 6 : 10;
  const hasBack = leadClusters.some((cluster) => cluster.kind === "back");

  const fullLead = mobileNavSideWidth(leadClusters, false);
  const toolWidth = mobileNavSideWidth(toolClusters, false);
  const maxAllowedSide =
    (input.availableWidth - MOBILE_MIN_TITLE_WIDTH) / 2 - input.gutter - titleGap;

  const hideBackLabel = hasBack && fullLead > maxAllowedSide;
  const effectiveLead = hideBackLabel ? mobileNavSideWidth(leadClusters, true) : fullLead;
  const sideWidth = Math.max(effectiveLead, toolWidth);

  return {
    leadClusters,
    toolClusters,
    hideBackLabel,
    sideWidth,
    titleGap,
  };
}

/**
 * 滚动偏移 → 大标题收敛进度（0 = 展开态显示 34pt 大标题，1 = 完全收进 54pt 顶栏）。
 */
export function largeTitleCollapseProgress(scrollY: number): number {
  if (!Number.isFinite(scrollY) || scrollY <= LARGE_TITLE_FADE_START) return 0;
  if (scrollY >= LARGE_TITLE_FADE_END) return 1;
  return (scrollY - LARGE_TITLE_FADE_START) / (LARGE_TITLE_FADE_END - LARGE_TITLE_FADE_START);
}

/**
 * 计算桌面预览下状态栏右侧安全留白：避开 Windows 窗口最小化 / 最大化 / 关闭按钮，
 * 避免信号、Wi-Fi 与电量图标与系统窗口键重叠。
 */
export function statusBarTrailingPadding(windowTitleBarRight: number): number {
  const safeRight = Number.isFinite(windowTitleBarRight) ? Math.max(0, windowTitleBarRight) : 0;
  return safeRight > 0 ? safeRight + 10 : 22;
}

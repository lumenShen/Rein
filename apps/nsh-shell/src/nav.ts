// NSH 绑定待 M0 验证后接入。
// 本文件只包含 Tab Bar 容量与收纳的纯布局规则：不 import 任何 NSH 模块，
// 不含业务规则、权限判断或数据访问。视图项由宿主提供，这里只决定哪些直出、哪些收纳。

import type { IconName } from "./icons";

export interface ShellNavItem {
  readonly id: string;
  readonly label: string;
  /** Tab Bar 上的短名（窄槽位只放得下 2 个字左右） */
  readonly shortLabel: string;
  readonly icon: IconName;
  /** 侧栏徽标文案（如「1 冲突」「2 未激活」），由宿主计算 */
  readonly badgeLabel?: string;
  /** 是否正在运行（番茄钟等），仅用于展示运行指示点 */
  readonly live?: boolean;
}

/** 主胶囊固定 5 个槽位：390px 宽下每槽约 53px（图标 24px + 10px 文字）。 */
export const TAB_SLOTS = 5;

export interface TabSplit<T> {
  readonly direct: readonly T[];
  readonly overflow: readonly T[];
}

/**
 * 标签 ≤5 全部直出；>5 时前 4 个直出，其余按导航顺序收进「更多」键，「更多」占第 5 槽。
 * 桌面端侧栏不受容量限制，列出全部视图。
 */
export function splitTabs<T>(items: readonly T[]): TabSplit<T> {
  if (items.length <= TAB_SLOTS) return { direct: items, overflow: [] };
  return { direct: items.slice(0, TAB_SLOTS - 1), overflow: items.slice(TAB_SLOTS - 1) };
}

/** 当前视图是否落在收纳里；落在收纳里时「更多」键要显示该项图标与短名。 */
export function overflowCurrent<T extends { readonly id: string }>(
  overflow: readonly T[],
  pageId: string,
): T | undefined {
  return overflow.find((item) => item.id === pageId);
}

// 动作库展示层的纯映射：部位小图标与卡片网格参数。
// 不 import `nsh`，供视图组件与 `node --test` 直接复用。

import type { IconName } from "../icons";

const PART_ICONS: Readonly<Record<string, IconName>> = {
  chest: "dumbbell",
  back: "layers",
  "upper legs": "activity",
  "lower legs": "activity",
  shoulders: "user",
  "upper arms": "dumbbell",
  "lower arms": "hand",
  waist: "user",
  neck: "user",
  cardio: "heart",
};

/** 部位侧栏与横向胶囊的小图标。 */
export function partIcon(partId: string): IconName {
  return PART_ICONS[partId] ?? "grid";
}

/** 网格几何（macOS 27 Medium 侧栏 232pt + 内容网格）。 */
export const LIBRARY_GRID = {
  sidebarW: 232,
  cardMaxW: 280,
  maxColumns: 5,
  minColumns: 2,
  gap: 12,
  listPadX: 20,
  listPadXNarrow: 16,
} as const;

/** 由可用内容宽度计算列数（保持原有 390→2 / 900→3 / 1200→4 / ≥1900→5 的档位）。 */
export function libraryColumns(areaWidth: number, narrow: boolean): number {
  const padX = narrow ? LIBRARY_GRID.listPadXNarrow : LIBRARY_GRID.listPadX;
  const available = areaWidth - padX * 2;
  if (available <= 0) return LIBRARY_GRID.minColumns;
  const { cardMaxW, gap, minColumns, maxColumns } = LIBRARY_GRID;
  const fit = Math.ceil((available + gap) / (cardMaxW + gap));
  return Math.max(minColumns, Math.min(maxColumns, fit));
}

/** 网格最大宽度（卡片不无限拉宽，超宽时整块居中）。 */
export function libraryGridMaxWidth(): number {
  const { cardMaxW, maxColumns, gap, listPadX } = LIBRARY_GRID;
  return maxColumns * cardMaxW + (maxColumns - 1) * gap + listPadX * 2;
}

// NSH 绑定待 M0 验证后接入。
// 本文件只包含时间轴的纯布局换算：不 import 任何 NSH 模块，
// 不做时区换算、重复规则展开或任何领域判断。起止分钟由宿主投影后传入。
// 小时高度必须与 theme.css 的 --agenda-hour-height 保持一致（默认 56px）。

export interface TimelineRange {
  /** 可见区间起点（小时，0–23） */
  readonly hourStart: number;
  /** 可见区间终点（小时，1–24） */
  readonly hourEnd: number;
  /** 每小时像素高度，与 --agenda-hour-height 一致 */
  readonly hourHeight: number;
}

export const TIMELINE_DEFAULTS: TimelineRange = { hourStart: 6, hourEnd: 22, hourHeight: 56 };

/** 短条目最小高度：不足 30 分钟的条目也保持可点 */
export const TIMELINE_MIN_BLOCK_HEIGHT = 30;
/** 低于该高度改用单行排布 */
export const TIMELINE_COMPACT_BELOW = 44;

export interface TimelineBlockInput {
  readonly startMinute: number;
  readonly endMinute: number;
  /** 重叠条目分列：第几列 / 共几列 */
  readonly column?: number;
  readonly columns?: number;
}

export interface TimelineBlockLayout {
  readonly top: number;
  readonly height: number;
  readonly leftPercent: number;
  readonly widthPercent: number;
  readonly compact: boolean;
}

export function timelineHeight(range: TimelineRange): number {
  return (range.hourEnd - range.hourStart) * range.hourHeight;
}

/** 第 index 个小时刻度的纵向偏移 */
export function hourTickOffset(index: number, range: TimelineRange): number {
  return index * range.hourHeight;
}

export function layoutTimelineBlock(input: TimelineBlockInput, range: TimelineRange): TimelineBlockLayout {
  const top = ((input.startMinute - range.hourStart * 60) / 60) * range.hourHeight;
  const minutes = input.endMinute - input.startMinute;
  const height = Math.max(TIMELINE_MIN_BLOCK_HEIGHT, (minutes / 60) * range.hourHeight - 2);
  const columns = input.columns && input.columns > 0 ? input.columns : 1;
  const column = input.column && input.column > 0 ? input.column : 0;
  return {
    top,
    height,
    leftPercent: (column / columns) * 100,
    widthPercent: 100 / columns,
    compact: height < TIMELINE_COMPACT_BELOW,
  };
}

/** 当前时间线的纵向偏移；不在可见区间内返回 null */
export function nowLineOffset(nowMinute: number, range: TimelineRange): number | null {
  if (nowMinute < range.hourStart * 60 || nowMinute > range.hourEnd * 60) return null;
  return ((nowMinute - range.hourStart * 60) / 60) * range.hourHeight;
}

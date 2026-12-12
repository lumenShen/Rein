import type { AgendaPriority } from "../../lib/agendaPriority";
// 日程页的展示视图模型：只描述「画什么」，不含重复规则、时区换算或完成事实的推导。
// 这些结构由宿主适配层投影后传入；页面与子视图只读它们并上抛交互。

export type AgendaScale = "day" | "week" | "month" | "quadrant" | "browse";
export type AgendaMonthMode = "list" | "timeline" | "progress" | "trend";
export type AgendaBrowseLayout = "list" | "card";

export type AgendaItemKind = "event" | "occurrence" | "reminder";
// 唯一来源是 `agenda/model.ts`。这里原来又定义了一遍，加 `completed` 时
// 两处只改一处就会编译失败——重复的类型定义没有收益，只有这种失败。
import type { AgendaItemStatus } from "../../agenda/model";

export type { AgendaItemStatus };
export type AgendaQuadrant = 1 | 2 | 3 | 4;

export interface AgendaItemView {
  readonly id: string;
  readonly occurrenceId: string;
  readonly dateKey: string;
  readonly title: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly startLabel: string;
  readonly endLabel: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  /**
   * 优先级。来自服务端投影；v2 迁入的条目靠它区分紧急与普通。
   * 缺省表示「普通」——不要在渲染层写 `|| "normal"`，语义归一在 `lib/agendaPriority.ts`。
   */
  readonly priority?: AgendaPriority;
  readonly kind: AgendaItemKind;
  readonly status?: AgendaItemStatus;
  readonly conflict?: boolean;
  readonly allDay?: boolean;
  readonly done?: number;
  readonly need?: number;
  readonly quadrant?: AgendaQuadrant;
  readonly column?: number;
  readonly columns?: number;
  readonly selected?: boolean;
}

export interface AgendaChipView {
  readonly id: string;
  readonly label: string;
  readonly tone?: "danger" | "accent" | "warn";
  readonly sourceId?: string;
}

export interface AgendaWeekStripDay {
  readonly dateKey: string;
  readonly dowLabel: string;
  readonly dayLabel: string;
  readonly hasItems: boolean;
  readonly today: boolean;
  readonly selected: boolean;
}

export interface AgendaDayPeriod {
  readonly scale: "day";
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly chips: readonly AgendaChipView[];
  readonly strip: readonly AgendaWeekStripDay[];
  readonly allDay: readonly AgendaItemView[];
  readonly items: readonly AgendaItemView[];
  readonly emptyHint: string;
  readonly nowMinute?: number;
}

export interface AgendaWeekDayView {
  readonly dateKey: string;
  readonly dowLabel: string;
  readonly dayLabel: string;
  readonly caption: string;
  readonly today: boolean;
  readonly selected: boolean;
  readonly count: number;
  readonly done: number;
  readonly allDay: readonly AgendaItemView[];
  readonly timed: readonly AgendaItemView[];
}

export interface AgendaWeekPeriod {
  readonly scale: "week";
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly startKey: string;
  readonly endKey: string;
  readonly days: readonly AgendaWeekDayView[];
}

export interface AgendaMonthDotView {
  readonly occurrenceId: string;
  readonly sourceId: string;
  readonly completed: boolean;
}

export interface AgendaMonthSegmentView {
  readonly occurrenceId: string;
  readonly sourceId: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly allDay: boolean;
  readonly completed: boolean;
}

export interface AgendaMonthCellView {
  readonly dateKey: string;
  readonly day: number;
  readonly inMonth: boolean;
  readonly today: boolean;
  readonly selected: boolean;
  readonly count: number;
  readonly done: number;
  readonly percent: number;
  readonly dots: readonly AgendaMonthDotView[];
  readonly segments: readonly AgendaMonthSegmentView[];
  readonly more: number;
  readonly weeklyCounts: readonly number[];
  readonly weeklyDoneCounts: readonly number[];
  readonly items: readonly AgendaItemView[];
}

export interface AgendaMonthPeriod {
  readonly scale: "month";
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly weeks: readonly (readonly AgendaMonthCellView[])[];
  readonly count: number;
  readonly done: number;
  readonly activeDays: number;
}

export interface AgendaBrowseDayView {
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly today: boolean;
  readonly selected: boolean;
  readonly count: number;
  readonly done: number;
  readonly allDay: readonly AgendaItemView[];
  readonly items: readonly AgendaItemView[];
}

export interface AgendaBrowsePeriod {
  readonly scale: "browse";
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly days: readonly AgendaBrowseDayView[];
}

export interface AgendaQuadrantBucketView {
  readonly quadrant: AgendaQuadrant;
  readonly label: string;
  readonly hint: string;
  readonly items: readonly AgendaItemView[];
}

export interface AgendaQuadrantPeriod {
  readonly scale: "quadrant";
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly buckets: readonly AgendaQuadrantBucketView[];
}

export type AgendaPeriod =
  | AgendaDayPeriod
  | AgendaWeekPeriod
  | AgendaMonthPeriod
  | AgendaBrowsePeriod
  | AgendaQuadrantPeriod;

export interface AgendaPeriodSet {
  readonly prev: AgendaPeriod;
  readonly current: AgendaPeriod;
  readonly next: AgendaPeriod;
}

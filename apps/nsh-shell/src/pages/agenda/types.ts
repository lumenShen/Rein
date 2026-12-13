import type { AgendaPriority } from "../../lib/agendaPriority";
import type { AgendaRecurrenceDraft } from "../../lib/agendaRecurrence";
// 日程页的展示视图模型：只描述「画什么」，不含重复规则、时区换算或完成事实的推导。
// 这些结构由宿主适配层投影后传入；页面与子视图只读它们并上抛交互。

export type AgendaScale = "day" | "week" | "month" | "quadrant" | "browse";
export type AgendaMonthMode = "list" | "timeline" | "progress" | "trend";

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
  readonly caption: string;
  readonly today: boolean;
  readonly count: number;
  readonly done: number;
  readonly allDay: readonly AgendaItemView[];
  readonly items: readonly AgendaItemView[];
}

/**
 * 浏览：以今天为锚点的日期轴。
 *
 * 这里**不**预先展开整段历史：只给出一段日期区间和「按日期投影一天」的函数。
 * `List` 只为视口附近的行要数据（原生虚拟列表就是「锚点 + 绝对定位」，由平台算行位置），
 * 所以打开浏览既不会先算两年、也不会先画出两年。
 */
export interface AgendaBrowsePeriod {
  readonly scale: "browse";
  /** 锚点：打开时置顶的那一天（今天）。 */
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  /** 日期区间的两端（含）：一条可展开的日期轴。 */
  readonly startKey: string;
  readonly endKey: string;
  /** 投影某一天；只为真正要显示的行调用，调用方按日期缓存。 */
  readonly dayOf: (dateKey: string) => AgendaBrowseDayView;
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

/** 详情面板的三种模式：看一条、改一条、新建一条。 */
export type AgendaSheetMode = "view" | "edit" | "create";

/**
 * 附件（元数据）。
 *
 * 内容不在日程里：`uri` 可以是 `https://`、`file://` 或插件路由，壳原样交给系统打开。
 */
export interface AgendaAttachmentView {
  readonly id: string;
  readonly name: string;
  readonly uri: string;
  readonly mime?: string;
  /** 已格式化的大小（`1.2 MB`）；来源没给字节数时省略。 */
  readonly sizeLabel?: string;
}

/** 重复规则的一句话说明（换算见 `lib/agendaRecurrence.ts`）。 */
export interface AgendaRecurrenceView {
  /** `每天` / `工作日` / `每周 周一、周三` / `每 2 周 周二`。 */
  readonly ruleLabel: string;
  /** 截止日期（已翻译成 `2026年3月1日`）；没有截止时省略。 */
  readonly untilLabel?: string;
  /** 系列标识（诊断用，默认收在「更多信息」里）。 */
  readonly seriesLabel?: string;
}

/** 打卡状态。`need` 是目标次数，`done` 是已打卡次数。 */
export interface AgendaCheckInView {
  readonly done: number;
  readonly need: number;
  /** 来源提供的连续天数；没有就是未知，不要编一个 0。 */
  readonly streak?: number;
  /** 最近一次打卡的说明（`今天 08:12`）；从未打卡时省略。 */
  readonly lastLabel?: string;
}

export type AgendaSyncMode = "local" | "shared" | "plugin";

/**
 * 来源绑定：这条投影属于谁、能不能在这里改、怎么跳回来源。
 *
 * 这是「双向绑定」的展示面：`pluginId` + `entityId` + `seriesId` 是投影键的三段，
 * 插件用它把自己的业务实体和这条日程对上；`mode` 决定壳能改哪些字段。
 */
export interface AgendaBindingView {
  readonly pluginId: string;
  readonly pluginLabel: string;
  readonly entityId?: string;
  readonly seriesId?: string;
  readonly revision?: number;
  /** 点击跳回的插件路由；没有时不能「打开来源」。 */
  readonly route?: string;
  readonly mode: AgendaSyncMode;
  /** 标题 / 时间 / 重复能否在壳里改。 */
  readonly businessEditable: boolean;
  /** 备注 / 打卡 / 附件 / 位置能否在壳里改。 */
  readonly annotationsEditable: boolean;
  /** 来源插件提供的深链（「在课表里打开」…）。 */
  readonly links: readonly { readonly label: string; readonly route: string }[];
}

/** 来源插件塞进详情面板的只读字段。壳不解释 `key`。 */
export interface AgendaDetailFieldView {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly tone?: "normal" | "accent" | "warn" | "danger";
}

/** 编辑表单里的附件草稿。 */
export interface AgendaAttachmentDraft {
  readonly id: string;
  readonly name: string;
  readonly uri: string;
}

/** 编辑表单里的打卡草稿。 */
export interface AgendaCheckInDraft {
  readonly enabled: boolean;
  readonly need: number;
}

// slot types below

/**
 * 面板里的草稿。新建与编辑共用同一份，由宿主持有：页面组件不存业务状态，
 * 只把它画出来、把改动上抛。
 */
export interface AgendaSheetDraft {
  readonly mode: AgendaSheetMode;
  /** 编辑的目标；新建时为 null。 */
  readonly itemId: string | null;
  readonly title: string;
  /** 所在日期（YYYY-MM-DD，本地时区）。 */
  readonly dateKey: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly allDay: boolean;
  readonly priority: AgendaPriority;
  readonly note: string;
  /** 自定义位置。 */
  readonly location: string;
  /** 重复草稿（换算见 `lib/agendaRecurrence.ts`）。 */
  readonly recurrence: AgendaRecurrenceDraft;
  /** 打卡草稿；`enabled=false` 表示这条日程不打卡。 */
  readonly checkIn: AgendaCheckInDraft;
  /** 附件草稿（按顺序展示）。 */
  readonly attachments: readonly AgendaAttachmentDraft[];
  /**
   * 业务字段（标题 / 时间 / 重复）能否改。
   *
   * 来源插件拥有业务字段时不置灰整个面板，而是把这几项变成只读并说明「去插件里改」——
   * 备注、打卡、附件仍然要在壳里可写，否则「导入的课程不能记笔记」。
   */
  readonly businessEditable: boolean;
  /** 用户注解（备注 / 打卡 / 附件 / 位置）能否改。 */
  readonly annotationsEditable: boolean;
  /** 保存请求进行中：保存键置灰，避免重复提交。 */
  readonly saving: boolean;
}

/** 查看模式展示用的条目：投影行 + 所在日期 + 已翻译成文案的标签。 */
export interface AgendaSheetItem {
  readonly id: string;
  readonly title: string;
  readonly dateKey: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly allDay: boolean;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly status?: AgendaItemStatus;
  readonly priority?: AgendaPriority;
  readonly note?: string;
  readonly categoryLabel?: string;
  readonly relatedTitle?: string;
  readonly quadrantLabel?: string;
  readonly conflict?: boolean;
  /** 训练课的配重参考；其他条目没有这一行。 */
  readonly plates?: string;
  /** 自定义位置。 */
  readonly location?: string;
  /** 附件。 */
  readonly attachments?: readonly AgendaAttachmentView[];
  /** 重复说明；不重复时省略。 */
  readonly recurrence?: AgendaRecurrenceView;
  /** 打卡状态；`undefined` = 这条日程不支持打卡。 */
  readonly checkIn?: AgendaCheckInView;
  /** 来源绑定与可编辑性。 */
  readonly binding?: AgendaBindingView;
  /** 插件插槽的一句话摘要。 */
  readonly detailSummary?: string;
  /** 插件插槽的只读字段。 */
  readonly detailFields?: readonly AgendaDetailFieldView[];
  /** 时区（IANA 原始值）；没有时省略。 */
  readonly timeZone?: string;
  /** 这一天在系列里是第几次；来源没给时省略。 */
  readonly occurrenceLabel?: string;
}

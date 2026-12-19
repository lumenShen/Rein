// 日程详情面板的常量、对外 props 与时间/日期文案。
//
// 从 `ItemSheet.tsx`（1303 行）拆出。这里没有任何 JSX。

import { parseDateKey } from "../../../agenda/model";
import type { AgendaPriority } from "../../../lib/agendaPriority";
import type { AgendaRecurrenceMode } from "../../../lib/agendaRecurrence";
import { pad2 } from "../shared";
import type { AgendaSheetDraft, AgendaSheetItem } from "../types";

export const WEEKDAY_LABEL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
export const PRIORITIES: readonly AgendaPriority[] = ["low", "normal", "high", "urgent"];
export const STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认",
  proposed: "AI 建议",
  in_progress: "进行中",
  completed: "已完成",
};
/** 重复模式的四个入口。顺序固定：不重复 → 每天 → 工作日 → 每周（越来越具体）。 */
export const RECURRENCE_MODES: readonly { readonly mode: AgendaRecurrenceMode; readonly label: string }[] = [
  { mode: "none", label: "不重复" },
  { mode: "daily", label: "每天" },
  { mode: "workdays", label: "工作日" },
  { mode: "weekly", label: "每周" },
];

export interface AgendaItemSheetProps {
  /** 草稿访问器；null = 面板关闭。 */
  readonly draft: () => AgendaSheetDraft | null;
  /** 查看模式下的条目（标签已翻译成文案）；null = 条目已不在。 */
  readonly item: () => AgendaSheetItem | null;
  readonly narrow: () => boolean;
  /** 今天（YYYY-MM-DD），日期步进器用它提示「今天 / 明天」。 */
  readonly todayKey: () => string;
  /** 最近一次写入失败的原因；null = 没有。草稿会保留，用户可以直接重试。 */
  readonly error: () => string | null;
  readonly onChange: (patch: Partial<AgendaSheetDraft>) => void;
  readonly onEdit: () => void;
  /** 编辑中途取消：回到查看模式；新建时直接关闭。 */
  readonly onCancelEdit: () => void;
  readonly onClose: () => void;
  readonly onSave: () => void;
  readonly onDelete: () => void;
  readonly onToggleDone: () => void;
  /** 接受 AI 建议：把状态从 proposed 改成 confirmed。 */
  readonly onAccept: () => void;
  /** 打卡一次（只在条目支持打卡时出现）。 */
  readonly onCheckIn: () => void;
  /** 打开来源插件的页面；`route` 为空时由宿主提示「没有可打开的页面」。 */
  readonly onOpenSource: (route: string | undefined, label: string) => void;
}

export function minuteLabel(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, minute));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

/** 时间输入框只认 00:00–23:59；跨零点的结束时间显示成 23:59。 */
export function fieldValue(minute: number): string {
  return minuteLabel(Math.min(minute, 1439));
}

export function parseMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const minute = Number(match[1]) * 60 + Number(match[2]);
  return minute >= 0 && minute <= 1439 ? minute : null;
}

export function dateLabel(dateKey: string | undefined): string {
  if (!dateKey) return "";
  const date = parseDateKey(dateKey);
  return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_LABEL[date.getDay()]}`;
}

export function shortDateLabel(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function relativeLabel(dateKey: string, todayKey: string): string | null {
  const delta = Math.round(
    (parseDateKey(dateKey).getTime() - parseDateKey(todayKey).getTime()) / 86_400_000,
  );
  if (delta === 0) return "今天";
  if (delta === 1) return "明天";
  if (delta === -1) return "昨天";
  return null;
}

export function durationLabel(item: AgendaSheetItem): string | null {
  if (item.allDay) return null;
  const minutes = item.endMinute - item.startMinute;
  if (minutes <= 0) return null;
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} 小时` : `${hours.toFixed(1)} 小时`;
}

/** 一张详情卡：图标 + 标题 + 内容（可带一个右侧小动作）。 */

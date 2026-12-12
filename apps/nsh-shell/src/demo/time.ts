// 演示层与视图层共用的时间工具。
//
// 为什么单独成文件：这些函数被日程、番茄钟、设置三个页面同时消费，
// 而它们**不依赖任何数据**——只做「本地日期 ↔ 分钟 ↔ 键」的换算。
// 混在 1940 行的实现文件里时，改一个日期格式要在一堆投影函数中间找。

import {
  addDays,
  formatDateKey,
  offsetOfDate,
  parseDateKey,
  scopeTitle,
  startOfWeek,
} from "../agenda/model";
import type { AgendaScale } from "../pages/agenda/types";

export const DOW = ["日", "一", "二", "三", "四", "五", "六"];

/**
 * 相对今天偏移 N 天的 `Date`（本地时区零点）。
 * 用 `setDate` 而不是毫秒加减：跨夏令时的那一天，毫秒加减会偏一小时。
 */
function dayDate(offset: number): Date {
  return parseDateKey(dateKeyForOffset(offset));
}

export function fmt(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

export function todayKey(): string {
  return formatDateKey(new Date());
}

export function dateKeyForOffset(offset: number): string {
  return addDays(todayKey(), offset);
}

export function offsetForKey(dateKey: string): number {
  return offsetOfDate(dateKey, todayKey());
}

export function dayLabel(offset: number): string {
  const date = dayDate(offset);
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  if (offset === 0) return "今天";
  if (offset === -1) return "昨天";
  return `${md} 周${DOW[date.getDay()]}`;
}



export function dateKeyLabel(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function weekDayCaption(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return `周${DOW[date.getDay()]}`;
}

export function weekRangeLabel(dateKey: string): string {
  const startKey = startOfWeek(dateKey, true);
  const endKey = addDays(startKey, 6);
  const start = parseDateKey(startKey);
  const end = parseDateKey(endKey);
  const left = `${start.getMonth() + 1}月${start.getDate()}日`;
  const right =
    start.getFullYear() === end.getFullYear()
      ? `${end.getMonth() + 1}月${end.getDate()}日`
      : `${end.getFullYear()}年${end.getMonth() + 1}月${end.getDate()}日`;
  return `${left} – ${right}`;
}


export function agendaPeriodTitle(view: AgendaScale, offset: number): string {
  const key = dateKeyForOffset(offset);
  if (view === "day") return `${dateKeyLabel(key)} ${weekDayCaption(key)}`;
  if (view === "week") return weekRangeLabel(key);
  if (view === "month") return scopeTitle("month", key);
  if (view === "quadrant") return `${dateKeyLabel(key)} · 四象限`;
  return `${dateKeyLabel(key)} 起 10 天`;
}

export function agendaPeriodShortTitle(view: AgendaScale, offset: number): string {
  const key = dateKeyForOffset(offset);
  if (view === "day") return dateKeyLabel(key);
  if (view === "week") {
    const start = parseDateKey(startOfWeek(key, true));
    const end = parseDateKey(addDays(startOfWeek(key, true), 6));
    const right =
      start.getMonth() === end.getMonth()
        ? `${end.getDate()}`
        : `${end.getMonth() + 1}/${end.getDate()}`;
    return `${start.getMonth() + 1}/${start.getDate()}–${right}`;
  }
  if (view === "month") return `${parseDateKey(key).getMonth() + 1}月`;
  if (view === "quadrant") return "四象限";
  return "浏览";
}



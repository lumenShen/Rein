// Apple iOS 27 UI Kit · Date and Time Picker 纯日历与时间计算模型（零 NSH 依赖）。

import { pad2 } from "../format.ts";

export interface CalendarDayCell {
  readonly dateKey: string;
  readonly day: number;
  readonly outside: boolean;
  readonly today: boolean;
  readonly selected: boolean;
  readonly disabled: boolean;
}

export function parseDateKey(key: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

export function formatDateKey(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function todayDateKey(now = new Date()): string {
  return formatDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function stepYearMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

/** 生成 6×7 或 5×7 日历月视图矩阵（周日为首列，与 iOS 27 Sketch `Date Picker Month` 一致）。 */
export function buildCalendarMonth(
  year: number,
  month: number,
  selectedKey: string | null,
  todayKey: string,
  disabledMatcher?: (dateKey: string) => boolean,
): readonly (readonly CalendarDayCell[])[] {
  const firstDow = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  const prev = stepYearMonth(year, month, -1);
  const daysInPrev = new Date(prev.year, prev.month, 0).getDate();
  const next = stepYearMonth(year, month, 1);

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < firstDow; i++) {
    const d = daysInPrev - firstDow + 1 + i;
    const key = formatDateKey(prev.year, prev.month, d);
    cells.push({
      dateKey: key,
      day: d,
      outside: true,
      today: key === todayKey,
      selected: key === selectedKey,
      disabled: disabledMatcher ? disabledMatcher(key) : false,
    });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const key = formatDateKey(year, month, d);
    cells.push({
      dateKey: key,
      day: d,
      outside: false,
      today: key === todayKey,
      selected: key === selectedKey,
      disabled: disabledMatcher ? disabledMatcher(key) : false,
    });
  }
  const rowsCount = Math.ceil(cells.length / 7);
  const totalCells = rowsCount * 7;
  let nextDay = 1;
  while (cells.length < totalCells) {
    const key = formatDateKey(next.year, next.month, nextDay);
    cells.push({
      dateKey: key,
      day: nextDay,
      outside: true,
      today: key === todayKey,
      selected: key === selectedKey,
      disabled: disabledMatcher ? disabledMatcher(key) : false,
    });
    nextDay += 1;
  }

  const weeks: CalendarDayCell[][] = [];
  for (let r = 0; r < rowsCount; r++) {
    weeks.push(cells.slice(r * 7, r * 7 + 7));
  }
  return weeks;
}

export function formatMonthHeading(year: number, month: number): string {
  return `${year}年${month}月`;
}

export function formatTimeDisplay(hour24: number, minute: number, use12h = false): {
  readonly text: string;
  readonly period: "AM" | "PM";
  readonly displayHour: number;
} {
  const h = ((Math.floor(hour24) % 24) + 24) % 24;
  const m = ((Math.floor(minute) % 60) + 60) % 60;
  const period: "AM" | "PM" = h >= 12 ? "PM" : "AM";
  if (!use12h) {
    return { text: `${pad2(h)}:${pad2(m)}`, period, displayHour: h };
  }
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { text: `${h12}:${pad2(m)}`, period, displayHour: h12 };
}

export const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"] as const;

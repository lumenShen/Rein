// 学期日历与时间轴计算（纯函数，不依赖 NSH 运行时）。
//
// 职责：
// - 周次 ↔ 公历日期换算（遵循学期 `startDate` 与 `weekStartOnSunday` 口径）；
// - 当前教学周定位与每星期 7 天日历列构建；
// - 课表左侧动态节次时间轴生成（有排课按真实时刻，空态给桂电标准 1–12 节参考轴）；
// - 考试倒计时与精确本地时间戳换算。

import type {
  IsoWeekday,
  TimetableCourseSession,
  TimetableExam,
  TimetablePeriodSlot,
  TimetableSemester,
} from "./types";
import { clockToMinutes, normalizeClock, shiftClock } from "./types";

const DAY_MS = 86_400_000;

export const ISO_WEEKDAY_SHORT: Readonly<Record<IsoWeekday, string>> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

export interface YmdParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** 解析 `YYYY-MM-DD`，非法返回 null。 */
export function parseYmd(raw: string | null | undefined): YmdParts | null {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(year, month - 1, day);
  if (
    probe.getFullYear() !== year ||
    probe.getMonth() !== month - 1 ||
    probe.getDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function formatYmd(parts: YmdParts): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function ymdOfDate(date: Date): string {
  return formatYmd({
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  });
}

/** `YYYY-MM-DD` → 本地 00:00:00 的 epoch 毫秒。 */
export function localMidnightMs(ymd: string): number | null {
  const parts = parseYmd(ymd);
  if (!parts) return null;
  return new Date(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0).getTime();
}

/** `YYYY-MM-DD` 按公历天数偏移（用 UTC 中午避免夏令时跨日漂移）。 */
export function addDaysYmd(ymd: string, deltaDays: number): string {
  const parts = parseYmd(ymd);
  if (!parts) return ymd;
  const utc = Date.UTC(parts.year, parts.month - 1, parts.day) + deltaDays * DAY_MS;
  const d = new Date(utc);
  return formatYmd({
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  });
}

export function diffDaysYmd(fromYmd: string, toYmd: string): number | null {
  const a = parseYmd(fromYmd);
  const b = parseYmd(toYmd);
  if (!a || !b) return null;
  const aUtc = Date.UTC(a.year, a.month - 1, a.day);
  const bUtc = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((bUtc - aUtc) / DAY_MS);
}

/** 星期几（ISO 1=周一 … 7=周日）。 */
export function isoWeekdayOfYmd(ymd: string): IsoWeekday {
  const parts = parseYmd(ymd);
  if (!parts) return 1;
  const jsDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  return (jsDay === 0 ? 7 : jsDay) as IsoWeekday;
}

/** 学期总周数：起止日（含端点）除以 7 向上取整。 */
export function computeTotalWeeks(startDate: string, endDate: string): number {
  const diff = diffDaysYmd(startDate, endDate);
  if (diff === null || diff < 0) return 18;
  return Math.max(1, Math.min(30, Math.ceil((diff + 1) / 7)));
}

/** 学期第 1 周的周一（或周日，若 `weekStartOnSunday=true`）日期键。 */
export function semesterWeekAnchor(semester: Pick<TimetableSemester, "startDate" | "weekStartOnSunday">): string {
  const isoDow = isoWeekdayOfYmd(semester.startDate);
  if (semester.weekStartOnSunday) {
    const offsetFromSunday = isoDow === 7 ? 0 : isoDow;
    return addDaysYmd(semester.startDate, -offsetFromSunday);
  }
  return addDaysYmd(semester.startDate, -(isoDow - 1));
}

export interface TeachingWeekStatus {
  /** 夹取到 `1..totalWeeks` 后的推荐展示周次。 */
  readonly week: number;
  /** 实际是否落在学期内。 */
  readonly inTerm: boolean;
  readonly phase: "before" | "in_term" | "after";
}

/** 计算给定日期属于本学期的第几教学周。 */
export function computeCurrentWeek(
  semester: TimetableSemester,
  today: Date = new Date(),
): TeachingWeekStatus {
  const todayYmd = ymdOfDate(today);
  const anchor = semesterWeekAnchor(semester);
  const delta = diffDaysYmd(anchor, todayYmd);
  if (delta === null) {
    return { week: 1, inTerm: false, phase: "before" };
  }
  if (delta < 0) {
    return { week: 1, inTerm: false, phase: "before" };
  }
  const rawWeek = Math.floor(delta / 7) + 1;
  if (rawWeek > semester.totalWeeks) {
    return { week: semester.totalWeeks, inTerm: false, phase: "after" };
  }
  return { week: rawWeek, inTerm: true, phase: "in_term" };
}

export interface TimetableWeekColumn {
  readonly weekday: IsoWeekday;
  readonly dowLabel: string;
  readonly dateKey: string;
  readonly dayNumber: string;
  readonly monthNumber: number;
  readonly isToday: boolean;
}

/** 构建某教学周的 7 天列头（顺序固定周一..周日，便于课程网格对齐 `weekday: 1..7`）。 */
export function buildWeekColumns(
  semester: TimetableSemester | null,
  week: number,
  today: Date = new Date(),
): readonly TimetableWeekColumn[] {
  const todayKey = ymdOfDate(today);
  const clampedWeek = Math.max(1, week);
  let mondayYmd: string;
  if (semester && parseYmd(semester.startDate)) {
    const anchor = semesterWeekAnchor(semester);
    const weekStart = addDaysYmd(anchor, (clampedWeek - 1) * 7);
    mondayYmd = semester.weekStartOnSunday ? addDaysYmd(weekStart, 1) : weekStart;
  } else {
    const todayIso = isoWeekdayOfYmd(todayKey);
    mondayYmd = addDaysYmd(todayKey, -(todayIso - 1));
  }

  const cols: TimetableWeekColumn[] = [];
  for (let i = 0; i < 7; i += 1) {
    const weekday = (i + 1) as IsoWeekday;
    const dateKey = addDaysYmd(mondayYmd, i);
    const parts = parseYmd(dateKey);
    cols.push({
      weekday,
      dowLabel: ISO_WEEKDAY_SHORT[weekday],
      dateKey,
      dayNumber: parts ? String(parts.day) : "",
      monthNumber: parts ? parts.month : today.getMonth() + 1,
      isToday: dateKey === todayKey,
    });
  }
  return cols;
}

/**
 * 某条课程在指定教学周的精确起止本地时间戳（毫秒）。
 *
 * `offsetMin` 是课表设置里的时间校准：整张课表后移的那几分钟同时作用在这里，
 * 所以日程投影与课表时间轴永远对得上。
 */
export function courseOccurrenceRangeMs(
  semester: TimetableSemester,
  session: Pick<TimetableCourseSession, "weekday" | "startTime" | "endTime">,
  week: number,
  offsetMin = 0,
): { readonly dateKey: string; readonly startMs: number; readonly endMs: number } | null {
  const startMin = clockToMinutes(session.startTime) + offsetMin;
  const endMin = clockToMinutes(session.endTime) + offsetMin;
  if (endMin <= startMin) return null;
  const anchor = semesterWeekAnchor(semester);
  const dayOffset = semester.weekStartOnSunday
    ? session.weekday === 7
      ? 0
      : session.weekday
    : session.weekday - 1;
  const dateKey = addDaysYmd(anchor, (week - 1) * 7 + dayOffset);
  const midnight = localMidnightMs(dateKey);
  if (midnight === null) return null;
  return {
    dateKey,
    startMs: midnight + startMin * 60_000,
    endMs: midnight + endMin * 60_000,
  };
}

/** 某场考试的精确起止本地时间戳（毫秒）；`offsetMin` 含义同课程。 */
export function examRangeMs(
  exam: Pick<TimetableExam, "date" | "startTime" | "endTime">,
  offsetMin = 0,
): { readonly startMs: number; readonly endMs: number } | null {
  const midnight = localMidnightMs(exam.date);
  if (midnight === null) return null;
  const startMin = clockToMinutes(exam.startTime) + offsetMin;
  const endMin = clockToMinutes(exam.endTime) + offsetMin;
  const safeEnd = endMin > startMin ? endMin : startMin + 120;
  return {
    startMs: midnight + startMin * 60_000,
    endMs: midnight + safeEnd * 60_000,
  };
}

/** 考试倒计时信息（供倒计时徽标与提醒使用）。 */
export interface ExamCountdown {
  readonly days: number;
  readonly label: string;
  readonly urgency: "urgent" | "soon" | "normal" | "done";
}

export function examCountdown(exam: TimetableExam, now: Date = new Date()): ExamCountdown {
  const range = examRangeMs(exam);
  if (exam.status === "finished" || (range !== null && range.endMs < now.getTime())) {
    return { days: -1, label: "已结束", urgency: "done" };
  }
  const todayKey = ymdOfDate(now);
  const diff = diffDaysYmd(todayKey, exam.date);
  if (diff === null) {
    return { days: 0, label: "待考", urgency: "normal" };
  }
  if (diff < 0) {
    return { days: diff, label: "已结束", urgency: "done" };
  }
  if (diff === 0) {
    return { days: 0, label: "今天", urgency: "urgent" };
  }
  if (diff === 1) {
    return { days: 1, label: "明天", urgency: "urgent" };
  }
  if (diff <= 3) {
    return { days: diff, label: `${diff} 天后`, urgency: "urgent" };
  }
  if (diff <= 7) {
    return { days: diff, label: `${diff} 天后`, urgency: "soon" };
  }
  return { days: diff, label: `${diff} 天后`, urgency: "normal" };
}

/** 左侧节次时间轴的一节。 */
export interface PeriodSlotView {
  readonly unit: number;
  readonly startTime: string;
  readonly endTime: string;
  readonly sectionBreakBefore?: "上午" | "下午" | "晚上";
}

/** 桂林电子科技大学花江校区标准作息兜底表（1–11 节，当某节无排课时补齐时间轴参考）。 */
export const DEFAULT_GUET_PERIODS: readonly PeriodSlotView[] = [
  { unit: 1, startTime: "08:25", endTime: "09:10" },
  { unit: 2, startTime: "09:15", endTime: "10:00" },
  { unit: 3, startTime: "10:25", endTime: "11:10" },
  { unit: 4, startTime: "11:15", endTime: "12:00" },
  { unit: 5, startTime: "14:30", endTime: "15:15", sectionBreakBefore: "下午" },
  { unit: 6, startTime: "15:20", endTime: "16:05" },
  { unit: 7, startTime: "16:30", endTime: "17:15" },
  { unit: 8, startTime: "17:20", endTime: "18:05" },
  { unit: 9, startTime: "19:30", endTime: "20:15", sectionBreakBefore: "晚上" },
  { unit: 10, startTime: "20:20", endTime: "21:05" },
  { unit: 11, startTime: "21:10", endTime: "21:55" },
];

/**
 * 构建课表左侧动态节次轴。
 *
 * 从实际排课里提取出现过的最末节次（至少 10 节），并用真实排课的起止时刻覆写单节锚点，
 * 让左侧时间标签与实际教务时刻精准一致。
 */
export function buildPeriodAxis(
  courses: readonly TimetableCourseSession[],
  officialSlots?: readonly TimetablePeriodSlot[],
  offsetMin = 0,
): readonly PeriodSlotView[] {
  const axis = buildPeriodAxisRaw(courses, officialSlots);
  if (offsetMin === 0) return axis;
  // 时间校准只改**显示**：分节段（上午/下午/晚上）与节次编号仍按教务原时刻推导，
  // 否则把一个 12:20 的课往后挪 20 分钟就会凭空多出一条「下午」分界线。
  return axis.map((slot) => ({
    ...slot,
    startTime: slot.startTime ? shiftClock(slot.startTime, offsetMin) : slot.startTime,
    endTime: slot.endTime ? shiftClock(slot.endTime, offsetMin) : slot.endTime,
  }));
}

function buildPeriodAxisRaw(
  courses: readonly TimetableCourseSession[],
  officialSlots?: readonly TimetablePeriodSlot[],
): readonly PeriodSlotView[] {
  if (officialSlots && officialSlots.length > 0) {
    const sorted = [...officialSlots].sort((a, b) => a.unit - b.unit);
    let maxUnit = sorted[sorted.length - 1]?.unit ?? 10;
    for (const c of courses) {
      if (c.endUnit > maxUnit && c.endUnit <= 16) maxUnit = c.endUnit;
    }
    const byUnit = new Map(sorted.map((s) => [s.unit, s] as const));
    let lastBand: "上午" | "下午" | "晚上" | undefined;
    const axis: PeriodSlotView[] = [];
    for (let unit = 1; unit <= maxUnit; unit += 1) {
      const slot = byUnit.get(unit);
      const startTime = slot?.startTime ?? "";
      const endTime = slot?.endTime ?? "";
      const mins = clockToMinutes(startTime);
      const band: "上午" | "下午" | "晚上" | undefined =
        slot?.bandLabel ??
        (mins !== null ? (mins < 12 * 60 + 30 ? "上午" : mins < 18 * 60 + 30 ? "下午" : "晚上") : undefined);
      const sectionBreakBefore =
        band && band !== "上午" && band !== lastBand ? band : undefined;
      if (band) lastBand = band;
      axis.push({
        unit,
        startTime,
        endTime,
        sectionBreakBefore,
      });
    }
    return axis;
  }

  let maxUnit = 10;
  const startByUnit = new Map<number, string>();
  const endByUnit = new Map<number, string>();

  for (const c of courses) {
    if (c.endUnit > maxUnit && c.endUnit <= 14) maxUnit = c.endUnit;
    const st = normalizeClock(c.startTime);
    const et = normalizeClock(c.endTime);
    if (st && c.startUnit >= 1 && !startByUnit.has(c.startUnit)) {
      startByUnit.set(c.startUnit, st);
    }
    if (et && c.endUnit >= 1 && !endByUnit.has(c.endUnit)) {
      endByUnit.set(c.endUnit, et);
    }
  }

  const out: PeriodSlotView[] = [];
  for (let unit = 1; unit <= maxUnit; unit += 1) {
    const fallback = DEFAULT_GUET_PERIODS.find((p) => p.unit === unit);
    const startTime = startByUnit.get(unit) ?? fallback?.startTime ?? "";
    const endTime = endByUnit.get(unit) ?? fallback?.endTime ?? "";
    // 检测早/午/晚大段分界（默认第 5 节进入下午、第 9 节进入晚上，若有真实时刻则按 13:00/18:30 校准）
    let sectionBreakBefore: PeriodSlotView["sectionBreakBefore"];
    if (unit === 5) sectionBreakBefore = "下午";
    else if (unit === 9) sectionBreakBefore = "晚上";
    else if (unit > 1 && startTime) {
      const prevEnd = out[out.length - 1]?.endTime;
      if (prevEnd && clockToMinutes(prevEnd) < 13 * 60 && clockToMinutes(startTime) >= 13 * 60) {
        sectionBreakBefore = "下午";
      } else if (
        prevEnd &&
        clockToMinutes(prevEnd) < 18 * 60 + 20 &&
        clockToMinutes(startTime) >= 18 * 60 + 20
      ) {
        sectionBreakBefore = "晚上";
      }
    }
    out.push({ unit, startTime, endTime, sectionBreakBefore });
  }
  return out;
}

/** 计算某个课程块在同一天内发生重叠时的分列布局（与日程 WeekView 同算法）。 */
export interface PositionedCourseBlock {
  readonly session: TimetableCourseSession;
  readonly col: number;
  readonly cols: number;
  readonly overlap: boolean;
}

export function layoutDayCourseBlocks(
  sessions: readonly TimetableCourseSession[],
): readonly PositionedCourseBlock[] {
  if (sessions.length === 0) return [];
  const sorted = [...sessions].sort(
    (a, b) => a.startUnit - b.startUnit || b.endUnit - a.endUnit || a.courseName.localeCompare(b.courseName, "zh"),
  );

  // 分簇（相连重叠的课共享同一个列组）
  const clusters: TimetableCourseSession[][] = [];
  let current: TimetableCourseSession[] = [];
  let clusterEnd = -1;
  for (const s of sorted) {
    if (current.length === 0 || s.startUnit <= clusterEnd) {
      current.push(s);
      clusterEnd = Math.max(clusterEnd, s.endUnit);
    } else {
      clusters.push(current);
      current = [s];
      clusterEnd = s.endUnit;
    }
  }
  if (current.length > 0) clusters.push(current);

  const result: PositionedCourseBlock[] = [];
  for (const cluster of clusters) {
    const colEndUnits: number[] = [];
    const assigned: { session: TimetableCourseSession; col: number }[] = [];
    for (const s of cluster) {
      let placed = -1;
      for (let i = 0; i < colEndUnits.length; i += 1) {
        if (colEndUnits[i] < s.startUnit) {
          placed = i;
          colEndUnits[i] = s.endUnit;
          break;
        }
      }
      if (placed < 0) {
        placed = colEndUnits.length;
        colEndUnits.push(s.endUnit);
      }
      assigned.push({ session: s, col: placed });
    }
    const cols = Math.max(1, colEndUnits.length);
    for (const entry of assigned) {
      result.push({
        session: entry.session,
        col: entry.col,
        cols,
        overlap: cols > 1,
      });
    }
  }
  return result;
}

/**
 * 将一场考试的起止时间（`HH:MM`）映射到课表左侧节次轴的 `[startUnit, endUnit]`。
 *
 * 规则：
 * 1. 优先匹配所有与考试时间区间 `[examStart, examEnd)` 存在交集的节次；
 * 2. 若考试落在午休/晚间空档未与任何节次重叠，则吸附到起止时刻最近的节次并跨 2 节，
 *    确保任何考试都不会在周课表网格中「凭空消失」。
 */
export function examUnitRange(
  exam: Pick<TimetableExam, "startTime" | "endTime">,
  periodAxis: readonly PeriodSlotView[],
): { readonly startUnit: number; readonly endUnit: number } {
  if (periodAxis.length === 0) {
    return { startUnit: 1, endUnit: 2 };
  }
  const firstUnit = periodAxis[0].unit;
  const lastUnit = periodAxis[periodAxis.length - 1].unit;
  const normStart = normalizeClock(exam.startTime);
  if (!normStart) {
    return { startUnit: firstUnit, endUnit: Math.min(lastUnit, firstUnit + 1) };
  }
  const examStart = clockToMinutes(normStart);
  const normEnd = normalizeClock(exam.endTime);
  const rawEnd = normEnd ? clockToMinutes(normEnd) : examStart + 120;
  const examEnd = rawEnd > examStart ? rawEnd : examStart + 120;

  let hitStart: number | null = null;
  let hitEnd: number | null = null;
  let nearestUnit = firstUnit;
  let nearestDist = Number.POSITIVE_INFINITY;

  for (const slot of periodAxis) {
    const sStartNorm = normalizeClock(slot.startTime);
    if (!sStartNorm) continue;
    const sStart = clockToMinutes(sStartNorm);
    const sEndNorm = normalizeClock(slot.endTime);
    const sEnd = sEndNorm && clockToMinutes(sEndNorm) > sStart ? clockToMinutes(sEndNorm) : sStart + 45;

    const dist = Math.abs(sStart - examStart);
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestUnit = slot.unit;
    }
    if (sEnd > examStart && sStart < examEnd) {
      if (hitStart === null) hitStart = slot.unit;
      hitEnd = slot.unit;
    }
  }

  if (hitStart !== null && hitEnd !== null) {
    return { startUnit: hitStart, endUnit: hitEnd };
  }
  return {
    startUnit: nearestUnit,
    endUnit: Math.min(lastUnit, nearestUnit + 1),
  };
}

export type DayGridItem =
  | {
      readonly kind: "course";
      readonly startUnit: number;
      readonly endUnit: number;
      readonly sortKey: string;
      readonly session: TimetableCourseSession;
    }
  | {
      readonly kind: "exam";
      readonly startUnit: number;
      readonly endUnit: number;
      readonly sortKey: string;
      readonly exam: TimetableExam;
    };

export interface PositionedDayGridItem {
  readonly item: DayGridItem;
  readonly col: number;
  readonly cols: number;
  readonly overlap: boolean;
}

/** 将同一天内的课程块与考试块统一做冲突分列排布，确保课程与考试绝不互相遮盖。 */
export function layoutDayGridItems(
  items: readonly DayGridItem[],
): readonly PositionedDayGridItem[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort(
    (a, b) =>
      a.startUnit - b.startUnit ||
      b.endUnit - a.endUnit ||
      (a.kind === b.kind ? a.sortKey.localeCompare(b.sortKey, "zh") : a.kind === "exam" ? -1 : 1),
  );

  const clusters: DayGridItem[][] = [];
  let current: DayGridItem[] = [];
  let clusterEnd = -1;
  for (const item of sorted) {
    if (current.length === 0 || item.startUnit <= clusterEnd) {
      current.push(item);
      clusterEnd = Math.max(clusterEnd, item.endUnit);
    } else {
      clusters.push(current);
      current = [item];
      clusterEnd = item.endUnit;
    }
  }
  if (current.length > 0) clusters.push(current);

  const result: PositionedDayGridItem[] = [];
  for (const cluster of clusters) {
    const colEndUnits: number[] = [];
    const assigned: { item: DayGridItem; col: number }[] = [];
    for (const item of cluster) {
      let placed = -1;
      for (let i = 0; i < colEndUnits.length; i += 1) {
        if (colEndUnits[i] < item.startUnit) {
          placed = i;
          colEndUnits[i] = item.endUnit;
          break;
        }
      }
      if (placed < 0) {
        placed = colEndUnits.length;
        colEndUnits.push(item.endUnit);
      }
      assigned.push({ item, col: placed });
    }
    const cols = Math.max(1, colEndUnits.length);
    for (const entry of assigned) {
      result.push({
        item: entry.item,
        col: entry.col,
        cols,
        overlap: cols > 1,
      });
    }
  }
  return result;
}

/** 格式化教务学期季节中文名。 */
export function seasonDisplayCn(season: string | null | undefined): string {
  switch ((season ?? "").toUpperCase()) {
    case "AUTUMN":
      return "第一学期";
    case "SPRING":
      return "第二学期";
    case "SUMMER":
      return "小学期";
    default:
      return "学期";
  }
}

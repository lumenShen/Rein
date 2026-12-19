// 作息时间轴：默认「古特」时段表与从课程时间推算的时段轴。
//
// 从 `dates.ts`（614 行）拆出。这两块只依赖节次类型与时钟工具，
// 与「周 / 学期」计算无关，单独成文便于对照教务作息表修改。

import type { PeriodSlotView, PositionedCourseBlock, TimetableCourseSession, TimetablePeriodSlot } from "./types";
import { clockToMinutes, normalizeClock, shiftClock } from "./types";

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


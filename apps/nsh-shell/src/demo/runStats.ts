// 跑步历史统计投影：把 `rein.fitness` 中 `hasRun === true` 的跑步记录按日 / 周 / 月 / 年 / 总聚合。
//
// 刻意与 `trainingEntries` 分流（ADR 0004 §5）：
// - 跑步不进入力量训练的组数 / 容量；
// - 这里单独产出距离/配速趋势、周/月总量与历史明细，嵌入运动统计页展示。

import {
  addDays,
  daysInMonth,
  formatDateKey,
  parseDateKey,
  startOfWeek,
} from "../agenda/model";
import { formatKm, formatPace, formatRunTime, type RunSummary } from "../lib/run";
import { collectionEntries, type CollectionEntry } from "./collections";
import { DOW } from "./time";
import type { DemoItem } from "./types";
import type {
  FitnessStatsDelta,
  FitnessStatsMetric,
  FitnessStatsScale,
} from "../pages/FitnessStats";

export interface RunEntry {
  readonly entry: CollectionEntry;
  readonly dateKey: string;
  readonly run: RunSummary;
}

export interface RunDistanceBar {
  readonly label: string;
  readonly km: number;
  readonly active: boolean;
}

export interface RunPacePoint {
  readonly id: string;
  readonly dateLabel: string;
  readonly distanceLabel: string;
  readonly paceSecPerKm: number;
  readonly paceLabel: string;
  /** 0.15..1：配速越快柱越高，便于一眼看出配速进步趋势。 */
  readonly ratio: number;
}

export interface RunHistoryRow {
  readonly id: string;
  readonly dateKey: string;
  readonly dateLabel: string;
  readonly timeLabel: string;
  readonly title: string;
  readonly distanceLabel: string;
  readonly durationLabel: string;
  readonly paceLabel: string;
  readonly elevationLabel: string | null;
}

export interface FitnessStatsRunning {
  readonly count: number;
  readonly metrics: readonly FitnessStatsMetric[];
  readonly chartTitle: string;
  readonly chartNote: string;
  readonly distanceBars: readonly RunDistanceBar[];
  readonly paceTrend: readonly RunPacePoint[];
  readonly runs: readonly RunHistoryRow[];
}

export function runEntries(items: readonly DemoItem[]): readonly RunEntry[] {
  const result: RunEntry[] = [];
  for (const entry of collectionEntries(items, "rein.fitness")) {
    if (entry.item.hasRun !== true || !entry.item.run) continue;
    result.push({
      entry,
      dateKey: entry.dateKey,
      run: entry.item.run,
    });
  }
  return result;
}

function inScale(entryDateKey: string, scale: FitnessStatsScale, anchorKey: string): boolean {
  if (scale === "total") return true;
  if (scale === "day") return entryDateKey === anchorKey;
  if (scale === "week") {
    const start = startOfWeek(anchorKey);
    const end = addDays(start, 6);
    return entryDateKey >= start && entryDateKey <= end;
  }
  if (scale === "month") return entryDateKey.slice(0, 7) === anchorKey.slice(0, 7);
  return entryDateKey.slice(0, 4) === anchorKey.slice(0, 4);
}

function stepAnchor(scale: FitnessStatsScale, anchorKey: string, delta: -1 | 1): string {
  if (scale === "day") return addDays(anchorKey, delta);
  if (scale === "week") return addDays(anchorKey, delta * 7);
  const date = parseDateKey(anchorKey);
  if (scale === "month") {
    const d = new Date(date.getFullYear(), date.getMonth() + delta, 1);
    return formatDateKey(d);
  }
  if (scale === "year") {
    const d = new Date(date.getFullYear() + delta, 0, 1);
    return formatDateKey(d);
  }
  return anchorKey;
}

interface RunTotals {
  readonly count: number;
  readonly distanceM: number;
  readonly movingS: number;
  readonly avgPace: number | null;
  readonly bestPace: number | null;
  readonly elevationGainM: number;
}

function runTotals(entries: readonly RunEntry[]): RunTotals {
  let distanceM = 0;
  let movingS = 0;
  let elevationGainM = 0;
  let bestPace: number | null = null;
  for (const { run } of entries) {
    distanceM += Math.max(0, run.distanceM);
    movingS += Math.max(0, run.movingS);
    elevationGainM += Math.max(0, run.elevationGainM ?? 0);
    const candidate = run.bestPaceSPerKm ?? run.avgPaceSPerKm;
    if (candidate !== null && candidate > 0 && (bestPace === null || candidate < bestPace)) {
      bestPace = candidate;
    }
  }
  const avgPace = distanceM >= 50 && movingS > 0 ? Math.round((movingS * 1_000) / distanceM) : null;
  return {
    count: entries.length,
    distanceM,
    movingS,
    avgPace,
    bestPace,
    elevationGainM,
  };
}

function kmDelta(currentM: number, previousM: number | null): FitnessStatsDelta | null {
  if (previousM === null) return null;
  if (previousM === 0) {
    return currentM > 0 ? { label: "上期无记录", tone: "up" } : { label: "上期无记录", tone: "muted" };
  }
  const diffKm = (currentM - previousM) / 1_000;
  if (Math.abs(diffKm) < 0.05) return { label: "与上期持平", tone: "muted" };
  return diffKm > 0
    ? { label: `较上期 +${diffKm.toFixed(1)} km`, tone: "up" }
    : { label: `较上期 ${diffKm.toFixed(1)} km`, tone: "muted" };
}

function distanceBarsFor(
  scale: FitnessStatsScale,
  dateKey: string,
  entries: readonly RunEntry[],
  today: string,
): { title: string; note: string; bars: RunDistanceBar[] } {
  if (scale === "week") {
    const start = startOfWeek(dateKey);
    const bars: RunDistanceBar[] = [];
    for (let i = 0; i < 7; i += 1) {
      const key = addDays(start, i);
      const meters = entries
        .filter((item) => item.dateKey === key)
        .reduce((sum, item) => sum + item.run.distanceM, 0);
      bars.push({
        label: DOW[i] ?? "",
        km: Number((meters / 1_000).toFixed(2)),
        active: key === today,
      });
    }
    return { title: "本周跑量分布", note: "单位：km", bars };
  }

  if (scale === "month") {
    const anchor = parseDateKey(dateKey);
    const totalDays = daysInMonth(anchor.getFullYear(), anchor.getMonth() + 1);
    const prefix = dateKey.slice(0, 8);
    const weekCount = Math.ceil(totalDays / 7);
    const bars: RunDistanceBar[] = [];
    for (let w = 0; w < weekCount; w += 1) {
      const startDay = w * 7 + 1;
      const endDay = Math.min(totalDays, startDay + 6);
      const startKey = `${prefix}${String(startDay).padStart(2, "0")}`;
      const endKey = `${prefix}${String(endDay).padStart(2, "0")}`;
      const meters = entries
        .filter((item) => item.dateKey >= startKey && item.dateKey <= endKey)
        .reduce((sum, item) => sum + item.run.distanceM, 0);
      bars.push({
        label: `第${w + 1}周`,
        km: Number((meters / 1_000).toFixed(2)),
        active: today >= startKey && today <= endKey,
      });
    }
    return { title: "本月每周跑量", note: "单位：km", bars };
  }

  if (scale === "year") {
    const year = dateKey.slice(0, 4);
    const currentMonth = today.slice(0, 7);
    const bars: RunDistanceBar[] = [];
    for (let m = 1; m <= 12; m += 1) {
      const ym = `${year}-${String(m).padStart(2, "0")}`;
      const meters = entries
        .filter((item) => item.dateKey.slice(0, 7) === ym)
        .reduce((sum, item) => sum + item.run.distanceM, 0);
      bars.push({
        label: `${m}月`,
        km: Number((meters / 1_000).toFixed(2)),
        active: ym === currentMonth,
      });
    }
    return { title: "年度每月跑量", note: "单位：km", bars };
  }

  if (scale === "total") {
    const byYear = new Map<string, number>();
    for (const item of entries) {
      const y = item.dateKey.slice(0, 4);
      byYear.set(y, (byYear.get(y) ?? 0) + item.run.distanceM);
    }
    const years = [...byYear.keys()].sort();
    const currentYear = today.slice(0, 4);
    return {
      title: "历年跑量汇总",
      note: "单位：km",
      bars: years.map((y) => ({
        label: y,
        km: Number(((byYear.get(y) ?? 0) / 1_000).toFixed(2)),
        active: y === currentYear,
      })),
    };
  }

  // day
  return {
    title: "当日跑步距离",
    note: "单位：km",
    bars: entries.map((item, idx) => ({
      label: `#${idx + 1}`,
      km: Number((item.run.distanceM / 1_000).toFixed(2)),
      active: true,
    })),
  };
}

function paceTrendOf(entries: readonly RunEntry[]): RunPacePoint[] {
  const withPace = [...entries]
    .filter((item) => item.run.avgPaceSPerKm !== null && item.run.avgPaceSPerKm > 0)
    .reverse()
    .slice(-10);
  if (withPace.length === 0) return [];
  const paces = withPace.map((item) => item.run.avgPaceSPerKm as number);
  const fastest = Math.min(...paces);
  const slowest = Math.max(...paces);
  const span = Math.max(1, slowest - fastest);
  return withPace.map((item) => {
    const pace = item.run.avgPaceSPerKm as number;
    const ratio = fastest === slowest ? 0.72 : 0.25 + 0.75 * ((slowest - pace) / span);
    return {
      id: item.entry.item.id,
      dateLabel: item.dateKey.slice(5),
      distanceLabel: `${formatKm(item.run.distanceM)} km`,
      paceSecPerKm: pace,
      paceLabel: formatPace(pace),
      ratio: Number(ratio.toFixed(3)),
    };
  });
}

function formatClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function buildRunningStats(
  allRuns: readonly RunEntry[],
  scale: FitnessStatsScale,
  dateKey: string,
  today: string,
): FitnessStatsRunning | null {
  if (allRuns.length === 0) return null;
  const current = allRuns.filter((item) => inScale(item.dateKey, scale, dateKey));
  const previous =
    scale === "total"
      ? null
      : allRuns.filter((item) => inScale(item.dateKey, scale, stepAnchor(scale, dateKey, -1)));
  const totals = runTotals(current);
  const prevTotals = previous === null ? null : runTotals(previous);
  const chart = distanceBarsFor(scale, dateKey, current, today);

  const metrics: FitnessStatsMetric[] = [
    {
      label: "跑步距离",
      value: `${formatKm(totals.distanceM)} km`,
      delta: kmDelta(totals.distanceM, prevTotals === null ? null : prevTotals.distanceM),
    },
    {
      label: "跑步次数",
      value: `${totals.count} 次`,
      delta:
        prevTotals === null
          ? null
          : prevTotals.count === 0
            ? { label: "上期无记录", tone: totals.count > 0 ? "up" : "muted" }
            : {
                label:
                  totals.count === prevTotals.count
                    ? "与上期持平"
                    : `较上期 ${totals.count > prevTotals.count ? "+" : ""}${totals.count - prevTotals.count} 次`,
                tone: totals.count > prevTotals.count ? "up" : "muted",
              },
    },
    {
      label: "平均配速",
      value: totals.avgPace === null ? "—" : `${formatPace(totals.avgPace)}/km`,
      delta:
        totals.bestPace === null
          ? null
          : { label: `最快 ${formatPace(totals.bestPace)}/km`, tone: "muted" },
    },
    {
      label: "累计爬升",
      value: totals.elevationGainM > 0 ? `${Math.round(totals.elevationGainM)} m` : "—",
      delta:
        totals.movingS > 0
          ? { label: `用时 ${formatRunTime(totals.movingS * 1_000)}`, tone: "muted" }
          : null,
    },
  ];

  const runs: RunHistoryRow[] = current.slice(0, scale === "day" ? 20 : 8).map((item) => ({
    id: item.entry.item.id,
    dateKey: item.dateKey,
    dateLabel: item.dateKey.slice(5),
    timeLabel: formatClock(item.entry.item.start),
    title: item.entry.item.title || `户外跑 ${formatKm(item.run.distanceM)} km`,
    distanceLabel: `${formatKm(item.run.distanceM)} km`,
    durationLabel: formatRunTime(item.run.movingS * 1_000),
    paceLabel: item.run.avgPaceSPerKm === null ? "—" : `${formatPace(item.run.avgPaceSPerKm)}/km`,
    elevationLabel:
      item.run.elevationGainM != null && item.run.elevationGainM > 0
        ? `+${Math.round(item.run.elevationGainM)} m`
        : null,
  }));

  return {
    count: totals.count,
    metrics,
    chartTitle: chart.title,
    chartNote: chart.note,
    distanceBars: chart.bars,
    paceTrend: paceTrendOf(current),
    runs,
  };
}

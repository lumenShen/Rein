// 健身历史统计的投影：把 `rein.fitness` 的训练记录按日 / 周 / 月 / 年 / 总聚合。
//
// ## 与 `collections.ts` 的分工
//
// 那边回答「有哪些记录」（列表、详情），这里回答「这些记录加起来是多少」。
// 两者共用 `collectionEntries` 的过滤与日期换算，所以不会出现「列表里有 3 条、
// 统计里只有 2 条」这种事。
//
// ## 数字口径
//
// 与健身主页完全一致：
//   - 时长：条目起止分钟（跨天的异常值夹到 0）；
//   - 组数 / 容量：只算正式组（`warmup` 不计），容量走 `setWorkload`（单侧 ×2、助力 / 弹力带 0）；
//   - 覆盖天数：按训练发生的本地日期去重。
//
// 这里**不解析标题里的「9 个动作 29 组」**：那是迁移时写进标题的汇总文案，
// 一旦和组级明细不一致，用户就会看到两份互相矛盾的事实。

import type { DemoItem } from "./types";
import { collectionEntries } from "./collections";
import type { CollectionEntry } from "./collections";
import { buildRunningStats, runEntries } from "./runStats";
import type { RunEntry } from "./runStats";
import { setWorkload } from "../lib/workload";
import {
  addDays,
  daysInMonth,
  formatDateKey,
  monthGridDates,
  offsetOfDate,
  parseDateKey,
  scopeTitle,
  startOfWeek,
  stepScope,
} from "../agenda/model";
import { DOW, todayKey } from "./time";
import type {
  FitnessStatsBar,
  FitnessStatsBreakdown,
  FitnessStatsContent,
  FitnessStatsDelta,
  FitnessStatsMetric,
  FitnessStatsMonthCell,
  FitnessStatsPeriod,
  FitnessStatsRecord,
  FitnessStatsRow,
  FitnessStatsScale,
  FitnessStatsSession,
  FitnessStatsWeekDay,
} from "../pages/FitnessStats";

/** 一条训练记录 + 从组级明细算出的量。顺序与 `collectionEntries` 一致：最近的在最前。 */
export interface TrainingEntry {
  readonly entry: CollectionEntry;
  readonly dateKey: string;
  readonly minutes: number;
  readonly sets: number;
  readonly volume: number;
  readonly exercises: number;
}

interface Totals {
  readonly count: number;
  readonly minutes: number;
  readonly sets: number;
  readonly volume: number;
  readonly exercises: number;
  readonly days: number;
}

/* ───────── 取数与换算 ───────── */

export function trainingEntries(items: readonly DemoItem[]): readonly TrainingEntry[] {
  return collectionEntries(items, "rein.fitness")
    // 跑步没有组明细：先分流，避免把 0 组/0 容量的跑步算成一次力量训练。
    .filter((entry) => entry.item.hasRun !== true)
    .map((entry) => {
    let sets = 0;
    let volume = 0;
    for (const exercise of entry.item.workoutExercises ?? []) {
      for (const set of exercise.sets) {
        if (set.warmup) {
          continue;
        }
        sets += 1;
        volume += setWorkload(set);
      }
    }
    return {
      entry,
      dateKey: entry.dateKey,
      minutes: Math.max(0, entry.item.end - entry.item.start),
      sets,
      volume,
      exercises: entry.item.workoutExercises?.length ?? 0,
    };
  });
}

function totalsOf(entries: readonly TrainingEntry[]): Totals {
  const days = new Set<string>();
  let minutes = 0;
  let sets = 0;
  let volume = 0;
  let exercises = 0;
  for (const entry of entries) {
    days.add(entry.dateKey);
    minutes += entry.minutes;
    sets += entry.sets;
    volume += entry.volume;
    exercises += entry.exercises;
  }
  return { count: entries.length, minutes, sets, volume, exercises, days: days.size };
}

/** 只有整点小时数才保留整数（`12 小时` 比 `12.0 小时` 干净）；有零头保留一位。 */
export function durationLabel(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} 分`;
  }
  const hours = minutes / 60;
  if (hours >= 100) {
    return `${Math.round(hours)} 小时`;
  }
  return `${hours.toFixed(1).replace(/\.0$/, "")} 小时`;
}

/** 容量：四位数以下用 kg，上吨换成 t（`12340kg` 读起来要数位数）。 */
export function kgLabel(kg: number): string {
  if (kg >= 10000) {
    return `${(kg / 1000).toFixed(1).replace(/\.0$/, "")}t`;
  }
  return `${Math.round(kg)}kg`;
}

/** 课程名 = 标题第一段；去掉保存训练时拼的「等 N 个动作」后缀。 */
export function courseName(title: string): string {
  return (title.split(" · ")[0] ?? title)
    .replace(/\s*等\s*\d+\s*个动作\s*$/, "")
    .trim();
}

function fullDateLabel(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/** `12/08`：轴上够用，跨年时再补年份。 */
function shortDate(dateKey: string): string {
  const date = parseDateKey(dateKey);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function shortRange(startKey: string, endKey: string): string {
  const start = parseDateKey(startKey);
  const end = parseDateKey(endKey);
  const left =
    start.getFullYear() === end.getFullYear()
      ? shortDate(startKey)
      : `${start.getFullYear()}/${start.getMonth() + 1}/${start.getDate()}`;
  return `${left}–${shortDate(endKey)}`;
}

/* ───────── 周期定位 ───────── */

function stepYearKey(dateKey: string, direction: number): string {
  const date = parseDateKey(dateKey);
  const targetYear = date.getFullYear() + (direction < 0 ? -1 : 1);
  const month = date.getMonth() + 1;
  const day = Math.min(date.getDate(), daysInMonth(targetYear, month));
  return formatDateKey(new Date(targetYear, month - 1, day));
}

/** 前后翻一段。总视图没有前后，原样返回。 */
export function stepFitnessStatsDate(
  view: FitnessStatsScale,
  dateKey: string,
  direction: -1 | 1,
): string {
  if (view === "total") {
    return dateKey;
  }
  if (view === "day" || view === "week" || view === "month") {
    return stepScope(view, dateKey, direction);
  }
  return stepYearKey(dateKey, direction);
}

function entriesIn(
  all: readonly TrainingEntry[],
  scale: FitnessStatsScale,
  dateKey: string,
): readonly TrainingEntry[] {
  if (scale === "day") {
    return all.filter((entry) => entry.dateKey === dateKey);
  }
  if (scale === "week") {
    const startKey = startOfWeek(dateKey, true);
    const endKey = addDays(startKey, 6);
    return all.filter((entry) => entry.dateKey >= startKey && entry.dateKey <= endKey);
  }
  if (scale === "month") {
    const prefix = dateKey.slice(0, 7);
    return all.filter((entry) => entry.dateKey.slice(0, 7) === prefix);
  }
  if (scale === "year") {
    const prefix = dateKey.slice(0, 4);
    return all.filter((entry) => entry.dateKey.slice(0, 4) === prefix);
  }
  return all;
}

/* ───────── 上期对比 ───────── */

/**
 * 与上一段相比。
 *
 * 四种状态照 `docs/trainnote-ux-audit.md` §4.5：没有把「0」说成「没记录」，
 * 也没有把「掉量」染成错误色。
 */
function deltaOf(current: number, previous: number): FitnessStatsDelta {
  if (previous === 0) {
    return current === 0
      ? { label: "与上期持平", tone: "muted" }
      : { label: "上期无记录", tone: "muted" };
  }
  const percent = Math.round(((current - previous) / previous) * 100);
  if (percent === 0) {
    return { label: "与上期持平", tone: "muted" };
  }
  return percent > 0
    ? { label: `较上期 +${percent}%`, tone: "up" }
    : { label: `较上期 ${percent}%`, tone: "muted" };
}

function metricsOf(current: Totals, previous: Totals | null): readonly FitnessStatsMetric[] {
  const delta = (value: number, previousValue: number): FitnessStatsDelta | null =>
    previous === null ? null : deltaOf(value, previousValue);
  return [
    {
      label: "训练场次",
      value: `${current.count}`,
      delta: delta(current.count, previous?.count ?? 0),
    },
    {
      label: "训练时长",
      value: durationLabel(current.minutes),
      delta: delta(current.minutes, previous?.minutes ?? 0),
    },
    {
      label: "正式组",
      value: `${current.sets}`,
      delta: delta(current.sets, previous?.sets ?? 0),
    },
    {
      label: "训练容量",
      value: kgLabel(current.volume),
      delta: delta(current.volume, previous?.volume ?? 0),
    },
  ];
}

/* ───────── 分布 ───────── */

interface Bucket {
  readonly startKey: string;
  readonly endKey: string;
  readonly label: string;
  readonly caption: string;
  readonly count: number;
  readonly minutes: number;
  readonly sets: number;
}

function bucketOf(
  startKey: string,
  endKey: string,
  label: string,
  caption: string,
  entries: readonly TrainingEntry[],
): Bucket {
  const inside = entries.filter((entry) => entry.dateKey >= startKey && entry.dateKey <= endKey);
  return {
    startKey,
    endKey,
    label,
    caption,
    count: inside.length,
    minutes: inside.reduce((sum, entry) => sum + entry.minutes, 0),
    sets: inside.reduce((sum, entry) => sum + entry.sets, 0),
  };
}

/** 月视图：从 1 号所在的那一周到月末，最多 6 周。 */
function weekBuckets(monthKey: string, entries: readonly TrainingEntry[]): readonly Bucket[] {
  const monthStart = `${monthKey.slice(0, 7)}-01`;
  const date = parseDateKey(monthStart);
  const monthEnd = formatDateKey(
    new Date(date.getFullYear(), date.getMonth() + 1, 0),
  );
  const gridStart = startOfWeek(monthStart, true);
  const weekCount = Math.floor(offsetOfDate(monthEnd, gridStart) / 7) + 1;
  return Array.from({ length: weekCount }, (_, index) => {
    const startKey = addDays(gridStart, index * 7);
    const endKey = addDays(startKey, 6);
    return bucketOf(startKey, endKey, `第${index + 1}周`, shortRange(startKey, endKey), entries);
  });
}

/** 年视图：12 个月，固定 12 行（空月也要有位置，否则 3 月会跑到 1 月的坑里）。 */
function monthBuckets(yearKey: string, entries: readonly TrainingEntry[]): readonly Bucket[] {
  const year = parseDateKey(yearKey).getFullYear();
  return Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    const monthKey = `${year}-${String(month).padStart(2, "0")}-01`;
    const startKey = monthKey;
    const endKey = formatDateKey(new Date(year, month, 0));
    return bucketOf(startKey, endKey, `${month}月`, "", entries);
  });
}

/** 总视图：按年分组，升序（图表从左到右是时间顺序）。 */
function yearBuckets(entries: readonly TrainingEntry[]): readonly Bucket[] {
  const years = [...new Set(entries.map((entry) => entry.dateKey.slice(0, 4)))].sort();
  return years.map((year) =>
    bucketOf(`${year}-01-01`, `${year}-12-31`, `${year}年`, "", entries),
  );
}

function barsOf(buckets: readonly Bucket[], active: (bucket: Bucket) => boolean): readonly FitnessStatsBar[] {
  return buckets.map((bucket) => ({
    label: bucket.label,
    value: bucket.minutes,
    active: active(bucket),
  }));
}

function rowsOf(
  buckets: readonly Bucket[],
  scale: FitnessStatsScale,
  active: (bucket: Bucket) => boolean,
): readonly FitnessStatsRow[] {
  const kept = buckets.filter((bucket) => bucket.count > 0 || bucket.minutes > 0);
  const max = Math.max(1, ...kept.map((bucket) => bucket.minutes));
  return kept.map((bucket) => ({
    label: bucket.label,
    caption:
      bucket.caption.length > 0
        ? `${bucket.caption} · ${bucket.count} 场`
        : `${bucket.count} 场 · ${bucket.sets} 组`,
    value: `${bucket.minutes} 分`,
    ratio: bucket.minutes / max,
    active: active(bucket),
    dateKey: bucket.startKey,
    scale,
  }));
}

/* ───────── 周 / 月 网格 ───────── */

interface DayAggregate {
  readonly count: number;
  readonly minutes: number;
}

function byDate(entries: readonly TrainingEntry[]): Map<string, DayAggregate> {
  const map = new Map<string, { count: number; minutes: number }>();
  for (const entry of entries) {
    const current = map.get(entry.dateKey) ?? { count: 0, minutes: 0 };
    map.set(entry.dateKey, {
      count: current.count + 1,
      minutes: current.minutes + entry.minutes,
    });
  }
  return map;
}

function weekOf(
  entries: readonly TrainingEntry[],
  dateKey: string,
  today: string,
): readonly FitnessStatsWeekDay[] {
  const startKey = startOfWeek(dateKey, true);
  const map = byDate(entries);
  const days = Array.from({ length: 7 }, (_, index) => addDays(startKey, index));
  const max = Math.max(1, ...days.map((key) => map.get(key)?.minutes ?? 0));
  return days.map((key) => {
    const date = parseDateKey(key);
    const aggregate = map.get(key) ?? { count: 0, minutes: 0 };
    return {
      dateKey: key,
      dowLabel: `周${DOW[date.getDay()]}`,
      dayLabel: `${date.getDate()}`,
      today: key === today,
      selected: key === dateKey,
      sessions: aggregate.count,
      minutes: aggregate.minutes,
      ratio: aggregate.minutes / max,
    };
  });
}

function monthOf(
  entries: readonly TrainingEntry[],
  dateKey: string,
  today: string,
): readonly (readonly FitnessStatsMonthCell[])[] {
  const cells = monthGridDates(dateKey, today, dateKey);
  const map = byDate(entries);
  const monthPrefix = dateKey.slice(0, 7);
  const max = Math.max(
    1,
    ...cells
      .filter((cell) => cell.inMonth)
      .map((cell) => map.get(cell.dateKey)?.minutes ?? 0),
  );
  const weeks: FitnessStatsMonthCell[][] = [];
  for (let index = 0; index < 6; index += 1) {
    weeks.push(
      cells.slice(index * 7, index * 7 + 7).map((cell) => {
        const aggregate = map.get(cell.dateKey) ?? { count: 0, minutes: 0 };
        return {
          dateKey: cell.dateKey,
          day: cell.day,
          inMonth: cell.dateKey.slice(0, 7) === monthPrefix,
          today: cell.today,
          selected: cell.selected,
          sessions: aggregate.count,
          minutes: aggregate.minutes,
          ratio: aggregate.minutes / max,
        };
      }),
    );
  }
  return weeks;
}

/* ───────── 课程 / 记录 / 会话 ───────── */

function breakdownOf(entries: readonly TrainingEntry[]): readonly FitnessStatsBreakdown[] {
  if (entries.length <= 1) {
    return [];
  }
  const courses = new Map<string, { count: number; minutes: number; sets: number }>();
  for (const entry of entries) {
    const name = courseName(entry.entry.item.title);
    const current = courses.get(name) ?? { count: 0, minutes: 0, sets: 0 };
    courses.set(name, {
      count: current.count + 1,
      minutes: current.minutes + entry.minutes,
      sets: current.sets + entry.sets,
    });
  }
  const rows = [...courses.entries()]
    .map(([label, value]) => ({ label, ...value }))
    .sort((left, right) => right.minutes - left.minutes);
  const max = Math.max(1, ...rows.map((row) => row.minutes));
  return rows.slice(0, 6).map((row) => ({
    label: row.label,
    caption: `${row.count} 场 · ${row.sets} 组`,
    value: `${row.minutes} 分`,
    ratio: row.minutes / max,
  }));
}

interface Streak {
  readonly days: number;
  readonly startKey: string;
  readonly endKey: string;
}

function longestStreak(entries: readonly TrainingEntry[]): Streak {
  const keys = [...new Set(entries.map((entry) => entry.dateKey))].sort();
  let best: Streak = { days: 0, startKey: "", endKey: "" };
  let runStart = "";
  let run = 0;
  let previous = "";
  for (const key of keys) {
    if (previous !== "" && addDays(previous, 1) === key) {
      run += 1;
    } else {
      run = 1;
      runStart = key;
    }
    if (run > best.days) {
      best = { days: run, startKey: runStart, endKey: key };
    }
    previous = key;
  }
  return best;
}

function heaviest(entries: readonly TrainingEntry[]): TrainingEntry | null {
  let best: TrainingEntry | null = null;
  for (const entry of entries) {
    if (best === null || entry.volume > best.volume) {
      best = entry;
    }
  }
  return best;
}

function longest(entries: readonly TrainingEntry[]): TrainingEntry | null {
  let best: TrainingEntry | null = null;
  for (const entry of entries) {
    if (best === null || entry.minutes > best.minutes) {
      best = entry;
    }
  }
  return best;
}

function recordsOf(
  scale: FitnessStatsScale,
  entries: readonly TrainingEntry[],
): readonly FitnessStatsRecord[] {
  if (entries.length === 0) {
    return [];
  }
  const rows: FitnessStatsRecord[] = [];
  const heaviestEntry = heaviest(entries);
  if (heaviestEntry !== null && heaviestEntry.volume > 0) {
    rows.push({
      label: "单次最大容量",
      value: kgLabel(heaviestEntry.volume),
      hint: `${courseName(heaviestEntry.entry.item.title)} · ${heaviestEntry.entry.dateLabel}`,
    });
  }
  const longestEntry = longest(entries);
  if (longestEntry !== null && longestEntry.minutes > 0) {
    rows.push({
      label: "最长一次",
      value: `${longestEntry.minutes} 分`,
      hint: `${courseName(longestEntry.entry.item.title)} · ${longestEntry.entry.dateLabel}`,
    });
  }
  const streak = longestStreak(entries);
  if (streak.days > 1) {
    rows.push({
      label: "最长连续",
      value: `${streak.days} 天`,
      hint: `${shortDate(streak.startKey)} – ${shortDate(streak.endKey)}`,
    });
  }
  if (scale === "year") {
    const year = entries[0]?.dateKey.slice(0, 4);
    if (year !== undefined) {
      const months = monthBuckets(`${year}-01-01`, entries);
      let bestMonth: Bucket | null = null;
      for (const month of months) {
        if (bestMonth === null || month.minutes > bestMonth.minutes) {
          bestMonth = month;
        }
      }
      if (bestMonth !== null && bestMonth.minutes > 0) {
        rows.push({
          label: "最活跃月份",
          value: bestMonth.label,
          hint: `${bestMonth.count} 场 · ${bestMonth.minutes} 分`,
        });
      }
    }
  } else {
    const first = [...entries].sort((left, right) =>
      left.dateKey < right.dateKey ? -1 : left.dateKey > right.dateKey ? 1 : 0,
    )[0];
    if (first !== undefined) {
      rows.push({
        label: "首练",
        value: fullDateLabel(first.dateKey),
        hint: "训练历史的起点",
      });
    }
  }
  return rows;
}

function sessionsOf(
  entries: readonly TrainingEntry[],
  limit: number,
): { readonly sessions: readonly FitnessStatsSession[]; readonly note: string } {
  const views = entries.map((entry): FitnessStatsSession => ({
    id: entry.entry.item.id,
    dateKey: entry.dateKey,
    dateLabel: entry.entry.dateLabel,
    timeLabel: entry.entry.timeLabel,
    title: courseName(entry.entry.item.title),
    minutes: entry.minutes,
    sets: entry.sets,
    volumeLabel: kgLabel(entry.volume),
    exerciseCount: entry.exercises,
    score: entry.entry.item.score?.total ?? null,
  }));
  const sessions = views.slice(0, limit);
  const note =
    views.length === 0
      ? "暂无记录"
      : views.length > sessions.length
        ? `共 ${views.length} 场，显示最近 ${sessions.length} 场`
        : `共 ${views.length} 场`;
  return { sessions, note };
}

/* ───────── 周期组装 ───────── */

function emptyHintOf(scale: FitnessStatsScale): string {
  if (scale === "day") return "这一天没有训练记录。";
  if (scale === "week") return "这一周没有训练记录。";
  if (scale === "month") return "这个月没有训练记录。";
  if (scale === "year") return "这一年没有训练记录。";
  return "还没有训练记录。从 v2 迁移的运动数据会出现在这里。";
}

function captionOf(scale: FitnessStatsScale, totals: Totals, entries: readonly TrainingEntry[]): string {
  if (scale === "day") {
    return `本地时区 · ${totals.count} 场`;
  }
  if (scale === "total") {
    if (totals.count === 0) {
      return "还没有训练记录";
    }
    const first = [...entries].sort((left, right) =>
      left.dateKey < right.dateKey ? -1 : left.dateKey > right.dateKey ? 1 : 0,
    )[0];
    return first === undefined
      ? `${totals.days} 天有训练`
      : `自 ${fullDateLabel(first.dateKey)} 起 · ${totals.days} 天有训练`;
  }
  if (totals.count === 0) {
    return "这一段没有训练记录";
  }
  return `${totals.days} 天有训练 · 平均 ${Math.round(totals.minutes / totals.count)} 分/次`;
}

function titleOf(scale: FitnessStatsScale, dateKey: string): string {
  if (scale === "day") return scopeTitle("day", dateKey);
  if (scale === "week") return scopeTitle("week", startOfWeek(dateKey, true));
  if (scale === "month") return scopeTitle("month", dateKey);
  if (scale === "year") return `${parseDateKey(dateKey).getFullYear()}年`;
  return "全部训练历史";
}

function chartOf(
  scale: FitnessStatsScale,
  dateKey: string,
  entries: readonly TrainingEntry[],
  all: readonly TrainingEntry[],
  nowHour: number,
): { readonly title: string; readonly note: string; readonly bars: readonly FitnessStatsBar[] } {
  if (scale === "day") {
    const bucketHours = Array.from({ length: 8 }, (_, index) => index * 3);
    const buckets = bucketHours.map((hour) => {
      const bucketStart = hour * 60;
      const bucketEnd = bucketStart + 3 * 60;
      let minutes = 0;
      for (const entry of entries) {
        const overlap = Math.max(
          0,
          Math.min(entry.entry.item.end, bucketEnd) - Math.max(entry.entry.item.start, bucketStart),
        );
        minutes += overlap;
      }
      return { hour, minutes };
    });
    return {
      title: "时段分布",
      note: "按 3 小时分段",
      bars: buckets.map((bucket) => ({
        label: String(bucket.hour).padStart(2, "0"),
        value: bucket.minutes,
        active:
          dateKey === todayKey() &&
          nowHour >= bucket.hour &&
          nowHour < bucket.hour + 3,
      })),
    };
  }
  if (scale === "week") {
    const startKey = startOfWeek(dateKey, true);
    const map = byDate(entries);
    const days = Array.from({ length: 7 }, (_, index) => addDays(startKey, index));
    return {
      title: "每日时长",
      note: "柱高按当周最长一天",
      bars: days.map((key) => {
        const date = parseDateKey(key);
        const aggregate = map.get(key) ?? { count: 0, minutes: 0 };
        return {
          label: DOW[date.getDay()] ?? "",
          value: aggregate.minutes,
          active: key === todayKey() || key === dateKey,
        };
      }),
    };
  }
  if (scale === "month") {
    const buckets = weekBuckets(dateKey, entries);
    return {
      title: "每周时长",
      note: "柱高按当月最长一周",
      bars: barsOf(buckets, (bucket) => dateKey >= bucket.startKey && dateKey <= bucket.endKey),
    };
  }
  if (scale === "year") {
    const buckets = monthBuckets(dateKey, entries);
    const monthPrefix = dateKey.slice(0, 7);
    return {
      title: "每月时长",
      note: "柱高按全年最长一月",
      bars: barsOf(buckets, (bucket) => bucket.startKey.slice(0, 7) === monthPrefix),
    };
  }
  const allYears = yearBuckets(all);
  const buckets = allYears.slice(-8);
  return {
    title: "每年时长",
    note: allYears.length > 8 ? "近 8 年" : "柱高按最多的一年",
    // 轴上只留四位年份：窄屏 8 根柱再带「年」字会互相挤掉。
    bars: buckets.map((bucket) => ({
      label: bucket.label.replace(/年$/, ""),
      value: bucket.minutes,
      active: false,
    })),
  };
}

function rowsFor(
  scale: FitnessStatsScale,
  dateKey: string,
  entries: readonly TrainingEntry[],
): { readonly title: string; readonly rows: readonly FitnessStatsRow[] } {
  if (scale === "month") {
    const buckets = weekBuckets(dateKey, entries);
    return {
      title: "每周明细",
      rows: rowsOf(buckets, "week", (bucket) => dateKey >= bucket.startKey && dateKey <= bucket.endKey),
    };
  }
  if (scale === "year") {
    const year = parseDateKey(dateKey).getFullYear();
    const buckets = monthBuckets(`${year}-01-01`, entries);
    const monthPrefix = dateKey.slice(0, 7);
    return {
      title: "每月明细",
      rows: rowsOf(buckets, "month", (bucket) => bucket.startKey.slice(0, 7) === monthPrefix),
    };
  }
  if (scale === "total") {
    const buckets = yearBuckets(entries);
    const yearPrefix = dateKey.slice(0, 4);
    return {
      title: "每年明细",
      rows: [...rowsOf(buckets, "year", (bucket) => bucket.startKey.slice(0, 4) === yearPrefix)].reverse(),
    };
  }
  return { title: "", rows: [] };
}

function buildPeriod(
  all: readonly TrainingEntry[],
  allRuns: readonly RunEntry[],
  scale: FitnessStatsScale,
  dateKey: string,
  today: string,
): FitnessStatsPeriod {
  const entries = entriesIn(all, scale, dateKey);
  const previous =
    scale === "total"
      ? null
      : entriesIn(all, scale, stepFitnessStatsDate(scale, dateKey, -1));
  const totals = totalsOf(entries);
  const previousTotals = previous === null ? null : totalsOf(previous);
  const chart = chartOf(scale, dateKey, entries, all, new Date().getHours());
  const rows = rowsFor(scale, dateKey, entries);
  const sessionLimit =
    scale === "day" ? Number.POSITIVE_INFINITY : scale === "week" || scale === "month" ? 8 : 6;
  const sessions = sessionsOf(entries, sessionLimit);
  const records = scale === "year" || scale === "total" ? recordsOf(scale, entries) : [];
  const running = buildRunningStats(allRuns, scale, dateKey, today);

  return {
    scale,
    dateKey,
    title: titleOf(scale, dateKey),
    caption: captionOf(scale, totals, entries),
    metrics: metricsOf(totals, previousTotals),
    chartTitle: chart.title,
    chartNote: chart.note,
    bars: chart.bars,
    week: scale === "week" ? weekOf(entries, dateKey, today) : null,
    month: scale === "month" ? monthOf(entries, dateKey, today) : null,
    monthNote: scale === "month" ? "点某天看当天 · 颜色越深练得越久" : null,
    rowsTitle: rows.title,
    rows: rows.rows,
    breakdownTitle: "按课程",
    breakdown: breakdownOf(entries),
    records,
    sessions: sessions.sessions,
    sessionsNote: sessions.note,
    emptyHint: emptyHintOf(scale),
    running,
  };
}

/**
 * 页面数据。
 *
 * `prev / current / next` 三段都要：窄屏的 `AgendaPager` 会把左右邻页一起画出来。
 * 总视图三段相同（没有前后），页面也不套翻页器。
 */
export function fitnessStatsProps(
  items: readonly DemoItem[],
  view: FitnessStatsScale,
  dateKey: string,
  narrow: boolean,
): FitnessStatsContent {
  const all = trainingEntries(items);
  const allRuns = runEntries(items);
  const today = todayKey();
  const previousKey = stepFitnessStatsDate(view, dateKey, -1);
  const nextKey = stepFitnessStatsDate(view, dateKey, 1);
  const current = buildPeriod(all, allRuns, view, dateKey, today);
  return {
    view,
    narrow,
    periods: {
      prev: view === "total" ? current : buildPeriod(all, allRuns, view, previousKey, today),
      current,
      next: view === "total" ? current : buildPeriod(all, allRuns, view, nextKey, today),
    },
    footnote:
      "力量统计与跑步统计已分流：力量组数与容量只算正式组（热身不计），跑步单列距离、配速趋势与爬升。",
  };
}

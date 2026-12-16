import type { AgendaPriority } from "../lib/agendaPriority";
// 日程页纯模型层：日期键、范围翻页、重复展开、重叠分列、周 / 月视图模型与 UI 状态归约。
// 本文件不依赖 DOM、NSH 或任何宿主模块；所有日期都以本地日历的 YYYY-MM-DD 字符串表示，
// 避免 `new Date("YYYY-MM-DD")` 按 UTC 解析造成的跨时区偏移。
//
// 边界：`occursOn` / `projectDayItems` 里的重复展开与 `need` / `done` 仅用于原型与 mock
// 的 parity；生产投影必须由来源插件/Rust 领域层展开好后传入，壳不负责展开规则或打卡事实。

export type DateKey = string;

export type AgendaViewMode = "day" | "week" | "month";
export type MonthDisplayMode = "list" | "timeline" | "progress" | "trend";
export type AgendaItemKind = "event" | "occurrence" | "reminder";
/**
 * 条目状态。
 *
 * `completed` 与 `cancelled` 是相反的两件事：「做完了」和「不做了」。
 * v2 的 `done` 曾经只能压成 `cancelled`（见 `docs/v2-migration-analysis.md` §2.4），
 * 2026-12-11 起领域层有了 `AgendaStatus::Completed`，这里跟着加。
 */
export type AgendaItemStatus = "confirmed" | "proposed" | "in_progress" | "completed";

export const MONTH_DISPLAY_MODES = ["list", "timeline", "progress", "trend"] as const;

const DOW_LABELS = ["日", "一", "二", "三", "四", "五", "六"] as const;
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86400000;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地日期 -> YYYY-MM-DD。不会经过 UTC。 */
export function formatDateKey(date: Date): DateKey {
  if (Number.isNaN(date.getTime())) throw new RangeError("无效的 Date");
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** YYYY-MM-DD -> 本地零点 Date。格式非法或日期越界时抛 RangeError。 */
export function parseDateKey(dateKey: DateKey): Date {
  const match = DATE_KEY_PATTERN.exec(String(dateKey));
  if (!match) throw new RangeError(`无效的日期键：${dateKey}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new RangeError(`无效的日期键：${dateKey}`);
  }
  return date;
}

function normalizeDateKey(dateKey: DateKey): DateKey {
  return formatDateKey(parseDateKey(dateKey));
}

/** 以 UTC 日历序数做天数差，避开夏令时导致的 23 / 25 小时天。 */
function ordinalOfDateKey(dateKey: DateKey): number {
  const date = parseDateKey(dateKey);
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS);
}

export function offsetOfDate(dateKey: DateKey, baseDateKey: DateKey): number {
  return ordinalOfDateKey(dateKey) - ordinalOfDateKey(baseDateKey);
}

export function addDays(dateKey: DateKey, days: number): DateKey {
  const date = parseDateKey(dateKey);
  return formatDateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + Math.trunc(days)));
}

/** 周一为一周起点（mondayFirst=false 时为周日）。 */
export function startOfWeek(dateKey: DateKey, mondayFirst = true): DateKey {
  const date = parseDateKey(dateKey);
  const shift = mondayFirst ? (date.getDay() + 6) % 7 : date.getDay();
  return addDays(formatDateKey(date), -shift);
}

/** month 为 1–12。 */
export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`无效的年月：${year}-${month}`);
  }
  return new Date(year, month, 0).getDate();
}

export interface MonthGridCell {
  readonly dateKey: DateKey;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly inMonth: boolean;
  readonly out: boolean;
  readonly today: boolean;
  readonly selected: boolean;
}

/** 固定 42 天的月网格（6 行 × 7 列），从包含 monthKey 的那一周开始。 */
export function monthGridDates(
  monthKey: DateKey,
  baseDateKey: DateKey = monthKey,
  selectedKey: DateKey = baseDateKey,
  mondayFirst = true,
): readonly MonthGridCell[] {
  const monthDate = parseDateKey(monthKey);
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth() + 1;
  const firstKey = formatDateKey(new Date(year, month - 1, 1));
  const first = parseDateKey(firstKey);
  const lead = mondayFirst ? (first.getDay() + 6) % 7 : first.getDay();
  const gridStart = addDays(firstKey, -lead);

  return Array.from({ length: 42 }, (_, index) => {
    const dateKey = addDays(gridStart, index);
    const date = parseDateKey(dateKey);
    const inMonth = date.getFullYear() === year && date.getMonth() + 1 === month;
    return {
      dateKey,
      year: date.getFullYear(),
      month: date.getMonth() + 1,
      day: date.getDate(),
      inMonth,
      out: !inMonth,
      today: dateKey === baseDateKey,
      selected: dateKey === selectedKey,
    };
  });
}

export interface DateRange {
  readonly startKey: DateKey;
  readonly endKey: DateKey;
}

/** 日 / 周 / 月视图对应的连续日期范围（含两端）。 */
export function periodRange(view: AgendaViewMode, dateKey: DateKey): DateRange {
  const key = normalizeDateKey(dateKey);
  if (view === "day") return { startKey: key, endKey: key };
  if (view === "week") {
    const startKey = startOfWeek(key, true);
    return { startKey, endKey: addDays(startKey, 6) };
  }
  if (view === "month") {
    const date = parseDateKey(key);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    return {
      startKey: `${year}-${pad2(month)}-01`,
      endKey: `${year}-${pad2(month)}-${pad2(daysInMonth(year, month))}`,
    };
  }
  throw new RangeError(`未知视图：${String(view)}`);
}

/** 月翻页保留「日」，目标月没有该日时夹取到月末（1/31 +1 -> 2/28/29）。 */
function stepMonthKey(dateKey: DateKey, dir: number): DateKey {
  const date = parseDateKey(dateKey);
  const year = date.getFullYear();
  const month = date.getMonth();
  const target = new Date(year, month + dir, 1);
  const targetYear = target.getFullYear();
  const targetMonth = target.getMonth() + 1;
  const day = Math.min(date.getDate(), daysInMonth(targetYear, targetMonth));
  return formatDateKey(new Date(targetYear, targetMonth - 1, day));
}

export function monthStepKey(dateKey: DateKey, dir: number): DateKey {
  const step = dir < 0 ? -1 : dir > 0 ? 1 : 0;
  return step === 0 ? normalizeDateKey(dateKey) : stepMonthKey(dateKey, step);
}

export function weekStepKey(dateKey: DateKey, dir: number): DateKey {
  const step = dir < 0 ? -1 : dir > 0 ? 1 : 0;
  return step === 0 ? normalizeDateKey(dateKey) : addDays(dateKey, step * 7);
}

export function dayStepKey(dateKey: DateKey, dir: number): DateKey {
  const step = dir < 0 ? -1 : dir > 0 ? 1 : 0;
  return step === 0 ? normalizeDateKey(dateKey) : addDays(dateKey, step);
}

export function stepScope(view: AgendaViewMode, dateKey: DateKey, dir: number): DateKey {
  if (view === "day") return dayStepKey(dateKey, dir);
  if (view === "week") return weekStepKey(dateKey, dir);
  if (view === "month") return monthStepKey(dateKey, dir);
  throw new RangeError(`未知视图：${String(view)}`);
}

function weekTitle(startKey: DateKey, endKey: DateKey): string {
  const start = parseDateKey(startKey);
  const end = parseDateKey(endKey);
  const startYear = start.getFullYear();
  const endYear = end.getFullYear();
  const startLabel = `${startYear}年${start.getMonth() + 1}月${start.getDate()}日`;
  const endLabel =
    startYear === endYear
      ? `${end.getMonth() + 1}月${end.getDate()}日`
      : `${endYear}年${end.getMonth() + 1}月${end.getDate()}日`;
  return `${startLabel} – ${endLabel}`;
}

/** 中文范围标题；日视图带星期，跨年周会写出结束年份。 */
export function scopeTitle(view: AgendaViewMode, dateKey: DateKey): string {
  const key = normalizeDateKey(dateKey);
  const date = parseDateKey(key);
  if (view === "day") {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 周${DOW_LABELS[date.getDay()]}`;
  }
  if (view === "week") {
    const range = periodRange("week", key);
    return weekTitle(range.startKey, range.endKey);
  }
  if (view === "month") {
    return `${date.getFullYear()}年${date.getMonth() + 1}月`;
  }
  throw new RangeError(`未知视图：${String(view)}`);
}

/* ───────── 基础事项与 occurrence 投影 ───────── */

export interface AgendaBaseItem {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
  /** 相对 baseDateKey 的日偏移；与 dows / daily / workday 互斥。 */
  readonly day?: number;
  /** JS 星期（0=周日）。 */
  readonly dows?: readonly number[];
  readonly daily?: boolean;
  readonly workday?: boolean;
  readonly kind?: AgendaItemKind;
  readonly status?: AgendaItemStatus;
  readonly need?: number;
  readonly done?: number;
  readonly repeat?: string | null;
  readonly allDay?: boolean;
  readonly conflict?: boolean;
  /** 来源插件/用户编辑器提供的四象限；壳不推导。 */
  readonly quadrant?: 1 | 2 | 3 | 4;
  readonly route?: string;
  /**
   * 优先级。来源是服务端投影的 `priority`，也是 v2 迁入条目唯一能表达紧急度的地方。
   * `projectDayItems` 用 `...item` 展开，所以这里加上就等于全链路都有了。
   */
  readonly priority?: AgendaPriority;
  /**
   * 分类。v2 迁入的条目形如 `v2://category/work`（迁移工具的约定），
   * 其它来源由插件自己决定格式。只用于展示与搜索，不参与投影规则。
   */
  readonly category?: string;
  /** 备注正文。`projectDayItems` 用 `...item` 展开，加在这里即全链路可用。 */
  readonly note?: string;
  /** 关联的另一条日程。`projectDayItems` 用 `...item` 展开，加在这里即全链路可用。 */
  readonly relatedItemId?: string;
}

export interface ProjectedAgendaItem extends AgendaBaseItem {
  readonly dateKey: DateKey;
  readonly occurrenceId: string;
  readonly need: number;
  readonly done: number;
  readonly allDay: boolean;
  readonly past: boolean;
}

/**
 * 重复展开规则，与原型一致：dows 优先，其次 daily / workday，最后才看 day 偏移。
 * 设了 dows 但为空表示永不发生；没有 day 也不重复时同样不发生。
 */
export function occursOn(item: AgendaBaseItem, dateKey: DateKey, baseDateKey: DateKey): boolean {
  const date = parseDateKey(dateKey);
  if (item.dows !== undefined) return item.dows.includes(date.getDay());
  if (item.daily === true) return true;
  if (item.workday === true) {
    const dow = date.getDay();
    return dow >= 1 && dow <= 5;
  }
  if (typeof item.day !== "number") return false;
  return item.day === offsetOfDate(dateKey, baseDateKey);
}

export function occurrenceId(baseId: string, dateKey: DateKey): string {
  return `${baseId}@${normalizeDateKey(dateKey)}`;
}

/** 展开某一天：附 occurrenceId，过去日期把 done 直接投影成 need。 */
export function projectDayItems(
  items: readonly AgendaBaseItem[],
  dateKey: DateKey,
  baseDateKey: DateKey,
): readonly ProjectedAgendaItem[] {
  // 把日期解析提到循环外：occursOn / offsetOfDate 每次调用都会 parseDateKey（正则 + new Date），
  // 单个 item 的 day 判定甚至要解析 3 次日期；600 条日程 × 每个可见日期就是上万次日期解析。
  // 这里每投影一天只解析一次目标日期与基准日期，判定规则与 occursOn 完全一致：
  // dows 优先，其次 daily / workday，最后看相对基准日期的 day 偏移。
  const key = normalizeDateKey(dateKey);
  const base = normalizeDateKey(baseDateKey);
  const date = parseDateKey(key);
  const dow = date.getDay();
  const past = key < base;
  const ordinal = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
  const baseDate = parseDateKey(base);
  const baseOrdinal = Math.floor(
    Date.UTC(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate()) / DAY_MS,
  );
  const dayOffset = ordinal - baseOrdinal;
  const projected: ProjectedAgendaItem[] = [];

  for (const item of items) {
    let occurs: boolean;
    if (item.dows !== undefined) occurs = item.dows.includes(dow);
    else if (item.daily === true) occurs = true;
    else if (item.workday === true) occurs = dow >= 1 && dow <= 5;
    else if (typeof item.day !== "number") occurs = false;
    else occurs = item.day === dayOffset;
    if (!occurs) continue;
    const need = item.need ?? 1;
    projected.push({
      ...item,
      dateKey: key,
      // key 已是归一化后的日期键，等价于 occurrenceId(item.id, key)，省一次 normalize。
      occurrenceId: `${item.id}@${key}`,
      need,
      done: past ? need : item.done ?? 0,
      allDay: item.allDay === true,
      past,
    });
  }

  return projected.sort(
    (a, b) =>
      (a.allDay === b.allDay ? 0 : a.allDay ? -1 : 1) ||
      a.start - b.start ||
      a.end - b.end ||
      a.occurrenceId.localeCompare(b.occurrenceId),
  );
}

/* ───────── 重叠分列 ───────── */

export type OverlapLayoutItem<T> = T & { readonly col: number; readonly cols: number };

/**
 * Apple Calendar 式并排分列：按开始时间排序，重叠连成一组，组内贪心占列。
 * 相邻但不重叠（a.end === b.start）属于不同组；allDay 事项由上层单独分组，返回结果排除。
 */
export function layoutOverlaps<T extends { readonly start: number; readonly end: number; readonly allDay?: boolean }>(
  items: readonly T[],
): readonly OverlapLayoutItem<T>[] {
  const sorted = items
    .filter((item) => item.allDay !== true)
    .slice()
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const output: OverlapLayoutItem<T>[] = [];

  let group: T[] = [];
  let groupEnd = Number.NEGATIVE_INFINITY;

  const flush = (): void => {
    if (group.length === 0) return;
    const ends: number[] = [];
    const columns: number[] = [];
    for (const item of group) {
      let column = ends.findIndex((end) => end <= item.start);
      if (column === -1) {
        column = ends.length;
        ends.push(item.end);
      } else {
        ends[column] = item.end;
      }
      columns.push(column);
    }
    const cols = ends.length;
    group.forEach((item, index) => {
      output.push({ ...item, col: columns[index], cols });
    });
    group = [];
    groupEnd = Number.NEGATIVE_INFINITY;
  };

  for (const item of sorted) {
    if (group.length > 0 && item.start >= groupEnd) flush();
    group.push(item);
    groupEnd = Math.max(groupEnd, item.end);
  }
  flush();

  return output;
}

/* ───────── 周模型 ───────── */

export interface AgendaWeekDay {
  readonly dateKey: DateKey;
  readonly day: number;
  readonly dow: number;
  readonly dowLabel: string;
  readonly dateLabel: string;
  readonly hasItems: boolean;
  readonly count: number;
  readonly done: number;
  readonly today: boolean;
  readonly selected: boolean;
  readonly allDay: readonly ProjectedAgendaItem[];
  readonly timed: readonly OverlapLayoutItem<ProjectedAgendaItem>[];
}

export interface AgendaWeekModel {
  readonly startKey: DateKey;
  readonly endKey: DateKey;
  readonly mondayFirst: boolean;
  readonly days: readonly AgendaWeekDay[];
}

export function buildWeekModel(
  items: readonly AgendaBaseItem[],
  weekStartKey: DateKey,
  baseDateKey: DateKey,
  selectedKey: DateKey,
  mondayFirst = true,
): AgendaWeekModel {
  const startKey = startOfWeek(weekStartKey, mondayFirst);
  const endKey = addDays(startKey, 6);
  const days = Array.from({ length: 7 }, (_, index) => {
    const dateKey = addDays(startKey, index);
    const date = parseDateKey(dateKey);
    const projected = projectDayItems(items, dateKey, baseDateKey);
    return {
      dateKey,
      day: date.getDate(),
      dow: date.getDay(),
      dowLabel: `周${DOW_LABELS[date.getDay()]}`,
      dateLabel: `${date.getMonth() + 1}月${date.getDate()}日`,
      hasItems: projected.length > 0,
      count: projected.length,
      done: projected.filter((item) => item.done >= item.need).length,
      today: dateKey === baseDateKey,
      selected: dateKey === selectedKey,
      allDay: projected.filter((item) => item.allDay),
      timed: layoutOverlaps(projected),
    };
  });

  return { startKey, endKey, mondayFirst, days };
}

/* ───────── 月模型 ───────── */

export interface AgendaMonthCell extends MonthGridCell {
  readonly count: number;
  readonly done: number;
  readonly percent: number;
  readonly items: readonly ProjectedAgendaItem[];
  readonly weekIndex: number;
  readonly weekCounts: readonly number[];
  readonly weekDoneCounts: readonly number[];
}

export interface AgendaMonthModel {
  readonly monthKey: DateKey;
  readonly year: number;
  readonly month: number;
  readonly label: string;
  readonly startKey: DateKey;
  readonly endKey: DateKey;
  readonly cells: readonly AgendaMonthCell[];
  readonly weeks: readonly (readonly AgendaMonthCell[])[];
}

export function buildMonthModel(
  items: readonly AgendaBaseItem[],
  monthKey: DateKey,
  baseDateKey: DateKey,
  selectedKey: DateKey,
): AgendaMonthModel {
  const monthDate = parseDateKey(monthKey);
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth() + 1;
  const normalizedMonthKey = `${year}-${pad2(month)}-01`;
  const grid = monthGridDates(normalizedMonthKey, baseDateKey, selectedKey);

  const baseCells: AgendaMonthCell[] = grid.map((cell, index) => {
    const dayItems = projectDayItems(items, cell.dateKey, baseDateKey);
    const done = dayItems.filter((item) => item.done >= item.need).length;
    return {
      ...cell,
      count: dayItems.length,
      done,
      percent: dayItems.length === 0 ? 0 : Math.round((done / dayItems.length) * 100),
      items: dayItems,
      weekIndex: Math.floor(index / 7),
      weekCounts: [],
      weekDoneCounts: [],
    };
  });

  const weeks: AgendaMonthCell[][] = [];
  for (let week = 0; week < 6; week++) {
    const row = baseCells.slice(week * 7, week * 7 + 7);
    const weekCounts = row.map((cell) => cell.count);
    const weekDoneCounts = row.map((cell) => cell.done);
    weeks.push(row.map((cell) => ({ ...cell, weekCounts, weekDoneCounts })));
  }

  return {
    monthKey: normalizedMonthKey,
    year,
    month,
    label: scopeTitle("month", normalizedMonthKey),
    startKey: normalizedMonthKey,
    endKey: `${year}-${pad2(month)}-${pad2(daysInMonth(year, month))}`,
    cells: weeks.flat(),
    weeks,
  };
}

export interface AgendaMonthDot {
  readonly occurrenceId: string;
  readonly id: string;
  readonly source: string;
  readonly completed: boolean;
}

export interface AgendaMonthSegment {
  readonly occurrenceId: string;
  readonly id: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
  readonly completed: boolean;
}

export interface AgendaMonthCellSummary {
  readonly mode: MonthDisplayMode;
  readonly dots: readonly AgendaMonthDot[];
  readonly segments: readonly AgendaMonthSegment[];
  readonly more: number;
  readonly segmentOverflow: number;
  readonly count: number;
  readonly done: number;
  readonly percent: number;
  readonly weeklyCounts: readonly number[];
  readonly weeklyDoneCounts: readonly number[];
}

/**
 * 一个格子在四种显示方式下所需的数据：
 * list 用 dots（最多 3 个）；timeline 用 segments（最多 4 段）；
 * progress 用 percent / done / count；trend 用所属周的 weeklyCounts。
 */
export function buildMonthCellSummary(
  cell: AgendaMonthCell,
  mode: MonthDisplayMode,
): AgendaMonthCellSummary {
  const dots = cell.items.slice(0, 3).map((item) => ({
    occurrenceId: item.occurrenceId,
    id: item.id,
    source: item.source,
    completed: item.done >= item.need,
  }));
  const segments = cell.items.slice(0, 4).map((item) => ({
    occurrenceId: item.occurrenceId,
    id: item.id,
    source: item.source,
    start: item.start,
    end: item.end,
    allDay: item.allDay,
    completed: item.done >= item.need,
  }));
  return {
    mode,
    dots,
    segments,
    more: Math.max(0, cell.count - dots.length),
    segmentOverflow: Math.max(0, cell.count - segments.length),
    count: cell.count,
    done: cell.done,
    percent: cell.percent,
    weeklyCounts: cell.weekCounts,
    weeklyDoneCounts: cell.weekDoneCounts,
  };
}

/* ───────── 横向翻页 ───────── */

export interface PagerGesture {
  readonly dx: number;
  readonly velocity: number;
  readonly width: number;
  readonly threshold?: number;
  readonly velocityThreshold?: number;
}

/**
 * 拖动结束时的翻页判定（与原型一致）：
 * - 向右拖（dx > 0）或速度为正向 -> 上一页 -1；
 * - 向左拖（dx < 0）或速度为负向 -> 下一页 +1；
 * - 距离严格超过阈值，速度严格超过阈值；否则回弹 0。
 * width 用于极窄容器时把距离阈值收缩到半宽，避免几乎整屏的拖动仍判为回弹。
 */
export function pagerTarget(gesture: PagerGesture): -1 | 0 | 1 {
  const { dx, velocity, width } = gesture;
  const threshold = Math.max(0, gesture.threshold ?? 56);
  const velocityThreshold = Math.max(0, gesture.velocityThreshold ?? 0.35);
  if (!Number.isFinite(dx) || !Number.isFinite(velocity)) return 0;
  const distance = width > 0 ? Math.min(threshold, width * 0.5) : threshold;
  if (dx > distance || velocity > velocityThreshold) return -1;
  if (dx < -distance || velocity < -velocityThreshold) return 1;
  return 0;
}

/* ───────── 状态归约 ───────── */

export interface AgendaDraft {
  readonly title: string;
  readonly dateKey?: DateKey;
  readonly start?: number;
  readonly end?: number;
  readonly allDay?: boolean;
}

export interface AgendaUiState {
  readonly view: AgendaViewMode;
  readonly dateKey: DateKey;
  readonly monthMode: MonthDisplayMode;
  readonly selectedId: string | null;
  readonly editorOpen: boolean;
  readonly draft: AgendaDraft;
}

export type AgendaAction =
  | { readonly type: "setView"; readonly view: AgendaViewMode }
  | { readonly type: "setDate"; readonly dateKey: DateKey }
  | { readonly type: "step"; readonly dir: number; readonly view?: AgendaViewMode }
  | { readonly type: "goToday"; readonly baseDateKey?: DateKey }
  | { readonly type: "cycleMonthMode" }
  | { readonly type: "selectDay"; readonly dateKey: DateKey }
  | {
      readonly type: "openEditor";
      readonly selectedId?: string | null;
      readonly draft?: Partial<AgendaDraft>;
    }
  | { readonly type: "closeEditor" }
  | { readonly type: "updateDraft"; readonly patch: Partial<AgendaDraft> };

export function initialAgendaState(dateKey: DateKey, view: AgendaViewMode = "day"): AgendaUiState {
  return {
    view,
    dateKey: normalizeDateKey(dateKey),
    monthMode: "list",
    selectedId: null,
    editorOpen: false,
    draft: { title: "" },
  };
}

/**
 * 纯 reducer：返回新对象，绝不修改 state。
 * baseDateKey 可由第三个参数或 goToday 的 action 字段提供；缺省时以当前 dateKey 为基准。
 */
export function reduceAgenda(
  state: AgendaUiState,
  action: AgendaAction,
  baseDateKey?: DateKey,
): AgendaUiState {
  switch (action.type) {
    case "setView": {
      if (state.view === action.view) return state;
      return { ...state, view: action.view };
    }
    case "setDate": {
      const dateKey = normalizeDateKey(action.dateKey);
      if (state.dateKey === dateKey) return state;
      return { ...state, dateKey };
    }
    case "step": {
      const view = action.view ?? state.view;
      const dateKey = stepScope(view, state.dateKey, action.dir);
      if (state.dateKey === dateKey) return state;
      return { ...state, dateKey };
    }
    case "goToday": {
      const dateKey = normalizeDateKey(action.baseDateKey ?? baseDateKey ?? state.dateKey);
      if (state.dateKey === dateKey) return state;
      return { ...state, dateKey };
    }
    case "cycleMonthMode": {
      const index = MONTH_DISPLAY_MODES.indexOf(state.monthMode);
      const next = MONTH_DISPLAY_MODES[(index + 1) % MONTH_DISPLAY_MODES.length];
      return { ...state, monthMode: next };
    }
    case "selectDay": {
      const dateKey = normalizeDateKey(action.dateKey);
      return { ...state, dateKey, selectedId: null };
    }
    case "openEditor": {
      const selectedId =
        action.selectedId === undefined ? state.selectedId : action.selectedId;
      const draft = action.draft === undefined ? state.draft : { ...state.draft, ...action.draft };
      if (state.editorOpen && state.selectedId === selectedId && state.draft === draft) return state;
      return { ...state, editorOpen: true, selectedId, draft };
    }
    case "closeEditor": {
      return { ...state, editorOpen: false, selectedId: null, draft: { title: "" } };
    }
    case "updateDraft": {
      return { ...state, draft: { ...state.draft, ...action.patch } };
    }
    default:
      return state;
  }
}

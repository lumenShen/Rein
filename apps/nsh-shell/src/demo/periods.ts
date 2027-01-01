// 日程时间轴的段落构造：周条、日期芯片、日/周/月/浏览/四象限。
//
// 这些函数回答同一个问题——「把条目排进这个视图的格子里」，
// 五种视图各一套。它们不碰状态、不发请求，只做纯换算，
// 所以与界面组件分开后可以单独推演。

import type { DemoState } from "./types";
import type { AgendaBaseItem, ProjectedAgendaItem } from "../agenda/model";
import { projectDayItems } from "../agenda/model";
import type {
  AgendaBrowseDayView,
  AgendaBrowsePeriod,
  AgendaChipView,
  AgendaDayPeriod,
  AgendaMonthCellView,
  AgendaMonthPeriod,
  AgendaQuadrantPeriod,
  AgendaWeekPeriod,
  AgendaWeekStripDay,
} from "../pages/agenda/types";
import {
  addDays,
  buildMonthCellSummary,
  buildMonthModel,
  buildWeekModel,
  formatDateKey,
  layoutOverlaps,
  parseDateKey,
  scopeTitle,
  startOfWeek,
} from "../agenda/model";
import {
  DOW,
  dateKeyForOffset,
  dateKeyLabel,
  dayLabel,
  todayKey,
  weekDayCaption,
  weekRangeLabel,
} from "./time";
import { projected, srcLabel, toAgendaItemView } from "./agenda";

export function buildStrip(items: readonly AgendaBaseItem[], offset: number): readonly AgendaWeekStripDay[] {
  const key = dateKeyForOffset(offset);
  const startKey = startOfWeek(key, true);
  return Array.from({ length: 7 }, (_, index) => {
    const dateKey = addDays(startKey, index);
    const date = parseDateKey(dateKey);
    const count = projected(items, dateKey).length;
    return {
      dateKey,
      dowLabel: dateKey === todayKey() ? "今天" : `周${DOW[date.getDay()]}`,
      dayLabel: String(date.getDate()),
      hasItems: count > 0,
      today: dateKey === todayKey(),
      selected: dateKey === key,
    };
  });
}

export function buildDayChips(items: ReturnType<typeof projectDayItems>): readonly AgendaChipView[] {
  const focusMinutes = items
    .filter((item) => item.title.includes("专注"))
    .reduce((sum, item) => sum + (item.end - item.start), 0);
  const conflicts = items.filter((item) => item.conflict).length;
  const proposed = items.filter((item) => item.status === "proposed").length;
  const present = [...new Set(items.map((item) => item.source))];
  return [
    { id: "count", label: `${items.length} 项` },
    ...present.map((source) => ({ id: source, label: srcLabel(source), sourceId: source })),
    ...(focusMinutes
      ? [{ id: "focus", label: `专注 ${Math.round((focusMinutes / 60) * 10) / 10}h`, tone: "accent" as const }]
      : []),
    ...(conflicts ? [{ id: "conflict", label: `冲突 ${conflicts}`, tone: "danger" as const }] : []),
    ...(proposed ? [{ id: "proposed", label: `AI 建议 ${proposed}`, tone: "accent" as const }] : []),
  ];
}

export function buildDayPeriod(state: DemoState, offset: number): AgendaDayPeriod {
  const key = dateKeyForOffset(offset);
  const list = projected(state.items, key);
  const allDay = list.filter((item) => item.allDay).map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate));
  const timed = layoutOverlaps(list).map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate));
  const now = new Date();
  return {
    scale: "day",
    dateKey: key,
    title: offset === 0 ? "今日日程" : `${dateKeyLabel(key)} 日程`,
    caption: `本地时区 · ${list.length} 项`,
    chips: buildDayChips(list),
    strip: buildStrip(state.items, offset),
    allDay,
    items: timed,
    emptyHint: "这一天没有安排。日程可由插件投影或手动创建。",
    nowMinute: offset === 0 ? now.getHours() * 60 + now.getMinutes() : undefined,
  };
}

export function buildWeekPeriod(state: DemoState, offset: number): AgendaWeekPeriod {
  const key = dateKeyForOffset(offset);
  const model = buildWeekModel(state.items, key, todayKey(), key, true);
  const total = model.days.reduce((sum, day) => sum + day.count, 0);
  const done = model.days.reduce((sum, day) => sum + day.done, 0);
  return {
    scale: "week",
    dateKey: key,
    title: weekRangeLabel(key),
    caption: `本周 ${total} 项 · 完成 ${done}`,
    startKey: model.startKey,
    endKey: model.endKey,
    days: model.days.map((day) => ({
      dateKey: day.dateKey,
      dowLabel: day.dowLabel,
      dayLabel: String(day.day),
      caption: day.today ? "今天" : day.dowLabel,
      today: day.today,
      selected: day.dateKey === key,
      count: day.count,
      done: day.done,
      allDay: day.allDay.map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate)),
      timed: day.timed.map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate)),
    })),
  };
}

export function buildMonthPeriod(state: DemoState, offset: number): AgendaMonthPeriod {
  const key = dateKeyForOffset(offset);
  const model = buildMonthModel(state.items, key, todayKey(), key);
  const cells = model.weeks.flat();
  const monthCells = cells.filter((cell) => cell.inMonth);
  const count = monthCells.reduce((sum, cell) => sum + cell.count, 0);
  const done = monthCells.reduce((sum, cell) => sum + cell.done, 0);
  const activeDays = monthCells.filter((cell) => cell.count > 0).length;
  const weeks = model.weeks.map((week) =>
    week.map((cell): AgendaMonthCellView => {
      const summary = buildMonthCellSummary(cell, "list");
      return {
        dateKey: cell.dateKey,
        day: cell.day,
        inMonth: cell.inMonth,
        today: cell.today,
        selected: cell.selected,
        count: cell.count,
        done: cell.done,
        percent: cell.percent,
        dots: summary.dots.map((dot) => ({
          occurrenceId: dot.occurrenceId,
          sourceId: dot.source,
          completed: dot.completed,
        })),
        segments: summary.segments.map((segment) => ({
          occurrenceId: segment.occurrenceId,
          sourceId: segment.source,
          startMinute: segment.start,
          endMinute: segment.end,
          allDay: segment.allDay,
          completed: segment.completed,
        })),
        more: summary.more,
        weeklyCounts: summary.weeklyCounts,
        weeklyDoneCounts: summary.weeklyDoneCounts,
        items: cell.items.map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate)),
      };
    }),
  );
  return {
    scale: "month",
    dateKey: key,
    title: scopeTitle("month", key),
    caption: `${count} 项 · ${activeDays} 天有安排`,
    weeks,
    count,
    done,
    activeDays,
  };
}

/**
 * 浏览的日期轴：今天前后各一年。
 *
 * 这里只给日期区间，不展开两万张卡片——`dayOf` 由列表按需调用（只为视口附近的行），
 * 也不需要「上一段 / 下一段」。前后一年足够覆盖「往上翻历史、往下看未来」的实际用法。
 */
const BROWSE_PAST_DAYS = 366;
const BROWSE_FUTURE_DAYS = 366;

export function buildBrowsePeriod(state: DemoState): AgendaBrowsePeriod {
  const today = todayKey();
  /** 某一天的投影：只有 `List` 要渲染这一行时才会被调用（调用方按日期缓存）。 */
  const dayOf = (dateKey: string): AgendaBrowseDayView => {
    const list = projected(state.items, dateKey);
    const allDay: AgendaBrowseDayView["allDay"][number][] = [];
    const timed: ProjectedAgendaItem[] = [];
    let done = 0;
    for (const item of list) {
      if (item.done >= item.need) done += 1;
      if (item.allDay) {
        allDay.push(toAgendaItemView(item, state.selAgenda, state.selAgendaDate));
      } else {
        timed.push(item);
      }
    }
    // 浏览模式不排多列重叠，只需按起止时间排序（省掉 layoutOverlaps 区间图分列与对象拷贝）。
    if (timed.length > 1) {
      timed.sort((a, b) => a.start - b.start || a.end - b.end);
    }
    return {
      dateKey,
      caption: weekDayCaption(dateKey),
      today: dateKey === today,
      count: list.length,
      done,
      allDay,
      items: timed.map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate)),
    };
  };
  return {
    scale: "browse",
    dateKey: today,
    title: "浏览",
    caption: "",
    startKey: addDays(today, -BROWSE_PAST_DAYS),
    endKey: addDays(today, BROWSE_FUTURE_DAYS),
    dayOf,
  };
}

export const QUADRANT_META: Readonly<Record<1 | 2 | 3 | 4, { readonly label: string; readonly hint: string }>> = {
  1: { label: "重要且紧急", hint: "立即处理" },
  2: { label: "重要不紧急", hint: "安排时间" },
  3: { label: "紧急不重要", hint: "委托或快速处理" },
  4: { label: "不重要不紧急", hint: "有空再做" },
};

export function buildQuadrantPeriod(state: DemoState, offset: number): AgendaQuadrantPeriod {
  const key = dateKeyForOffset(offset);
  const list = projected(state.items, key);
  const buckets = ([1, 2, 3, 4] as const).map((quadrant) => ({
    quadrant,
    label: QUADRANT_META[quadrant].label,
    hint: QUADRANT_META[quadrant].hint,
    items: list
      .filter((item) => (item.quadrant ?? 4) === quadrant)
      .map((item) => toAgendaItemView(item, state.selAgenda, state.selAgendaDate)),
  }));
  return {
    scale: "quadrant",
    dateKey: key,
    title: `${dateKeyLabel(key)} 四象限`,
    caption: `本地时区 · ${list.length} 项`,
    buckets,
  };
}

// 日程投影：条目视图、按天分组、左栏列表。
//
// 这里是从 `demo.tsx` 拆出来的第一块日程代码。拆分的直接原因是文件已经
// 1432 行，「一处数据被多处消费、改一处漏三处」的事故反复发生
// （`projected` / `sections` / `selectedAgendaItem` / `inspector` 各错过一次）。

import type { DemoItem, DemoState } from "./types";
import type { AgendaItemView } from "../pages/agenda/types";
import type { ListRowView, ListSectionView } from "../view";
import { compareAgendaItems, priorityNeedsMark } from "../lib/agendaPriority";
import { projectDayItems } from "../agenda/model";
import { dateKeyForOffset, fmt, todayKey } from "./time";
import { SOURCE_LABEL } from "../theme";
import type { AgendaBaseItem, ProjectedAgendaItem } from "../agenda/model";

/** 一天内的时间分段。左栏按这个分组，时间轴不分组。 */
const DAY_PERIODS: readonly (readonly [string, number, number])[] = [
  ["上午", 0, 12 * 60],
  ["下午", 12 * 60, 18 * 60],
  ["晚上", 18 * 60, 24 * 60],
];

/**
 * 某一天的投影缓存。
 *
 * 一次 `demoAgendaProps` 会同时构造前 / 当前 / 后三个周期：日视图每个周期又调
 * `buildStrip`（再投影 7 天），月视图每个周期 42 格——同一批日期被反复投影。
 * 600 条日程时这是上万次 `occursOn` 判断，实测把带数据的首屏建壳拖到近一秒。
 *
 * 失效条件：条目数组引用变化（刷新/新增/删除）、跨天（`todayKey` 变了）。
 * 选中条目、开合面板、切视角都沿用同一个条目数组，缓存继续命中。
 * 上限 260 个日期（约 37 周的周条），满了整表清空——简单、不会无限涨。
 */
const projectedCache = new Map<string, readonly ProjectedAgendaItem[]>();
let projectedCacheItems: readonly AgendaBaseItem[] | null = null;
let projectedCacheToday = "";

/** 测试或整库切换时清空投影缓存。 */
export function clearProjectedCache(): void {
  projectedCache.clear();
  projectedCacheItems = null;
  projectedCacheToday = "";
}

/** 把当天的条目投影到指定日期（按天缓存）。 */
function projected(
  items: readonly AgendaBaseItem[],
  dateKey: string,
): readonly ProjectedAgendaItem[] {
  const today = todayKey();
  if (items !== projectedCacheItems || today !== projectedCacheToday) {
    projectedCache.clear();
    projectedCacheItems = items;
    projectedCacheToday = today;
  }
  const cached = projectedCache.get(dateKey);
  if (cached !== undefined) return cached;
  const result = projectDayItems(items, dateKey, today);
  if (projectedCache.size >= 260) projectedCache.clear();
  projectedCache.set(dateKey, result);
  return result;
}

/** 把投影结果转成视图层要的 `AgendaItemView`。 */
function toAgendaItemView(
  item: ProjectedAgendaItem,
  selectedId: string | null,
  selectedDate: string | null,
): AgendaItemView {
  return {
    id: item.id,
    occurrenceId: item.id,
    dateKey: item.dateKey,
    title: item.title,
    startMinute: item.start,
    endMinute: item.end,
    startLabel: fmt(item.start),
    endLabel: fmt(item.end),
    sourceId: item.source,
    sourceLabel: srcLabel(item.source),
    priority: item.priority,
    kind: item.kind ?? "event",
    status: item.status,
    conflict: item.conflict,
    allDay: item.allDay,
    done: item.done,
    need: item.need,
    quadrant: item.quadrant,
    selected: selectedId === item.id && selectedDate === item.dateKey,
  };
}

/** 当前选中日期的条目（已按投影规则展开）。 */
function dayItems(state: DemoState): readonly ProjectedAgendaItem[] {
  // 跟随当前锚点日（`dayOffset`），而不是恒等于今天：翻到明天时左栏 / 清单屏必须跟着走，
  // 否则用户看到的是「主视图在明天、清单还是今天」。选中条目时仍以该条目的日期为准，
  // 让详情与列表落在同一天。
  return projected(state.items, state.selAgendaDate ?? dateKeyForOffset(state.dayOffset));
}

/**
 * 搜索匹配。
 *
 * 除了标题与来源，还匹配分类：v2 迁入的条目分类是 `v2://category/work`，
 * 用户按 "work" 或 "study" 找是很自然的动作，只搜标题会让他以为搜不到。
 */
function hit(query: string, text: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) {
    return true;
  }
  return text.toLowerCase().includes(needle);
}

/** 来源 id → 显示名。未登记的来源原样显示，不猜。 */
export function srcLabel(sourceId: string): string {
  return SOURCE_LABEL[sourceId] ?? sourceId;
}

/**
 * 左栏「日程」的分组列表。
 *
 * 三件事必须同时成立，改动时不要只改一处：
 * 1. 组内按优先级降序、同优先级按时间（`compareAgendaItems`）；
 * 2. 高/紧急加徽标（`priorityNeedsMark`）——**全天组与时间组都要加**，
 *    只加一组会让另一组（通常是绝大多数）看不到优先级；
 * 3. 搜索同时匹配标题、来源与分类。
 *
 * 时间轴视图**不走这里**：它的条形位置由 `start` 决定，排序无关。
 */
function agendaSections(state: DemoState): readonly ListSectionView[] {
  const list = dayItems(state).filter((item) =>
    hit(state.query, `${item.title}${item.source}${item.category ?? ""}`),
  );

  const badgeOf = (item: (typeof list)[number]): ListRowView["badges"] => [
    ...(item.conflict ? [{ label: "冲突", tone: "danger" as const }] : []),
    ...(item.status === "proposed" ? [{ label: "建议", tone: "accent" as const }] : []),
    ...(priorityNeedsMark(item.priority ?? "normal")
      ? [
          {
            label: item.priority === "urgent" ? "紧急" : "高",
            tone: item.priority === "urgent" ? ("danger" as const) : ("accent" as const),
          },
        ]
      : []),
  ];

  const rowOf = (item: (typeof list)[number]): ListRowView => {
    const minutes = item.end - item.start;
    return {
      id: item.id,
      kind: "item",
      title: item.title,
      sub: `${String(minutes)} 分钟 · ${srcLabel(item.source)}`,
      meta: fmt(item.start),
      // 图标按「这是什么」而不是「谁产生的」来选：日程条目统一用日历，
      // 来源用 `swatchSource` 的色点表达。两者分工不同，不要合并。
      icon: "calendar",
      swatchSource: item.source,
      badges: badgeOf(item),
      selected: state.selAgenda === item.id && state.selAgendaDate === item.dateKey,
    };
  };

  const sections: ListSectionView[] = [];

  const allDay = list
    .filter((item) => item.allDay === true)
    .slice()
    .sort(compareAgendaItems);
  if (allDay.length > 0) {
    sections.push({
      title: "全天",
      rows: allDay.map((item) => ({ ...rowOf(item), meta: undefined })),
    });
  }

  for (const [name, from, to] of DAY_PERIODS) {
    const rows = list
      .filter((item) => item.allDay !== true && item.start >= from && item.start < to)
      .slice()
      .sort(compareAgendaItems)
      .map(rowOf);
    if (rows.length > 0) {
      sections.push({ title: name, rows });
    }
  }

  return sections;
}

export { agendaSections, dayItems, projected, toAgendaItemView };

// 集合页（运动 / 营养）：把某个来源的日程条目整理成「可浏览的记录」。
//
// v2 有独立的「运动」「营养」入口，迁到 v3 后它们只以带来源标签的日程条目存在，
// 用户问过「我的运动入口呢」。这些条目本来就在 `state.items` 里，缺的是**入口与呈现**，
// 所以这里不新增数据路径，只做过滤 + 排序 + 汇总。
//
// 汇总数字只用条目本身能算准的量（次数、覆盖天数、总时长）。动作数/组数/容量
// 由迁移时写进标题，壳**不解析标题**——解析出来的数字一旦和标题不一致，
// 用户看到的就是两份互相矛盾的事实。

import type { DemoItem } from "./types";
import { setWorkload } from "../lib/workload";
import type {
  CourseRowView,
  FitnessHomeProps,
  WeekBarView,
} from "../pages/FitnessHome";
import type {
  FitnessBarView,
  FitnessDetailView,
  FitnessEntryView,
  FitnessPageProps,
  FitnessStatView,
} from "../pages/FitnessPage";
import { dateKeyForOffset, dateKeyLabel, fmt } from "./time";
import { humanizeCategory } from "../lib/category";

const MINUTES_PER_HOUR = 60;

export interface CollectionConfig {
  readonly source: string;
  readonly heading: string;
  readonly subtitle: string;
  readonly footnote: string;
  readonly emptyHint: string;
  /** 统计卡第一项的标签，例如「训练次数」「记录条数」 */
  readonly countLabel: string;
  /** 时长卡的标签；`null` 表示这个来源不显示时长 */
  readonly durationLabel: string | null;
}

export interface CollectionEntry {
  readonly item: DemoItem;
  readonly dateKey: string;
  readonly dateLabel: string;
  readonly timeLabel: string;
}

/** 过滤某个来源的条目，按时间**倒序**（最近的在最上面）。 */
export function collectionEntries(
  items: readonly DemoItem[],
  source: string,
): readonly CollectionEntry[] {
  return items
    .filter((item) => item.source === source)
    .map((item) => {
      const dateKey = dateKeyForOffset(item.day);
      return {
        item,
        dateKey,
        dateLabel: dateKeyLabel(dateKey),
        timeLabel: item.allDay ? "全天" : `${fmt(item.start)}–${fmt(item.end)}`,
      };
    })
    .sort((left, right) =>
      left.item.day !== right.item.day
        ? right.item.day - left.item.day
        : right.item.start - left.item.start,
    );
}

/** 最近 14 天的训练频率（柱高按当天条数占最大值归一）。 */
export function collectionWeekly(
  entries: readonly CollectionEntry[],
  days = 14,
): readonly FitnessBarView[] {
  const counts = new Map<number, number>();
  for (const entry of entries) {
    counts.set(entry.item.day, (counts.get(entry.item.day) ?? 0) + 1);
  }
  const max = Math.max(1, ...counts.values());
  const bars: FitnessBarView[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = -offset;
    const count = counts.get(day) ?? 0;
    bars.push({
      // 只给今天标字，其余留空——14 个日期标签在窄卡片里会挤成一团。
      label: offset === 0 ? "今" : "",
      ratio: count / max,
      today: offset === 0,
    });
  }
  return bars;
}

/** 只统计能从条目本身算准的量。 */
export function collectionStats(
  entries: readonly CollectionEntry[],
  config: Pick<CollectionConfig, "countLabel" | "durationLabel">,
): readonly FitnessStatView[] {
  const days = new Set(entries.map((entry) => entry.dateKey));
  const stats: FitnessStatView[] = [
    { label: config.countLabel, value: `${entries.length}` },
    { label: "覆盖天数", value: `${days.size}` },
  ];
  if (config.durationLabel !== null) {
    const minutes = entries.reduce(
      (sum, entry) => sum + Math.max(0, entry.item.end - entry.item.start),
      0,
    );
    const hours = minutes / MINUTES_PER_HOUR;
    // 整点不带小数：`12h` 比 `12.0h` 干净；有零头才保留一位。
    stats.push({
      label: config.durationLabel,
      value: Number.isInteger(hours) ? `${hours}` : hours.toFixed(1),
    });
  }
  return stats;
}

function statusLabel(status: DemoItem["status"]): string {
  if (status === "completed") return "已完成";
  if (status === "in_progress") return "进行中";
  if (status === "proposed") return "待确认";
  return "已确认";
}

function detailOf(entry: CollectionEntry): FitnessDetailView {
  const { item } = entry;
  const lines: { label: string; value: string }[] = [];
  if (item.note !== undefined && item.note.length > 0) {
    lines.push({ label: "备注", value: item.note });
  }
  if (item.category !== undefined && item.category.length > 0) {
    lines.push({ label: "分类", value: humanizeCategory(item.category) });
  }
  lines.push({ label: "状态", value: statusLabel(item.status) });
  lines.push({ label: "来源", value: item.source });
  return { title: item.title, meta: `${entry.dateLabel} ${entry.timeLabel}`, lines };
}

/**
 * 组装页面属性。
 *
 * 选中项在列表里高亮，同时作为详情卡显示在最上方——刻意不做「点开跳到日程页」：
 * 用户从运动进来，被弹到别的页面会失去上下文。
 */
export interface CollectionConfigExtras {
  /** 是否显示播放键（只有训练记录能「照着再练一遍」）。 */
  readonly showPlay: boolean;
}


/** 一周里的每一天：`-6..0`。 */
const WEEK_OFFSETS = [-6, -5, -4, -3, -2, -1, 0] as const;

/**
 * 运动主页的数据。
 *
 * 三块数字口径都不同，刻意分开写：
 * - **本周**：最近 7 天的分钟 / 正式组 / 容量（不含热身）。
 * - **课程**：把历史按课程名分组，每组取最晚那次当代表（点它开练）。
 * - **热力图**：服务端算的周容量，壳只画。
 */
export function fitnessHomeProps(
  items: readonly DemoItem[],
  heatmap: FitnessHomeProps["heatmap"],
  narrow: boolean,
): FitnessHomeProps {
  const entries = collectionEntries(items, "rein.fitness");

  let minutes = 0;
  let sets = 0;
  let volume = 0;
  let runMeters = 0;
  for (const entry of entries) {
    if (entry.item.day < -6) {
      continue;
    }
    minutes += Math.max(0, entry.item.end - entry.item.start);
    if (entry.item.hasRun === true && entry.item.run != null) {
      runMeters += entry.item.run.distanceM;
    }
    for (const exercise of entry.item.workoutExercises ?? []) {
      for (const set of exercise.sets) {
        if (set.warmup) {
          continue;
        }
        sets += 1;
        volume += setWorkload(set);
      }
    }
  }

  const perDay = new Map<number, number>();
  for (const entry of entries) {
    if (entry.item.day < -6) {
      continue;
    }
    perDay.set(
      entry.item.day,
      (perDay.get(entry.item.day) ?? 0) + Math.max(0, entry.item.end - entry.item.start),
    );
  }
  const maxMinutes = Math.max(1, ...perDay.values());
  const weekBars: WeekBarView[] = WEEK_OFFSETS.map((offset) => ({
    label: DOW_CN[((new Date().getDay() + offset) % 7 + 7) % 7] ?? "",
    ratio: (perDay.get(offset) ?? 0) / maxMinutes,
    today: offset === 0,
  }));

  // 课程 = 标题的第一段（迁移时写入的是「推日 · 9 个动作 …」，这里已经拆开过）。
  const byCourse = new Map<string, { latest: CollectionEntry; count: number }>();
  for (const entry of entries) {
    if (entry.item.workoutExercises === undefined) {
      continue;
    }
    // 标题里「等 N 个动作」是我保存训练时拼的后缀，不是课程名的一部分。
    // 不去掉的话同一门课会裂成「推日」和「推日 等 8 个动作」两条。
    const name = (entry.item.title.split(" · ")[0] ?? entry.item.title)
      .replace(/\s*等\s*\d+\s*个动作\s*$/, "")
      .trim();
    const existing = byCourse.get(name);
    if (existing === undefined) {
      byCourse.set(name, { latest: entry, count: 1 });
    } else {
      existing.count += 1;
      if (entry.item.day > existing.latest.item.day) {
        existing.latest = entry;
      }
    }
  }
  const courses: CourseRowView[] = [...byCourse.entries()]
    .map(([name, group]) => {
      const item = group.latest.item;
      const groups = [...(item.score?.groups ?? [])]
        .filter((g) => g.sets > 0)
        .sort((left, right) => right.sets - left.sets)
        .slice(0, 3)
        .map((g) => g.label);
      return {
        id: item.id,
        name,
        muscles: groups.length === 0 ? "未分类" : groups.join(" · "),
        exerciseCount: item.workoutExercises?.length ?? 0,
        minutes: Math.max(0, item.end - item.start),
        sessions: group.count,
        day: group.latest.item.day,
      };
    })
    .sort((left, right) => right.day - left.day)
    .map(({ day: _day, ...rest }) => rest);

  return {
    narrow,
    weekSummary:
      `${minutes} 分钟 · ${sets} 组 · ${Math.round(volume)}kg` +
      (runMeters > 0 ? ` · 跑步 ${(runMeters / 1_000).toFixed(1)}km` : ""),
    weekBars,
    quickActions: [
      { id: "run", label: "去跑步", hint: "↗" },
      { id: "pick", label: "开始训练", hint: "＋" },
      { id: "records", label: "全部记录", hint: "☰" },
      { id: "library", label: "动作库", hint: "◱" },
    ],
    courses,
    heatmap,
    emptyHint: "还没有带动作明细的训练记录。练一场或从历史课程开始。",
    footnote: "本周数字只统计带组级明细的训练；早期记录只有汇总，不计入组数与容量。",
  };
}

/** 一二三四五六日（`Date#getDay()` 顺序：周日=0）。 */
const DOW_CN = ["日", "一", "二", "三", "四", "五", "六"] as const;

export function demoCollectionProps(
  items: readonly DemoItem[],
  config: CollectionConfig,
  selectedId: string | undefined,
  narrow: boolean,
): FitnessPageProps {
  const entries = collectionEntries(items, config.source);
  const selected = entries.find((entry) => entry.item.id === selectedId);
  const view = (entry: CollectionEntry): FitnessEntryView => {
    const detail = entry.item.workoutExercises;
    const numbers: { label: string; value: string }[] = [];
    if (detail !== undefined && detail.length > 0) {
      // 全部从组级明细算，不从标题里猜。
      const working = detail.flatMap((exercise) =>
        exercise.sets.filter((set) => !set.warmup),
      );
      const volume = working.reduce(
        (sum, set) => sum + setWorkload(set),
        0,
      );
      const minutes = Math.max(0, entry.item.end - entry.item.start);
      numbers.push({ label: "动作", value: `${detail.length}` });
      numbers.push({ label: "组", value: `${working.length}` });
      numbers.push({ label: "容量", value: `${Math.round(volume)}kg` });
      numbers.push({ label: "时长", value: `${minutes}分` });
    }
    // 标题里的「· 9 个动作 29 组 …」不再重复展示：它已经被拆进上面四个格子。
    const title = entry.item.title.split(" · ")[0] ?? entry.item.title;
    return {
      id: entry.item.id,
      dateLabel: entry.dateLabel,
      timeLabel: entry.timeLabel,
      title,
      numbers,
      score:
        entry.item.score === undefined
          ? null
          : { total: entry.item.score.total, weakest: entry.item.score.weakest },
      selected: entry.item.id === selectedId,
    // 只有带动作明细的记录才能「照着再练一遍」。没有明细却给一个能点的播放键，
    // 用户会以为丢了数据。
      playable: entry.item.hasWorkout === true,
    };
  };
  // 最近 4 条做成卡片；其余折进「全部训练」，避免首屏是一堵记录墙。
  const recent = entries.slice(0, 4);
  const rest = entries.slice(4);
  return {
    heading: config.heading,
    subtitle: config.subtitle,
    // 只有运动记录能播放。餐次给一个灰掉的播放键是在暗示「这里少了东西」。
    showPlay: config.source === "rein.fitness",
    recentLabel: config.source === "rein.fitness" ? "最近训练" : "最近记录",
    allLabel: config.source === "rein.fitness" ? "全部训练" : "全部记录",
    stats: collectionStats(entries, config),
    weekly: collectionWeekly(entries),
    entries: recent.map(view),
    rest: rest.map(view),
    emptyHint: config.emptyHint,
    footnote: config.footnote,
    accentSource: config.source,
    narrow,
    detail: selected === undefined ? null : detailOf(selected),
  };
}

/** 运动页的文案。 */
export const FITNESS_CONFIG: CollectionConfig = {
  source: "rein.fitness",
  heading: "运动",
  subtitle: "训练记录来自 rein.fitness",
  footnote:
    "动作数、组数与训练容量由迁移时写入标题；壳只做展示，不解析标题、不重复计算。",
  emptyHint: "还没有训练记录。从 v2 迁移的运动数据会出现在这里。",
  countLabel: "训练次数",
  durationLabel: "总时长（小时）",
};

/** 营养页的文案。 */
export const NUTRITION_CONFIG: CollectionConfig = {
  source: "rein.nutrition",
  heading: "营养",
  subtitle: "餐次记录来自 rein.nutrition",
  footnote: "热量与三大营养素由来源插件计算；壳只展示餐次与时间。",
  emptyHint: "还没有餐次记录。从 v2 迁移的饮食数据会出现在这里。",
  countLabel: "记录条数",
  durationLabel: null,
};

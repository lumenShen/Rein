// 演示层的种子数据。
//
// 为什么单独成文件：这些常量是「界面在没有真实数据时长什么样」的唯一来源。
// 审计发现过多次「演示数据被当成真实数据」的问题（番茄钟记录、设置页设备），
// 所以它们必须能被一眼定位——`grep DEMO_ src/demo/fixtures.ts` 就是全部。

import type { DemoItem, DemoPlugin, DemoPreset, DemoSetting } from "./types";
import type { ShellPane } from "../view";
import type { ShellNavItem } from "../nav";

/**
 * 造一条演示日程。
 *
 * 放在 fixtures 而不是 types：它产出的是**数据**，且只有本文件用。
 * `day` 是相对今天的天偏移，所以演示数据永远"看起来是今天"。
 */
function mk(
  day: number,
  hour: number,
  minute: number,
  length: number,
  title: string,
  source: string,
  extra: Partial<DemoItem> = {},
): DemoItem {
  return {
    id: `${day}-${hour}${minute}-${title}`,
    day,
    start: hour * 60 + minute,
    end: hour * 60 + minute + length,
    title,
    source,
    kind: "event",
    status: "confirmed",
    ...extra,
  };
}


/**
 * 造一条固定时段（不依赖今天的日期）的演示日程。
 * `mk` 用相对天偏移、`repeat` 用绝对分钟，两者分工不同，所以都在 fixtures 里。
 */
function repeat(
  id: string,
  title: string,
  source: string,
  start: number,
  end: number,
  extra: Partial<DemoItem> = {},
): DemoItem {
  return {
    id,
    day: 0,
    start,
    end,
    title,
    source,
    kind: "event",
    status: "confirmed",
    ...extra,
  };
}

export const NAV_GROUPS: readonly { readonly title: string; readonly items: readonly ShellNavItem[] }[] = [
  {
    title: "工作区",
    items: [
      { id: "agenda", label: "日程", shortLabel: "日程", icon: "calendar" },
      // v2 有独立的健身 / 营养入口。迁过来之后这些记录只以带来源标签的
      // 日程条目存在，用户找不到它们——入口必须单独存在。
      { id: "fitness", label: "健身", shortLabel: "健身", icon: "dumbbell" },
      { id: "nutrition", label: "营养", shortLabel: "营养", icon: "bowl" },
      { id: "ai", label: "AI", shortLabel: "AI", icon: "chat" },
      { id: "timer", label: "番茄钟", shortLabel: "番茄", icon: "timer" },
    ],
  },
  {
    title: "系统",
    items: [
      { id: "plugins", label: "插件", shortLabel: "插件", icon: "plugin" },
      { id: "settings", label: "设置", shortLabel: "设置", icon: "gear" },
    ],
  },
];

export const DEMO_TABS: readonly ShellNavItem[] = [
  { id: "demo-timetable", label: "课表", shortLabel: "课表", icon: "grid" },
  { id: "demo-nutrition", label: "营养", shortLabel: "营养", icon: "bowl" },
];

export const DEMO_ITEMS: readonly DemoItem[] = [
  /* 全天习惯：每天一条投影，用来填满周 / 月的全天行。 */
  repeat("habit-words", "背单词 30 个", "rein.agenda", 0, 1440, {
    daily: true,
    allDay: true,
    need: 1,
    quadrant: 4,
  }),
  repeat("habit-water", "喝水 8 杯", "rein.nutrition", 0, 1440, {
    daily: true,
    allDay: true,
    need: 1,
    quadrant: 4,
  }),

  /* 固定课程：周一 / 三 / 五与周二 / 四。 */
  repeat("data-structure", "数据结构 · 第 3 周", "rein.timetable", 510, 600, {
    dows: [1, 3, 5],
    kind: "occurrence",
    quadrant: 1,
    route: "/timetable/course/42",
  }),
  repeat("english-speaking", "英语口语", "rein.timetable", 600, 660, {
    dows: [2, 4],
    kind: "occurrence",
    quadrant: 1,
    route: "/timetable/course/17",
  }),
  repeat("operating-system", "操作系统 · 单周", "rein.timetable", 840, 930, {
    dows: [1, 3],
    kind: "occurrence",
    quadrant: 1,
  }),
  repeat("network", "计算机网络", "rein.timetable", 840, 900, {
    dows: [5],
    kind: "occurrence",
    quadrant: 1,
  }),

  /* 专注块、组会、训练。 */
  repeat("algo-focus", "算法作业（专注块）", "rein.agenda", 780, 900, {
    dows: [3],
    quadrant: 1,
  }),
  repeat("group-meeting", "组会", "rein.agenda", 840, 900, {
    dows: [3],
    conflict: true,
    quadrant: 2,
  }),
  repeat("gym-lower", "健身：下肢训练", "rein.fitness", 960, 1020, {
    dows: [1],
    status: "proposed",
    quadrant: 2,
    route: "/fitness/plan/9",
  }),
  repeat("long-run", "长跑 5km", "rein.fitness", 1140, 1200, {
    dows: [2, 4],
    quadrant: 2,
  }),

  /* 每日提醒。 */
  repeat("dinner-log", "记录晚餐", "rein.nutrition", 1110, 1155, {
    daily: true,
    kind: "reminder",
    quadrant: 4,
  }),
  repeat("english-listening", "英语听力 30 分钟", "rein.timetable", 1200, 1260, {
    daily: true,
    kind: "reminder",
    quadrant: 3,
  }),
  repeat("reading", "阅读 30 分钟", "rein.agenda", 1290, 1320, {
    workday: true,
    kind: "reminder",
    quadrant: 4,
  }),

  /* 单日事项：让本月出现一些不可重复的会议、体检和复盘。 */
  mk(-7, 17, 0, 60, "项目周报", "rein.agenda", { quadrant: 3 }),
  mk(-4, 11, 0, 45, "牙医复诊", "rein.agenda", { quadrant: 1 }),
  mk(-2, 10, 0, 60, "算法小测", "rein.timetable", { kind: "occurrence", quadrant: 1 }),
  mk(2, 14, 0, 60, "营养周计划复盘", "rein.nutrition", { quadrant: 3 }),
  mk(4, 15, 0, 60, "番茄钟复盘", "rein.agenda", { quadrant: 4 }),
  mk(6, 9, 0, 90, "数据结构小测", "rein.timetable", { kind: "occurrence", quadrant: 1 }),
  mk(9, 10, 0, 60, "英语演讲", "rein.timetable", { kind: "occurrence", quadrant: 1 }),
  mk(12, 16, 0, 60, "组会复盘", "rein.agenda", { quadrant: 2 }),
  mk(15, 8, 0, 120, "体检", "rein.agenda", { quadrant: 1 }),
  mk(18, 19, 30, 90, "读书会", "rein.agenda", { quadrant: 2 }),
  mk(21, 20, 0, 60, "月度复盘", "rein.agenda", { quadrant: 2 }),
];

export const DEMO_PRESETS: readonly DemoPreset[] = [
  { id: "classic", name: "经典 25 / 5", focus: 25, short: 5, long: 15, cycles: 4, note: "默认配置" },
  { id: "deep", name: "深度 50 / 10", focus: 50, short: 10, long: 30, cycles: 3, note: "长任务" },
  { id: "sprint", name: "冲刺 15 / 3", focus: 15, short: 3, long: 10, cycles: 4, note: "碎片时间" },
];

export const MODE_LABEL: Record<string, string> = { focus: "专注", short_break: "短休息", long_break: "长休息" };

export const DEMO_SETTINGS: readonly DemoSetting[] = [
  { id: "account", label: "账号与设备", icon: "user", note: "一条连接只绑定一个账号 + 一台设备" },
  { id: "sync", label: "同步状态", icon: "sync", note: "每流独立 seq / cursor" },
  { id: "data", label: "数据与安全", icon: "lock", note: "导出可用" },
  { id: "appearance", label: "外观与窗口", icon: "palette", note: "主题与窗口控件平台" },
];


export const HOST_APIS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "agenda.project", label: "agenda.project" },
  { id: "agenda.write", label: "agenda.write" },
  { id: "fitness.add_workout", label: "fitness.add_workout" },
  { id: "notification.request", label: "notification.request" },
];

export const DEMO_REPLIES: readonly string[] = [
  "收到。先按 proposed 记一条，等你确认再写入日程。",
  "好的，这条我不动，只停在建议里。",
  "已经投影到时间轴；来源插件负责具体数值，我只负责展示与调度。",
];

export const NO_FOCUS_HINT = "今天还没有专注记录";

export const FOCUS_SOURCE_PLUGIN = "rein.focus";

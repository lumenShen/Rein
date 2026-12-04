// 演示数据与投影：把原型里的演示状态投影成壳的视图模型。
// 真实实现里这一层由宿主（Rust 领域层 + Host API）提供；这里只用于让壳跑起来，
// 不含任何权限判断、领域规则或数据访问。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import type { AgendaChipView, AgendaItemView, AgendaPageProps, AgendaWeekDayView } from "./pages/AgendaPage";
import type { AiMessageView, AiPageProps } from "./pages/AiPage";
import type { PluginsPageProps, PluginDetailView, HostApiDemoView } from "./pages/PluginsPage";
import type { SettingsPageProps, SettingsSectionView } from "./pages/SettingsPage";
import type { TimerCommand, TimerPageProps, TimerStatus } from "./pages/TimerPage";
import type { ShellNavItem } from "./nav";
import type { ToolbarInput } from "./toolbar";
import { TIMELINE_DEFAULTS } from "./timeline";
import { METRICS, SOURCE_LABEL, palette } from "./theme";
import type {
  AiDockView,
  HistHitView,
  HistPanelView,
  InspectorView,
  ListRowView,
  ListSectionView,
  ListView,
  RailAccountView,
  RailGroupView,
  ShellPane,
  SyncView,
  TabBarView,
} from "./view";

/* ───────── 导航 ───────── */

export const NAV_GROUPS: readonly { readonly title: string; readonly items: readonly ShellNavItem[] }[] = [
  {
    title: "工作区",
    items: [
      { id: "agenda", label: "日程", shortLabel: "日程", icon: "calendar" },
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

/** 演示用：插件标签占位，用来验证 Tab Bar 容量与收纳（原型工具条可切 5 / 6 / 7 个标签）。 */
export const DEMO_TABS: readonly ShellNavItem[] = [
  { id: "demo-timetable", label: "课表", shortLabel: "课表", icon: "grid" },
  { id: "demo-nutrition", label: "营养", shortLabel: "营养", icon: "bowl" },
];

/* ───────── 日程 ───────── */

export type DemoItemKind = "event" | "occurrence" | "reminder";
export type DemoItemStatus = "confirmed" | "proposed";

export interface DemoItem {
  readonly id: string;
  readonly day: number;
  readonly start: number;
  readonly end: number;
  readonly title: string;
  readonly source: string;
  readonly kind: DemoItemKind;
  readonly status: DemoItemStatus;
  readonly conflict?: boolean;
  readonly col?: number;
  readonly cols?: number;
  readonly route?: string;
}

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

export const DEMO_ITEMS: readonly DemoItem[] = [
  mk(0, 8, 30, 90, "数据结构 · 第 3 周", "rein.timetable", { kind: "occurrence", route: "/timetable/course/42", col: 0, cols: 1 }),
  mk(0, 10, 0, 60, "英语口语", "rein.timetable", { kind: "occurrence", route: "/timetable/course/17", col: 0, cols: 1 }),
  mk(0, 13, 0, 120, "算法作业（专注块）", "rein.agenda", { col: 0, cols: 1 }),
  mk(0, 14, 0, 60, "组会", "rein.agenda", { col: 1, cols: 2, conflict: true }),
  mk(0, 16, 0, 60, "健身：下肢训练", "rein.fitness", { status: "proposed", col: 0, cols: 1, route: "/fitness/plan/9" }),
  mk(0, 18, 30, 45, "记录晚餐", "rein.nutrition", { kind: "reminder", col: 0, cols: 1 }),
  mk(0, 20, 0, 60, "英语听力 30 分钟", "rein.timetable", { kind: "reminder", col: 0, cols: 1 }),
  mk(1, 9, 0, 90, "操作系统 · 单周", "rein.timetable", { kind: "occurrence", col: 0, cols: 1 }),
  mk(1, 14, 0, 60, "营养周计划复盘", "rein.nutrition", { col: 0, cols: 1 }),
  mk(1, 19, 0, 60, "长跑 5km", "rein.fitness", { col: 0, cols: 1 }),
];

/* ───────── 番茄钟 ───────── */

export interface DemoPreset {
  readonly id: string;
  readonly name: string;
  readonly focus: number;
  readonly short: number;
  readonly long: number;
  readonly cycles: number;
  readonly note: string;
}

export const DEMO_PRESETS: readonly DemoPreset[] = [
  { id: "classic", name: "经典 25 / 5", focus: 25, short: 5, long: 15, cycles: 4, note: "默认配置" },
  { id: "deep", name: "深度 50 / 10", focus: 50, short: 10, long: 30, cycles: 3, note: "长任务" },
  { id: "sprint", name: "冲刺 15 / 3", focus: 15, short: 3, long: 10, cycles: 4, note: "碎片时间" },
];

export const MODE_LABEL: Record<string, string> = { focus: "专注", short_break: "短休息", long_break: "长休息" };

/* ───────── 设置 ───────── */

export interface DemoSetting {
  readonly id: string;
  readonly label: string;
  readonly icon: ShellNavItem["icon"];
  readonly note: string;
}

export const DEMO_SETTINGS: readonly DemoSetting[] = [
  { id: "account", label: "账号与设备", icon: "user", note: "一条连接只绑定一个账号 + 一台设备" },
  { id: "sync", label: "同步状态", icon: "sync", note: "每流独立 seq / cursor" },
  { id: "data", label: "数据与安全", icon: "lock", note: "原型未实现" },
  { id: "appearance", label: "外观与窗口", icon: "palette", note: "主题与窗口控件平台" },
];

export const DEMO_DEVICES = [
  { id: "win", name: "Windows 台式机", platformLabel: "windows", capsLabel: "windows.app.launch · windows.screen.capture", online: true },
  { id: "pixel", name: "Pixel 8", platformLabel: "android", capsLabel: "overlay.bubble · notification.post", online: true },
  { id: "chrome", name: "Chrome · 笔记本", platformLabel: "web", capsLabel: "无本机控制能力（走在线设备代理）", online: false },
] as const;

export const DEMO_CURSORS: readonly (readonly [string, string | number])[] = [
  ["agenda:acc_0190…0001", 128],
  ["conv:conv_0190…0004", 41],
  ["run:run_0190…000a", 0],
  ["timer:main", "rev 18"],
];

/* ───────── 插件 ───────── */

export interface DemoPlugin {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  installed: boolean;
  enabled: boolean;
  entitled: boolean;
  supported: boolean;
  readonly caps: readonly string[];
  readonly granted: readonly string[];
}

export const DEMO_PLUGINS: readonly DemoPlugin[] = [
  { id: "rein.timetable", name: "课表", version: "2.0.0", installed: true, enabled: true, entitled: true, supported: true, caps: ["agenda.project", "timetable.read", "timetable.write"], granted: ["agenda.project", "timetable.read", "timetable.write"] },
  { id: "rein.nutrition", name: "营养", version: "2.0.0", installed: true, enabled: true, entitled: true, supported: true, caps: ["agenda.project", "nutrition.read", "nutrition.write"], granted: ["agenda.project", "nutrition.read", "nutrition.write"] },
  { id: "rein.fitness", name: "健身", version: "2.0.0", installed: true, enabled: true, entitled: true, supported: true, caps: ["agenda.project", "fitness.read", "fitness.write", "notification.schedule"], granted: ["agenda.project", "fitness.read", "fitness.write", "notification.schedule"] },
  { id: "rein.ai-chat", name: "AI 助手", version: "2.0.0", installed: true, enabled: true, entitled: true, supported: true, caps: ["ai.chat", "ai.memory.read"], granted: ["ai.chat"] },
];

export const HOST_APIS: readonly { readonly id: string; readonly label: string }[] = [
  { id: "agenda.project", label: "agenda.project" },
  { id: "agenda.write", label: "agenda.write" },
  { id: "fitness.add_workout", label: "fitness.add_workout" },
  { id: "notification.request", label: "notification.request" },
];

/* ───────── AI 会话 ───────── */

interface RawMessage {
  readonly day: number;
  readonly at: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

const RAW_MESSAGES: readonly RawMessage[] = [
  { day: -2, at: "19:02", role: "user", text: "明天第一节是数据结构，帮我留出 8 点前的时间。" },
  { day: -2, at: "19:02", role: "assistant", text: "明天 08:30 数据结构（第 3 周）已确认，07:40–08:10 给你留了一段空档，按「到教室 10 分钟」算的。" },
  { day: -2, at: "19:05", role: "user", text: "顺便提醒我今晚把算法作业推完。" },
  { day: -2, at: "19:05", role: "assistant", text: "已加一条 19:30 提醒（proposed）。「推完」我按 90 分钟专注块理解，要我直接生成专注块吗？" },
  { day: -2, at: "19:06", role: "user", text: "生成吧。" },
  { day: -2, at: "19:06", role: "assistant", text: "已生成 19:30–21:00「算法作业（专注块）」，确认后写入日程。" },
  { day: -1, at: "08:12", role: "user", text: "早，今天有什么要提前处理的？" },
  { day: -1, at: "08:12", role: "assistant", text: "三件事：① 13:00 算法作业专注块和 14:00 组会有 10 分钟重叠，建议提前到 12:30 或缩到 50 分钟；② 健身计划今天该练下肢；③ 晚餐记录昨天缺了一天。" },
  { day: -1, at: "08:15", role: "user", text: "专注块缩到 50 分钟。" },
  { day: -1, at: "08:15", role: "assistant", text: "改好了：12:30–13:20，冲突已消除。" },
  { day: -1, at: "12:41", role: "user", text: "午餐吃的是食堂二楼的牛肉面，记一下。" },
  { day: -1, at: "12:41", role: "assistant", text: "已记录午餐：牛肉面（估算 620 kcal，蛋白质 28g）。营养插件负责估算，我只负责把这条投影到时间轴。" },
  { day: -1, at: "17:48", role: "user", text: "训练完有点累，明天别排太满。" },
  { day: -1, at: "17:48", role: "assistant", text: "记下了：明天上午只保留课表，其余空着。训练负荷会写进健身插件的建议里。" },
  { day: 0, at: "09:03", role: "user", text: "帮我看下周四下午的组会和训练。" },
  { day: 0, at: "09:03", role: "assistant", text: "组会 14:00–15:00，训练 15:30–16:30，没有重叠；但两者之间只有 30 分钟，含洗澡会紧。要我把训练挪到 16:00 吗？" },
  { day: 0, at: "09:04", role: "user", text: "挪。" },
  { day: 0, at: "09:04", role: "assistant", text: "训练已挪到 16:00–17:00（待确认）。" },
  { day: 0, at: "13:58", role: "user", text: "下午的空档排一下，想留一小时健身。" },
  { day: 0, at: "13:58", role: "assistant", text: "16:00–17:00 健身（来自 rein.fitness），并把「算法作业」顺延到 19:00。建议以 proposed 写入，等你确认。" },
  { day: 0, at: "14:02", role: "user", text: "先别写，我自己看看。" },
  { day: 0, at: "14:02", role: "assistant", text: "好，两条建议都停在 proposed，不会进你的日程。" },
  { day: 0, at: "14:20", role: "user", text: "番茄钟今天已经几轮了？" },
  { day: 0, at: "14:20", role: "assistant", text: "两轮专注，共 50 分钟，最近一轮 13:00 结束。按你的节奏，下一轮建议放在 20:00 之后。" },
];

export const DEMO_REPLIES: readonly string[] = [
  "收到。先按 proposed 记一条，等你确认再写入日程。",
  "好的，这条我不动，只停在建议里。",
  "已经投影到时间轴；来源插件负责具体数值，我只负责展示与调度。",
];

/* ───────── 状态 ───────── */

export interface DemoTimerState {
  readonly status: TimerStatus;
  readonly mode: "focus" | "short_break" | "long_break";
  readonly cycle: number;
  readonly remainingMs: number;
  readonly cfg: { readonly focus: number; readonly short: number; readonly long: number; readonly cycles: number };
}

export interface DemoTimerLog {
  readonly at: string;
  readonly title: string;
  readonly mode: "focus" | "short_break" | "long_break";
  readonly min: number;
}

export interface DemoState {
  readonly page: string;
  readonly pane: ShellPane;
  readonly dayOffset: number;
  readonly query: string;
  readonly mobileSearchOpen: boolean;
  readonly moreOpen: boolean;
  readonly railCollapsed: boolean;
  readonly offline: boolean;
  readonly pending: number;
  readonly pluginFilter: "all" | "active" | "inactive";
  readonly selAgenda: string | null;
  readonly selTimer: string;
  readonly selPlugin: string;
  readonly selSetting: string;
  readonly timer: DemoTimerState;
  readonly timerLog: readonly DemoTimerLog[];
  readonly aiHistOpen: boolean;
  readonly aiHistQuery: string;
  readonly aiStreaming: boolean;
  readonly aiMemory: boolean;
  readonly aiResume: boolean;
  readonly aiNotify: boolean;
  readonly messages: readonly AiMessageView[];
  readonly composer: string;
  /** 追加的演示标签数量（0 / 1 / 2），用来验证 Tab Bar 容量与收纳 */
  readonly demoTabCount: number;
  readonly plugins: readonly DemoPlugin[];
  readonly hostLog: string;
  readonly inspectorOpen: boolean;
  /** AI 页左上角的「设置」入口打开的浮层 */
  readonly aiSettingsOpen: boolean;
  readonly highlightId: string | null;
  readonly theme: "light" | "dark" | "system";
}

export function initialDemoState(): DemoState {
  return {
    page: "agenda",
    pane: "content",
    dayOffset: 0,
    query: "",
    mobileSearchOpen: false,
    moreOpen: false,
    railCollapsed: false,
    offline: false,
    pending: 2,
    pluginFilter: "all",
    selAgenda: null,
    selTimer: "classic",
    selPlugin: "rein.fitness",
    selSetting: "account",
    timer: {
      status: "idle",
      mode: "focus",
      cycle: 0,
      remainingMs: 25 * 60000,
      cfg: { focus: 25, short: 5, long: 15, cycles: 4 },
    },
    timerLog: [
      { at: "13:00", title: "算法作业（专注块）", mode: "focus", min: 25 },
      { at: "10:05", title: "英语口语", mode: "focus", min: 25 },
      { at: "09:35", title: "短休息", mode: "short_break", min: 5 },
    ],
    aiHistOpen: false,
    aiHistQuery: "",
    aiStreaming: false,
    aiMemory: true,
    aiResume: true,
    aiNotify: false,
    messages: RAW_MESSAGES.map((message, index) => ({
      id: `m${index}`,
      role: message.role,
      text: message.text,
      timeLabel: message.at,
      dayLabel: dayLabel(message.day),
    })),
    composer: "",
    demoTabCount: 0,
    plugins: DEMO_PLUGINS,
    hostLog: "点击上面的 Host API 演示重新鉴权。",
    inspectorOpen: false,
    aiSettingsOpen: false,
    highlightId: null,
    theme: "system",
  };
}

/* ───────── 工具 ───────── */

const DOW = ["日", "一", "二", "三", "四", "五", "六"];

export function fmt(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function dayDate(offset: number): Date {
  const base = new Date();
  base.setHours(0, 0, 0, 0);
  return new Date(base.getTime() + offset * 86400000);
}

export function dayLabel(offset: number): string {
  const date = dayDate(offset);
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  if (offset === 0) return "今天";
  if (offset === -1) return "昨天";
  return `${md} 周${DOW[date.getDay()]}`;
}

function srcLabel(sourceId: string): string {
  return SOURCE_LABEL[sourceId] ?? sourceId;
}

function hit(query: string, text: string): boolean {
  return !query || text.toLowerCase().includes(query.toLowerCase());
}

export function isPluginActive(plugin: DemoPlugin): boolean {
  return plugin.installed && plugin.enabled && plugin.entitled && plugin.supported;
}

export function aiPluginActive(state: DemoState): boolean {
  const plugin = state.plugins.find((item) => item.id === "rein.ai-chat");
  return plugin ? isPluginActive(plugin) : false;
}

export function navItems(state: DemoState): readonly ShellNavItem[] {
  const base = NAV_GROUPS.flatMap((group) => group.items);
  return base.concat(DEMO_TABS.slice(0, state.demoTabCount));
}

export function navLabel(state: DemoState): string {
  return navItems(state).find((item) => item.id === state.page)?.label ?? "";
}

export function demoNavGroups(state: DemoState): readonly RailGroupView[] {
  const conflicts = DEMO_ITEMS.filter((item) => item.day === 0 && item.conflict).length;
  const inactive = state.plugins.filter((plugin) => !isPluginActive(plugin)).length;
  const groups: RailGroupView[] = NAV_GROUPS.map((group) => ({
    title: group.title,
    items: group.items.map((item) => ({
      ...item,
      badgeLabel:
        item.id === "agenda"
          ? conflicts
            ? `${conflicts} 冲突`
            : undefined
          : item.id === "plugins"
            ? inactive
              ? `${inactive} 未激活`
              : undefined
            : undefined,
      live: item.id === "timer" ? state.timer.status === "running" : undefined,
    })),
  }));
  if (state.demoTabCount > 0) {
    groups.push({ title: "演示标签", items: DEMO_TABS.slice(0, state.demoTabCount) });
  }
  return groups;
}

export function demoAccount(): RailAccountView {
  return { avatarLabel: "R", nameLabel: "rein@example.com", subLabel: "已登录 · 3 台设备" };
}

export function demoSync(state: DemoState): SyncView {
  if (state.offline) return { state: "offline", label: `离线 · 待同步 ${state.pending}` };
  if (state.pending > 0) return { state: "syncing", label: `同步中 ${state.pending}` };
  return { state: "online", label: "已同步" };
}

export function demoToolbarInput(state: DemoState, narrow: boolean): ToolbarInput {
  const date = dayDate(state.dayOffset);
  const plugin = state.plugins.find((item) => item.id === state.selPlugin);
  const setting = DEMO_SETTINGS.find((item) => item.id === state.selSetting);
  return {
    page: state.page,
    pane: state.pane,
    narrow,
    navLabel: navLabel(state),
    dateLabel: `${date.getMonth() + 1}月${date.getDate()}日 周${DOW[date.getDay()]}`,
    searchQuery: state.query,
    mobileSearchOpen: state.mobileSearchOpen,
    aiHistoryOpen: state.aiHistOpen,
    timerStatus: state.timer.status,
    timerModeLabel: MODE_LABEL[state.timer.mode],
    pluginTitleLabel: plugin ? `${plugin.name} · v${plugin.version}` : "插件",
    pluginFilter: state.pluginFilter,
    settingTitleLabel: setting ? setting.label : "设置",
  };
}

export function demoTabBar(state: DemoState): TabBarView {
  return {
    items: navItems(state),
    activeId: state.page,
    searchKeyPressed: state.mobileSearchOpen,
    searchKeyLabel: "搜索",
  };
}

export function demoDock(state: DemoState): AiDockView {
  return {
    enabled: aiPluginActive(state),
    placeholder: "给 AI 发消息…",
    value: state.composer,
    streaming: state.aiStreaming,
    streamLabel: state.aiStreaming ? "正在生成…" : undefined,
  };
}

/* ───────── 左二栏列表 ───────── */

function dayItems(state: DemoState): readonly DemoItem[] {
  return DEMO_ITEMS.filter((item) => item.day === state.dayOffset).sort((a, b) => a.start - b.start);
}

function agendaSections(state: DemoState): readonly ListSectionView[] {
  const list = dayItems(state).filter((item) => hit(state.query, `${item.title}${item.source}`));
  const groups: readonly (readonly [string, number, number])[] = [
    ["上午", 0, 720],
    ["下午", 720, 1080],
    ["晚上", 1080, 1440],
  ];
  const sections: ListSectionView[] = [];
  for (const [name, from, to] of groups) {
    const rows: ListRowView[] = list
      .filter((item) => item.start >= from && item.start < to)
      .map((item) => ({
        id: item.id,
        kind: "item" as const,
        title: item.title,
        sub: `${item.end - item.start} 分钟 · ${srcLabel(item.source)}`,
        meta: fmt(item.start),
        swatchSource: item.source,
        selected: state.selAgenda === item.id,
        badges: [
          ...(item.conflict ? [{ label: "冲突", tone: "danger" as const }] : []),
          ...(item.status === "proposed" ? [{ label: "建议", tone: "accent" as const }] : []),
        ],
      }));
    if (rows.length > 0) sections.push({ title: name, rows });
  }
  return sections;
}

export function demoList(state: DemoState): ListView {
  const page = state.page;
  if (page === "agenda") {
    const list = dayItems(state).filter((item) => hit(state.query, `${item.title}${item.source}`));
    return {
      title: "日程",
      count: `${list.length} 项`,
      searchPlaceholder: "搜索日程",
      sections: agendaSections(state),
      emptyHint: state.query ? "没有匹配的日程。" : "这一天没有安排。",
    };
  }
  if (page === "ai") {
    return { title: "AI", sections: [] };
  }
  if (page === "timer") {
    const presets = DEMO_PRESETS.filter((preset) => hit(state.query, preset.name));
    const log = state.timerLog.filter((entry) => hit(state.query, entry.title));
    const focusCount = state.timerLog.filter((entry) => entry.mode === "focus").length;
    const sections: ListSectionView[] = [
      {
        title: "预设",
        rows: presets.map((preset) => ({
          id: preset.id,
          kind: "preset" as const,
          title: preset.name,
          sub: `${preset.cycles} 轮 · 长休 ${preset.long} 分钟`,
          meta: preset.note,
          metaLast: true,
          selected: state.selTimer === preset.id,
        })),
      },
      {
        title: "今日记录",
        rows: log.map((entry, index) => ({
          id: `log-${index}`,
          kind: "item" as const,
          title: entry.title,
          sub: `${MODE_LABEL[entry.mode]} · ${entry.min} 分钟`,
          meta: entry.at,
        })),
      },
    ];
    return {
      title: "番茄钟",
      count: `今日 ${focusCount} 轮`,
      searchPlaceholder: "搜索预设",
      sections,
      emptyHint: presets.length === 0 ? "没有匹配的预设。" : undefined,
    };
  }
  if (page === "plugins") {
    const list = state.plugins
      .filter((plugin) => hit(state.query, `${plugin.name}${plugin.id}`))
      .filter(
        (plugin) =>
          state.pluginFilter === "all" ||
          (state.pluginFilter === "active") === isPluginActive(plugin),
      );
    return {
      title: "插件",
      count: `${list.length} / ${state.plugins.length}`,
      searchPlaceholder: "搜索插件",
      sections: [
        {
          rows: list.map((plugin) => ({
            id: plugin.id,
            kind: "plugin" as const,
            title: plugin.name,
            sub: `${plugin.id} · v${plugin.version}`,
            dotOn: isPluginActive(plugin),
            selected: state.selPlugin === plugin.id,
            badges: [
              {
                label: isPluginActive(plugin) ? "活跃" : "未激活",
                tone: isPluginActive(plugin) ? ("accent" as const) : ("warn" as const),
              },
            ],
          })),
        },
      ],
      emptyHint: "没有匹配的插件。",
    };
  }
  if (page === "settings") {
    const list = DEMO_SETTINGS.filter((setting) => hit(state.query, setting.label));
    return {
      title: "设置",
      searchPlaceholder: "搜索设置",
      sections: [
        {
          rows: list.map((setting) => ({
            id: setting.id,
            kind: "setting" as const,
            title: setting.label,
            sub: setting.note,
            icon: setting.icon,
            selected: state.selSetting === setting.id,
          })),
        },
      ],
      emptyHint: "没有匹配的设置项。",
    };
  }
  return {
    title: navLabel(state),
    count: "演示",
    sections: [],
    emptyHint: "演示标签：插件标签占位，用来验证 Tab Bar 容量与收纳。",
  };
}

/* ───────── 历史记录搜索 / 详情 ───────── */

export function demoHist(state: DemoState): HistPanelView {
  const query = state.aiHistQuery;
  const hits: HistHitView[] = state.messages
    .filter((message) => hit(query, message.text))
    .map((message) => ({
      id: message.id,
      role: message.role,
      roleLabel: message.role === "user" ? "我" : "AI",
      whenLabel: `${message.dayLabel ?? ""} ${message.timeLabel}`.trim(),
      text: message.text,
      highlight: query || undefined,
    }));
  return {
    open: state.aiHistOpen,
    query,
    meta: query ? `${hits.length} 条结果` : `共 ${state.messages.length} 条消息`,
    hits,
    emptyHint: "没有匹配的消息。",
  };
}

function selectedAgendaItem(state: DemoState): DemoItem | undefined {
  return DEMO_ITEMS.find((item) => item.id === state.selAgenda);
}

export function demoInspector(state: DemoState): InspectorView | undefined {
  if (state.aiSettingsOpen) {
    return { open: true, title: "AI 设置", sub: "长记忆 / 跨端续接 / 完成通知" };
  }
  const item = selectedAgendaItem(state);
  if (!item || !state.inspectorOpen) return undefined;
  return {
    open: true,
    title: item.title,
    sub: `${fmt(item.start)}–${fmt(item.end)} · 来源 ${srcLabel(item.source)}`,
  };
}

function ToggleRow(props: {
  readonly label: string;
  readonly note: string;
  readonly on: boolean;
  readonly onPress: () => void;
}) {
  const c = () => palette();
  return (
    <View
      role="button"
      accessibilityState={{ checked: props.on }}
      onPress={props.onPress}
      class="flex-row items-center justify-between"
      style={{ gap: 12, paddingTop: 6, paddingBottom: 6 }}
    >
      <View class="flex-col" style={{ gap: 1 }}>
        <Text style={{ color: c().label1, fontSize: 13 }}>{props.label}</Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.note}</Text>
      </View>
      <View
        class="items-center justify-center"
        style={{
          width: 38,
          height: 22,
          borderRadius: 11,
          backgroundColor: props.on ? c().success : c().fill5,
        }}
      >
        <View
          style={{
            width: 18,
            height: 18,
            borderRadius: 9,
            alignSelf: props.on ? "flex-end" : "flex-start",
            backgroundColor: "#ffffff",
          }}
        />
      </View>
    </View>
  );
}

/** 详情浮层内容：日程详情或 AI 设置；按钮通过 update 上抛，由 App 落地。 */
export function demoInspectorContent(
  state: DemoState,
  update: (next: (state: DemoState) => DemoState) => void,
): JSX.Element | undefined {
  const c = () => palette();
  if (state.aiSettingsOpen) {
    return (
      <View class="flex-col">
        <ToggleRow
          label="长记忆"
          note="跨会话记住偏好与约定"
          on={state.aiMemory}
          onPress={() => update((s) => ({ ...s, aiMemory: !s.aiMemory }))}
        />
        <ToggleRow
          label="跨端续接"
          note="换设备后接着同一会话"
          on={state.aiResume}
          onPress={() => update((s) => ({ ...s, aiResume: !s.aiResume }))}
        />
        <ToggleRow
          label="完成通知"
          note="长任务结束时报一次"
          on={state.aiNotify}
          onPress={() => update((s) => ({ ...s, aiNotify: !s.aiNotify }))}
        />
      </View>
    );
  }

  const item = selectedAgendaItem(state);
  if (!item || !state.inspectorOpen) return undefined;
  const rows: readonly (readonly [string, string])[] = [
    ["状态", item.status === "proposed" ? "proposed（AI 建议，待确认）" : "confirmed"],
    ["类型", item.kind],
    ["投影键", `${item.source}|${item.id}`],
    ["跳转路由", item.route ?? "—"],
  ];
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-col" style={{ gap: 6 }}>
        <Each of={rows}>
          {(row) => (
            <View class="flex-row" style={{ gap: 14 }}>
              <Text style={{ color: c().label2, fontSize: 12, width: 64 }}>{row()[0]}</Text>
              <Text style={{ color: c().label1, fontSize: 12, flexGrow: 1 }}>{row()[1]}</Text>
            </View>
          )}
        </Each>
      </View>
      {item.conflict ? (
        <View style={{ padding: 10, borderRadius: 8, backgroundColor: c().fill3 }}>
          <Text style={{ color: c().label1, fontSize: 11 }}>
            与「组会」时间重叠。冲突检测属于调度服务，壳只展示结果。
          </Text>
        </View>
      ) : null}
      {item.status === "proposed" ? (
        <View class="flex-row" style={{ gap: 8 }}>
          <View
            role="button"
            onPress={() => update((s) => ({ ...s, inspectorOpen: false, selAgenda: null }))}
            class="items-center justify-center"
            style={{ height: 28, paddingLeft: 12, paddingRight: 12, borderRadius: METRICS.radiusCtl, backgroundColor: c().accent }}
          >
            <Text style={{ color: c().accentContrast, fontSize: 12, fontWeight: 500 }}>接受</Text>
          </View>
          <View
            role="button"
            onPress={() => update((s) => ({ ...s, inspectorOpen: false, selAgenda: null }))}
            class="items-center justify-center"
            style={{ height: 28, paddingLeft: 12, paddingRight: 12, borderRadius: METRICS.radiusCtl, backgroundColor: c().ctlBg, boxShadow: c().ctlShadow }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>忽略</Text>
          </View>
        </View>
      ) : null}
      <Text style={{ color: c().label2, fontSize: 11 }}>
        详情数据属于来源插件；日程只存展示与调度所需的投影。
      </Text>
    </View>
  );
}

/* ───────── 页面 ───────── */

export function demoAgendaProps(state: DemoState, narrow: boolean): AgendaPageProps {
  const list = dayItems(state);
  const date = dayDate(state.dayOffset);
  const focusMinutes = list
    .filter((item) => item.title.includes("专注"))
    .reduce((sum, item) => sum + (item.end - item.start), 0);
  const conflicts = list.filter((item) => item.conflict).length;
  const proposed = list.filter((item) => item.status === "proposed").length;
  const present = [...new Set(list.map((item) => item.source))];

  const chips: AgendaChipView[] = [
    { id: "count", label: `${list.length} 项` },
    ...present.map((source) => ({ id: source, label: srcLabel(source), sourceId: source })),
    { id: "focus", label: `专注 ${Math.round((focusMinutes / 60) * 10) / 10}h`, tone: "accent" },
    ...(conflicts ? [{ id: "conflict", label: `冲突 ${conflicts}`, tone: "danger" as const }] : []),
    ...(proposed ? [{ id: "proposed", label: `AI 建议 ${proposed}`, tone: "accent" as const }] : []),
    ...(state.offline ? [{ id: "stale", label: "本地缓存", tone: "warn" as const }] : []),
  ];

  const weekDays: AgendaWeekDayView[] = Array.from({ length: 7 }, (_, index) => {
    const offset = index - 1;
    const day = dayDate(offset);
    return {
      id: String(offset),
      dowLabel: offset === 0 ? "今天" : `周${DOW[day.getDay()]}`,
      dayLabel: String(day.getDate()),
      hasItems: DEMO_ITEMS.some((item) => item.day === offset),
      selected: state.dayOffset === offset,
    };
  });

  const items: AgendaItemView[] = list.map((item) => ({
    id: item.id,
    title: item.title,
    startMinute: item.start,
    endMinute: item.end,
    startLabel: fmt(item.start),
    endLabel: fmt(item.end),
    sourceId: item.source,
    sourceLabel: srcLabel(item.source),
    kind: item.kind,
    status: item.status,
    conflict: item.conflict,
    column: item.col,
    columns: item.cols,
    selected: state.selAgenda === item.id,
  }));

  const now = new Date();
  return {
    title: state.dayOffset === 0 ? "今日日程" : `${date.getMonth() + 1}月${date.getDate()}日日程`,
    timezoneLabel: "本地时区",
    chips,
    items,
    weekDays,
    range: TIMELINE_DEFAULTS,
    nowMinute: state.dayOffset === 0 ? now.getHours() * 60 + now.getMinutes() : undefined,
    emptyHint: "这一天没有安排。日程可由插件投影或手动创建。",
    footnote: "日程条目由来源插件投影而来；壳只负责展示与调度所需的字段。",
    staleLabel: state.offline ? `离线：显示本地缓存，待同步 ${state.pending} 条` : undefined,
    onSelectItem: () => undefined,
    onSelectDay: () => undefined,
    narrow,
  };
}

export function demoAiProps(state: DemoState, narrow: boolean): AiPageProps {
  const active = aiPluginActive(state);
  return {
    messages: state.messages.map((message) =>
      message.id === state.highlightId ? { ...message, highlighted: true } : message,
    ),
    disabledHint: active
      ? undefined
      : "AI 插件未激活：需要同时满足已安装、已启用、已授权、当前端受支持四项。",
    emptyHint: "还没有消息。直接在下面说一句。",
    narrow,
  };
}

export function demoTimerProps(state: DemoState): TimerPageProps {
  const phaseTotalMs =
    (state.timer.mode === "focus"
      ? state.timer.cfg.focus
      : state.timer.mode === "short_break"
        ? state.timer.cfg.short
        : state.timer.cfg.long) * 60000;
  const remaining = Math.max(0, state.timer.remainingMs);
  const mm = String(Math.floor(remaining / 60000)).padStart(2, "0");
  const ss = String(Math.floor(remaining / 1000) % 60).padStart(2, "0");
  return {
    modeLabel: MODE_LABEL[state.timer.mode],
    status: state.timer.status,
    remainingLabel: `${mm}:${ss}`,
    remainingMs: remaining,
    phaseTotalMs,
    cycleIndex: state.timer.cycle,
    cycles: state.timer.cfg.cycles,
    configLabel: `专注 ${state.timer.cfg.focus} 分钟 · 短休 ${state.timer.cfg.short} 分钟 · 长休 ${state.timer.cfg.long} 分钟`,
    footnote: "计时锚点在宿主侧；壳只做单调显示与命令上抛。",
    onCommand: () => undefined,
  };
}

export function demoPluginsProps(state: DemoState): PluginsPageProps {
  const plugin = state.plugins.find((item) => item.id === state.selPlugin) ?? state.plugins[0];
  const detail: PluginDetailView = {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    active: isPluginActive(plugin),
    states: [
      { key: "installed", label: "已安装", on: plugin.installed },
      { key: "enabled", label: "已启用", on: plugin.enabled },
      { key: "entitled", label: "已授权", on: plugin.entitled },
      { key: "supported", label: "当前端受支持", on: plugin.supported },
    ],
    capabilities: plugin.caps.map((cap) => ({
      label: cap,
      granted: plugin.granted.includes(cap),
    })),
  };
  const hostApiDemo: HostApiDemoView = {
    title: "Host API 重新鉴权演示",
    note: "每次调用都由宿主按当前 capability 重新鉴权；壳不缓存授权结果。",
    calls: HOST_APIS.map((api) => ({ id: api.id, label: api.label })),
    log: state.hostLog,
  };
  return {
    detail,
    hostApiDemo,
    footnote: "四态全部满足才算活跃；任一不满足，常驻输入框隐藏、AI 页给出未激活说明。",
    onToggleState: () => undefined,
    onHostApiCall: () => undefined,
  };
}

export function demoSettingsProps(state: DemoState): SettingsPageProps {
  const sections: SettingsSectionView[] = [
    {
      kind: "devices",
      title: "账号与设备",
      note: "一条连接只绑定一个账号 + 一台设备",
      devices: DEMO_DEVICES.map((device) => ({ ...device })),
    },
    {
      kind: "keyValues",
      title: "同步状态",
      note: "每流独立 seq / cursor",
      rows: DEMO_CURSORS.map(([key, value]) => ({ key, value: String(value) })),
      footnote: "游标由宿主持久化；壳只展示当前值。",
    },
    {
      kind: "actions",
      title: "数据与安全",
      note: "原型未实现",
      actions: [
        { id: "export", label: "导出数据", disabled: true },
        { id: "wipe", label: "清除本机缓存", disabled: true },
      ],
      footnote: "原型未实现：导出与清除都走宿主命令。",
    },
    {
      kind: "choice",
      title: "外观与窗口",
      note: "主题跟随系统，或强制浅色 / 深色",
      ariaLabel: "主题",
      items: [
        { id: "system", label: "跟随系统", pressed: state.theme === "system" },
        { id: "light", label: "浅色", pressed: state.theme === "light" },
        { id: "dark", label: "深色", pressed: state.theme === "dark" },
      ],
      currentLabel:
        state.theme === "system" ? "跟随系统" : state.theme === "light" ? "浅色" : "深色",
      footnote: "窗口控件由平台绘制：Windows 右上角、macOS 左上角。",
    },
  ];
  return {
    title: "设置",
    note: "壳只展示宿主投影；账号、设备与游标都不在客户端缓存。",
    sections,
    onAction: () => undefined,
    onChoice: () => undefined,
  };
}

/* ───────── 状态迁移（演示用） ───────── */

export function demoTimerCommand(state: DemoState, command: TimerCommand): DemoState {
  const timer = state.timer;
  const phaseMs = (mode: DemoTimerState["mode"]) =>
    (mode === "focus" ? timer.cfg.focus : mode === "short_break" ? timer.cfg.short : timer.cfg.long) * 60000;
  if (command === "start" || command === "resume") {
    return { ...state, timer: { ...timer, status: "running" } };
  }
  if (command === "pause") {
    return { ...state, timer: { ...timer, status: "paused" } };
  }
  if (command === "reset") {
    return {
      ...state,
      timer: { ...timer, status: "idle", mode: "focus", cycle: 0, remainingMs: phaseMs("focus") },
    };
  }
  /* skip：进入下一阶段 */
  const nextMode: DemoTimerState["mode"] =
    timer.mode === "focus"
      ? timer.cycle + 1 >= timer.cfg.cycles
        ? "long_break"
        : "short_break"
      : "focus";
  const nextCycle = timer.mode === "focus" ? timer.cycle + 1 : timer.cycle;
  return {
    ...state,
    timer: {
      ...timer,
      status: "idle",
      mode: nextMode,
      cycle: Math.min(nextCycle, timer.cfg.cycles - 1),
      remainingMs: phaseMs(nextMode),
    },
  };
}

export function demoTimerTick(state: DemoState): DemoState {
  if (state.timer.status !== "running") return state;
  const remainingMs = Math.max(0, state.timer.remainingMs - 1000);
  if (remainingMs > 0) return { ...state, timer: { ...state.timer, remainingMs } };
  return demoTimerCommand({ ...state, timer: { ...state.timer, remainingMs: 0 } }, "skip");
}

export function demoHostCall(state: DemoState, id: string): DemoState {
  const granted = state.plugins.some((plugin) => plugin.granted.includes(id));
  return {
    ...state,
    hostLog: granted
      ? `✓ ${id} → 200 OK（宿主按当前 capability 鉴权通过）`
      : `✗ ${id} → PERMISSION_DENIED（当前账号未授予该 capability）`,
  };
}

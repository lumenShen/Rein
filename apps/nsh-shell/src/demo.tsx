// 演示数据与投影：把原型里的演示状态投影成壳的视图模型。
// 真实实现里这一层由宿主（Rust 领域层 + Host API）提供；这里只用于让壳跑起来，
// 不含任何权限判断、领域规则或数据访问。

export type { DemoItemKind, DemoItemStatus, DemoQuadrant, DemoItem, DemoPreset, DemoSetting, SettingsHostFacts, SettingsSyncFacts, DemoPlugin, DemoTimerState, DemoFocusRecord, DemoState, AccountFacts } from "./demo/types";
export { NAV_GROUPS, DEMO_TABS, DEMO_ITEMS, DEMO_PRESETS, MODE_LABEL, DEMO_SETTINGS, HOST_APIS, DEMO_REPLIES, NO_FOCUS_HINT, FOCUS_SOURCE_PLUGIN } from "./demo/fixtures";
export { DOW, agendaPeriodShortTitle, agendaPeriodTitle, fmt, todayKey, dateKeyForOffset, offsetForKey, dayLabel } from "./demo/time";
export { UNKNOWN_VALUE, demoSettingsProps, shortId } from "./demo/settings";
export { aiPluginActive, demoAiProps, isPluginActive } from "./demo/ai";
export { demoTimerProps } from "./demo/timer";
export { toFocusPlanView } from "./demo/plan";
import { NUTRITION_CONFIG, FITNESS_CONFIG, collectionEntries } from "./demo/collections";
import { humanizeCategory } from "./lib/category";

export {
  FITNESS_CONFIG,
  NUTRITION_CONFIG,
  collectionEntries,
  collectionStats,
  demoCollectionProps,
  fitnessHomeProps,
} from "./demo/collections";
export { navItems, navLabel, demoNavGroups, demoAccount, demoSync, demoToolbarInput, demoTabBar, demoDock } from "./demo/shell";
import {
  QUADRANT_META,
  buildBrowsePeriod,
  buildDayChips,
  buildDayPeriod,
  buildMonthPeriod,
  buildQuadrantPeriod,
  buildStrip,
  buildWeekPeriod,
} from "./demo/periods";
import { navItems, navLabel, demoNavGroups, demoAccount, demoSync, demoToolbarInput, demoTabBar, demoDock } from "./demo/shell";
import { aiPluginActive, demoAiProps, isPluginActive } from "./demo/ai";
import { demoTimerProps } from "./demo/timer";
import { agendaSections, dayItems, projected, toAgendaItemView } from "./demo/agenda";
import { UNKNOWN_VALUE, demoSettingsProps, shortId } from "./demo/settings";
import { DOW, agendaPeriodShortTitle, agendaPeriodTitle, dateKeyLabel, fmt, todayKey, dateKeyForOffset, offsetForKey, dayLabel, weekDayCaption, weekRangeLabel } from "./demo/time";
import { NAV_GROUPS, DEMO_TABS, DEMO_ITEMS, DEMO_PRESETS, MODE_LABEL, DEMO_SETTINGS, HOST_APIS, DEMO_REPLIES, NO_FOCUS_HINT, FOCUS_SOURCE_PLUGIN } from "./demo/fixtures";
import type { DemoItemKind, DemoItemStatus, DemoQuadrant, DemoItem, DemoPreset, DemoSetting, SettingsHostFacts, SettingsSyncFacts, DemoPlugin, DemoTimerState, DemoFocusRecord, DemoState, AccountFacts } from "./demo/types";
import { PRIORITY_LABEL, compareAgendaItems, priorityNeedsMark } from "./lib/agendaPriority";
import { describeSolution, solvePlates } from "./lib/plates";
import type { AgendaPriority } from "./lib/agendaPriority";
import { Input } from "nsh/base";
import { Text, View } from "nsh";
import type { JSX } from "nsh";
import {
  addDays,
  buildMonthCellSummary,
  buildMonthModel,
  buildWeekModel,
  formatDateKey,
  layoutOverlaps,
  offsetOfDate,
  parseDateKey,
  projectDayItems,
  scopeTitle,
  startOfWeek,
  stepScope,
} from "./agenda/model";
import type {
  AgendaBaseItem,
} from "./agenda/model";
import type {
  AgendaBrowseDayView,
  AgendaBrowseLayout,
  AgendaBrowsePeriod,
  AgendaChipView,
  AgendaDayPeriod,
  AgendaItemView,
  AgendaMonthCellView,
  AgendaMonthMode,
  AgendaMonthPeriod,
  AgendaPageProps,
  AgendaPeriod,
  AgendaPeriodSet,
  AgendaQuadrantPeriod,
  AgendaScale,
  AgendaWeekPeriod,
  AgendaWeekStripDay,
} from "./pages/AgendaPage";
import type { AiMessageView, AiPageProps } from "./pages/AiPage";
import type { PluginsPageProps, PluginDetailView, HostApiDemoView } from "./pages/PluginsPage";
import type {
  SettingsDeviceView,
  SettingsKeyValueView,
  SettingsPageProps,
  SettingsSectionView,
} from "./pages/SettingsPage";
import type { AgendaItemDto, DeviceDto } from "./host/http";
import type { TimerCommand, TimerPageProps, TimerStatus } from "./pages/TimerPage";
import type { ShellNavItem } from "./nav";
import type { ToolbarInput } from "./toolbar";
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


/** 演示用：插件标签占位，用来验证 Tab Bar 容量与收纳（原型工具条可切 5 / 6 / 7 个标签）。 */

/* ───────── 日程 ───────── */






/* ───────── 番茄钟 ───────── */




/* ───────── 设置 ───────── */



// 设备列表与同步游标已接真实数据（`GET /v1/devices` / 各流的 cursor），
// 这里不再保留演示副本：只要留一份「看起来像真的」的常量，就有被重新接回去的风险。

/**
 * 设置页要显示的真实宿主事实。
 *
 * 用 `null` 表示「还没读到」，而不是用 0 / 空数组兜底：0 台设备是一句具体的断言，
 * 「读不到」不是 0——两者在界面上必须显示成不同的东西（这一页之前的问题就是
 * 把一份演示数据当成真实状态展示）。
 */

/** 三条流的真实高水位；null 一律表示「未知」，不是 0。 */

/** 未知值的占位符：`0` 是一个具体的断言，未知不是 0。 */
/**
 * 把服务端 id 压成 `前缀+首段…后四位`。
 *
 * 保留 `acc_` / `conv_` / `dev_` 前缀：去掉前缀后三种流的 id 看起来完全一样，
 * 用户无法从「同步状态」里分辨哪一行是账号、哪一行是会话。
 */

/** `MM-DD HH:mm`（本机时区）：设备状态需要一个能对上时间的说明。 */

/**
 * 设备 → 设置页视图。
 *
 * 状态只写服务端能取证的东西：`revoked_at` 非空就是「已撤销」，否则是
 * 「最近活动 <时间>」（`last_seen_at` 的真实含义）。
 *
 * **不写「在线」**：服务端没有心跳字段，`last_seen_at` 只在注册 / 上报能力时前进；
 * 把它当在线状态会让一台关机三天的设备一直显示「在线」。原来那三台设备之所以
 * 「看起来像真的」，正是因为它声称了一个服务端从未观测过的状态。
 */


/* ───────── 插件 ───────── */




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


/* ───────── 状态 ───────── */


/**
 * 一条**真实发生过的**专注，来自日程流上的 `rein.focus` 条目。
 *
 * 这里原本是一个备用的「演示记录」类型：壳用它渲染「算法作业（专注块）」之类的种子，
 * 而用户从没做过那些专注——于是「今日记录」看起来像被改过的历史。假数据比空白更糟，
 * 所以这个类型只由 [[toFocusRecords]] 从服务端的日程投影构造，没有任何演示值。
 */

/** 「今日记录」为空时的文案：明确说「没有」，而不是退回演示数据。 */

/** 日程流里代表「一次专注」的来源插件（服务端 `routes_timer` 写入的固定值）。 */


export function initialDemoState(): DemoState {
  return {
    page: "agenda",
    pane: "content",
    dayOffset: 0,
    agendaView: "day",
    agendaMonthMode: "list",
    agendaBrowseLayout: "list",
    query: "",
    mobileSearchOpen: false,
    moreOpen: false,
    railCollapsed: false,
    offline: false,
    pending: 2,
    pluginFilter: "all",
    selAgenda: null,
    selAgendaDate: null,
    inspectorTitle: "",
    inspectorNote: "",
    sessionOrigin: null,
    sessionPage: "status",
    sessionChosen: [],
    fitnessMode: "home",
    heatmap: null,
    sessionAdvice: null,
    pendingWipe: false,
    selTimer: "classic",
    selPlugin: "rein.fitness",
    selSetting: "account",
    items: DEMO_ITEMS,
    timer: {
      status: "idle",
      mode: "focus",
      cycle: 0,
      remainingMs: 25 * 60000,
      endsAt: null,
      cfg: { focus: 25, short: 5, long: 15, cycles: 4 },
    },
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
    // 空数组：插件列表由 `App.tsx` 的 `derivePlugins` 从真实日程的
    // `source_plugin` 聚合后覆盖。留一个演示种子会让「服务端没有插件注册表」
    // 这件事在界面上看不出来。
    plugins: [],
    hostLog: "点击上面的 Host API 演示重新鉴权。",
    inspectorOpen: false,
    aiSettingsOpen: false,
    highlightId: null,
    theme: "system",
  };
}

/* ───────── 工具 ───────── */



/** 本地民用日期键；不用 `toISOString()`，避免 UTC 偏移到前一天。 */

/**
 * 把服务端的日程条目里**今天**的 `rein.focus` 记录投成「今日记录」的行。
 *
 * 「今天」按**本地**日期判断：用户看到的「今日」是本机日历的今天，不是 UTC 的今天
 * （UTC+8 的 00:30 在 UTC 还是昨天，按 UTC 过滤会把刚做完的专注从列表里抹掉）。
 *
 * 只做形状转换：分钟数由条目真实起止算出；标题直接用服务端写的那一份，避免两处各算
 * 一个数字、显示成「专注 3 分钟」而实际 4 分钟。没有记录时返回空数组——调用方据此
 * 显示「今天还没有专注记录」，**不要**在这里塞任何演示值。
 */
export function toFocusRecords(items: readonly AgendaItemDto[], now: Date): DemoFocusRecord[] {
  const records: DemoFocusRecord[] = [];
  for (const item of items) {
    if (item.source_plugin !== FOCUS_SOURCE_PLUGIN) {
      continue;
    }
    // 被取消的条目不进历史：日程页也把它们藏起来，两处必须一致，
    // 否则「今日 N 轮」会把一次已被撤销的专注算进去。
    if (item.status === "cancelled") {
      continue;
    }
    const startMs = Number(item.start_at_utc);
    const endMs = Number(item.end_at_utc);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      continue;
    }
    const start = new Date(startMs);
    const sameDay =
      start.getFullYear() === now.getFullYear() &&
      start.getMonth() === now.getMonth() &&
      start.getDate() === now.getDate();
    if (!sameDay) {
      continue;
    }
    const elapsedMs = Math.max(0, endMs - startMs);
    records.push({
      id: item.item_id,
      at: `${String(start.getHours()).padStart(2, "0")}:${String(start.getMinutes()).padStart(2, "0")}`,
      title: item.title,
      minutes: Math.max(1, Math.round(elapsedMs / 60000)),
      aborted: item.title.includes("（中止）"),
    });
  }
  // 最新的一次在最上面：用户打开番茄钟想知道的是「刚才那次怎么样了」。
  records.sort((left, right) => right.at.localeCompare(left.at) || right.id.localeCompare(left.id));
  return records;
}






/** 周范围短标题：工具栏和邻页都用它，避免把年份挤进手机标题。 */


/** 桌面工具栏的短标题：页面标题仍显示完整范围，工具栏只保留可导航的最小信息。 */


function srcLabel(sourceId: string): string {
  return SOURCE_LABEL[sourceId] ?? sourceId;
}

function hit(query: string, text: string): boolean {
  return !query || text.toLowerCase().includes(query.toLowerCase());
}







/**
 * 侧栏底部的账号行。
 *
 * 服务端没有邮箱字段，原来那句 `rein@example.com` 是编的：这里只显示账号 id 的
 * 短形式，完整 id 放在设置页「账号与设备」的账号行里（accessibilityLabel）。
 * 「已登录 · N 台设备」里的 N 用 `GET /v1/devices` 的真实条数；读不到时写
 * 「设备数未知」而不是 0。
 */

/**
 * 工具栏右上角的同步胶囊。
 *
 * `state.pending` / `state.offline` 是演示状态：壳没有本地 outbox（同步在
 * `client-sync` 里），所以「待同步 N 条」「同步中 N」里的 N 从来没有真实来源，
 * 和设置页原来那份假设备列表是同一类问题。这里只报告能观测到的事实：
 * 宿主请求是否成功过。
 */




/* ───────── 左二栏列表 ───────── */

const BASE_ITEMS = DEMO_ITEMS as readonly AgendaBaseItem[];

/** 演示适配层：把来源插件的重复规则投影成某一天的 occurrence。 */
// 壳的导航、账号、同步、工具栏、标签栏、AI 停靠区。
//
// 为什么单独成文件：这些是「页面之外」的骨架——侧栏分组、顶部工具栏、
// 底部标签栏、AI 输入区。它们与日程/番茄钟的具体业务无关，
// 却原来和 1600 行的业务投影混在一起。











export function demoList(
  state: DemoState,
  focusRecords: readonly DemoFocusRecord[] = [],
): ListView {
  const page = state.page;
  if (page === "agenda") {
    const list = dayItems(state).filter((item) =>
      hit(state.query, `${item.title}${item.source}${item.category ?? ""}`),
    );
    return {
      title: "日程",
      count: `${list.length} 项`,
      searchPlaceholder: "搜索日程",
      sections: agendaSections(state),
      emptyHint: state.query ? "没有匹配的日程。" : "这一天没有安排。",
    };
  }
  if (page === "fitness-all") {
    // 二级页：完整训练记录。左栏是完整的按时间倒序列表，右栏是带数字的卡片。
    const entries = state.items.filter((item) => item.source === "rein.fitness");
    return {
      title: "全部记录",
      count: `${entries.length} 条`,
      searchPlaceholder: "搜索训练",
      sections: [
        {
          title: "按时间倒序",
          rows: entries.map((item) => ({
            id: item.id,
            kind: "item" as const,
            title: item.title,
            sub: `${Math.max(0, item.end - item.start)} 分钟`,
          })),
        },
      ],
    };
  }
  if (page === "fitness") {
    // 左二栏在健身页只放热力图 + 一个入口：记录已经移到二级页
    // （桌面端左栏塞 41 行记录正是用户要求搬走的东西）。
    const count = state.items.filter((item) => item.source === "rein.fitness").length;
    if (state.fitnessMode === "records") {
      // 二级页：完整记录列表（编号与训练一样，只是不再折叠）。
      const entries = state.items.filter((item) => item.source === "rein.fitness");
      return {
        title: "全部记录",
        count: `${entries.length} 条`,
        searchPlaceholder: "搜索训练",
        sections: [
          {
            title: "按时间倒序",
            rows: entries.map((item) => ({
              id: item.id,
              kind: "item" as const,
              title: item.title,
              sub: `${Math.max(0, item.end - item.start)} 分钟`,
            })),
          },
        ],
      };
    }
    return {
      title: "健身",
      count: `${count} 条`,
      searchPlaceholder: "搜索训练",
      sections: [
        {
          title: "",
          rows: [
            {
              id: "__all_records",
              kind: "item" as const,
              title: "查看全部记录",
              sub: `${count} 条训练`,
            },
          ],
        },
      ],
    };
  }
  if (page === "fitness" || page === "nutrition") {
    // 左栏与主区共用同一份过滤结果：两处各算一遍迟早会不一致。
    const config = page === "fitness" ? FITNESS_CONFIG : NUTRITION_CONFIG;
    const entries = collectionEntries(state.items, config.source).filter((entry) =>
      hit(state.query, `${entry.item.title}${entry.item.category ?? ""}`),
    );
    const rows: ListRowView[] = entries.map((entry) => ({
      id: entry.item.id,
      kind: "item" as const,
      title: entry.item.title,
      sub: entry.dateLabel,
      meta: entry.timeLabel,
      selected: state.selAgenda === entry.item.id,
    }));
    return {
      title: config.heading,
      count: `${entries.length} 条`,
      searchPlaceholder: page === "fitness" ? "搜索训练" : "搜索餐次",
      sections: [{ title: "全部记录", rows }],
      emptyHint: entries.length === 0 ? config.emptyHint : undefined,
    };
  }
  if (page === "ai") {
    return { title: "AI", sections: [] };
  }
  if (page === "timer") {
    const presets = DEMO_PRESETS.filter((preset) => hit(state.query, preset.name));
    // 「今日 N 轮」= 今天**真实完成/中止**的专注数，不是预设数，也不是演示种子。
    const focusCount = focusRecords.length;
    const log = focusRecords.filter((entry) => hit(state.query, entry.title));
    // 没有记录时给一行明确的空态：空白区域会被当成渲染失败，而演示数据会被当成真实历史
    // ——后者正是这次要修掉的问题（用户以为自己以前的记录丢了）。
    const logRows: ListRowView[] =
      focusCount === 0
        ? [
            {
              id: "focus-empty",
              kind: "item" as const,
              title: NO_FOCUS_HINT,
              sub: "完成一次专注后这里会出现",
              disabled: true,
            },
          ]
        : log.map((entry) => ({
            id: `focus-${entry.id}`,
            kind: "item" as const,
            title: entry.title,
            sub: `专注 · ${entry.minutes} 分钟${entry.aborted ? " · 中止" : ""}`,
            meta: entry.at,
          }));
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
        rows: logRows,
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
  // **不再是「演示」占位**。
  //
  // 以前这里返回一个看起来像正常页面的演示列表，于是「新加的页面没有列表投影」
  // 会被伪装成「一个叫演示的页面」——`/fitness/all` 就是这么坏的：路由对了、
  // page 对了，但界面显示的是演示数据，看起来像路由坏了。
  // 现在如实说：哪个页面缺投影，就把页面 id 写在脸上。
  return {
    title: page,
    count: "缺投影",
    sections: [],
    emptyHint: `页面「${page}」还没有列表投影。这是实现缺陷，不是演示数据。`,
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
  // 从 `state.items` 里找，不是 `DEMO_ITEMS`——否则宿主返回的真实条目点开详情时
  // 永远是 `undefined`，用户看到的是「点了没反应」。
  return state.items.find((item) => item.id === state.selAgenda);
}

export function demoInspector(state: DemoState): InspectorView | undefined {
  if (state.aiSettingsOpen) {
    return { open: true, title: "AI 设置", sub: "长记忆 / 跨端续接 / 完成通知" };
  }
  const item = selectedAgendaItem(state);
  if (!item || !state.inspectorOpen) return undefined;
  const dateLabel = dateKeyLabel(state.selAgendaDate ?? dateKeyForOffset(state.dayOffset));
  return {
    open: true,
    title: item.title,
    sub: item.allDay
      ? `${dateLabel} · 全天 · 来源 ${srcLabel(item.source)}`
      : `${dateLabel} ${fmt(item.start)}–${fmt(item.end)} · 来源 ${srcLabel(item.source)}`,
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
/**
 * 详情里的分类标签。
 *
 * `v2://category/work` → `work`。这不是猜命名：迁移工具在
 * `crates/v2-import/src/agenda.rs` 里就是用这个前缀写进 `action_route` 的，
 * 两边是同一份约定。其它形式的路由不加解释地原样返回——
 * 与其把未知格式解释错，不如让用户看到原始值。
 */
function categoryLabel(item: { readonly category?: string; readonly route?: string }): string {
  // 交给共用函数：`v2://workout_plan/ppl-push` 这种路由也要能读成「训练计划 / ppl-push」，
  // 原来只处理 `v2://category/` 前缀，其余原样输出——界面上就是一条 URL。
  return humanizeCategory(item.category ?? item.route);
}

export function demoInspectorContent(
  state: DemoState,
  update: (next: (state: DemoState) => DemoState) => void,
  onDelete?: (itemId: string) => void,
  onShift?: (itemId: string, deltaMinutes: number) => void,
  onRename?: (itemId: string, title: string) => void,
  /**
   * 切换「完成 / 未完成」。
   *
   * 可选：没传就不渲染按钮。v3 在 2026-12-11 之前没有「已完成」状态，
   * v2 里勾掉的待办只能显示成「已取消」——用户看到自己做完的事被取消。
   */
  onToggleDone?: (itemId: string) => void,
  /**
   * 保存备注。
   *
   * 与 `onRename` 同一套约定：草稿在本地，按保存才写。
   * 备注是用户亲手写的内容，v2 里能改，v3 也必须能改——
   * 只能看不能改的备注，用户每次都得去别的工具里再记一遍。
   */
  onSaveNote?: (itemId: string, note: string) => void,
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
    [
      "状态",
      item.status === "proposed"
        ? "proposed（AI 建议，待确认）"
        : item.status === "completed"
          ? "已完成"
          : item.status === "in_progress"
            ? "进行中"
            : "confirmed",
    ],
    // 优先级放在状态旁边：两者一起决定「这条要不要现在处理」。
    ["优先级", PRIORITY_LABEL[item.priority ?? "normal"]],
    ["类型", item.kind],
    // 备注是用户亲手写的内容。v2 的 todos.notes 原先只能丢弃；
    // 2026-12-11 起迁进 AgendaItem::note，在这里直接显示。
    ...(item.note !== undefined && item.note.length > 0
      ? [["备注", item.note] as [string, string]]
      : []),
    // 关联条目：专注块指回它服务的待办。
    //
    // 找不到对应条目时显示原始 ID 而不是「—」——那至少能让人去搜。
    // 显示「—」会让人以为没有关联，而实际上只是这条被删了或不在当前列表里。
    ...(item.relatedItemId !== undefined
      ? [
          [
            "关联",
            state.items.find((candidate) => candidate.id === item.relatedItemId)?.title ??
              item.relatedItemId,
          ] as [string, string],
        ]
      : []),
    // 训练条目的配重参考：`solvePlates` 是纯函数（tests/plates.test.mjs 有 12 条边界测试），
    // 这里只把常用的三个重量算出来给用户看一眼——健身房里的目标是计划定的，
    // 提前知道每边挂什么片比到器械前现算快。
    ...(item.source === "rein.fitness"
      ? [
          [
            "配重参考",
            [100, 80, 60]
              .map((kg) => {
                const solution = solvePlates(kg);
                return solution === null ? `${String(kg)}kg —` : describeSolution(solution);
              })
              .join(" · "),
          ] as [string, string],
        ]
      : []),
    ["象限", item.quadrant ? `${item.quadrant} · ${QUADRANT_META[item.quadrant].label}` : "未提供"],
    ["投影键", `${item.source}|${item.id}`],
    // v2 迁入的条目把分类塞在 `action_route` 里（`v2://category/<name>`）。
    // 直接显示整串路由对用户没有意义，这里把它拆回「分类 <name>」，
    // 其它路由原样显示（插件跳转可能就是真的有路由）。
    ["分类", categoryLabel(item)],
    ["跳转路由", item.route ?? "—"],
  ];
  const submitTitle = () => {
    const next = state.inspectorTitle.trim();
    onRename?.(item.id, next.length > 0 ? next : item.title);
  };
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      {onRename ? (
        // 标题草稿存在 `state.inspectorTitle` 里，而不是每敲一个字就发请求：
        // 日程写入要 revision+1，输入过程中的中间态不该产生版本。
        <View class="flex-row" style={{ gap: 8 }}>
          <View style={{ flexGrow: 1 }}>
            <Input
              value={state.inspectorTitle}
              placeholder={item.title}
              accessibilityLabel="日程标题"
              submitBehavior="submit"
              onChange={({ value }: { value: string }) =>
                update((current) => ({ ...current, inspectorTitle: value }))
              }
              onSubmit={submitTitle}
            />
          </View>
          <View
            role="button"
            accessibilityLabel="保存标题"
            onPress={submitTitle}
            class="items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: c().ctlBg,
              boxShadow: c().ctlShadow,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>保存</Text>
          </View>
        </View>
      ) : null}
      {onSaveNote ? (
        // 备注输入与标题同样的「草稿 + 保存」模式。清空后保存会把 note 写成
        // 空串，服务端据此清掉备注——所以这里不用 `undefined` 表示「未改」。
        <View class="flex-col" style={{ gap: 6 }}>
          <Input
            value={state.inspectorNote}
            placeholder={item.note ?? "添加备注"}
            accessibilityLabel="日程备注"
            submitBehavior="submit"
            onChange={({ value }: { value: string }) =>
              update((current) => ({ ...current, inspectorNote: value }))
            }
            onSubmit={() => onSaveNote(item.id, state.inspectorNote.trim())}
          />
          <View
            role="button"
            accessibilityLabel="保存备注"
            onPress={() => onSaveNote(item.id, state.inspectorNote.trim())}
            class="items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: c().ctlBg,
              boxShadow: c().ctlShadow,
              alignSelf: "flex-start",
            }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>保存备注</Text>
          </View>
        </View>
      ) : null}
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
      {onDelete || onShift ? (
        // 操作放在详情面板里、和「忽略/接受」同一层级：用户已经在看这条的具体信息，
        // 这是最不容易误操作的位置。
        <View class="flex-row" style={{ gap: 8 }}>
          {onShift ? (
            <View
              role="button"
              onPress={() => onShift(item.id, 60)}
              class="items-center justify-center"
              style={{
                height: 28,
                paddingLeft: 12,
                paddingRight: 12,
                borderRadius: METRICS.radiusCtl,
                backgroundColor: c().ctlBg,
                boxShadow: c().ctlShadow,
              }}
            >
              <Text style={{ color: c().label1, fontSize: 12 }}>延后 1 小时</Text>
            </View>
          ) : null}
          {onToggleDone ? (
          <View
            role="button"
            accessibilityLabel={item.status === "completed" ? "标记未完成" : "标记完成"}
            onPress={() => onToggleDone(item.id)}
            class="items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: c().ctlBg,
              boxShadow: c().ctlShadow,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>
              {item.status === "completed" ? "标记未完成" : "标记完成"}
            </Text>
          </View>
          ) : null}
          {onDelete ? (
          <View
            role="button"
            onPress={() => onDelete(item.id)}
            class="items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: c().ctlBg,
              boxShadow: c().ctlShadow,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 12 }}>删除</Text>
          </View>
          ) : null}
        </View>
      ) : null}
      <Text style={{ color: c().label2, fontSize: 11 }}>
        详情数据属于来源插件；日程只存展示与调度所需的投影。
      </Text>
    </View>
  );
}

/* ───────── 页面 ───────── */


function buildPeriod(state: DemoState, view: AgendaScale, offset: number): AgendaPeriod {
  if (view === "day") return buildDayPeriod(state, offset);
  if (view === "week") return buildWeekPeriod(state, offset);
  if (view === "month") return buildMonthPeriod(state, offset);
  if (view === "quadrant") return buildQuadrantPeriod(state, offset);
  return buildBrowsePeriod(state, offset);
}

/** 前后翻页后新的相对日偏移；月翻页保留「日」并夹取月末。 */
export function stepAgendaOffset(view: AgendaScale, offset: number, direction: -1 | 1): number {
  if (view === "day" || view === "quadrant") return offset + direction;
  if (view === "week") return offset + direction * 7;
  if (view === "browse") return offset + direction * 10;
  return offsetForKey(stepScope("month", dateKeyForOffset(offset), direction));
}

export function demoAgendaProps(state: DemoState, narrow: boolean, compact = false): AgendaPageProps {
  const currentOffset = state.dayOffset;
  const periods: AgendaPeriodSet = {
    prev: buildPeriod(state, state.agendaView, stepAgendaOffset(state.agendaView, currentOffset, -1)),
    current: buildPeriod(state, state.agendaView, currentOffset),
    next: buildPeriod(state, state.agendaView, stepAgendaOffset(state.agendaView, currentOffset, 1)),
  };

  return {
    view: state.agendaView,
    periods,
    monthMode: state.agendaMonthMode,
    browseLayout: state.agendaBrowseLayout,
    narrow,
    compact,
    staleLabel: state.offline ? `离线：显示本地缓存，待同步 ${state.pending} 条` : undefined,
    footnote: "日程条目由来源插件投影而来；壳只负责展示与调度所需的字段。",
    onSelectItem: () => undefined,
    onSelectDay: () => undefined,
    onOpenDay: () => undefined,
    onStep: () => undefined,
    onViewChange: () => undefined,
    onMonthModeChange: () => undefined,
    onBrowseLayoutChange: () => undefined,
    onToday: () => undefined,
  };
}


/**
 * 番茄钟页的视图模型。
 *
 * `focusRecords` 是今天**真实**的专注记录（见 [`toFocusRecords`]）。页面本身只画环形
 * 进度与命令按钮（`pages/TimerPage` 没有日志区），这里用它给出一句诚实的脚注：
 * 有记录时才说「今日已完成 N 轮」，没有记录时不编造任何数字。
 */


/** 某个来源实际产生了什么——全部从条目本身算出来。 */
function pluginUsage(
  state: DemoState,
  pluginId: string,
): readonly { readonly label: string; readonly value: string }[] {
  const rows = state.items.filter((item) => item.source === pluginId);
  if (rows.length === 0) {
    return [];
  }
  const days = new Set(rows.map((item) => item.day));
  // `day` 是相对今天的天数偏移，0 就是今天，越小的负数越久远。
  const nearest = rows.reduce((best, item) => (item.day > best ? item.day : best), rows[0].day);
  const minutes = rows.reduce((sum, item) => sum + Math.max(0, item.end - item.start), 0);
  const categories = new Map<string, number>();
  for (const item of rows) {
    const key = humanizeCategory(item.category);
    categories.set(key, (categories.get(key) ?? 0) + 1);
  }
  const top = [...categories.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 3)
    .map(([name, count]) => `${name}（${count}）`)
    .join("、");
  return [
    { label: "条目数", value: `${rows.length}` },
    { label: "覆盖天数", value: `${days.size}` },
    { label: "最近一次", value: dateKeyLabel(dateKeyForOffset(nearest)) },
    { label: "累计时长", value: `${Math.round(minutes / 60)} 小时` },
    { label: "主要分类", value: top },
  ];
}

export function demoPluginsProps(state: DemoState): PluginsPageProps {
  const plugin = state.plugins.find((item) => item.id === state.selPlugin) ?? state.plugins[0];
  // 服务端没有「插件安装表」。这里列的是**产生过日程条目的来源插件**——
  // 是观测到的事实，不是注册状态。
  //
  // 原来的四态（已安装 / 已启用 / 已授权 / 当前端受支持）全部来自 `DEMO_PLUGINS`，
  // 界面因此演示了一个不存在的子系统（见 docs/verification/2026-12-11-ui-audit.md）。
  // 现在只显示能从 `GET /v1/agenda` 的 `source_plugin` 推出来的东西。
  if (plugin === undefined) {
    const empty: PluginDetailView = {
      id: "",
      name: "暂无来源",
      version: "—",
      active: false,
      states: [],
      capabilities: [],
      usage: [],
    };
    return {
      detail: empty,
      footnote:
        "这里列的是「产生过日程条目的来源插件」。本账号目前没有任何带来源的条目，所以是空的。",
      onToggleState: () => undefined,
    };
  }
  const detail: PluginDetailView = {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    active: plugin.installed,
    states: [
      // 只有这一条是可观测的：这个来源确实产出过条目。
      // `key` 沿用 `installed`（类型上是固定四态之一），但**标签**说的是
      // 我们真的知道的事——不是「已安装」。
      { key: "installed", label: "产生过条目", on: plugin.installed },
    ],
    capabilities: plugin.caps.map((cap) => ({
      // `cap` 是 `v2://workout_plan` 这种路由，直接当徽标会显示内部地址。
      label: humanizeCategory(cap),
      granted: plugin.granted.includes(cap),
    })),
    usage: pluginUsage(state, plugin.id),
  };
  return {
    detail,
    // Host API 演示已移除：服务端没有可被调用的 host API 端点，
    // 保留它等于给用户一个点了没反应的面板。
    footnote:
      "这些来源来自日程条目的 source_plugin 字段，不是插件注册表——服务端目前没有安装/启用的持久化。",
    onToggleState: () => undefined,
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

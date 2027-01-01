// 页面壳注册表：**新增一页只改这里**。
//
// 一条登记同时说清四件事（对应壳的四个统一控件）：
//   1. 标题栏文案与标题按钮区（`title` / `toolbar`）；
//   2. 层级与返回键（`kind` / `parent` / `chrome.back`）——返回不再靠浏览历史反推；
//   3. 底栏是否出现、高亮哪一项（`tabBar` + `parent`，见 `activeTabFor`）；
//   4. 主内容区怎么排（`chrome.fill` / `chrome.bottomInset` / `chrome.narrowPaddingTop`）。
//
// 左二栏不在这里：那是 `src/leftPanes.ts` 的注册表（有 `tests/left-pane.test.mjs` 守着），
// 两边的页面 id 必须一一对齐，由 `tests/page-shell.test.mjs` 交叉校验。
//
// 本文件不 import nsh 运行时，纯数据 + 纯函数，方便单测。

import type { BottomBarKind, PageShellDefinition } from "./types.ts";
import { agendaToolbar } from "./toolbars/agenda.ts";
import { aiToolbar } from "./toolbars/ai.ts";
import { fitnessToolbar } from "./toolbars/fitness.ts";
import { homeToolbar } from "./toolbars/home.ts";
import { pluginsToolbar } from "./toolbars/plugins.ts";
import { settingsToolbar } from "./toolbars/settings.ts";
import { subPageToolbar } from "./toolbars/subPage.ts";
import { timetableToolbar } from "./toolbars/timetable.ts";
import { timerToolbar } from "./toolbars/timer.ts";

const NO_BACK = { titleBar: true, back: "none" } as const;
const PANE_BACK = { titleBar: true, back: "pane" } as const;
const SUB_BACK = { titleBar: true, back: "hierarchy" } as const;

/**
 * 所有页面壳登记。键就是 `routeTable.pageForRoute` 的产物。
 *
 * 顺序按导航分组排，便于对照 `nav.ts` / `leftPanes.ts` 检查有没有漏登记的页。
 */
export const PAGE_SHELLS: Readonly<Record<string, PageShellDefinition>> = {
  /* ── 一级页面 ── */
  home: {
    id: "home",
    kind: "root",
    title: "主页",
    tabBar: true,
    // 主页是自管滚动的主内容区（内层 ElasticScrollView 承担整页滚动 + 下拉进历史），
    // 壳不再包一层滚动容器，但保留标准内容区留白（fillPadding）。
    chrome: { ...NO_BACK, fill: true, fillPadding: true },
    toolbar: homeToolbar,
  },
  agenda: {
    id: "agenda",
    kind: "root",
    title: "日程",
    tabBar: true,
    bottomBar: { kind: "period-switch" },
    // 窄屏必须直接落到视角页：落到清单屏会让五个视角与日期导航整体消失。
    chrome: { ...NO_BACK, pane: "narrow-content", searchDrivesPane: true, hideSyncWhenCramped: true },
    toolbar: agendaToolbar,
  },
  fitness: {
    id: "fitness",
    kind: "root",
    title: "运动",
    tabBar: true,
    // 窄屏直接给概览 + 最近训练 + 播放键（全量记录从顶部入口进），顶部走 iOS 27 34pt 大标题滚缩。
    chrome: { ...NO_BACK, pane: "narrow-content", largeTitle: true },
    toolbar: fitnessToolbar,
  },
  // 营养页在窄屏上仍是「清单屏 ↔ 详情屏」推送：它有自己的清单投影，返回键回清单。
  nutrition: {
    id: "nutrition",
    kind: "root",
    title: "营养",
    tabBar: true,
    chrome: { ...PANE_BACK, pane: "narrow-content" },
    toolbar: subPageToolbar,
  },
  ai: {
    id: "ai",
    kind: "root",
    title: "AI",
    tabBar: true,
    // AI 正一层（主动服务）与负一层（全部历史）共用持久舞台，但标题栏与动作仍由
    // 标准页面壳提供；底部让位常驻输入条。
    chrome: { ...NO_BACK, bottomInset: "composer" },
    toolbar: aiToolbar,
  },
  timer: {
    id: "timer",
    kind: "root",
    title: "番茄钟",
    tabBar: true,
    // 标准页面壳：标题栏与动作都由壳统一提供，内容区从悬浮顶栏下方起排。
    // 窄屏落到计时页而不是预设清单：否则环形读数与「开始专注」全体消失。
    chrome: { ...NO_BACK, pane: "narrow-content" },
    toolbar: timerToolbar,
  },
  timetable: {
    id: "timetable",
    kind: "root",
    title: "课表",
    tabBar: true,
    bottomBar: { kind: "timetable" },
    chrome: { ...NO_BACK, pane: "narrow-content", hideSyncWhenCramped: true },
    toolbar: timetableToolbar,
  },
  plugins: {
    id: "plugins",
    kind: "root",
    title: "插件",
    tabBar: true,
    chrome: PANE_BACK,
    toolbar: pluginsToolbar,
  },
  settings: {
    id: "settings",
    kind: "root",
    title: "我的与设置",
    tabBar: true,
    chrome: PANE_BACK,
    toolbar: settingsToolbar,
  },

  /* ── 二级页面：父页 + 逐级返回 ── */
  "fitness-all": {
    id: "fitness-all",
    kind: "sub",
    parent: "fitness",
    title: "全部记录",
    backLabel: "运动",
    tabBar: true,
    // 这一页的清单屏自己吃 query，窄屏详情屏左侧要留一颗搜索键。
    chrome: { ...SUB_BACK, narrowSearchKey: true },
    toolbar: subPageToolbar,
  },
  "fitness-stats": {
    id: "fitness-stats",
    kind: "sub",
    parent: "fitness",
    title: "历史统计",
    backLabel: "运动",
    tabBar: true,
    bottomBar: { kind: "period-switch" },
    // 统计页的根屏就是内容页（窄屏直接给统计）：返回键回清单屏而不是父页。
    // 搜索也只对清单屏生效（统计卡片不吃 query），所以搜索键与清单屏联动。
    chrome: {
      ...PANE_BACK,
      narrowSearchKey: true,
      pane: "narrow-content",
      searchDrivesPane: true,
    },
    toolbar: subPageToolbar,
  },
  "ai-history": {
    id: "ai-history",
    kind: "sub",
    parent: "ai",
    title: "全部历史",
    backLabel: "AI",
    tabBar: true,
    chrome: { ...SUB_BACK, bottomInset: "composer" },
    toolbar: aiToolbar,
  },
  "ai-settings": {
    id: "ai-settings",
    kind: "sub",
    parent: "ai",
    title: "AI 控制中心",
    backLabel: "AI",
    tabBar: true,
    chrome: SUB_BACK,
    toolbar: subPageToolbar,
  },
  "timetable-settings": {
    id: "timetable-settings",
    kind: "sub",
    parent: "timetable",
    title: "课表设置",
    backLabel: "课表",
    tabBar: true,
    chrome: SUB_BACK,
    toolbar: subPageToolbar,
  },
  // 三层里的第三层：设置 → AI 控制中心 → 服务商详情。
  // 以前详情是「AI 控制中心」的页内子视图（URL 不变、标题栏不变、返回直接跳过这一层）。
  "ai-provider": {
    id: "ai-provider",
    kind: "sub",
    parent: "ai-settings",
    title: "服务商详情",
    backLabel: "AI 控制中心",
    tabBar: true,
    chrome: SUB_BACK,
    toolbar: subPageToolbar,
  },

  /* ── 演示占位页（导航里默认不出现，靠演示标签条打开） ── */
  "demo-timetable": {
    id: "demo-timetable",
    kind: "root",
    title: "课表",
    tabBar: true,
    // 演示占位页：没有 props 构造器，由宿主的演示占位组件直出。
    chrome: { ...PANE_BACK, render: "custom" },
    toolbar: subPageToolbar,
  },
  "demo-nutrition": {
    id: "demo-nutrition",
    kind: "root",
    title: "营养",
    tabBar: true,
    chrome: { ...PANE_BACK, render: "custom" },
    toolbar: subPageToolbar,
  },

  /* ── 未匹配路由的降级页 ── */
  "not-found": {
    id: "not-found",
    kind: "sub",
    title: "出错了",
    tabBar: true,
    // 未知路由是死路：给一颗返回键，点了回本页根路由（`planShellBack` 的 root 兜底）。
    // 任何宽度都直出错误页（它没有清单投影），并由宿主的错误组件渲染。
    chrome: { ...SUB_BACK, pane: "content", render: "custom" },
    toolbar: subPageToolbar,
  },
};

/** 插件明细页的 id 前缀：`plugin:<pluginId>`，父页是插件清单。 */
const PLUGIN_PAGE_PREFIX = "plugin:";

/**
 * 未登记页面的兜底：与二级页同构（只有标题、窄屏给返回胶囊）。
 *
 * 不猜它是不是一级页，也不借别人的工具栏：真漏登记时界面上只剩一个标题与一颗
 * 「回本页根路由」的返回键，比悄悄渲染成别的页面好排查。
 */
function fallbackShell(page: string): PageShellDefinition {
  return {
    id: page,
    kind: "sub",
    title: "",
    tabBar: true,
    // 未登记页面不可能有 props 构造器：交给宿主的演示/错误占位，不要硬塞进 RoutesView。
    chrome: { ...SUB_BACK, render: "custom" },
    toolbar: subPageToolbar,
  };
}

/** 插件明细页的壳：与二级页同构（父页 = 插件清单）。 */
const PLUGIN_SHELL: PageShellDefinition = {
  id: "plugin",
  kind: "sub",
  parent: "plugins",
  title: "插件",
  tabBar: true,
  // 插件明细面由宿主的 `PluginSurfacePage` 渲染；窄屏直接给明细，不先给插件清单。
  chrome: { ...SUB_BACK, pane: "narrow-content", render: "custom" },
  toolbar: subPageToolbar,
};

/**
 * 某一页的壳。插件明细走前缀规则，其余精确匹配，未登记的页面拿到兜底壳。
 *
 * 兜底壳故意是「一级页 + 无返回」：宁可少一颗返回键，也不要给一个指向未知页的返回。
 */
export function resolveShell(page: string): PageShellDefinition {
  const hit = PAGE_SHELLS[page];
  if (hit) return hit;
  if (page.startsWith(PLUGIN_PAGE_PREFIX)) return PLUGIN_SHELL;
  return fallbackShell(page);
}

/** 父页 id；一级页没有父页（返回 `undefined`）。 */
export function shellParent(page: string): string | undefined {
  return resolveShell(page).parent;
}

/**
 * 返回胶囊的文案：显式 `backLabel` → 本页标题。
 *
 * 只有「回父页」的二级页需要显式写（父页名字）；回清单屏的页面（设置 / 插件 /
 * 插件明细）写自己，因为回去之后到的就是自己的清单屏。
 */
export function shellBackLabel(page: string, navLabel: string): string {
  return resolveShell(page).backLabel ?? navLabel;
}

/** 底栏 / 侧栏应该��亮的项：二级页高亮它的一级页。 */
export function activeTabFor(page: string): string {
  return shellParent(page) ?? page;
}

/** 这一页是不是二级页（有一级页父节点）。 */
export function isSubPage(page: string): boolean {
  return resolveShell(page).kind === "sub";
}

/** 已登记的页面 id（测试用来对照路由表 / 左二栏注册表，检查有没有漏登记）。 */
export function registeredShellPages(): readonly string[] {
  return Object.keys(PAGE_SHELLS);
}

/** 底栏是否需要为这一页出现。 */
export function shellTabBarVisible(page: string): boolean {
  return resolveShell(page).tabBar;
}

/** 这一页登记的底部悬浮行控件种类；没有悬浮行的页面返回 `undefined`。 */
export function shellBottomBarKind(page: string): BottomBarKind | undefined {
  return resolveShell(page).bottomBar?.kind;
}

/**
 * 路由切换后先落在哪一屏（清单屏 or 内容页）。
 *
 * 以前这是 `App.tsx` 的 `applyRoute` 里的一串 `page === "..."`：新增页面忘了加进去，
 * 手机上点进去得到的就是「只有一张清单」或者一张空白屏。现在规则写在注册表的
 * `chrome.pane`，这里只做判定。
 */
export function initialPaneFor(
  page: string,
  context: { readonly narrow: boolean; readonly hasList: boolean; readonly hasDetail: boolean },
): "list" | "content" {
  // 没有清单投影的整页（AI / AI 控制中心 / 主页 / 课表设置……）任何宽度都直出内容页，
  // 绝不因窗口缩放或首次路由时机落进「这一页还没有列表投影」的空白清单屏。
  if (!context.hasList) return "content";
  // 深链 `/agenda/items/:id`：直接把详情打开，不先闪一次清单屏。
  if (context.hasDetail) return "content";
  const pane = resolveShell(page).chrome.pane ?? "list";
  if (pane === "content") return "content";
  if (pane === "narrow-content" && context.narrow) return "content";
  return "list";
}

/**
 * 搜索键是否与清单屏联动。
 *
 * 日程与统计的视角投影不吃 `query`：不联动的话，窄屏上按下搜索键只会翻一个标记，
 * 屏幕还停在视角页——一颗点了没反应的死键；关搜索同理，要回内容屏。
 */
export function searchDrivesPane(page: string): boolean {
  return resolveShell(page).chrome.searchDrivesPane === true;
}

/** 标题栏本来就挤满的页面（日程 5 段 / 课表 3 段），内容列偏窄时让出同步胶囊。 */
export function hideSyncWhenCramped(page: string): boolean {
  return resolveShell(page).chrome.hideSyncWhenCramped === true;
}

/** 这一页由路由渲染，还是由宿主特例渲染（主页占位 / 演示页 / 插件明细面 / 未匹配路由）。 */
export function renderModeFor(page: string): "route" | "custom" {
  return resolveShell(page).chrome.render ?? "route";
}


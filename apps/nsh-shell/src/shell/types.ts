// 页面壳的类型定义：一页「长什么样」全部在这里说清楚。
//
// 为什么要有这一层：壳的四个统一控件（标题栏 / 标题按钮区 / 主内容区 / 底部导航）
// 以前是分散的——标题栏按钮由 `src/toolbar.ts` 的 417 行 if 链生成，返回键在
// `toolbar.ts` 与 `App.tsx` 里各写一份，主内容区在 `src/app.tsx` 里按 `page === "ai"`
// 之类的字面量分叉。新增一页要改三处，还容易改漏。
//
// 现在：`PageShellDefinition` 是一条登记（见 `registry.ts`），壳只按登记渲染；
// 页面的层级（`parent`）就是返回键的依据，不再靠浏览历史反推。
//
// 本文件只放类型与纯数据，不 import 任何 nsh 运行时模块。

import type { AgendaScale } from "../pages/agenda/types";
import type {
  ShellPageId,
  ShellPane,
  ToolbarButtonView,
  ToolbarSegmentedView,
  ToolbarView,
} from "../view";

/* ── 标题按钮区的输入（原 `src/toolbar.ts` 的 ToolbarInput，挪到这里给注册表用） ── */

export interface ToolbarInput {
  /** 壳级路由标识；演示标签（课表 / 营养等占位页）不在 ShellPageId 里 */
  readonly page: ShellPageId | (string & {});
  readonly pane: ShellPane;
  /** 窗口实际宽度 ≤820px 时为 true（由壳按容器宽度判定，不看设备类型） */
  readonly narrow: boolean;
  readonly navLabel: string;
  /**
   * 窄屏详情屏返回键上写的名字（父页面）。
   *
   * 二级页（`fitness-all` / `fitness-stats`）的标题不是导航项，返回键写自己会让人
   * 以为「返回还没发生的上一页」。缺省回落到 `navLabel`。
   */
  readonly backLabel?: string;
  readonly dateLabel: string;
  readonly agendaView: AgendaScale;
  /** 桌面内容列偏窄：视角切换移到页面内，工具栏只留标题与新建。 */
  readonly agendaCompact: boolean;
  readonly searchQuery: string;
  readonly mobileSearchOpen: boolean;
  readonly aiHistoryOpen: boolean;
  /** AI 持久舞台的当前层与标题（主页面 / 全部历史 / 单会话）。 */
  readonly ai?: AiToolbarInput;
  readonly timerStatus: "idle" | "running" | "paused";
  readonly timerModeLabel: string;
  /** 番茄钟阶段结束提示音是否开启（标题栏的提示音开关）。 */
  readonly timerSoundOn?: boolean;
  readonly pluginTitleLabel: string;
  readonly pluginFilter: "all" | "active" | "inactive";
  readonly timetableTitle?: string;
  readonly timetableTab?: "week" | "exams" | "courses";
  readonly timetableExamCount?: number;
  readonly timetableConnected?: boolean;
  readonly timetableSyncing?: boolean;
}

/** AI 持久舞台给标准标题栏的视图状态。 */
export interface AiToolbarInput {
  readonly mode: "home" | "history" | "chat";
  /** 单会话模式的会话标题（缺省「对话」）。 */
  readonly chatTitle?: string;
  /** 历史层是否绑定了可打开的当前会话。 */
  readonly hasBoundConversation?: boolean;
}

/* ── 标题按钮区的输出 ── */

/**
 * 一页在某一宽度下的标题栏草稿。
 *
 * 与 `ToolbarView` 的区别：`ToolbarDraft` 只描述**这一页自己**要什么，
 * 返回胶囊、搜索条收起、分段收起等共用策略由 `buildToolbarView` 统一套，
 * 每页 builder 不必各写一遍「窄屏该怎样」。
 */
export interface ToolbarDraft {
  readonly title: string;
  readonly lead?: readonly ToolbarButtonView[];
  readonly tools?: readonly ToolbarButtonView[];
  readonly leadSegments?: ToolbarSegmentedView;
  readonly toolSegments?: ToolbarSegmentedView;
  readonly search?: ToolbarView["search"];
  readonly pills?: ToolbarView["pills"];
}

/** 每页 builder 拿到的公共上下文（placeholder 之类，避免每页自己查表）。 */
export interface ToolbarBuildContext {
  /** 这一页搜索框的占位文案，缺省为空串。 */
  readonly placeholder: string;
}

/**
 * 一页的标题栏：`wide` 是宽屏（桌面）形态，`narrow` 是窄容器覆盖。
 *
 * 窄容器缺省沿用 `wide` 的标题与左右键，并自动清掉搜索条 / 分段 / 信息胶囊
 * （共用策略在 `buildToolbarView`），所以大多数页只写 `wide` 就够。
 */
export interface PageToolbar {
  readonly wide: (input: ToolbarInput, context: ToolbarBuildContext) => ToolbarDraft;
  /**
   * 窄容器覆盖，只写与宽屏不同的那几项（浅合并到 `wide` 的结果上）。
   * 例：AI 页窄屏只换右侧的键，左侧「AI 设置」齿轮沿用宽屏的。
   */
  readonly narrow?: (input: ToolbarInput, context: ToolbarBuildContext) => Partial<ToolbarDraft>;
}

/* ── 页面壳 ── */

/**
 * `root` = 一级页面（导航项，底栏可直达）；`sub` = 二级页面（从一级页进入）。
 *
 * 这个区分就决定了两件事：导航高亮（子页高亮父页）与返回键（子页有、一级页没有）。
 */
export type ShellPageKind = "root" | "sub";

/** 页面壳的布局开关。以前这些是 `src/app.tsx` 里按页面名写的字面量。 */
export interface PageShellChrome {
  /** 是否绘制标题栏（缺省所有页面都走标准标题栏）。 */
  readonly titleBar: boolean;
  /**
   * 返回键的语义（窄屏详情屏左上角那颗胶囊，文案取父页标题）：
   * - `none`：导航根屏，没有可回的地方（AI / 日程 / 运动 / 主页 / 课表）；
   * - `hierarchy`：回父页（设置类二级页 → 它的一级页，逐级返回）；
   * - `pane`：回本页的清单屏（有左二栏的一级页、统计页，窄屏在列表屏↔详情屏之间推送）。
   */
  readonly back: "none" | "hierarchy" | "pane";
  /** 窄屏详情屏左侧额外一颗搜索圆键（二级清单页自己过滤 query，见 shell-ui-spec §3）。 */
  readonly narrowSearchKey?: boolean;
  /**
   * 内容区自己排版，壳不再包一层滚动容器（虚拟列表 / 自管滚动的主内容区需要确定高度）。
   */
  readonly fill?: boolean;
  /**
   * 配合 `fill`：内容区自己管滚动，但仍沿用页面壳的标准内容区留白（宽度、左右 gutter、
   * 顶部让出大标题/悬浮顶栏、底部按浮层栈让位），用于替换壳的滚动容器又不想重算边距的页面。
   */
  readonly fillPadding?: boolean;
  /**
   * 底部让位口径：`stack` = 按 Tab Bar / 输入区 / 浮层栈让位；
   * `composer` = AI 会话页（键盘打开时还要让出输入条本身）。
   */
  readonly bottomInset?: "stack" | "composer";
  /** 窄屏内容区顶部内边距覆盖（缺省让出悬浮标题栏整条）。 */
  readonly narrowPaddingTop?: number;
  /** 窄屏一级滚动页启用 iOS 27 大标题（34pt Bold），随滚动平滑收敛到 54pt 行内顶栏。 */
  readonly largeTitle?: boolean;
  /**
   * 路由切换后先落在哪一屏：
   * - `list`（缺省）：有清单投影就落清单屏；
   * - `content`：任何宽度都直出内容页；
   * - `narrow-content`：只有窄屏直出，宽屏照常走清单屏。
   *
   * 没有清单投影的页面不受这里影响（`leftPanes.ts` 登记为 `none` 时永远直出内容页）。
   */
  readonly pane?: "list" | "content" | "narrow-content";
  /**
   * 搜索键与清单屏联动：开搜索落清单屏、关搜索回内容屏。
   * 日程与统计的视角投影不吃 `query`，不联动就会留下一颗「点了没反应」的搜索键。
   */
  readonly searchDrivesPane?: boolean;
  /**
   * 内容列被挤窄时，把标题栏的同步胶囊让出去。
   * 日程（5 个视角分段）与课表（3 个视图分段）的标题栏本来就满。
   */
  readonly hideSyncWhenCramped?: boolean;
  /**
   * 这一页由谁渲染：
   * - `route`（缺省）：真页面，走 `routes.tsx` + `pagePropBuilders`；
   * - `custom`：宿主特例（主页占位、演示占位页、插件明细面、未匹配路由）。
   */
  readonly render?: "route" | "custom";
}

/**
 * 底部悬浮操作行（Tab Bar 之上的那一行）的控件种类。
 *
 * 壳只按 `kind` 找渲染器，不按页面 id 分叉；新增一类底栏控件时扩展这个联合并在
 * `src/shell/BottomBarLayer.tsx` 登记对应控件。
 */
export type BottomBarKind = "period-switch" | "timetable";

/** 一页的底部悬浮操作行声明（数据与回调由宿主投成纯视图模型，不在注册表写 JSX）。 */
export interface BottomBarDeclaration {
  readonly kind: BottomBarKind;
}

/** 一条页面壳登记。新增一页 = 在这里加一条，壳自动获得标题栏 / 底栏 / 返回键。 */
export interface PageShellDefinition {
  /** 页面 id，与 `routeTable.pageForRoute` 的产物一致。 */
  readonly id: string;
  readonly kind: ShellPageKind;
  /** 二级页的父页 id：返回目标与导航高亮都按它算，不靠浏览历史猜。 */
  readonly parent?: string;
  /** 标题栏文案（动态标题由投影层覆盖，这里是声明式缺省）。 */
  readonly title: string;
  /** 返回胶囊文案；缺省用父页标题。 */
  readonly backLabel?: string;
  /** 底栏是否出现。二级页也保留底栏（高亮父级），所以缺省为 true。 */
  readonly tabBar: boolean;
  /**
   * 窄屏底部悬浮操作行（Tab Bar 之上那一行）的声明；缺省表示这一页没有悬浮行。
   * 是否显示（窄屏 / 内容屏 / 非搜索 / 非收纳 / 无键盘 / 非全屏任务）由壳按上下文统一判定。
   */
  readonly bottomBar?: BottomBarDeclaration;
  readonly chrome: PageShellChrome;
  readonly toolbar: PageToolbar;
}

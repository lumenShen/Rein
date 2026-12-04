// NSH 绑定待 M0 验证后接入。
// 本文件只包含「每视图工具栏」的纯布局规则：不 import 任何 NSH 模块，
// 不含业务规则、权限判断或数据访问。输入是宿主投影后的标签与状态，输出是工具栏视图。
// 规则与 apps/nsh-shell/prototype/shell.html 的 renderToolbar 一致，规范见 docs/design/shell-ui-spec.md §2.2。

import { ICONS } from "./icons";
import type {
  ShellPageId,
  ShellPane,
  ToolbarButtonView,
  ToolbarSegmentedView,
  ToolbarView,
} from "./view";

export interface ToolbarInput {
  readonly page: ShellPageId;
  readonly pane: ShellPane;
  /** 窗口实际宽度 ≤820px 时为 true（由壳按容器宽度判定，不看设备类型） */
  readonly narrow: boolean;
  readonly navLabel: string;
  readonly dateLabel: string;
  readonly searchQuery: string;
  readonly mobileSearchOpen: boolean;
  readonly aiHistoryOpen: boolean;
  readonly timerStatus: "idle" | "running" | "paused";
  readonly timerModeLabel: string;
  readonly pluginTitleLabel: string;
  readonly pluginFilter: "all" | "active" | "inactive";
  readonly settingTitleLabel: string;
}

const SEARCH_PLACEHOLDER: Record<ShellPageId, string> = {
  agenda: "搜索日程",
  ai: "搜索会话",
  timer: "搜索预设",
  plugins: "搜索插件",
  settings: "搜索设置",
};

const PROTOTYPE_ONLY = "原型未实现";

function timerPrimary(status: ToolbarInput["timerStatus"]): ToolbarButtonView {
  if (status === "running") return { id: "timer:pause", icon: ICONS.pause, label: "暂停", variant: "primary" };
  if (status === "paused") return { id: "timer:resume", icon: ICONS.play, label: "继续", variant: "primary" };
  return { id: "timer:start", icon: ICONS.play, label: "开始专注", variant: "primary" };
}

/** 每视图工具栏：桌面端按视图给不同控件；窄容器只留返回键与 1–2 个动作，搜索收进 Tab Bar 圆键。 */
export function buildToolbarView(input: ToolbarInput): ToolbarView {
  const { page, narrow } = input;
  const listMode = narrow && input.pane === "list";
  const placeholder = SEARCH_PLACEHOLDER[page];

  let lead: ToolbarButtonView[] = [];
  let title = "";
  let leadSegments: ToolbarSegmentedView | undefined;
  let toolSegments: ToolbarSegmentedView | undefined;
  let search: ToolbarView["search"];
  let tools: ToolbarButtonView[] = [];
  let pills: ToolbarView["pills"];

  if (listMode) {
    title = input.navLabel;
  } else if (page === "agenda") {
    lead = [
      { id: "prevDay", icon: ICONS.chevL, ariaLabel: "前一天" },
      { id: "today", label: "今天" },
      { id: "nextDay", icon: ICONS.chevR, ariaLabel: "后一天" },
    ];
    title = input.dateLabel;
    toolSegments = {
      ariaLabel: "时间尺度",
      items: [
        { id: "scale:day", label: "日", pressed: true },
        { id: "scale:week", label: "周", disabled: true, title: PROTOTYPE_ONLY },
        { id: "scale:month", label: "月", disabled: true, title: PROTOTYPE_ONLY },
      ],
    };
    search = { placeholder, value: input.searchQuery };
    tools = [{ id: "newAgenda", icon: ICONS.plus, label: "新建日程", variant: "primary", disabled: true, title: PROTOTYPE_ONLY }];
  } else if (page === "ai") {
    /* 顶部只有两个入口：左设置、右历史记录搜索。没有会话切换。 */
    title = "AI";
    lead = [{ id: "aiSettings", icon: ICONS.gear, label: "设置", ariaLabel: "AI 设置", title: "AI 设置" }];
    tools = [{ id: "aiHistory", icon: ICONS.history, label: "历史", pressed: input.aiHistoryOpen, ariaLabel: "历史记录搜索", title: "历史记录搜索" }];
  } else if (page === "timer") {
    title = input.timerModeLabel;
    pills = [{ label: "锚点同步" }];
    tools = [
      timerPrimary(input.timerStatus),
      { id: "timer:skip", icon: ICONS.skip, label: "跳过", disabled: input.timerStatus === "idle", title: "跳过阶段" },
      { id: "timer:reset", icon: ICONS.reset, label: "重置", disabled: input.timerStatus === "idle", title: "重置" },
    ];
  } else if (page === "plugins") {
    title = input.pluginTitleLabel;
    leadSegments = {
      ariaLabel: "筛选",
      items: [
        { id: "pluginFilter:all", label: "全部", pressed: input.pluginFilter === "all" },
        { id: "pluginFilter:active", label: "活跃", pressed: input.pluginFilter === "active" },
        { id: "pluginFilter:inactive", label: "未激活", pressed: input.pluginFilter === "inactive" },
      ],
    };
    search = { placeholder, value: input.searchQuery };
    tools = [{ id: "installPlugin", icon: ICONS.plus, label: "安装插件", variant: "primary", disabled: true, title: PROTOTYPE_ONLY }];
  } else {
    title = input.settingTitleLabel;
    search = { placeholder, value: input.searchQuery };
  }

  if (narrow) {
    /* 手机端：搜索统一收进 Tab Bar 右侧的独立圆键；导航键只留返回 + 每视图 1–2 个动作 */
    search = undefined;
    toolSegments = undefined;
    pills = undefined;
    if (listMode) tools = [];
    else if (page === "agenda") {
      lead = [];
      tools = [{ id: "newAgenda", icon: ICONS.plus, variant: "primary", disabled: true, title: PROTOTYPE_ONLY }];
    } else if (page === "ai") {
      tools = [{ id: "aiHistory", icon: ICONS.history, pressed: input.aiHistoryOpen, ariaLabel: "历史记录搜索" }];
    } else if (page === "plugins") {
      lead = [];
      leadSegments = undefined;
      tools = [{ id: "installPlugin", icon: ICONS.plus, variant: "primary", disabled: true, title: PROTOTYPE_ONLY }];
    } else if (page === "settings") {
      tools = [];
    } else {
      tools = [
        { ...timerPrimary(input.timerStatus), label: undefined },
        { id: "timer:reset", icon: ICONS.reset, disabled: input.timerStatus === "idle", ariaLabel: "重置" },
      ];
    }
  }

  /* 详情屏返回胶囊：桌面不生成；AI 是会话根，也不需要返回 */
  const back: ToolbarButtonView[] =
    listMode || !narrow || page === "ai"
      ? []
      : [{ id: "backToList", icon: ICONS.chevL, label: input.navLabel, variant: "back" }];

  if (narrow && input.mobileSearchOpen) {
    /* 展开搜索条：Tab Bar 搜索键按下时显示在导航行 */
    return {
      lead: back,
      title: "",
      search: { placeholder, value: input.searchQuery, open: true },
      tools: [],
    };
  }

  return { lead: [...back, ...lead], title, leadSegments, toolSegments, search, tools, pills };
}

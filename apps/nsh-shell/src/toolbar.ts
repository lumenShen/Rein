// NSH 绑定待 M0 验证后接入。
// 本文件只包含「每视图工具栏」的纯布局规则：不 import 任何 NSH 模块，
// 不含业务规则、权限判断或数据访问。输入是宿主投影后的标签与状态，输出是工具栏视图。
// 规则与 apps/nsh-shell/prototype/shell.html 的 renderToolbar 一致，规范见 docs/design/shell-ui-spec.md §2.2。

import type {
  ShellPageId,
  ShellPane,
  ToolbarButtonView,
  ToolbarSegmentedView,
  ToolbarView,
} from "./view";
import type { AgendaScale } from "./pages/agenda/types";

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
  readonly timerStatus: "idle" | "running" | "paused";
  readonly timerModeLabel: string;
  readonly pluginTitleLabel: string;
  readonly pluginFilter: "all" | "active" | "inactive";
  readonly settingTitleLabel: string;
  readonly timetableTitle?: string;
  readonly timetableTab?: "week" | "exams" | "courses";
  readonly timetableExamCount?: number;
  readonly timetableConnected?: boolean;
  readonly timetableSyncing?: boolean;
}

const SEARCH_PLACEHOLDER: Record<ShellPageId, string> = {
  agenda: "搜索日程",
  fitness: "搜索训练",
  "fitness-all": "搜索训练",
  "fitness-stats": "搜索统计",
  nutrition: "搜索餐次",
  ai: "搜索会话",
  "ai-settings": "搜索 AI 设置",
  timer: "搜索预设",
  timetable: "搜索课表",
  "timetable-settings": "搜索课表设置",
  plugins: "搜索插件",
  settings: "搜索设置",
};

const PROTOTYPE_ONLY = "原型未实现";
const WRITE_PENDING = "写路径待接入";

function timerPrimary(status: ToolbarInput["timerStatus"]): ToolbarButtonView {
  if (status === "running") return { id: "timer:pause", icon: "pause", label: "暂停", variant: "primary" };
  if (status === "paused") return { id: "timer:resume", icon: "play", label: "继续", variant: "primary" };
  return { id: "timer:start", icon: "play", label: "开始专注", variant: "primary" };
}

/** 每视图工具栏：桌面端按视图给不同控件；窄容器只留返回键与 1–2 个动作，搜索收进 Tab Bar 圆键。 */
export function buildToolbarView(input: ToolbarInput): ToolbarView {
  const { page, narrow } = input;
  const listMode = narrow && input.pane === "list";
  const placeholder = SEARCH_PLACEHOLDER[page as ShellPageId] ?? "";
  const known =
    page === "agenda" ||
    page === "fitness" ||
    page === "home" ||
    page === "ai" ||
    page === "timer" ||
    page === "timetable" ||
    page === "plugins" ||
    page === "settings";

  if (!known) {
    /* 二级页（全部记录 / 历史统计）与演示占位页：只有标题（窄窗口详情屏带返回胶囊） */
    if (narrow && input.mobileSearchOpen) {
      /* 这些页的清单屏自己过滤 query；搜索条由顶栏左侧的搜索键展开。
         不先返回搜索条的话，搜索键会打开一个「点了没反应」的空搜索。 */
      return {
        lead: [],
        title: "",
        search: { placeholder, value: input.searchQuery, open: true },
        tools: [],
      };
    }
    const back: ToolbarButtonView[] =
      narrow && !listMode
        ? [{ id: "backToList", icon: "chevL", label: input.backLabel ?? input.navLabel, variant: "back" }]
        : [];
    /* 二级清单页（全部记录 / 历史统计）自己吃 query，顶栏左侧必须留一颗搜索键：
       底栏那颗键已经换成「主页」，这两页否则在手机上就再也搜不到东西了。 */
    const searchKey: ToolbarButtonView[] =
      narrow && !listMode && (page === "fitness-all" || page === "fitness-stats")
        ? [{ id: "toggleMobileSearch", icon: "search", ariaLabel: placeholder, title: placeholder }]
        : [];
    return { lead: [...back, ...searchKey], title: input.navLabel, tools: [] };
  }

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
    const prevLabel =
      input.agendaView === "week"
        ? "上一周"
        : input.agendaView === "month"
          ? "上个月"
          : "前一天";
    const nextLabel =
      input.agendaView === "week"
        ? "下一周"
        : input.agendaView === "month"
          ? "下个月"
          : "后一天";
    lead = [
      { id: "prevPeriod", icon: "chevL", ariaLabel: prevLabel, title: prevLabel },
      { id: "today", label: "今天" },
      { id: "nextPeriod", icon: "chevR", ariaLabel: nextLabel, title: nextLabel },
    ];
    title = input.dateLabel;
    tools = [{ id: "newAgenda", icon: "plus", label: "新建日程", variant: "primary", title: "新建一条日程（写入服务端）" }];
    if (input.agendaCompact) {
      /* 中等宽度：页内 PeriodSwitch 承担前后翻页与视角切换。 */
      lead = [];
    } else {
      toolSegments = {
        ariaLabel: "日程视角",
        items: [
          { id: "scale:day", label: "日", pressed: input.agendaView === "day" },
          { id: "scale:week", label: "周", pressed: input.agendaView === "week" },
          { id: "scale:month", label: "月", pressed: input.agendaView === "month" },
          { id: "scale:quadrant", label: "四象限", pressed: input.agendaView === "quadrant" },
        ],
      };
      search = { placeholder, value: input.searchQuery };
    }
  } else if (page === "fitness") {
    title = input.navLabel;
    tools = [
      {
        id: "fitness:start",
        icon: "plus",
        label: "开始训练",
        ariaLabel: "快速开始训练",
        variant: "primary",
        title: "自选动作开始力量训练",
      },
      {
        id: "fitness:run",
        icon: "activity",
        label: "去跑步",
        ariaLabel: "开始户外跑步",
        title: "开始户外跑步记录",
      },
      {
        id: "fitness:newCourse",
        icon: "book",
        label: "新建课程",
        ariaLabel: "创建课程模板",
        title: "新建训练课程模板",
      },
    ];
  } else if (page === "home") {
    /* 主页（占位）：这一版只占导航位，工具栏只留标题。
       没有搜索、没有动作——给它一份设置页的搜索条会让人以为这里有内容可查。 */
    title = input.navLabel;
  } else if (page === "ai") {
    /* 顶部只有两个入口：左设置、右历史记录搜索。没有会话切换。 */
    title = "AI";
    lead = [{ id: "aiSettings", icon: "gear", label: "设置", ariaLabel: "AI 设置", title: "AI 设置" }];
    tools = [{ id: "aiHistory", icon: "history", label: "历史", pressed: input.aiHistoryOpen, ariaLabel: "历史记录搜索", title: "历史记录搜索" }];
  } else if (page === "timer") {
    title = input.timerModeLabel;
    pills = [{ label: "锚点同步" }];
    tools = [
      timerPrimary(input.timerStatus),
      { id: "timer:skip", icon: "skip", label: "跳过", disabled: input.timerStatus === "idle", title: "跳过阶段" },
      { id: "timer:reset", icon: "reset", label: "重置", disabled: input.timerStatus === "idle", title: "重置" },
    ];
  } else if (page === "timetable") {
    const ttTab = input.timetableTab ?? "week";
    const examBadge =
      input.timetableExamCount && input.timetableExamCount > 0
        ? `考试 ${input.timetableExamCount}`
        : "考试";
    if (ttTab === "week") {
      lead = [
        { id: "timetable:prevWeek", icon: "chevL", ariaLabel: "上一周", title: "上一周" },
        { id: "timetable:currentWeek", label: "本周", title: "回到当前教学周" },
        { id: "timetable:nextWeek", icon: "chevR", ariaLabel: "下一周", title: "下一周" },
      ];
    }
    title = input.timetableTitle ?? "课表";
    toolSegments = {
      ariaLabel: "课表视图",
      items: [
        { id: "timetableTab:week", label: "周课表", pressed: ttTab === "week" },
        { id: "timetableTab:exams", label: examBadge, pressed: ttTab === "exams" },
        { id: "timetableTab:courses", label: "课程", pressed: ttTab === "courses" },
      ],
    };
    tools = [
      {
        id: "timetable:settings",
        icon: "gear",
        ariaLabel: "课表设置",
        title: "课表设置（时间校准 / 账号 / 自动同步）",
      },
      ...(input.timetableConnected
        ? [
            {
              id: "timetable:sync",
              icon: "sync" as const,
              label: input.timetableSyncing ? "同步中" : "同步",
              disabled: input.timetableSyncing === true,
              title: "从教务系统刷新课程与考试",
            },
            {
              id: "timetable:add",
              icon: "plus" as const,
              ariaLabel: "手动添加课程或考试",
              title: "手动添加课程或考试",
            },
          ]
        : [
            {
              id: "timetable:login",
              icon: "user" as const,
              label: "教务登录",
              variant: "primary" as const,
              title: "登录学校教务系统自动同步课程与考试",
            },
            {
              id: "timetable:add",
              icon: "plus" as const,
              ariaLabel: "手动添加课程或考试",
              title: "手动添加课程或考试",
            },
          ]),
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
    tools = [{ id: "installPlugin", icon: "plus", label: "安装插件", variant: "primary", title: "安装扩展模板或注册自定义插件清单" }];
  } else {
    title = input.settingTitleLabel;
    search = { placeholder, value: input.searchQuery };
  }

  if (narrow) {
    /* 手机端：搜索是日程页顶栏**左侧**的一颗键（最常用的入口放在拇指最容易按到的角）；
       其余页面的搜索收在各页自己的清单/历史里。 */
    search = undefined;
    toolSegments = undefined;
    pills = undefined;
    if (listMode) tools = [];
    else if (page === "agenda") {
      // 搜索在左，新建在右：两颗粒键分列标题两侧，中间留给日期。
      lead = [
        {
          id: "toggleMobileSearch",
          icon: "search",
          ariaLabel: placeholder,
          title: "搜索日程",
        },
      ];
      // 窄屏只画图标，所以必须给无障碍名：否则读屏与自动化都认不出这颗加号。
      tools = [
        {
          id: "newAgenda",
          icon: "plus",
          variant: "primary",
          ariaLabel: "新建日程",
          title: "新建一条日程（写入服务端）",
        },
      ];
    } else if (page === "ai") {
      tools = [{ id: "aiHistory", icon: "history", pressed: input.aiHistoryOpen, ariaLabel: "历史记录搜索" }];
    } else if (page === "fitness") {
      // 运动主页是一级标签页：顶栏右侧放「历史统计」与「快速开始」两颗圆键，不挂返回胶囊。
      lead = [];
      title = input.navLabel;
      tools = [
        {
          id: "fitness:stats",
          icon: "chart",
          ariaLabel: "打开训练统计",
          title: "历史统计",
        },
        {
          id: "fitness:start",
          icon: "plus",
          variant: "primary",
          ariaLabel: "快速开始训练",
          title: "开始训练",
        },
      ];
    } else if (page === "home") {
      // 占位页：顶栏只剩标题，没有动作。
      tools = [];
    } else if (page === "timetable") {
      // 左侧一颗齿轮（课表设置），右侧同步 + 新建。窄屏键统一 38pt（METRICS.narrowKey）。
      lead = [
        {
          id: "timetable:settings",
          icon: "gear",
          ariaLabel: "课表设置",
          title: "课表设置",
        },
      ];
      title = "课表";
      tools = input.timetableConnected
        ? [
            {
              id: "timetable:sync",
              icon: "sync",
              disabled: input.timetableSyncing === true,
              ariaLabel: "同步课表与考试",
              title: "同步课表与考试",
            },
            {
              id: "timetable:add",
              icon: "plus",
              variant: "primary",
              ariaLabel: "添加课程或考试",
              title: "添加课程或考试",
            },
          ]
        : [
            {
              id: "timetable:login",
              icon: "user",
              variant: "primary",
              ariaLabel: "教务登录",
              title: "教务登录",
            },
            {
              id: "timetable:add",
              icon: "plus",
              ariaLabel: "添加课程或考试",
              title: "添加课程或考试",
            },
          ];
    } else if (page === "plugins") {
      lead = [];
      leadSegments = undefined;
      tools = [{ id: "installPlugin", icon: "plus", variant: "primary", ariaLabel: "安装插件", title: "安装扩展模板或注册自定义插件清单" }];
    } else if (page === "settings") {
      tools = [];
    } else {
      tools = [
        { ...timerPrimary(input.timerStatus), label: undefined },
        { id: "timer:reset", icon: "reset", disabled: input.timerStatus === "idle", ariaLabel: "重置" },
      ];
    }
  }

  /* 详情屏返回胶囊：桌面不生成；AI 是会话根，也不需要返回。
     窄屏日程同理：它的根屏就是视角页，清单屏只在搜索时出现，没有可返回的父屏。 */
  const back: ToolbarButtonView[] =
    listMode ||
    !narrow ||
    page === "ai" ||
    page === "agenda" ||
    page === "fitness" ||
    page === "home" ||
    page === "timetable"
      ? []
      : [
          {
            id: "backToList",
            icon: "chevL",
            label: input.backLabel ?? input.navLabel,
            variant: "back",
          },
        ];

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

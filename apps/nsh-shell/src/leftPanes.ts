// 左二栏注册表：每一页在这里登记自己的左二栏，壳只按登记渲染。
//
// 之前 `App` 里只剩一条「番茄钟 → 安排面板、课表 → 课表列、**其它一律日程浏览**」的三元式，
// 于是插件 / 设置 / 运动 / 营养的左二栏全被日程的「浏览」列顶掉：它们各自在 `demoList`
// 里明明都有列表投影（标题、计数、行、选中态、搜索），界面上却一条也看不到——
// 插件页连「换一个插件」的入口都没有，用户只能在浏览列里翻日历。
//
// 现在「哪一页用哪一种左二栏」收成一张表：页面显式登记；没登记的页面拿到**自己的**
// 列表（同一份 `demoList` 投影），而不是借用别人的列。新增根级页面漏登记时，
// `tests/left-pane.test.mjs` 会点名——不再靠读一遍 6000 行的 App 去发现。

export type ShellLeftPaneKind =
  /** 页面自己的 `ListPane`：`demoList` 投影的标题 / 计数 / 行 / 选中态 / 搜索。 */
  | "list"
  /** 日程的浏览列（`BrowsePane`）：日期轴 + 当天条目，常驻左二栏。 */
  | "browse"
  /** 番茄钟的「安排专注」面板（`FocusPlanSheet` 的 `variant="column"`）。 */
  | "plan"
  /** 课表的学期 / 周 / 课程 / 考试列（`TimetableListPane`）。 */
  | "timetable"
  /** 这一页不占左二栏，整列让给主内容区（AI 单会话面、AI 控制中心）。 */
  | "none";

/**
 * 页面 id → 左二栏。
 *
 * 键就是路由表里的 page id（`routeTable.pageForRoute` 的产物），`plugin:<id>` 这种
 * 带参数的形式走前缀规则，不在这里逐条列。
 */
export const LEFT_PANE_REGISTRY: Readonly<Record<string, ShellLeftPaneKind>> = {
  // 主页（占位）：还没有自己的内容，先不占左二栏——占一列空白比不占更像故障。
  home: "none",
  // 日程：浏览列常驻左二栏（日期轴 + 当天条目）。窄屏那条路走内容区的 `fill`，
  // 由 App 直接判 `agendaView === "browse"`，不经过这里。
  agenda: "browse",
  // 运动与它的两个二级页：按时间倒序的记录清单。
  fitness: "list",
  "fitness-all": "list",
  "fitness-stats": "list",
  // 营养：餐次清单。
  nutrition: "list",
  // AI 只有一个会话面：会话占满左二栏 + 主内容两列。
  ai: "none",
  // 全部历史合成页：整页时间线，不占左二栏。
  "ai-history": "none",
  // AI 控制中心自带三个分区页签，不需要再占一列。
  "ai-settings": "none",
  // 服务商详情是三级页：表单式详情，整列让给内容（与 AI 控制中心同一种处理）。
  "ai-provider": "none",
  // 番茄钟：左二栏就是「安排专注」面板本身。
  timer: "plan",
  // 课表：学期 / 周 / 课程 / 考试列。
  timetable: "timetable",
  // 课表设置是二级页：不占左二栏，整列让给表单（与 AI 控制中心同一种处理）。
  "timetable-settings": "none",
  // 插件：插件清单（全部 / 活跃 / 未激活 + 搜索 + 选中态）。
  plugins: "list",
  // 设置：设置项清单，主内容区是选中项的详情。
  settings: "list",
  // 遗留演示页（导航里已不出现）：内容区自己就是全部，不占左二栏。
  "demo-timetable": "none",
  "demo-nutrition": "none",
};

/** 明细页的 page id 前缀：`plugin:<pluginId>`，左二栏是该插件自己的条目清单。 */
const PLUGIN_SURFACE_PREFIX = "plugin:";

/**
 * 某一页的左二栏。
 *
 * 未登记的页面落到 `"list"`：拿自己的列表。缺投影时 `demoList` 会如实写「缺投影」，
 * 而不是像以前那样安静地显示日程日历，让人以为「列表是好的、只是内容不对」。
 */
export function leftPaneFor(page: string): ShellLeftPaneKind {
  if (page.startsWith(PLUGIN_SURFACE_PREFIX)) return "list";
  return LEFT_PANE_REGISTRY[page] ?? "list";
}

/** 某一页是否有列表投影（左二栏 / 窄屏列表屏）。`none` 表示整页直出内容，绝不该落进列表屏。 */
export function hasListPane(page: string): boolean {
  return leftPaneFor(page) !== "none";
}

/** 已登记的页面 id（测试用来对照路由表，检查没有页面漏登记）。 */
export function registeredLeftPanePages(): readonly string[] {
  return Object.keys(LEFT_PANE_REGISTRY);
}

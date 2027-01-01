// 页面壳注册表守门：新增一页必须在这里登记（标题栏 / 返回键 / 底栏 / 主内容区都靠它）。
//
// 以前这些是散落的 if 链：`src/toolbar.ts` 里按 `page === "..."` 分叉、`App.tsx` 里两条
// 硬编码的返回（ai-settings → ai、timetable-settings → timetable）。漏改一处不会报错，
// 只会在某条路径上返回错页面——所以这里把「必须做到的几件事」钉住。
//
// 与 `tests/left-pane.test.mjs` 同一套路：注册表 + 交叉校验 + 点名漏登记。

import assert from "node:assert/strict";
import { test } from "node:test";

import { LEFT_PANE_REGISTRY, registeredLeftPanePages } from "../src/leftPanes.ts";
import { detailPath, pageForRoute, parseRoute, rootPath } from "../src/routeTable.ts";
import {
  PAGE_SHELLS,
  activeTabFor,
  hideSyncWhenCramped,
  initialPaneFor,
  isSubPage,
  registeredShellPages,
  renderModeFor,
  resolveShell,
  searchDrivesPane,
  shellBackLabel,
} from "../src/shell/registry.ts";
import { createPageStack, planShellBack, syncPageStack } from "../src/shell/pageStack.ts";
import { buildToolbarView } from "../src/toolbar.ts";

/** 一级页（`/名字`）。与 routeTable 的根路径、leftPanes 的注册表对齐。 */
const ROOT_PAGES = [
  "home",
  "agenda",
  "fitness",
  "fitness-all",
  "fitness-stats",
  "nutrition",
  "ai",
  "ai-settings",
  "timer",
  "timetable",
  "timetable-settings",
  "plugins",
  "settings",
];

/**
 * 二级页：父页 + 返回键语义。
 *
 * `fitness-stats` 是 `pane`：它的根屏就是内容页（窄屏直接给统计），返回键把人送到
 * 历史训练清单（自己的清单屏），而不是回父页——那样看起来就是「点了没反应」。
 */
const HIERARCHY_PAGES = {
  "fitness-all": { parent: "fitness", back: "hierarchy", depth: 2 },
  "fitness-stats": { parent: "fitness", back: "pane", depth: 2 },
  "ai-settings": { parent: "ai", back: "hierarchy", depth: 2 },
  "timetable-settings": { parent: "timetable", back: "hierarchy", depth: 2 },
  // 三层：设置 → AI 控制中心 → 服务商详情。
  "ai-provider": { parent: "ai-settings", back: "hierarchy", depth: 3 },
};

/**
 * 页面在路由表里的规范路径。
 *
 * 详情页（`ai-provider`）没有「根路径」：它必须带一个 id，所以走 `detailPath`。
 * 给一条示例 id 就够——路由解析只关心形状。
 */
function canonicalPath(page) {
  if (page === "ai-provider") return detailPath("ai-settings", "sample");
  return rootPath(page);
}

test("每个路由页面都登记了页面壳", () => {
  const pages = [...ROOT_PAGES, ...Object.keys(HIERARCHY_PAGES)];
  for (const page of pages) {
    assert.ok(PAGE_SHELLS[page] !== undefined, `页面 ${page} 没有在 src/shell/registry.ts 登记`);
    // 路由表解析出来的 page id 必须与登记表对齐（写错 id 等于没登记）。
    assert.equal(
      pageForRoute(parseRoute(canonicalPath(page))),
      page,
      `${page} 的路由 id 与登记表不一致`,
    );
  }
  // 三层页面的路径形状：`/ai/settings/providers/:id`。
  assert.equal(detailPath("ai-settings", "openai"), "/ai/settings/providers/openai");
  assert.equal(parseRoute("/ai/settings/providers/openai").params.providerId, "openai");
});

test("左二栏登记过的页面，页面壳也必须登记（两张表不许打架）", () => {
  const shellPages = new Set(registeredShellPages());
  const missing = registeredLeftPanePages().filter((page) => !shellPages.has(page));
  assert.deepEqual(missing, [], `这些页面有左二栏却没有页面壳：${missing.join("、")}`);
  // 反向：登记了壳的页面也必须能说出左二栏（`leftPanes.ts` 有兜底，这里只查根级页）。
  for (const page of ROOT_PAGES) {
    assert.ok(LEFT_PANE_REGISTRY[page] !== undefined, `页面 ${page} 没有登记左二栏`);
  }
});

test("二级页都声明了父页，父页本身是一级页", () => {
  for (const [page, expected] of Object.entries(HIERARCHY_PAGES)) {
    const shell = PAGE_SHELLS[page];
    assert.equal(shell.kind, "sub", `${page} 应该是二级页`);
    assert.equal(shell.parent, expected.parent, `${page} 的父页应该是 ${expected.parent}`);
    assert.ok(PAGE_SHELLS[expected.parent] !== undefined, `${page} 的父页 ${expected.parent} 必须已登记`);
    assert.equal(shell.chrome.back, expected.back, `${page} 的返回键语义不对`);
    assert.equal(shell.backLabel, PAGE_SHELLS[expected.parent].title, `${page} 的返回胶囊应写父页名字`);
  }
});

test("父链不成环，且插件明细挂在插件清单下", () => {
  for (const page of registeredShellPages()) {
    const seen = new Set([page]);
    let cursor = PAGE_SHELLS[page].parent;
    while (cursor !== undefined) {
      assert.equal(seen.has(cursor), false, `页面壳的 parent 成环：${[...seen].join(" → ")} → ${cursor}`);
      seen.add(cursor);
      const parent = PAGE_SHELLS[cursor];
      assert.ok(parent !== undefined, `${page} 的父页 ${cursor} 没有登记`);
      cursor = parent.parent;
    }
  }
  assert.equal(resolveShell("plugin:counter").parent, "plugins", "插件明细的父页应是插件清单");
  assert.equal(isSubPage("plugin:counter"), true, "插件明细是二级页");
});

test("导航高亮：二级页高亮它的一级页", () => {
  for (const [page, expected] of Object.entries(HIERARCHY_PAGES)) {
    assert.equal(activeTabFor(page), expected.parent, `${page} 的导航高亮应是 ${expected.parent}`);
  }
  assert.equal(activeTabFor("agenda"), "agenda", "一级页高亮自己");
});

test("返回胶囊的文案：显式父页名优先，插件明细写自己", () => {
  assert.equal(shellBackLabel("ai-settings", "AI 控制中心"), "AI");
  assert.equal(shellBackLabel("timetable-settings", "课表设置"), "课表");
  assert.equal(shellBackLabel("plugin:counter", "计数器"), "计数器");
  // 第三层写第二层的名字，第二层写第一层的名字。
  assert.equal(shellBackLabel("ai-provider", "服务商详情"), "AI 控制中心");
});

test("每个登记的页面都有一套标题栏 builder（宽屏 + 可选窄屏覆盖）", () => {
  for (const [page, shell] of Object.entries(PAGE_SHELLS)) {
    assert.equal(typeof shell.toolbar.wide, "function", `${page} 缺少宽屏标题栏 builder`);
    const draft = shell.toolbar.wide(
      {
        page,
        pane: "content",
        narrow: false,
        navLabel: "页名",
        dateLabel: "12月14日 周一",
        agendaView: "day",
        agendaCompact: false,
        searchQuery: "",
        mobileSearchOpen: false,
        aiHistoryOpen: false,
        timerStatus: "idle",
        timerModeLabel: "专注",
        pluginTitleLabel: "插件",
        pluginFilter: "all",
      },
      { placeholder: "" },
    );
    assert.equal(typeof draft.title, "string", `${page} 的标题栏没有标题`);
  }
});

test("番茄钟走标准页面壳：标题栏可见，动作由注册表提供", () => {
  const shell = PAGE_SHELLS.timer;
  assert.equal(shell.chrome.titleBar, true, "番茄钟必须使用标准标题栏");
  assert.equal(shell.chrome.narrowPaddingTop, undefined, "窄屏内容让出标准悬浮顶栏高度");
  const input = {
    page: "timer",
    pane: "content",
    narrow: true,
    navLabel: "番茄钟",
    dateLabel: "12月14日 周一",
    agendaView: "day",
    agendaCompact: false,
    searchQuery: "",
    mobileSearchOpen: false,
    aiHistoryOpen: false,
    timerStatus: "running",
    timerModeLabel: "专注",
    timerSoundOn: true,
    pluginTitleLabel: "插件",
    pluginFilter: "all",
  };
  const wide = shell.toolbar.wide(input, { placeholder: "" });
  assert.equal(wide.title, "番茄钟");
  assert.ok(wide.tools.some((tool) => tool.id === "timer:sound"));
  assert.ok(wide.tools.some((tool) => tool.id === "timer:immersive"));
  const narrow = { ...wide, ...(shell.toolbar.narrow?.(input, { placeholder: "" }) ?? {}) };
  assert.equal(narrow.title, "番茄钟");
  assert.ok(narrow.lead.some((tool) => tool.id === "timer:sound"));
  assert.ok(narrow.lead.some((tool) => tool.id === "timer:immersive"));
  assert.ok(!narrow.tools.some((tool) => tool.id === "timer:start"), "页面主卡保留唯一主 CTA，标题栏不重复开始键");
});

test("AI 页走标准页面壳：标题栏与动作按舞台层切换", () => {
  const homeShell = PAGE_SHELLS.ai;
  const historyShell = PAGE_SHELLS["ai-history"];
  assert.equal(homeShell.chrome.titleBar, true, "AI 主页必须使用标准标题栏");
  assert.equal(historyShell.chrome.titleBar, true, "全部历史也必须使用标准标题栏");
  assert.equal(historyShell.chrome.back, "hierarchy", "全部历史是 AI 的二级页，返回 AI");
  const base = {
    pane: "content",
    narrow: false,
    navLabel: "AI",
    dateLabel: "12月14日 周一",
    agendaView: "day",
    agendaCompact: false,
    searchQuery: "",
    mobileSearchOpen: false,
    aiHistoryOpen: false,
    timerStatus: "idle",
    timerModeLabel: "专注",
    pluginTitleLabel: "插件",
    pluginFilter: "all",
  };
  const home = homeShell.toolbar.wide({ ...base, page: "ai", ai: { mode: "home" } }, { placeholder: "" });
  assert.equal(home.title, "AI");
  assert.ok(home.lead.some((button) => button.id === "aiSettings"));
  assert.ok(home.tools.some((button) => button.id === "aiHistory"));
  const chat = homeShell.toolbar.wide(
    { ...base, page: "ai", ai: { mode: "chat", chatTitle: "写架构文档" } },
    { placeholder: "" },
  );
  assert.equal(chat.title, "写架构文档");
  assert.ok(chat.lead.some((button) => button.id === "chat-page-back"));
  assert.ok(chat.tools.some((button) => button.id === "chat-branch-tree-open"));
  const history = historyShell.toolbar.wide(
    { ...base, page: "ai-history", navLabel: "全部历史", ai: { mode: "history", hasBoundConversation: true } },
    { placeholder: "" },
  );
  assert.equal(history.title, "全部历史");
  assert.ok(history.tools.some((button) => button.id === "history-open-bound-chat"));
  assert.ok(history.tools.some((button) => button.id === "history-new-session"));
  // 全部历史路由进入单会话时只保留舞台的「返回上一层」，不叠加路由返回胶囊。
  for (const narrow of [false, true]) {
    const view = buildToolbarView({
      ...base,
      page: "ai-history",
      narrow,
      navLabel: "全部历史",
      ai: { mode: "chat", chatTitle: "写架构文档" },
    });
    assert.equal(view.title, "写架构文档");
    assert.deepEqual(view.lead.map((button) => button.id), ["chat-page-back"]);
  }
});

test("未登记的页面拿到中立兜底壳，绝不借用别人的标题栏", () => {
  const shell = resolveShell("no-such-page");
  assert.equal(shell.id, "no-such-page");
  assert.ok(!Object.values(PAGE_SHELLS).includes(shell), "兜底壳不应是任何已登记页面");
  // 兜底壳没有返回目标可指，返回键回落成「回本页根路由」而不是猜一个页面。
  const stack = createPageStack({ page: "no-such-page", path: "/no-such-page" });
  assert.deepEqual(planShellBack("no-such-page", stack), { kind: "root" });
});

test("返回键：一级页没有可回的地方，二级页逐级回父页", () => {
  for (const page of ROOT_PAGES) {
    if (page === "plugins" || page === "settings" || page === "nutrition") continue;
    const shell = PAGE_SHELLS[page];
    if (shell.chrome.back !== "none") continue;
    const stack = createPageStack({ page, path: rootPath(page) });
    assert.equal(planShellBack(page, stack), null, `${page} 是根屏，不该有返回键`);
  }

  // mainPage → settingPage → modelSettingPage 的逐级返回。
  let stack = createPageStack({ page: "ai", path: "/ai" });
  stack = syncPageStack(stack, { page: "ai-settings", path: "/ai/settings" });
  assert.deepEqual(planShellBack("ai-settings", stack), { kind: "hierarchy", page: "ai" });

  // 深链直达（栈里只有这一页）：靠注册表声明的父页。
  const cold = createPageStack({ page: "ai-settings", path: "/ai/settings" });
  assert.deepEqual(planShellBack("ai-settings", cold), { kind: "hierarchy", page: "ai" });
});

/* ── Wave A：壳外残留的「页面名判断」已搬进注册表（`chrome.pane` / `searchDrivesPane` /
   `hideSyncWhenCramped` / `render`）。下面逐条钉住它替代了哪些旧枚举。 ── */

test("窄屏落哪一屏：注册表字段与旧枚举等价", () => {
  // 旧的 `applyRoute` 枚举：这些页面在窄屏必须直出内容页。
  const narrowContent = [
    "agenda",
    "fitness",
    "fitness-stats",
    "nutrition",
    "timer",
    "timetable",
  ];
  for (const page of ROOT_PAGES) {
    const hasList = LEFT_PANE_REGISTRY[page] !== "none";
    const decided = initialPaneFor(page, { narrow: true, hasList, hasDetail: false });
    const expected = !hasList || narrowContent.includes(page) ? "content" : "list";
    assert.equal(decided, expected, `窄屏 ${page} 的初始屏不对`);
  }
  // 窄屏宽屏都要直出内容页的：没有清单投影，或注册表写了 `pane: "content"`。
  assert.equal(initialPaneFor("not-found", { narrow: false, hasList: true, hasDetail: false }), "content");
  // 深链进详情：直接给内容页。
  assert.equal(initialPaneFor("agenda", { narrow: false, hasList: true, hasDetail: true }), "content");
  // 宽屏有清单投影的页面仍落清单屏。
  assert.equal(initialPaneFor("agenda", { narrow: false, hasList: true, hasDetail: false }), "list");
  // 二级页的窄屏落点也由父页那条登记决定。
  assert.equal(initialPaneFor("fitness-stats", { narrow: true, hasList: true, hasDetail: false }), "content");
  assert.equal(initialPaneFor("ai-settings", { narrow: true, hasList: false, hasDetail: false }), "content");
  // 插件明细：从注册表前缀规则拿到 `narrow-content`。
  assert.equal(initialPaneFor("plugin:counter", { narrow: true, hasList: true, hasDetail: false }), "content");
});

test("搜索键与清单屏联动：只有日程与统计", () => {
  assert.equal(searchDrivesPane("agenda"), true);
  assert.equal(searchDrivesPane("fitness-stats"), true);
  for (const page of ["fitness", "timetable", "plugins", "settings", "ai", "timer"]) {
    assert.equal(searchDrivesPane(page), false, `${page} 不该把搜索键绑到清单屏上`);
  }
});

test("挤窄时让出同步胶囊：只有日程与课表", () => {
  assert.equal(hideSyncWhenCramped("agenda"), true);
  assert.equal(hideSyncWhenCramped("timetable"), true);
  for (const page of ["fitness", "plugins", "settings", "ai"]) {
    assert.equal(hideSyncWhenCramped(page), false, `${page} 的标题栏没有挤满，别让掉同步胶囊`);
  }
});

test("真页面 vs 宿主特例：render 决定走不走 RoutesView", () => {
  const routePages = ROOT_PAGES.filter((page) => renderModeFor(page) === "route");
  for (const page of ["agenda", "fitness", "fitness-all", "fitness-stats", "ai", "ai-settings", "timer", "timetable", "timetable-settings", "plugins", "settings"]) {
    assert.equal(renderModeFor(page), "route", `${page} 应该是走路由的真页面`);
    assert.ok(routePages.includes(page), `${page} 没被算成路由页`);
  }
  // 主页已经走路由（内容仍是占位）；演示页、插件明细面、未匹配路由仍由宿主直出。
  assert.equal(renderModeFor("home"), "route", "主页应该和别的页面一样走路由出口");
  for (const page of ["demo-timetable", "demo-nutrition", "not-found", "plugin:counter", "no-such-page"]) {
    assert.equal(renderModeFor(page), "custom", `${page} 应该由宿主特例渲染`);
  }
});


// 左二栏的注册表：每一页必须登记自己的左二栏，不许借用别人的。
//
// 这次的问题就是「兜底」写错了地方：`App` 里那条三元式的最后一段是「其它一律日程浏览」，
// 于是插件页的左二栏显示的是日程日历——插件的清单明明在 `demoList` 里投影好了，
// 界面上一条也看不到，用户连「换一个插件」都点不到。
//
// 这几条断言把「哪一页用哪一种左二栏」钉住，新增根级页面漏登记会被点名。

import assert from "node:assert/strict";
import { test } from "node:test";

import { LEFT_PANE_REGISTRY, hasListPane, leftPaneFor, registeredLeftPanePages } from "../src/leftPanes.ts";
import { detailPath, pageForRoute, parseRoute, rootPath } from "../src/routeTable.ts";

/** 根级页面（`/名字`）。与 `routeTable.ROOT_PATHS` 对齐。 */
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
  "plugins",
  "settings",
];

test("每个根级页面都登记了左二栏", () => {
  for (const page of ROOT_PAGES) {
    assert.ok(
      page in LEFT_PANE_REGISTRY,
      `页面「${page}」没有登记左二栏：请到 src/leftPanes.ts 里写明它该用哪一列`,
    );
  }
});

/**
 * 详情页（必须带 id 的页面）没有「根路径」，走 `detailPath` 拿一条示例路径。
 * 新增这类页面时在这里登记它的父页即可，别的页面仍然走 `rootPath`。
 */
const DETAIL_PAGE_PARENTS = { "ai-provider": "ai-settings" };

test("登记的页面都是真路由：路径能原路解析回自己", () => {
  for (const page of registeredLeftPanePages()) {
    const detailParent = DETAIL_PAGE_PARENTS[page];
    const path = detailParent === undefined ? rootPath(page) : detailPath(detailParent, "sample");
    const location = parseRoute(path);
    assert.equal(
      pageForRoute(location),
      page,
      `左二栏注册表里的「${page}」不是可达页面：${path} → ${pageForRoute(location)}`,
    );
  }
});

test("插件页拿到的是插件清单，不是日程的浏览列", () => {
  // 回归：这就是用户截图里那件事——插件页左二栏是一条一条日期。
  assert.equal(leftPaneFor("plugins"), "list");
});

test("其余有自己列表的页面也各拿各的，没有被浏览列顶掉", () => {
  for (const page of [
    "settings",
    "fitness",
    "fitness-all",
    "fitness-stats",
    "nutrition",
    "plugin:rein.fitness",
  ]) {
    assert.equal(leftPaneFor(page), "list", `页面「${page}」的左二栏应该拿自己的列表`);
  }
});

test("只有日程页用浏览列", () => {
  const browse = registeredLeftPanePages().filter((page) => leftPaneFor(page) === "browse");
  assert.deepEqual(browse, ["agenda"]);
});

test("番茄钟 / 课表 / AI 各自的特例还在", () => {
  assert.equal(leftPaneFor("timer"), "plan");
  assert.equal(leftPaneFor("timetable"), "timetable");
  assert.equal(leftPaneFor("ai"), "none");
  assert.equal(leftPaneFor("ai-settings"), "none");
  assert.equal(hasListPane("ai"), false);
  assert.equal(hasListPane("ai-settings"), false);
  assert.equal(hasListPane("timetable-settings"), false);
  assert.equal(hasListPane("home"), false);
  assert.equal(hasListPane("settings"), true);
});

test("没登记的页面落到自己的列表，而不是别人的浏览列", () => {
  // 新增页面在登记之前，界面显示「缺投影」，而不是安静地变成日程日历。
  assert.equal(leftPaneFor("brand-new-page"), "list");
  assert.equal(leftPaneFor("plugin:rein.some-new-plugin"), "list");
});

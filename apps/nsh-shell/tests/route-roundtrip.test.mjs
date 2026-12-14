// 路由必须能「原路返回」：`rootPath(page)` 生成的路径，解析回来还得是同一个 page。
//
// 这条不变量之前没人守，结果是 `/fitness/all` 能进、内容区却落到别的页面。
// 手写修复一次不算修好——加测试，让每个页面都过一次往返。

import assert from "node:assert/strict";
import { test } from "node:test";

import { detailPath, pageForRoute, parseRoute, rootPath } from "../src/routeTable.ts";

/** 所有「根级」页面：它们的 URL 就是 `/名字`。 */
const ROOT_PAGES = [
  "agenda",
  "fitness",
  "fitness-all",
  "fitness-stats",
  "nutrition",
  "ai",
  "timer",
  "timetable",
  "plugins",
  "settings",
];

test("每个根级页面的路径都能解析回自己", () => {
  for (const page of ROOT_PAGES) {
    const path = rootPath(page);
    const location = parseRoute(path);
    assert.equal(
      pageForRoute(location),
      page,
      `${page} → ${path} → ${location.name} → ${pageForRoute(location)}`,
    );
    assert.equal(location.path, path, `${page} 的路径被改写了`);
  }
});

test("二级路径不会被子路径前缀吞掉", () => {
  // `/fitness/all` 必须在 `/fitness` 之前匹配，否则二级页永远进不去。
  assert.equal(parseRoute("/fitness/all").name, "fitness-all");
  assert.equal(parseRoute("/fitness/stats").name, "fitness-stats");
  assert.equal(parseRoute("/fitness/stats/").name, "fitness-stats");
  assert.equal(parseRoute("/fitness").name, "fitness");
  // 尾斜杠要被视作同一个路由。
  assert.equal(parseRoute("/fitness/all/").name, "fitness-all");
  assert.equal(parseRoute("/fitness/").name, "fitness");
  assert.equal(parseRoute("/timetable/exams").name, "timetable");
  assert.equal(parseRoute("/timetable/exams").params.tab, "exams");
  assert.equal(parseRoute("/timetable/courses").params.tab, "courses");
  assert.equal(parseRoute("/timetable/course/42").name, "timetable");
  assert.equal(parseRoute("/timetable/course/42").params.courseId, "42");
});

test("详情路由解析出参数并回到所属页面", () => {
  const cases = [
    ["/agenda/items/ent_01", "agenda-item", "agenda", { itemId: "ent_01" }],
    ["/timer/presets/preset-1", "timer-preset", "timer", { presetId: "preset-1" }],
    ["/plugins/rein.fitness", "plugin", "plugins", { pluginId: "rein.fitness" }],
    ["/settings/sections/account", "setting", "settings", { sectionId: "account" }],
  ];
  for (const [path, name, page, params] of cases) {
    const location = parseRoute(path);
    assert.equal(location.name, name, `${path} 的路由名`);
    assert.equal(pageForRoute(location), page, `${path} 应归属 ${page}`);
    assert.deepEqual({ ...location.params }, params, `${path} 的参数`);
  }
});

test("detailPath 生成的路径能解析回同一个详情", () => {
  const cases = [
    ["agenda", "ent_01", "agenda-item", "itemId"],
    ["timer", "preset-1", "timer-preset", "presetId"],
    ["plugins", "rein.fitness", "plugin", "pluginId"],
    ["settings", "account", "setting", "sectionId"],
  ];
  for (const [page, id, name, key] of cases) {
    const path = detailPath(page, id);
    const location = parseRoute(path);
    assert.equal(location.name, name, `${page}/${id} → ${path} 解析成 ${location.name}`);
    assert.equal(location.params[key], id, `${path} 的参数 ${key}`);
  }
});

test("未知路径落到 not-found，而不是随便某个页面", () => {
  const location = parseRoute("/nope");
  assert.equal(location.name, "not-found");
  assert.equal(pageForRoute(location), "not-found");
});

test("路径带 query 或 hash 时仍按路径匹配", () => {
  assert.equal(parseRoute("/fitness/all?tab=1").name, "fitness-all");
  assert.equal(parseRoute("/fitness#top").name, "fitness");
});

test("rootPath 对每个页面都返回以斜杠开头的路径", () => {
  for (const page of ROOT_PAGES) {
    const path = rootPath(page);
    assert.ok(path.startsWith("/"), `${page} → ${path} 不是绝对路径`);
  }
});

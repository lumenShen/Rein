import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  applyLocalPluginPatch,
  defaultManagedPlugins,
  extraPluginNavItems,
  filterAgendaItemsByPlugins,
  installLocalPlugin,
  isAiDockVisible,
  isCoreNavItemVisible,
  pageIdForPluginRoute,
  sanitizeManagedPlugin,
  sanitizeManagedPlugins,
} = await import("../src/lib/plugins/index.ts");
const { pageForRoute, parseRoute, rootPath } = await import("../src/routeTable.ts");

test("插件开关与配置实时控制导航入口、AiDock 与日程投影", () => {
  const initial = defaultManagedPlugins();
  assert.equal(initial.length, 5);
  assert.equal(isCoreNavItemVisible("fitness", initial), true);
  assert.equal(isCoreNavItemVisible("timetable", initial), true);
  assert.equal(isAiDockVisible(initial), true);
  // 课表已升级为一级核心工作区入口，不占用动态扩展槽位
  assert.equal(extraPluginNavItems(initial).length, 0);

  // 停用运动插件：导航入口消失，且日程中 rein.fitness 条目被过滤
  const disabledFitness = applyLocalPluginPatch(initial, "rein.fitness", { enabled: false });
  assert.equal(isCoreNavItemVisible("fitness", disabledFitness), false);

  const items = [
    { id: "1", source: "rein.agenda" },
    { id: "2", source: "rein.fitness" },
    { id: "3", source: "rein.timetable" },
  ];
  const filtered = filterAgendaItemsByPlugins(items, disabledFitness);
  assert.deepEqual(
    filtered.map((i) => i.id),
    ["1", "3"],
  );

  // 关闭 AI 底部常驻输入栏配置：AiDock 隐藏
  const hideDock = applyLocalPluginPatch(initial, "rein.ai-chat", {
    config: { show_dock: false },
  });
  assert.equal(isAiDockVisible(hideDock), false);

  // 关闭课表导航入口：核心导航项隐藏；路由解析仍稳定指向一级页 timetable
  const hideTimetable = applyLocalPluginPatch(initial, "rein.timetable", {
    config: { show_in_nav: false },
  });
  assert.equal(isCoreNavItemVisible("timetable", hideTimetable), false);
  assert.equal(pageIdForPluginRoute("/timetable", initial), "timetable");
  assert.equal(pageIdForPluginRoute("/timetable/exams", initial), "timetable");
});

test("安装自定义扩展插件后自动挂载导航与路由往返", () => {
  const initial = defaultManagedPlugins();
  const res = installLocalPlugin(initial, {
    manifest: {
      id: "rein.habits",
      version: "1.0.0",
      host_api: 1,
      min_app_version: "2.0.0",
      entry: "ui/App.tsx",
      platforms: ["web", "windows", "android"],
      capabilities: ["agenda.project", "plugin.data.read"],
      routes: [{ path: "/habits", platforms: ["web", "windows", "android"] }],
      sync_streams: ["habits"],
    },
    name: "习惯打卡",
    icon: "calendar",
  });
  assert.equal(res.ok, true);
  if (!res.ok) return;

  const extras = extraPluginNavItems(res.plugins);
  assert.equal(extras.some((item) => item.id === "plugin:rein.habits"), true);

  const path = rootPath("plugin:rein.habits");
  assert.equal(path, "/plugin-view/rein.habits");
  const parsed = parseRoute(path);
  assert.equal(parsed.name, "plugin-view");
  assert.equal(pageForRoute(parsed), "plugin:rein.habits");
});

test("畸形插件数据被清洗，导航/日程投影/插件页不会因此抛错", () => {
  assert.deepEqual(sanitizeManagedPlugins(null), []);
  assert.deepEqual(sanitizeManagedPlugins("not-an-array"), []);
  assert.equal(sanitizeManagedPlugin(null), null);
  assert.equal(sanitizeManagedPlugin({ states: {} }), null);

  const plugins = sanitizeManagedPlugins([
    null,
    42,
    "junk",
    { id: "rein.broken" },
    {
      id: "rein.bad",
      name: 123,
      states: "nope",
      capabilities: "x",
      slots: [null, { kind: "nav_entry" }, { id: "s1", kind: "unknown_kind" }, { id: "s2", kind: "nav_entry" }],
      config_schema: [null, { key: 3 }, { key: "show_in_nav", kind: "weird" }],
      config: 7,
      routes: "x",
      platforms: [1, "windows"],
      icon: "not-an-icon",
    },
    { id: "rein.dup", states: { installed: true, enabled: true, entitled: true, supported: true } },
    { id: "rein.dup", states: { installed: true, enabled: true, entitled: true, supported: true } },
  ]);

  assert.equal(plugins.length, 3);
  assert.deepEqual(
    plugins.map((plugin) => plugin.id),
    ["rein.broken", "rein.bad", "rein.dup"],
  );

  const broken = plugins[0];
  assert.equal(broken.name, "rein.broken");
  assert.equal(broken.active, false);
  assert.deepEqual(broken.capabilities, []);
  assert.deepEqual(broken.slots, []);
  assert.deepEqual(broken.routes, []);
  assert.deepEqual(broken.config, {});

  const bad = plugins[1];
  assert.equal(bad.name, "rein.bad");
  assert.equal(bad.icon, "plugin");
  assert.deepEqual(bad.platforms, ["windows"]);
  assert.deepEqual(bad.slots.map((slot) => slot.id), ["s2"]);
  assert.equal(bad.slots[0].kind, "nav_entry");
  assert.equal(bad.config_schema.length, 1);
  assert.equal(bad.config_schema[0].kind, "string");

  // 下游视图投影在清洗后的数据上照常工作，不会因缺数组/缺对象抛错。
  const items = [
    { id: "1", source: "rein.broken" },
    { id: "2", source: "rein.bad" },
  ];
  assert.deepEqual(
    filterAgendaItemsByPlugins(items, plugins).map((item) => item.id),
    ["1", "2"],
  );
  assert.deepEqual(extraPluginNavItems(plugins), []);
  assert.equal(isCoreNavItemVisible("fitness", plugins), true);
  assert.equal(isAiDockVisible(plugins), true);
});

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

const { createRouter } = await import("../src/router.ts");
const { detailPath, pageForRoute, parseRoute, rootPath } = await import("../src/routeTable.ts");

test("路由表解析根页面、详情、深链和编码参数", () => {
  assert.deepEqual(parseRoute("/"), parseRoute("/agenda"));
  assert.equal(parseRoute("rein://shell/plugins/rein.fitness").name, "plugin");
  assert.equal(parseRoute("/plugins/rein.fitness").params.pluginId, "rein.fitness");
  assert.equal(parseRoute("/agenda/items/a%20b").params.itemId, "a b");
  assert.equal(parseRoute("/settings/sections/sync?from=tab#top").name, "setting");
  assert.equal(parseRoute("https://example.com/timer").path, "/timer");
  assert.equal(detailPath("agenda", "a/b"), "/agenda/items/a%2Fb");
  assert.equal(rootPath("demo-timetable"), "/demo-timetable");
  assert.equal(pageForRoute(parseRoute("/demo-nutrition")), "demo-nutrition");
});

test("非法、残缺、重复和错位路径进入 not-found", () => {
  const cases = [
    "/agenda/items",
    "/agenda/items/a/extra",
    "/agenda/items/%E0%A4%A",
    "/agenda/items/a%2Fb",
    "/timer/presets/classic/extra",
    "/settings/sync",
    "/unknown",
    "rein://shell/agenda/items",
  ];
  for (const path of cases) assert.equal(parseRoute(path).name, "not-found", path);
  assert.equal(parseRoute("/plugins").name, "plugins");
  assert.equal(parseRoute("file:///agenda").name, "not-found");
});

test("push 去重、截断 forward，back / forward / go 恢复条目", () => {
  const router = createRouter();
  const actions = [];
  const stop = router.subscribe((location, action) => actions.push([location.path, action]));
  router.push("/ai");
  router.push("/ai");
  router.push("/settings/sections/sync");
  assert.equal(router.entries.length, 3);
  assert.equal(router.back(), true);
  assert.equal(router.current.path, "/ai");
  assert.equal(router.canForward, true);
  router.push("/plugins/rein.fitness");
  assert.equal(router.canForward, false);
  assert.deepEqual(router.entries.map((entry) => entry.path), [
    "/agenda",
    "/ai",
    "/plugins/rein.fitness",
  ]);
  assert.equal(router.go(-2), true);
  assert.equal(router.current.path, "/agenda");
  assert.equal(router.go(2), true);
  assert.equal(router.current.path, "/plugins/rein.fitness");
  assert.equal(router.forward(), false);
  assert.equal(router.go(0), false);
  assert.deepEqual(actions.map((entry) => entry[1]), ["push", "push", "back", "push", "back", "forward"]);
  stop();
  router.push("/ai");
  assert.equal(actions.length, 6);
});

test("replace 不增加历史，实例和历史上限互不影响", () => {
  const first = createRouter("/agenda", 2);
  const second = createRouter("/ai");
  first.push("/ai");
  first.replace("/timer/presets/deep");
  assert.equal(first.entries.length, 2);
  assert.equal(first.current.params.presetId, "deep");
  first.push("/settings");
  assert.deepEqual(first.entries.map((entry) => entry.path), ["/timer/presets/deep", "/settings"]);
  assert.equal(second.current.path, "/ai");
  assert.equal(second.canBack, false);
  assert.throws(() => first.go(0.5), RangeError);
});
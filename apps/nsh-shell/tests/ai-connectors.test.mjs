// AI 连接器库与开关语义（本机模式）：
// 导入即启用、卸载即禁用、未导入不能直接启用、关闭后工具立刻从模型清单消失。

import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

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
  LOCAL_CONNECTOR_LIBRARY,
  applyLocalConnectorPatch,
  localEnabledTools,
  resolveLocalConnectors,
} = await import("../src/lib/connectors.ts");

test("默认启用时间/日程/专注/笔记，画像连接器需要从库里导入", () => {
  const connectors = resolveLocalConnectors(null);
  const byId = Object.fromEntries(connectors.map((item) => [item.id, item]));
  assert.equal(byId["rein.time"].enabled, true);
  assert.equal(byId["rein.agenda"].enabled, true);
  assert.equal(byId["rein.focus"].enabled, true);
  assert.equal(byId["rein.notes"].enabled, true);
  assert.equal(byId["rein.profile"].installed, false);
  assert.equal(byId["rein.profile"].enabled, false);
});

test("像导入库一样：导入画像连接器后默认启用，关闭立即从工具清单移除", () => {
  const imported = applyLocalConnectorPatch(null, "rein.profile", { installed: true });
  assert.equal(imported.connector.installed, true);
  assert.equal(imported.connector.enabled, true);
  assert.ok(localEnabledTools(imported.overrides).has("profile.remember"));

  const disabled = applyLocalConnectorPatch(imported.overrides, "rein.profile", {
    enabled: false,
  });
  assert.equal(disabled.connector.installed, true);
  assert.equal(disabled.connector.enabled, false);
  assert.equal(localEnabledTools(disabled.overrides).has("profile.remember"), false);

  const enabled = applyLocalConnectorPatch(disabled.overrides, "rein.profile", {
    enabled: true,
  });
  assert.ok(localEnabledTools(enabled.overrides).has("profile.remember"));
});

test("卸载会同时禁用，之后不能绕过导入直接启用", () => {
  const removed = applyLocalConnectorPatch(null, "rein.time", { installed: false });
  assert.equal(removed.connector.installed, false);
  assert.equal(removed.connector.enabled, false);
  assert.equal(localEnabledTools(removed.overrides).has("time.now"), false);
  assert.throws(
    () => applyLocalConnectorPatch(removed.overrides, "rein.time", { enabled: true }),
    /还未导入/,
  );
});

test("连接器 id 未知时报错，且每个连接器引用的工具都真实存在", () => {
  assert.throws(
    () => applyLocalConnectorPatch(null, "rein.unknown", { installed: true }),
    /连接器不存在/,
  );
  // 与服务端工具名对齐的集合（本机模式没有 goal，所以不包含目标循环）。
  const allTools = new Set(LOCAL_CONNECTOR_LIBRARY.flatMap((def) => def.tools.map((tool) => tool.name)));
  for (const expected of [
    "time.now",
    "agenda.list_day",
    "agenda.add_item",
    "focus.list_records",
    "focus.save_record",
    "notes.save",
    "profile.remember",
  ]) {
    assert.ok(allTools.has(expected), `缺少工具 ${expected}`);
  }
});

// 触发式菜单锚点几何（`src/lib/menuAnchor.ts`）纯函数验收：
// 横向对齐并夹在安全边距内、优先贴触发键下方、下方放不下时翻到上方、始终保留规范 gap。

import { test } from "node:test";
import assert from "node:assert/strict";
import { MENU_TRIGGER_GAP, resolveMenuAnchor } from "../src/lib/menuAnchor.ts";

const base = {
  viewportWidth: 390,
  viewportHeight: 844,
  menuWidth: 250,
  estimatedHeight: 260,
  align: "start",
};

test("菜单贴在触发键下方，保留规范 gap（不是 0 边距）", () => {
  const pos = resolveMenuAnchor({ x: 16, y: 120, width: 44, height: 44 }, base);
  assert.equal(MENU_TRIGGER_GAP, 6);
  assert.equal(pos.left, 16);
  assert.equal(pos.top, 120 + 44 + MENU_TRIGGER_GAP);
  assert.equal(pos.bottom, undefined);
});

test("右对齐（end）让菜单右边缘对齐触发键，并夹在视口左安全边距内", () => {
  const end = resolveMenuAnchor(
    { x: 300, y: 200, width: 40, height: 40 },
    { ...base, align: "end" },
  );
  assert.equal(end.left, 300 + 40 - 250);
  const clamped = resolveMenuAnchor({ x: 4, y: 200, width: 20, height: 20 }, { ...base, align: "end" });
  assert.equal(clamped.left, 8);
});

test("底部触发键下方放不下时翻到上方，仍保留规范 gap", () => {
  const rect = { x: 16, y: 760, width: 44, height: 44 };
  const pos = resolveMenuAnchor(rect, base);
  assert.equal(pos.top, undefined);
  assert.equal(pos.bottom, 844 - 760 + MENU_TRIGGER_GAP);
  assert.ok(pos.maxHeight <= Math.round(844 * 0.7));
});

test("视口过窄时菜单宽度被收进安全区，高度不超过 70% 视口", () => {
  const pos = resolveMenuAnchor(
    { x: 0, y: 100, width: 30, height: 30 },
    { ...base, viewportWidth: 220, menuWidth: 250 },
  );
  assert.equal(pos.left, 8);
  assert.equal(pos.maxHeight, Math.round(844 * 0.7));
});

// 优先级语义层的单元测试。
//
// 重点在边界：v2 的 priority 是自由整型（0..3 是约定，不是约束），
// 越界值必须被夹住而不是让排序崩掉。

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
  PRIORITY_LABEL,
  compareAgendaItems,
  priorityFromV2,
  priorityNeedsMark,
  priorityToneKey,
} = await import("../src/lib/agendaPriority.ts");

test("v2 的 0..3 映射到四档", () => {
  assert.equal(priorityFromV2(0), "low");
  assert.equal(priorityFromV2(1), "normal");
  assert.equal(priorityFromV2(2), "high");
  assert.equal(priorityFromV2(3), "urgent");
});

test("越界与非法值被夹住，不返回 undefined", () => {
  assert.equal(priorityFromV2(-5), "low");
  assert.equal(priorityFromV2(99), "urgent");
  assert.equal(priorityFromV2(Number.NaN), "normal", "NaN 当作普通，不抛错");
  assert.equal(priorityFromV2(Number.POSITIVE_INFINITY), "normal", "非有限值当作普通，不当作紧急");
});

test("四档都有中文标签", () => {
  for (const key of ["low", "normal", "high", "urgent"]) {
    assert.ok(PRIORITY_LABEL[key].length > 0, `${key} 缺标签`);
  }
});

test("排序：优先级优先于时间", () => {
  const items = [
    { priority: "low", start: 9 * 60 },
    { priority: "urgent", start: 20 * 60 },
  ];
  items.sort(compareAgendaItems);
  assert.equal(items[0].priority, "urgent", "紧急事项必须排到最前，即使时间更晚");
});

test("排序：同优先级按时间升序", () => {
  const items = [
    { priority: "normal", start: 20 * 60 },
    { priority: "normal", start: 9 * 60 },
  ];
  items.sort(compareAgendaItems);
  assert.equal(items[0].start, 9 * 60);
});

test("排序：缺省优先级按普通处理", () => {
  const items = [
    { start: 10 * 60 },
    { priority: "high", start: 15 * 60 },
  ];
  items.sort(compareAgendaItems);
  assert.equal(items[0].priority, "high");
});

test("返回的是 Palette 令牌名，不是色值", () => {
  for (const key of ["low", "normal", "high", "urgent"]) {
    const tone = priorityToneKey(key);
    assert.ok(
      ["label1", "label2", "accent", "danger"].includes(tone),
      `${key} 映射到了非令牌值 ${tone}`,
    );
  }
});

test("只有高与紧急需要视觉标识", () => {
  assert.equal(priorityNeedsMark("low"), false);
  assert.equal(priorityNeedsMark("normal"), false);
  assert.equal(priorityNeedsMark("high"), true);
  assert.equal(priorityNeedsMark("urgent"), true);
});

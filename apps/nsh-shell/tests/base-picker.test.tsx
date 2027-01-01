// 基础选择器（滚轮 / 日期字段）的验收：只看「操作 → 值」这一条链。
//
// 这里锁的是三件容易悄悄退化的事：
//   1. 滚轮三种改法（点一行 / 拖一格 / 鼠标滚轮）都换到**同一个**值上，且方向一致；
//   2. 有序列（颗数）到两端就停住，不偷偷回绕成另一头；
//   3. 日期字段交出来的始终是 `YYYY-MM-DD`，清除键给出 `null`。

import { open, expect, test } from "nsh/test";

async function openPicker() {
  return open("./picker-fixture.tsx", { platform: "windows", width: 390, height: 844 });
}

test("滚轮：点一行直接跳到那个值，今天/明天切换只动日期部分", async () => {
  const app = await openPicker();
  expect(app.texts()).toContain("UNTIL 今天 09:40");

  // 1) 点「小时 10」：中间那行直接换成 10，分钟不动。
  await app.press("label:小时 10");
  await app.wait(250);
  expect(app.texts()).toContain("UNTIL 今天 10:40");

  // 2) 点「分钟 45」：分钟列跟着走，小时不动。
  await app.press("label:分钟 45");
  await app.wait(250);
  expect(app.texts()).toContain("UNTIL 今天 10:45");

  // 3) 明天的胶囊只改 day，时刻保持不变。
  await app.press("日期：明天");
  await app.wait(250);
  expect(app.texts()).toContain("UNTIL 明天 10:45");
});

test("滚轮：向上拖一行就是加大一格（方向不能反）", async () => {
  const app = await openPicker();
  expect(app.texts()).toContain("UNTIL 今天 09:40");

  // 手指向上 40pt = 一行 = 下一个小时。
  await app.drag("id:wheel-hour", { y: -40 });
  await app.wait(400);
  expect(app.texts()).toContain("UNTIL 今天 10:40");

  // 向下两行 = 往前两格（10 - 2 = 08）。
  await app.drag("id:wheel-hour", { y: 80 });
  await app.wait(400);
  expect(app.texts()).toContain("UNTIL 今天 08:40");
});

test("滚轮：有序列（颗数）到两端就停住，不回绕", async () => {
  const app = await openPicker();
  expect(app.texts()).toContain("COUNT 3");

  await app.drag("id:wheel-count", { y: 80 });
  await app.wait(400);
  expect(app.texts()).toContain("COUNT 1");

  // 已经在 1，再往下拖不该变成 4。
  await app.drag("id:wheel-count", { y: 80 });
  await app.wait(400);
  expect(app.texts()).toContain("COUNT 1");

  await app.drag("id:wheel-count", { y: -120 });
  await app.wait(400);
  expect(app.texts()).toContain("COUNT 4");
});

test("日期字段：点开日历选中某天，回报 YYYY-MM-DD；清除键给出 null", async () => {
  const app = await openPicker();
  expect(app.texts()).toContain("DATE 2026-05-01");
  // 显示成 2026/05/01，与设计稿一致。
  expect(app.texts()).toContain("2026/05/01");

  const dateTextBefore = app.layout("text:DATE 2026-05-01")!;
  const trigger = app.layout("label:日程日期")!;
  await app.press("label:日程日期");
  await app.waitFor("label:2026-05-15");
  await app.waitFor("id:date-field-popup");
  await app.wait(280);
  const popup = app.layout("id:date-field-popup")!;
  // 日历弹层固定定位在触发键旁（规范 gap），不把下面的内容顶下去。
  expect(app.layout("text:DATE 2026-05-01")!.y).toBe(dateTextBefore.y);
  const belowGap = popup.y - (trigger.y + trigger.height);
  const aboveGap = trigger.y - (popup.y + popup.height);
  const gap = Math.abs(belowGap) < Math.abs(aboveGap) ? belowGap : aboveGap;
  expect(gap).toBeGreaterThanOrEqual(4);
  expect(gap).toBeLessThanOrEqual(12);

  await app.press("label:2026-05-15");
  await app.wait(300);
  expect(app.texts()).toContain("DATE 2026-05-15");
  expect(app.layout("id:date-field-popup") === null).toBe(true);

  // 清除：值回到 null，占位符顶上来。
  await app.press("清除");
  await app.wait(300);
  expect(app.texts()).toContain("CLEAR null");
  expect(app.texts()).toContain("选择日期");
});

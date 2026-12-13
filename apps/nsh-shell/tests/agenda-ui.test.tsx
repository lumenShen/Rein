// 日程页的窄屏交互验收：横向翻页与周期切换。
// 只断言可见文本与无障碍树，不依赖截图。

import { open, expect, test } from "nsh/test";

const DOW = "日一二三四五六";

function dateLabel(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 周${DOW[date.getDay()]}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function mondayOf(date: Date): Date {
  const shift = (date.getDay() + 6) % 7;
  return addDays(date, -shift);
}

function weekLabel(date: Date): string {
  const start = mondayOf(date);
  const end = addDays(start, 6);
  const left = `${start.getMonth() + 1}月${start.getDate()}日`;
  const right =
    start.getFullYear() === end.getFullYear()
      ? `${end.getMonth() + 1}月${end.getDate()}日`
      : `${end.getFullYear()}年${end.getMonth() + 1}月${end.getDate()}日`;
  return `${left} – ${right}`;
}

function monthLabel(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月`;
}

test("窄屏日程：滑动切换日 / 周 / 月", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  const today = new Date();
  // 翻了一页之后，周 / 月的锚点是「明天」，不是今天：今天是周日时这两周并不相同。
  const tomorrow = addDays(today, 1);

  expect(app.texts()).toContain(dateLabel(today));

  await app.drag("id:agenda-pager", { x: -240 });
  await app.wait(500);
  expect(app.texts()).toContain(dateLabel(tomorrow));

  await app.press("周");
  await app.wait(200);
  expect(app.texts()).toContain(weekLabel(tomorrow));

  await app.drag("id:agenda-pager", { x: -240 });
  await app.wait(500);
  expect(app.texts()).toContain(weekLabel(addDays(tomorrow, 7)));

  await app.press("月");
  await app.wait(200);
  expect(app.texts()).toContain(monthLabel(tomorrow));

  await app.drag("id:agenda-pager", { x: -240 });
  await app.wait(500);
  expect(app.texts()).toContain(monthLabel(new Date(tomorrow.getFullYear(), tomorrow.getMonth() + 1, 1)));
});

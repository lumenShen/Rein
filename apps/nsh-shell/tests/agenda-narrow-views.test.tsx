// 窄屏日程页的可触及性验收：五个视角、日期导航、新建与搜索。
//
// 背景：窄屏日程的根屏曾经是「列表屏」（`applyRoute` 把它落到 `pane: "list"`），
// 于是只要切一次标签再回来，日 / 周 / 月 / 四象限 / 浏览与前后翻页、今天、新建
// 全部消失，只剩一张「今天的清单」。这里把「切走再回来」固定成回归用例。

import { open, expect, test } from "nsh/test";

const DOW = "日一二三四五六";

function dateLabel(date: Date): string {
  return `${date.getMonth() + 1}月${date.getDate()}日 周${DOW[date.getDay()]}`;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function monthLabel(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月`;
}

test("窄屏：切走再回日程，五个视角与日期导航仍可达", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });

  await app.press("健身");
  await app.wait(200);
  await app.press("日程");
  await app.wait(200);

  // 翻页器只在窄屏的日 / 周 / 月上出现：它在场就说明落回的是视角页而不是清单屏。
  expect(app.shows("id:agenda-pager")).toBe(true);
  expect(app.shows("label:上一段")).toBe(true);
  expect(app.shows("label:下一段")).toBe(true);
  expect(app.shows("label:今天")).toBe(true);
  expect(app.shows("label:新建日程")).toBe(true);

  await app.press("周");
  await app.wait(200);
  expect(app.texts().some((text) => text.includes("–"))).toBe(true);

  await app.press("月");
  await app.wait(200);
  expect(app.texts()).toContain(monthLabel(new Date()));

  await app.press("四象限");
  await app.wait(200);
  expect(app.texts()).toContain("重要且紧急");

  await app.press("浏览");
  await app.wait(200);
  expect(app.texts()).toContain("打开");

  // 再点一次「日程」标签也不能把用户踢回清单屏。
  await app.press("日程");
  await app.wait(200);
  expect(app.shows("id:agenda-pager")).toBe(false); // 浏览视角本身没有翻页器
  await app.press("日");
  await app.wait(200);
  expect(app.shows("id:agenda-pager")).toBe(true);
});

test("窄屏日程：搜索键进清单屏，关掉搜索回到视角页", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });

  await app.press("label:搜索");
  await app.wait(200);
  // 清单屏：没有翻页器，但有搜索框。
  expect(app.shows("id:agenda-pager")).toBe(false);
  expect(app.shows("text:搜索日程")).toBe(true);

  await app.type("text:搜索日程", "英语");
  await app.wait(200);
  expect(app.texts().some((text) => text.includes("英语听力"))).toBe(true);

  await app.press("label:关闭搜索");
  await app.wait(200);
  expect(app.shows("id:agenda-pager")).toBe(true);
});

test("窄屏：底部悬浮行的前后翻页与今天可用", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  const today = new Date();

  expect(app.texts()).toContain(dateLabel(today));

  await app.press("label:下一段");
  await app.wait(300);
  expect(app.texts()).toContain(dateLabel(addDays(today, 1)));

  await app.press("label:今天");
  await app.wait(300);
  expect(app.texts()).toContain(dateLabel(today));
});

test("宽屏：左栏清单跟随工具栏日期，而不是恒等于今天", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 1280, height: 820 });

  // 走到下一个周一：那天有「数据结构 · 第 3 周」（90 分钟 · 课表）。
  // 这句「N 分钟 · 来源」只有左栏列表行会渲染，时间轴上写的是「08:30–10:00」。
  const today = new Date();
  const shift = (1 - today.getDay() + 7) % 7 || 7;
  for (let index = 0; index < shift; index += 1) {
    await app.press("label:后一天");
  }
  await app.wait(200);

  expect(app.texts()).toContain("90 分钟 · 课表");
});

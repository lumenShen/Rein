// 对齐线与底栏几何：手机上所有「贴窗口左右边」的东西落在同一条竖线上，
// 底栏的宽度不随页面变化。
//
// 三件事各有一个来源：
//   1. 卡片 / 按钮 / 导航的左右边距以前各写 12 / 16 / 20，卡片左边缘比底栏左边缘
//      多 4px。现在只剩 METRICS.gutterNarrow（16）。
//   2. 底栏右侧那颗圆键以前是按页面显隐的搜索键，切到 AI / 运动 / 课表它就消失，
//      主胶囊于是变宽——底栏每切一次页面就往两边抖一下。现在它常驻（主页），
//      搜索搬到日程页顶栏左侧。
//   3. 清单行首的标记（图标 / 色点）宽度各不相同，长列表里标题起排位置参差。
//      现在统一装进 cardIconBox 定宽盒子。

import { open, expect, test } from "nsh/test";

import { seedStorage, todayAt } from "./local-seed";

const GUTTER = 16;
const TAB_GAP = 8;

for (const width of [320, 390]) {
  test(`窄屏 ${width}：顶栏标题不随左右按钮数量偏移`, async () => {
    const app = await open("./toolbar-entry.tsx", { platform: "windows", width, height: 844 });
    for (const tab of ["日程", "主页", "切到运动", "打开训练统计"]) {
      if (tab !== "日程") {
        await app.press(`label:${tab}`);
        await app.wait(300);
      }
      const title = app.layout("id:shell-toolbar-title");
      expect(title === null).toBe(false);
      expect(Math.abs(title!.x + title!.width / 2 - width / 2)).toBeLessThan(1);
      expect(title!.width >= 68).toBe(true);
      if (tab === "切到运动") {
        const stats = app.layout("label:打开训练统计");
        expect(title!.x + title!.width <= stats!.x).toBe(true);
      }
      if (tab === "打开训练统计") {
        const search = app.layout("label:搜索");
        expect(search!.x + search!.width <= title!.x).toBe(true);
      }
    }
    await app.press("label:搜索");
    expect(app.shows("label:关闭搜索")).toBe(true);
  });
}

test("窄屏：底栏、顶栏与内容卡片共用同一条对齐线", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.wait(200);

  const bar = app.layout("id:tabbar");
  const main = app.layout("id:tabbar-main");
  const home = app.layout("id:tabbar-home");
  const pager = app.layout("id:agenda-pager");
  const search = app.layout("label:搜索日程");

  expect(bar === null).toBe(false);
  expect(main === null).toBe(false);
  expect(home === null).toBe(false);
  expect(pager === null).toBe(false);
  expect(search === null).toBe(false);

  // 左边一条线：主胶囊、内容卡片、顶栏左侧的搜索键都从 16 起排。
  expect(main!.x).toBe(GUTTER);
  expect(pager!.x).toBe(GUTTER);
  expect(search!.x).toBe(GUTTER);

  // 右边一条线：主页圆键的右边 = 底栏右边 - 对齐线（与卡片同一套边距）。
  expect(home!.x + home!.width).toBe(bar!.x + bar!.width - GUTTER);
  // 圆键与主胶囊之间只隔一个 tabGap，主胶囊因此不越界。
  expect(home!.x).toBe(main!.x + main!.width + TAB_GAP);

  // 搜索键在**顶栏**上（顶部那一行），不在底栏。
  expect(search!.y < 100).toBe(true);
  // 底栏上已经没有搜索键了：那个位置换成了主页。
  expect(app.shows("label:搜索")).toBe(false);
});

test("窄屏：切页面时底栏几何不变（不再随搜索键显隐抖动）", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.wait(200);

  const before = app.layout("id:tabbar-main");
  const homeBefore = app.layout("id:tabbar-home");
  expect(before === null).toBe(false);

  // 运动 / 营养 / AI 以前都会让搜索键消失（主胶囊变宽），现在这几页的底栏完全一样。
  for (const tab of ["运动", "营养", "AI"]) {
    await app.press(`label:${tab}`);
    await app.wait(300);
    const after = app.layout("id:tabbar-main");
    const homeAfter = app.layout("id:tabbar-home");
    expect(after === null).toBe(false);
    expect(homeAfter === null).toBe(false);
    expect(after!.x).toBe(before!.x);
    expect(after!.width).toBe(before!.width);
    expect(homeAfter!.x).toBe(homeBefore!.x);
    expect(homeAfter!.width).toBe(homeBefore!.width);
  }
});

test("窄屏：右下角圆键是主页占位页的入口", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 390, height: 844 });
  await app.wait(200);

  await app.press("label:主页");
  await app.wait(300);

  // 占位页自己说明自己是占位，不是一张「数据没加载」的空卡片。
  expect(app.texts().some((text) => text.includes("占位页"))).toBe(true);
  expect(app.shows("label:主页")).toBe(true);

  // 还能回到日程：底栏那五个槽位没有因为多了一颗圆键而丢页。
  await app.press("日程");
  await app.wait(300);
  expect(app.shows("id:agenda-pager")).toBe(true);
});

test("窄屏日程：一天卡片里日期头与条目时间落在同一条竖线上", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    storage: seedStorage([
      { title: "英语听力", start_at_utc: todayAt(9), end_at_utc: todayAt(10) },
    ]),
  });
  await app.wait(300);

  // 浏览视角是一天一张卡：卡头写日期，卡里每条是「时间 · 来源条 · 标题」。
  await app.press("浏览");
  await app.wait(400);
  expect(app.shows("id:agenda-browse-list")).toBe(true);

  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const day = app.layout(`id:agenda-browse-day-${key}`);
  const time = app.layout("text:09:00");
  expect(day === null).toBe(false);
  expect(time === null).toBe(false);

  // 行首以前多缩了 4px：卡头「12月14日」在卡的 10pt 内边线上，时间却在这条线右边。
  expect(time!.x).toBe(day!.x + 10);
});

// 桌面端：安排就是左二栏本身，主内容只留当前状态与操控。
//
// 这条锁的是布局换位：以前左二栏是「常用组合 / 今日记录」列表，主内容是计时页 + 一张
// 计划卡；现在左二栏换成「安排专注」面板（排法 + 参数 + 预览 + 底栏），主内容只剩环、
// 读数与按钮。两张计划卡同时出现在树里不只是重复，读屏软件会读两遍。

import { open, expect, test } from "nsh/test";

async function openDesktopTimer() {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(300);
  await app.press("番茄钟");
  await app.wait(400);
  return app;
}

test("左二栏是安排面板，不再是最初的列表", async () => {
  const app = await openDesktopTimer();
  const texts = app.texts();

  // 安排面板的特征：四种排法 + 两个时长 + 提前收手。
  expect(texts).toContain("安排专注");
  expect(texts).toContain("智能");
  expect(texts).toContain("专注时长");
  expect(texts).toContain("休息时长");
  expect(texts).toContain("提前收手");

  // 原来左二栏那两段不该再出现（「常用组合」列表 / 「今日记录」小节标题）。
  expect(texts).not.toContain("常用组合");
});

test("主内容仍有状态与操控，但不重复计划卡", async () => {
  const app = await openDesktopTimer();
  const texts = app.texts();

  // 状态：读数 + 模式说明。
  expect(texts.some((text) => text.includes("25:00"))).toBe(true);
  // 本机模式下计划是读得到的（本机日程 + 4 颗兜底），所以环内说明给的是颗数，
  // 而不是「计划没读到」时的中性文案。
  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);
  // 操控：开始 + 沉浸入口。
  expect(texts).toContain("开始专注");
  expect(texts).toContain("专注模式");
  // 「安排」这个入口在桌面端不出现：安排就在左二栏，点它还会再叠一层抽屉。
  expect(texts).not.toContain("安排");

  // 计划卡在桌面端不渲染：它已经在左二栏里。「时间不足」只该出现一次（左栏底栏），
  // 出现两次说明主内容又画了一份。
  // 左二栏的安排面板会自己排一份草案（不再停在「读不到计划」）：
  // 有 4 颗兜底，底栏写颗数，不写「时间不足」（那是读到了、只是排不下时说的话）。
  expect(texts.filter((text) => text === "时间不足").length).toBe(0);
});

test("桌面端只有一层安排面板", async () => {
  const app = await openDesktopTimer();
  // 面板常驻左二栏；主内容没有「安排」入口，所以不会再叠一层抽屉。
  expect(app.texts().filter((text) => text === "安排专注").length).toBe(1);
});

// 真实壳（App.tsx + src/app.tsx + registry.ts）的声明式底栏集成验收：
// - 默认窄屏日程页直接落位周期悬浮条与 TabBar（首轮挂载不播伪动画）；
// - 切到课表页后切换为课表悬浮条（周期条退出、课表条进入）；
// - 打开收纳面板（moreOpen）时悬浮行按统一上下文声明退场，但底部 TabBar 保留；
// - 切到未登记 bottomBar 的页面（AI）时底部不再残留任何悬浮操作行，TabBar 仍在。

import { expect, open, test } from "nsh/test";

test("窄屏壳：悬浮底栏按页面声明与上下文进出，TabBar 保持声明式稳定", async () => {
  const app = await open("../App.tsx", {
    platform: "ios",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(600);

  // 默认日程页：registry bottomBar.kind = "period-switch"，首轮直接可见
  expect(app.shows("id:tabbar")).toBe(true);
  expect(app.shows("id:bottom-bar-slot")).toBe(true);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(true);
  expect(app.shows("id:bottom-bar-layer-timetable")).toBe(false);
  expect(app.shows("label:今天")).toBe(true);

  // 切到课表：周期条退出后卸载，课表条挂载显示
  await app.press("更多");
  await app.waitFor("课表");
  // 打开 More 已让日程周期悬浮条退场（moreOpen = true）
  await app.wait(300);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(false);
  expect(app.shows("id:tabbar")).toBe(true);

  await app.press("课表");
  await app.wait(500);
  expect(app.shows("id:bottom-bar-layer-timetable")).toBe(true);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(false);
  expect(app.shows("id:timetable-week-stepper")).toBe(true);
  expect(app.shows("id:tabbar")).toBe(true);

  // 课表切到考试视图：周次步进器退场卸载，课表条本身仍在
  const examLabel = app.texts().find((t) => t === "考试" || /^考试 \d+$/.test(t)) ?? "考试";
  await app.press(`label:${examLabel}`);
  await app.wait(300);
  expect(app.shows("id:timetable-week-stepper")).toBe(false);
  expect(app.shows("id:bottom-bar-layer-timetable")).toBe(true);

  // 切到未声明 bottomBar 的 AI 页：课表悬浮条退场，TabBar 仍在
  await app.press("AI");
  await app.wait(500);
  expect(app.shows("id:bottom-bar-layer-timetable")).toBe(false);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(false);
  expect(app.shows("id:tabbar")).toBe(true);
});

test("宽屏壳：声明了 bottomBar 的页面在宽屏下也不显示底部悬浮行，且无底部 TabBar", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(600);
  expect(app.shows("id:tabbar")).toBe(false);
  expect(app.shows("id:bottom-bar-layer-period")).toBe(false);
  expect(app.shows("id:bottom-bar-layer-timetable")).toBe(false);
});

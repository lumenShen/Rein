// 手机形态的番茄钟：点「番茄钟」直接就是计时页。
//
// 这条用例锁的是一个**曾经真的错**的入口：壳的手机形态是「列表屏 → 详情屏」，而番茄钟的
// 列表屏是预设列表（经典 / 深度 / 冲刺 + 今日记录）。于是手机上点番茄钟只看到一串预设，
// 环形读数、计划条与「开始专注」全体消失，要再点一个预设才出现——看起来就像这个功能
// 在手机上没有。旧版（v2 `FocusPage`）那边，专注页本身就是计时卡片，没有这一层。
//
// 所以这里断言两件事：
// 1. 落到计时页（有读数、有开始按钮）；
// 2. **不**停在预设列表（预设不再充当进入计时器的门）。

import { open, expect, test } from "nsh/test";

/** 手机尺寸打开应用并走到番茄钟。 */
async function openTimerOnPhone() {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    // 宿主不可达：这正是 `nsh test` 的常态，也顺便验证「没有数据时不编数字」。
    network: {},
  });
  await app.wait(300);
  // 底部胶囊 5 个槽位：日程 / 运动 / 营养 / AI / 更多 —— 番茄钟在「更多」里。
  await app.press("更多");
  await app.wait(250);
  await app.press("番茄钟");
  await app.wait(400);
  return app;
}

test("手机上点番茄钟直接进计时页，不经过预设列表", async () => {
  const app = await openTimerOnPhone();
  const texts = app.texts();

  // 1) 计时器本体在：读数 + 主按钮 + 配置行。
  expect(texts).toContain("开始专注");
  expect(texts).toContain("专注 25 分钟 · 短休 5 分钟 · 长休 15 分钟");
  expect(texts.some((text) => text.includes("25:00"))).toBe(true);

  // 2) 没有停在预设列表：预设名一个都不该出现（它是详情屏之外的另一屏）。
  expect(texts.some((text) => text.includes("经典 25 / 5"))).toBe(false);
  expect(texts.some((text) => text.includes("预设"))).toBe(false);

  // 3) 今日账在：没有记录时说「没有」，不显示演示种子。
  expect(texts).toContain("今天还没有专注记录");
});

test("手机上环内的说明用计时状态说话，而不是模式名", async () => {
  const app = await openTimerOnPhone();
  const texts = app.texts();
  // 本机模式没有日程时，计划是 4 颗兜底——这是读到了计划，不是「读不到」。
  // 环内说明因此报颗数，并说清它来自智能排程，而不是只报模式名。
  expect(texts.some((text) => text.includes("智能安排"))).toBe(true);
  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);
  expect(texts.some((text) => text.includes("时间不足"))).toBe(false);
});

test("手机番茄钟使用标准页面壳标题栏，标题不被顶部渐隐挡住", async () => {
  const app = await openTimerOnPhone();
  // 标题栏由 PageShell 提供且位于悬浮玻璃层，不再由页面自绘在内容顶部。
  expect(app.shows("id:shell-toolbar-title")).toBe(true);
  expect(app.texts().filter((text) => text === "番茄钟").length).toBe(1);
  const title = app.layout("id:shell-toolbar-title");
  expect(title === null).toBe(false);
  // 标题与页面主内容都从顶部渐隐带下方开始（不被 58pt 渐进模糊覆盖）。
  expect(title!.y >= 0).toBe(true);
  const start = app.layout("label:开始专注");
  expect(start === null).toBe(false);
  expect(start!.y >= 58).toBe(true);
  // 页面级动作也在标准标题栏里，而不是页面自绘页头。
  expect(app.shows("label:关闭提示音")).toBe(true);
  expect(app.shows("label:进入专注模式")).toBe(true);
});

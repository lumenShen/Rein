// 重设计后的生产行为：
//   - 空闲页直接读出「颗数 / 节律 / 今日空态」，主操作唯一；
//   - 结束 / 放弃先自动暂停并弹确认，取消恢复、确认写明后果；
//   - 放弃不产生记录；
//   - 正计时结束记中止、不休息；
//   - 有颗被提前结束时回流的标题是「本次计划结束」，不冒充全部完成；
//   - 运行中计划面板切成只读锁定摘要。

import { open, expect, test } from "nsh/test";

async function openMobileTimer() {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(300);
  await app.press("更多");
  await app.wait(250);
  await app.press("番茄钟");
  await app.wait(380);
  return app;
}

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

test("空闲页只有一个开始主操作，并如实显示计划与今日空态", async () => {
  const app = await openMobileTimer();
  const texts = app.texts();
  expect(texts).toContain("准备开始");
  expect(texts).toContain("开始专注");
  expect(texts).toContain("本次节律");
  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);
  expect(texts).toContain("今天还没有专注记录");
  expect(texts.some((text) => text.includes("智能安排"))).toBe(true);
  // 同屏只有一个「开始专注」：抽屉关闭时，底部没有第二颗主按钮。
  expect(texts.filter((text) => text === "开始专注").length).toBe(1);
  // 没有真实记录时不画 0 分钟的「今日专注」账卡。
  expect(texts.some((text) => text.includes("今日专注"))).toBe(false);
});

test("提前结束先自动暂停并确认；取消恢复计时，确认进入休息并记中止", async () => {
  const app = await openMobileTimer();
  await app.press("开始专注");
  await app.wait(1150);

  await app.press("提前结束");
  await app.wait(250);
  const opened = app.texts();
  expect(opened).toContain("提前结束这一颗？");
  expect(opened.some((text) => text.includes("中途停下"))).toBe(true);
  expect(opened).toContain("已暂停");

  await app.press("取消 · 继续专注");
  await app.wait(350);
  const resumed = app.texts();
  expect(resumed.some((text) => text.includes("提前结束这一颗？"))).toBe(false);
  expect(resumed).toContain("暂停");
  expect(resumed).not.toContain("已暂停");

  await app.press("提前结束");
  await app.wait(200);
  await app.press("确认 · 结束并休息");
  await app.wait(500);
  const breakTexts = app.texts();
  expect(breakTexts).toContain("短休息");
  expect(breakTexts).toContain("跳过休息");
  // 记了一条中止；今日账随之出现。
  expect(breakTexts.some((text) => text.includes("今日专注"))).toBe(true);
  expect(breakTexts.some((text) => text.includes("中途停下"))).toBe(true);

  // 休息里的「跳过休息」无破坏性：不弹确认，直接进入下一颗。
  await app.press("跳过休息");
  await app.wait(500);
  const nextRound = app.texts();
  expect(nextRound).toContain("专注中");
  expect(nextRound.some((text) => text.includes("跳过休息？"))).toBe(false);
  expect(nextRound.some((text) => text.includes("提前结束这一颗？"))).toBe(false);
});

test("放弃本段只在暂停时出现，确认后不写记录、不回完成回流", async () => {
  const app = await openMobileTimer();
  await app.press("开始专注");
  await app.wait(250);
  await app.press("暂停");
  await app.wait(200);
  await app.press("放弃本段");
  await app.wait(200);
  const dialog = app.texts();
  expect(dialog).toContain("放弃本段？");
  expect(dialog.some((text) => text.includes("不会写入今日专注"))).toBe(true);
  expect(dialog.some((text) => text.includes("也不会进入休息"))).toBe(true);

  await app.press("取消 · 继续暂停");
  await app.wait(250);
  expect(app.texts().some((text) => text.includes("放弃本段？"))).toBe(false);
  expect(app.texts()).toContain("继续专注");

  await app.press("放弃本段");
  await app.wait(200);
  await app.press("确认 · 放弃本段");
  await app.wait(450);
  const texts = app.texts();
  expect(texts.some((text) => text.includes("放弃本段？"))).toBe(false);
  expect(texts).toContain("开始专注");
  expect(texts).toContain("今天还没有专注记录");
  expect(texts.some((text) => text.includes("今日专注"))).toBe(false);
});

test("正计时结束记为中止、不进入休息，并给出结束回流", async () => {
  const app = await openMobileTimer();
  await app.press("打开安排");
  await app.wait(300);
  await app.press("排法：正计时");
  await app.wait(350);
  await app.press("关闭安排专注");
  await app.wait(350);
  expect(app.texts()).toContain("开始正计时");

  await app.press("开始正计时");
  await app.wait(1150);
  await app.press("结束并记录");
  await app.wait(200);
  const dialog = app.texts();
  expect(dialog).toContain("结束正计时？");
  expect(dialog.some((text) => text.includes("不会进入休息"))).toBe(true);

  await app.press("确认 · 结束并记录");
  await app.wait(500);
  const done = app.texts();
  expect(done).toContain("正计时已结束");
  expect(done).toContain("准备正计时");
  expect(done.some((text) => text.includes("中途停下"))).toBe(true);
  // 不自动进入休息。
  expect(done.some((text) => text === "暂停休息")).toBe(false);
});

test("末颗提前结束：回流说清「本次计划结束」与完成/中止，不冒充全部完成", async () => {
  const app = await openMobileTimer();
  await app.press("打开安排");
  await app.wait(300);
  await app.press("排法：按颗数");
  await app.wait(350);
  for (let i = 0; i < 3; i += 1) {
    await app.press("减少颗数");
    await app.wait(260);
  }
  await app.press("关闭安排专注");
  await app.wait(400);
  expect(app.texts().some((text) => text.includes("共 1 颗"))).toBe(true);

  await app.press("开始专注");
  await app.wait(1150);
  await app.press("提前结束");
  await app.wait(220);
  expect(app.texts()).toContain("提前结束本次计划？");
  await app.press("确认 · 结束本次计划");
  await app.wait(550);

  const done = app.texts();
  expect(done).toContain("本次计划结束");
  expect(done).not.toContain("本次计划完成");
  expect(done.some((text) => text.includes("完成 0 颗"))).toBe(true);
  expect(done.some((text) => text.includes("中途停下 1 分钟"))).toBe(true);
});

test("提示音开关真实切换并保留在本地偏好", async () => {
  const app = await openMobileTimer();
  expect(app.shows("label:关闭提示音")).toBe(true);
  await app.press("关闭提示音");
  await app.wait(250);
  expect(app.shows("label:开启提示音")).toBe(true);
  await app.press("开启提示音");
  await app.wait(250);
  expect(app.shows("label:关闭提示音")).toBe(true);
});

test("桌面上运行中计划面板切成只读锁定摘要", async () => {
  const app = await openDesktopTimer();
  await app.press("开始专注");
  await app.wait(350);
  const texts = app.texts();
  expect(texts).toContain("计划已锁定");
  expect(texts.filter((text) => text === "计划已锁定").length).toBe(1);
  expect(texts.some((text) => text.includes("结束本次计划后可重新安排"))).toBe(true);
  // 锁定后不再出现可编辑的排法页签。
  expect(app.shows("label:排法：智能")).toBe(false);
  expect(texts).toContain("提前结束");
});

// 「安排专注」抽屉：四种排法、可调时长、可记住的缓冲、常驻底栏。
//
// 对齐旧版 `FocusPlanSheet.vue` 的信息架构：它并不是「选一个预设」，而是**当场调参数**
// ——专注时长、休息时长、提前收手都在抽屉里，底栏常驻「共 N 颗 / 预计结束 / 开始」。
//
// 这里的断言分两类：
// 1. 参数旋钮与文案（能改、改完会重排）；
// 2. 没有计划时**不编数字**（宿主不可达 → 明说读不到，底栏写「时间不足」）。

import { open, expect, test } from "nsh/test";

/** 手机尺寸打开应用，进入番茄钟并打开安排抽屉。 */
async function openSheet() {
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
  await app.wait(350);
  await app.press("打开安排");
  await app.wait(350);
  return app;
}

test("抽屉给出四种排法，默认是智能", async () => {
  const app = await openSheet();
  const texts = app.texts();
  expect(texts).toContain("安排专注");
  expect(texts).toContain("智能");
  expect(texts).toContain("到点");
  expect(texts).toContain("按颗数");
  expect(texts).toContain("正计时");
  // 智能排法的说明必须说清它读的是日程（旧版原话）。
  expect(texts.some((text) => text.includes("排到下一个待办之前"))).toBe(true);
});

test("本机模式读不到日程时给 4 颗兜底，不编截止时刻", async () => {
  const app = await openSheet();
  const texts = app.texts();
  // 本机模式永远有一个权威日程源（本机库），所以不存在「读不到计划」：
  // 没有可排的安排时给 4 颗兜底，而不是把用户晾在「时间不足」上。
  expect(texts.some((text) => text.includes("读不到计划"))).toBe(false);
  expect(texts.some((text) => text.includes("时间不足"))).toBe(false);
  expect(texts.some((text) => text.includes("至少留 10 分钟"))).toBe(false);
  // 抽屉与主内容一致展示「4 颗兜底」与实际可用总时长（不再是 0 分钟），底栏展示预计结束时间。
  expect(texts.some((text) => text.includes("今天没有后续安排 · 4 颗兜底"))).toBe(true);
  expect(texts.some((text) => text.includes("共 4 颗"))).toBe(true);
  expect(texts.some((text) => text.includes("0 分钟排"))).toBe(false);
  expect(texts.some((text) => text.includes("115 分钟排 4 颗"))).toBe(true);
  expect(texts).toContain("预计结束");
});

test("时长就在抽屉里调：专注 5..120、休息 5..30", async () => {
  const app = await openSheet();
  expect(app.texts()).toContain("专注时长");
  expect(app.texts()).toContain("休息时长");
  expect(app.texts()).toContain("25 分钟");
  expect(app.texts()).toContain("5 分钟");
  expect(app.texts()).toContain("整颗不变 · 末颗可缩短");
  expect(app.texts()).toContain("最少 5 分钟");

  // 专注时长步进是 5 分钟。
  await app.press("增加专注时长");
  await app.wait(300);
  expect(app.texts()).toContain("30 分钟");

  // 休息时长步进是 1 分钟。
  await app.press("增加休息时长");
  await app.wait(300);
  expect(app.texts()).toContain("6 分钟");
});

test("提前收手可调，并说明会被记住", async () => {
  const app = await openSheet();
  expect(app.texts()).toContain("提前收手");
  expect(app.texts()).toContain("20 分钟");
  // 第一次进来还没写过，所以是「改一次就会记住」而不是「已记住」——不能先声称记住了。
  expect(app.texts().some((text) => text.includes("改一次就会记住"))).toBe(true);

  await app.press("增加缓冲");
  await app.wait(300);
  expect(app.texts()).toContain("25 分钟");
});

test("按颗数：颗数旋钮改得动，且立刻重排", async () => {
  const app = await openSheet();
  await app.press("排法：按颗数");
  await app.wait(250);

  expect(app.texts()).toContain("颗数");
  expect(app.texts()).toContain("4 颗");

  await app.press("增加颗数");
  await app.wait(300);
  expect(app.texts()).toContain("5 颗");
  // 上下限（1..24）由领域层 `plan_count` 夹取，在 `crates/domain` 的单测里覆盖。
});

test("到点：今天/明天 + 时:分，可 ± 也可点数字输入", async () => {
  const app = await openSheet();
  await app.press("排法：到点");
  await app.wait(300);

  /** 卡片右上角写出来的绝对时刻（`今天 16:21`）。 */
  const absolute = () => app.texts().find((text) => /^(今天|明天) \d{2}:\d{2}$/.test(text));

  expect(app.texts()).toContain("截止时刻");
  expect(app.texts()).toContain("今天");
  expect(app.texts()).toContain("明天");
  expect(absolute()).toBeDefined();

  // 1) ± 步进
  const before = absolute();
  await app.press("小时加");
  await app.wait(300);
  expect(absolute()).not.toBe(before);

  // 2) 点数字 → 变成输入格（出现数字键盘）→ 按 0、9 → 确定
  await app.press("编辑小时");
  await app.wait(250);
  expect(app.texts()).toContain("确定");
  expect(app.texts()).toContain("退格");
  await app.press("数字0");
  await app.press("数字9");
  await app.wait(200);
  // 输入格显示正在输入的内容
  expect(app.texts()).toContain("09");
  await app.press("确定小时");
  await app.wait(350);
  expect(absolute()).toMatch(/^(今天|明天) 09:\d{2}$/);

  // 3) 非法输入不生效（99 点不是合法时刻），且不会把值改成「最近的一个」
  await app.press("编辑小时");
  await app.wait(250);
  await app.press("数字9");
  await app.press("数字9");
  await app.press("确定小时");
  await app.wait(350);
  expect(absolute()).toMatch(/^(今天|明天) 09:\d{2}$/);

  // 4) 退格把上一位删掉后再确定
  await app.press("编辑分钟");
  await app.wait(250);
  await app.press("数字3");
  await app.press("删一位分钟");
  await app.press("数字4");
  await app.press("数字0");
  await app.wait(200);
  expect(app.texts()).toContain("40");
  await app.press("确定分钟");
  await app.wait(350);
  expect(absolute()).toMatch(/^(今天|明天) 09:40$/);

  // 5) 切到明天：绝对时刻的日期部分跟着变
  await app.press("日期：明天");
  await app.wait(300);
  expect(absolute()).toMatch(/^明天 09:\d{2}$/);
});

test("正计时：不排计划、不进入休息，底栏换成「不限时 · 由你结束」", async () => {
  const app = await openSheet();
  await app.press("排法：正计时");
  await app.wait(250);
  const texts = app.texts();
  expect(texts.some((text) => text.includes("做多久算多久"))).toBe(true);
  expect(texts).toContain("不进入");
  expect(texts).toContain("不限时 · 由你结束");
  expect(texts).toContain("开始正计时");
});

test("关闭抽屉后回到计时页", async () => {
  const app = await openSheet();
  await app.press("关闭安排专注");
  await app.wait(300);
  expect(app.texts()).toContain("开始专注");
  expect(app.texts().some((text) => text.includes("安排专注"))).toBe(false);
});

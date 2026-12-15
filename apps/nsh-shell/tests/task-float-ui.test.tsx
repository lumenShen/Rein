// 任务返回悬浮窗界面验收：力量训练 / 户外跑步 / 番茄钟，窄屏与桌面避让，多任务切换。

import { expect, open, test } from "nsh/test";

type Rect = { x: number; y: number; width: number; height: number };

function assertAbove(upper: Rect | null, lower: Rect | null, label: string, minGap = 0) {
  expect(upper === null, `${label}: upper missing`).toBe(false);
  expect(lower === null, `${label}: lower missing`).toBe(false);
  expect(
    upper!.y + upper!.height <= lower!.y - minGap,
    `${label}: expected ${upper!.y + upper!.height} <= ${lower!.y - minGap}`,
  ).toBe(true);
}

async function startWorkout(app: Awaited<ReturnType<typeof open>>) {
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("label:开始训练");
  await app.waitFor("id:library-preview");
  await app.press("label:添加 深度俯卧撑");
  await app.waitFor("text:已选 1 个动作");
  await app.press("id:library-primary");
  await app.waitFor("text:准备开做");
}

test("力量训练收起后跨页显示悬浮窗，可推进阶段并返回全屏", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(250);
  await startWorkout(app);

  // 全屏训练时不显示悬浮窗。
  expect(app.shows("id:task-float-card")).toBe(false);

  await app.press("id:dock-minimize");
  await app.waitFor("id:task-float-card");
  await app.wait(260);
  // 运动主页原有的页内恢复条保持兼容。
  expect(app.shows("text:继续训练 · 自选训练")).toBe(true);
  expect(app.texts()).toContain("深度俯卧撑");
  expect(app.texts()).toContain("立即开始");

  // 切到日程页（含底栏 + AI 输入条 + 周期切换条）：悬浮窗必须落在全部底栏之上且对齐。
  await app.press("日程");
  await app.waitFor("id:agenda-pager");
  await app.wait(200);
  expect(app.shows("id:task-float-card")).toBe(true);

  const card = app.layout("id:task-float-card");
  const composer = app.layout("label:给 AI 发消息");
  const period = app.layout("label:浏览");
  const tabbar = app.layout("id:tabbar-main");
  expect(card!.x).toBe(16);
  expect(card!.x + card!.width).toBe(374);
  assertAbove(card, composer, "workout card above composer", 6);
  assertAbove(card, period, "workout card above period switch", 4);
  assertAbove(card, tabbar, "workout card above tabbar", 8);

  // 点主按钮推进：准备 → 做组 → 休息，不误打开全屏。
  await app.press("id:task-float-primary");
  await app.waitFor("text:完成本组");
  expect(app.shows("id:task-float-card")).toBe(true);
  expect(app.shows("id:dock-minimize")).toBe(false);

  await app.press("id:task-float-primary");
  await app.waitFor("text:跳过休息");
  expect(app.texts().some((text) => text.includes("休息中"))).toBe(true);
  expect(app.shows("id:dock-minimize")).toBe(false);

  // 点信息区返回全屏训练，悬浮窗消失。
  await app.press("id:task-float-open");
  await app.waitFor("id:dock-minimize");
  expect(app.shows("id:task-float-card")).toBe(false);
});

test("户外跑步：准备态关闭不留浮窗，开跑后收起进悬浮窗并支持暂停/恢复", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(250);
  await app.press("运动");
  await app.waitFor("text:本周运动");

  // 未开跑直接收起：退出跑步页，不产生悬浮窗。
  await app.press("去跑步");
  await app.waitFor("text:设定目标");
  await app.press("id:run-close");
  await app.waitFor("text:本周运动");
  expect(app.shows("id:task-float-card")).toBe(false);

  // 开跑后收起：最小化到悬浮窗（不再报错拦住）。
  await app.press("去跑步");
  await app.waitFor("text:开始跑步");
  await app.press("id:run-start");
  await app.waitFor("id:run-pause");
  await app.press("id:run-close");
  await app.waitFor("id:task-float-card");
  await app.wait(260);
  expect(app.texts()).toContain("户外跑");
  expect(app.shows("label:暂停跑步")).toBe(true);

  // 切到主页仍可见，就地暂停与继续。
  await app.press("label:主页");
  await app.wait(250);
  expect(app.shows("id:task-float-card")).toBe(true);
  await app.press("id:task-float-primary");
  await app.waitFor("label:继续跑步");
  expect(app.texts().some((text) => text.includes("已暂停"))).toBe(true);

  await app.press("id:task-float-primary");
  await app.waitFor("label:暂停跑步");

  // 回到运动页点「去跑步」应直接恢复进行中的跑步，而不是重置到「设定目标」。
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("去跑步");
  await app.waitFor("id:run-pause");
  expect(app.shows("text:设定目标")).toBe(false);
  expect(app.shows("id:task-float-card")).toBe(false);

  // 再次收起并通过悬浮窗返回箭头展开。
  await app.press("id:run-close");
  await app.waitFor("id:task-float-card");
  await app.wait(260);
  await app.press("id:task-float-return");
  await app.waitFor("id:run-pause");
  expect(app.shows("id:task-float-card")).toBe(false);
});

test("跑步收起时拦截开启力量训练（互斥保护）", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(250);
  await app.press("运动");
  await app.waitFor("text:本周运动");
  await app.press("去跑步");
  await app.waitFor("id:run-start");
  await app.press("id:run-start");
  await app.waitFor("id:run-pause");
  await app.press("id:run-close");
  await app.waitFor("id:task-float-card");

  await app.press("label:开始训练");
  await app.wait(200);
  expect(app.shows("text:先结束当前跑步，再开始力量训练。")).toBe(true);
  expect(app.shows("id:task-float-card")).toBe(true);
});

test("番茄钟跨页进悬浮窗且不与 AI 输入条重叠（窄屏 + 桌面）", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(250);
  await app.press("更多");
  await app.wait(250);
  await app.press("番茄钟");
  await app.waitFor("text:开始专注");
  await app.press("开始专注");
  await app.wait(300);
  // 在番茄钟本页时不显示悬浮窗。
  expect(app.shows("id:task-float-card")).toBe(false);

  await app.press("日程");
  await app.waitFor("id:task-float-card");
  await app.wait(260);
  expect(app.texts()).toContain("专注");
  expect(app.shows("label:结束这一段")).toBe(true);

  const card = app.layout("id:task-float-card");
  const composer = app.layout("label:给 AI 发消息");
  const period = app.layout("label:浏览");
  assertAbove(card, composer, "focus card above composer (narrow)", 6);
  assertAbove(card, period, "focus card above period (narrow)", 4);

  // 暂停 / 继续。
  await app.press("id:task-float-primary");
  await app.waitFor("label:继续");
  await app.press("id:task-float-primary");
  await app.waitFor("label:暂停");

  // 打开「更多」面板时悬浮窗自动让位，从面板切到「课表」后恢复并避让课表底条。
  await app.press("更多");
  await app.wait(250);
  expect(app.shows("id:task-float-card")).toBe(false);
  await app.press("课表");
  await app.waitFor("id:task-float-card");
  await app.wait(260);
  const ttCard = app.layout("id:task-float-card");
  const ttComposer = app.layout("label:给 AI 发消息");
  assertAbove(ttCard, ttComposer, "focus card above composer (timetable)", 50);

  // 点击返回番茄钟页。
  await app.press("label:打开番茄钟");
  await app.wait(300);
  expect(app.shows("id:task-float-card")).toBe(false);
  expect(app.shows("label:进入专注模式")).toBe(true);

  // 桌面端（1280×820）：悬浮窗位于主内容列居中且在输入框之上。
  const desk = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await desk.wait(300);
  await desk.press("番茄钟");
  await desk.waitFor("text:开始专注");
  await desk.press("开始专注 >> nth=0");
  await desk.wait(300);
  await desk.press("日程");
  await desk.waitFor("id:task-float-card");
  await desk.wait(260);

  const dCard = desk.layout("id:task-float-card");
  const dComposer = desk.layout("label:给 AI 发消息");
  assertAbove(dCard, dComposer, "focus card above composer (desktop)", 6);
  expect(dCard!.width <= 460).toBe(true);
});

test("训练与番茄钟并行时可通过独立切换键切换且跨 tick 不重置", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(250);
  // 先开番茄钟。
  await app.press("更多");
  await app.wait(250);
  await app.press("番茄钟");
  await app.waitFor("text:开始专注");
  await app.press("开始专注");
  await app.wait(250);
  // 再开训练并收起。
  await startWorkout(app);
  await app.press("id:dock-minimize");
  await app.waitFor("id:task-float-card");
  await app.wait(260);

  expect(app.texts()).toContain("深度俯卧撑");
  expect(app.shows("id:task-float-switch-focus")).toBe(true);

  // 切到番茄钟并等待超过 1 个 tick，确认不会被 tick 重置回训练。
  await app.press("id:task-float-switch-focus");
  await app.waitFor("id:task-float-switch-workout");
  expect(app.shows("label:打开番茄钟")).toBe(true);
  await app.wait(1_200);
  expect(app.shows("label:打开番茄钟")).toBe(true);
  expect(app.shows("id:task-float-switch-workout")).toBe(true);
});

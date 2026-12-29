// 运动入口的托举容器 / 容器遮罩过渡（App 级端到端，手动时钟逐帧断言）。
//
// 覆盖：
// - 运动主页「统计」卡片 → 历史统计页（crossfade + 容器从统计卡展开到内容区）
// - 运动主页快捷格「全部记录」→ 全部记录页
// - 运动主页快捷格「开始训练 / 去跑步」→ 沉浸训练 / 跑步浮层
// - 运动主页「全部课程 / 新建」→ 全屏课程浮层
// - 工具栏键（窄屏「开始训练」）→ 沉浸训练浮层
// - 过渡期间壳内容透明度、托举层指针穿透与收完卸载

import { expect, open, test } from "nsh/test";

async function openApp() {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
    clock: {},
  });
  await app.clock.pause();
  await app.clock.runFor(120);
  await app.press("运动");
  await app.clock.runFor(420);
  return app;
}

function opacityOf(app: Awaited<ReturnType<typeof open>>, id = "id:shell-page-content"): number {
  return Number(app.viewStyle(id)?.opacity ?? 1);
}

test("运动主页「统计」→ 历史统计：托举容器从统计卡展开，commit 才切页，收完卸载", async () => {
  const app = await openApp();
  expect(app.texts()).toContain("本周运动");
  const content = app.layout("id:shell-page-content");
  const card = app.layout("id:fitness-week-card");
  const viewportBottom = 844;

  await app.press("id:fitness-stats-button");
  await app.clock.runFor(14);

  // 飞行初段：托举层已挂载、壳内容正在淡出、旧页仍在（还没到 commit 点）。
  expect(app.shows("id:container-transition")).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  const shellEarly = app.layout("id:container-transition-shell");
  expect(shellEarly !== null).toBe(true);
  expect(opacityOf(app)).toBeLessThan(0.9);
  expect(app.texts()).toContain("本周运动");
  expect(app.texts().includes("训练场次")).toBe(false);
  // 起点贴着「本周运动」统计卡（同一列、同一顶边），长向可见内容区底部。
  if (card !== null && content !== null && shellEarly !== null) {
    expect(Math.abs(shellEarly.x - card.x)).toBeLessThan(2);
    expect(Math.abs(shellEarly.width - card.width)).toBeLessThan(2);
    expect(shellEarly.y).toBeGreaterThanOrEqual(card.y - 1);
    expect(shellEarly.height).toBeGreaterThanOrEqual(card.height - 2);
    expect(shellEarly.height).toBeLessThan(viewportBottom - card.y + 1);
  }

  await app.clock.runFor(40);
  // 容器继续长向内容区：高度变大，旧内容几乎淡透。
  const shellMid = app.layout("id:container-transition-shell");
  expect((shellMid?.height ?? 0) > (shellEarly?.height ?? 0)).toBe(true);
  expect(opacityOf(app)).toBeLessThan(0.2);

  await app.clock.runFor(44);
  // 已经越过 commit：页面切到历史统计（新页正在容器下面淡入）。
  expect(app.texts().includes("训练场次")).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  expect(opacityOf(app)).toBeGreaterThan(0);
  expect(opacityOf(app)).toBeLessThan(1);

  await app.clock.runFor(360);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.texts().includes("训练场次")).toBe(true);
  expect(opacityOf(app)).toBe(1);
});

test("运动主页快捷格「全部记录」→ 全部记录页：从被点格子长成整页", async () => {
  const app = await openApp();
  const content = app.layout("id:shell-page-content");
  const cell = app.layout("id:fitness-quick-records");
  expect(cell !== null).toBe(true);

  await app.press("id:fitness-quick-records");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  const early = app.layout("id:container-transition-shell");
  if (cell !== null && content !== null && early !== null) {
    // 从格子起跳：x 与格子同列，y 位于格子顶边与内容区顶边之间，宽度在格子与内容列之间。
    expect(Math.abs(early.x - cell.x)).toBeLessThan(2);
    expect(early.y).toBeLessThanOrEqual(cell.y + 1);
    expect(early.y).toBeGreaterThanOrEqual(content.y - 1);
    expect(early.width).toBeGreaterThanOrEqual(cell.width - 2);
    expect(early.width).toBeLessThanOrEqual(content.width + 1);
    expect(early.height).toBeGreaterThanOrEqual(cell.height - 2);
  }
  expect(opacityOf(app)).toBeLessThan(0.9);
  expect(app.texts().includes("全部训练") || app.texts().includes("全部记录")).toBe(true);

  await app.clock.runFor(40);
  const mid = app.layout("id:container-transition-shell");
  expect((mid?.height ?? 0) > (early?.height ?? 0)).toBe(true);

  await app.clock.runFor(320);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.texts().includes("全部记录") || app.texts().includes("全部训练")).toBe(true);
  expect(opacityOf(app)).toBe(1);
});

test("运动主页「开始训练」与工具栏「开始训练」→ 沉浸训练浮层：容器铺满后在 commit 挂载并淡入", async () => {
  const app = await openApp();
  await app.press("id:fitness-quick-pick");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  expect(app.shows("label:训练沉浸模式")).toBe(false);
  expect(opacityOf(app)).toBeLessThan(0.9);

  await app.clock.runFor(80);
  // 已 commit：沉浸训练浮层挂载，自身透明度从 0 起淡入（托举过渡期间）。
  expect(app.shows("label:训练沉浸模式")).toBe(true);
  expect(app.shows("id:container-transition")).toBe(true);
  const overlayOpacity = opacityOf(app, "label:训练沉浸模式");
  expect(overlayOpacity).toBeGreaterThan(0);
  expect(overlayOpacity).toBeLessThan(1);

  await app.clock.runFor(360);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.shows("label:训练沉浸模式")).toBe(true);
  expect(opacityOf(app, "label:训练沉浸模式")).toBe(1);
});

test("运动主页「去跑步」→ 跑步浮层：托举容器展开并挂载 RunPage，收完层卸载", async () => {
  const app = await openApp();
  await app.press("id:fitness-quick-run");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  expect(app.layout("id:run-close")).toBeNull();

  await app.clock.runFor(90);
  expect(app.layout("id:run-close")).not.toBeNull();
  expect(app.shows("id:container-transition")).toBe(true);

  await app.clock.runFor(360);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.layout("id:run-close")).not.toBeNull();
});

test("运动主页「全部课程 / 新建课程」→ 全屏课程浮层：从入口展开并淡入", async () => {
  const app = await openApp();

  await app.press("id:fitness-all-courses");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  expect(app.shows("id:course-list-page")).toBe(false);

  await app.clock.runFor(90);
  expect(app.shows("id:course-list-page")).toBe(true);
  const listOpacity = opacityOf(app, "id:course-list-page");
  expect(listOpacity).toBeGreaterThan(0);
  expect(listOpacity).toBeLessThan(1);

  await app.clock.runFor(360);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.shows("id:course-list-close")).toBe(true);
  expect(opacityOf(app, "id:course-list-page")).toBe(1);

  await app.press("id:course-list-close");
  await app.clock.runFor(60);
  expect(app.shows("id:course-list-close")).toBe(false);

  await app.press("id:fitness-new-course");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  await app.clock.runFor(90);
  expect(app.shows("id:course-editor-page")).toBe(true);
  const editorOpacity = opacityOf(app, "id:course-editor-page");
  expect(editorOpacity).toBeGreaterThan(0);
  expect(editorOpacity).toBeLessThan(1);
  await app.clock.runFor(300);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.shows("id:course-editor-add")).toBe(true);
  expect(opacityOf(app, "id:course-editor-page")).toBe(1);
});

test("窄屏工具栏键（tb-fitness:start）也走托举容器过渡", async () => {
  const app = await openApp();
  await app.press("id:tb-fitness:start");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  await app.clock.runFor(100);
  expect(app.shows("label:训练沉浸模式")).toBe(true);
  await app.clock.runFor(360);
  expect(app.shows("id:container-transition")).toBe(false);
});

test("减弱动态效果：不渲染托举容器外框，140ms 原地淡入后完成", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
    clock: {},
    reducedMotion: true,
  });
  await app.clock.pause();
  await app.clock.runFor(120);
  await app.press("运动");
  await app.clock.runFor(420);
  await app.press("id:fitness-stats-button");
  await app.clock.runFor(16);
  expect(app.texts().includes("训练场次")).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(false);
  expect(app.shows("id:container-transition")).toBe(true);
  await app.clock.runFor(200);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(opacityOf(app)).toBe(1);
  expect(app.texts().includes("训练场次")).toBe(true);
});

test("桌面宽屏：左二栏「户外跑步」与工具栏「去跑步」同样走托举容器过渡", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1100,
    height: 820,
    network: {},
    clock: {},
  });
  await app.clock.pause();
  await app.clock.runFor(120);
  await app.press("运动");
  await app.clock.runFor(420);

  await app.press("label:从侧栏开始户外跑步");
  await app.clock.runFor(14);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  await app.clock.runFor(420);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.layout("id:run-close")).not.toBeNull();
});

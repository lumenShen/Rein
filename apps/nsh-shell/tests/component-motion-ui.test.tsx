// 共享组件动画运行时无头端到端测试（手动时钟驱动 NSH 原生动画与计时器）。

import { expect, open, test } from "nsh/test";

async function openMotion(reducedMotion = false) {
  const app = await open("./component-motion-fixture.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    reducedMotion,
    clock: {},
  });
  await app.clock.pause();
  return app;
}

test("组件动画原语：开关滑块、折叠箭头、渐进卡片、注意反馈与透镜形变均可驱动", async () => {
  const app = await openMotion();

  await app.press("id:motion-toggle");
  await app.clock.runFor(500);
  expect(app.texts().join(" ")).toContain("checked=1");
  expect(app.shows("id:motion-knob")).toBe(true);

  await app.press("id:motion-disclosure-btn");
  await app.clock.runFor(500);
  expect(app.texts().join(" ")).toContain("expanded=1");
  expect(app.viewStyle("id:motion-chevron") !== null).toBe(true);

  await app.press("id:motion-shake-btn");
  await app.clock.runFor(300);
  expect(app.shows("id:motion-shake-box")).toBe(true);

  await app.press("id:motion-lens-btn");
  await app.clock.runFor(400);
  expect(app.shows("id:motion-lens-box")).toBe(true);

  expect(app.shows("id:reveal-card")).toBe(true);
});

test("Toast 在场：预置值直接落位、连续替换不闪退、退场收完卸载且轻点回调一次", async () => {
  const app = await openMotion();

  // 挂载时已有值：直接出现在终值，不做 0→1 入场，也不被首帧 effect 重播。
  expect(app.shows("id:app-toast")).toBe(true);
  expect(app.texts().join(" ")).toContain("预置提示");

  await app.press("id:toast-replace");
  await app.clock.runFor(320);
  expect(app.texts().join(" ")).toContain("替换提示");
  expect(app.texts().join(" ")).not.toContain("预置提示");

  // 轻点 Toast：走 onDismiss 同步外部状态，退场完成后卸载。
  await app.press("id:app-toast");
  await app.clock.runFor(300);
  expect(app.texts().join(" ")).toContain("dismiss=1");
  expect(app.shows("id:app-toast")).toBe(false);

  // 外部再次清空且原本就未挂载：幂等无副作用。
  await app.press("id:toast-clear");
  await app.clock.runFor(300);
  expect(app.shows("id:app-toast")).toBe(false);
});

test("Toast 退场中途被新消息打断：旧退场回调作废，不能把新提示卸载", async () => {
  const app = await openMotion();

  await app.press("id:toast-interrupt-flow");
  // 推进 60ms：50ms 的外部清空已触发退场（总时长 180ms），新消息 110ms 尚未到达。
  await app.clock.runFor(60);
  expect(app.shows("id:app-toast")).toBe(true);

  // 再推进 60ms 到 120ms：110ms 的新消息到达，打断退场。
  await app.clock.runFor(60);
  expect(app.texts().join(" ")).toContain("打断退场的新提示");
  expect(app.texts().join(" ")).not.toContain("即将收起的提示");

  // 越过旧退场的原定结束时刻（50 + 180 = 230ms）：新 Toast 必须仍在。
  await app.clock.runFor(300);
  expect(app.shows("id:app-toast")).toBe(true);
  expect(app.texts().join(" ")).toContain("打断退场的新提示");

  await app.press("id:toast-clear");
  await app.clock.runFor(300);
  expect(app.shows("id:app-toast")).toBe(false);
});

test("减弱动态效果：保留淡入淡出反馈，开关/Toast 状态终值与卸载时机仍正确", async () => {
  const app = await openMotion(true);

  expect(app.shows("id:app-toast")).toBe(true);
  await app.press("id:toast-clear");
  await app.clock.runFor(250);
  expect(app.shows("id:app-toast")).toBe(false);

  await app.press("id:toast-replace");
  await app.clock.runFor(250);
  expect(app.shows("id:app-toast")).toBe(true);
  expect(app.texts().join(" ")).toContain("替换提示");

  await app.press("id:motion-toggle");
  await app.press("id:motion-disclosure-btn");
  await app.clock.runFor(300);
  expect(app.texts().join(" ")).toContain("checked=1");
  expect(app.texts().join(" ")).toContain("expanded=1");

  // 减弱动态效果下注意反馈直接跳过，不抖动也不报错。
  await app.press("id:motion-shake-btn");
  await app.clock.runFor(300);
  expect(app.shows("id:motion-shake-box")).toBe(true);
});

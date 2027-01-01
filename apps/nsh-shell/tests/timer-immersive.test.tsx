// 专注模式（沉浸层）：重设计后它不再是开始后的必经页，而是用户主动进入的一层。
//
// 这里锁住四件事：
//   1. 开始专注后留在计时页（主卡才看得到上下文与节律）；专注模式需显式进入；
//   2. L1 有整屏读数、暂停/提前结束、退出与 🔒 强制模式；
//   3. 强制模式默认关闭，文案说清「离开这个窗口会结束本段」；
//   4. L2 完全沉浸去掉 chrome，点击任意处 / 返回按钮回到 L1，退出回到计时页。

import { open, expect, test } from "nsh/test";

async function openTimer(storage?: Record<string, string>) {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
    ...(storage === undefined ? {} : { storage }),
  });
  await app.wait(300);
  await app.press("更多");
  await app.wait(250);
  await app.press("番茄钟");
  await app.wait(350);
  return app;
}

async function openImmersive(storage?: Record<string, string>) {
  const app = await openTimer(storage);
  await app.press("开始专注");
  await app.wait(300);
  await app.press("进入专注模式");
  await app.wait(350);
  return app;
}

test("开始专注后留在主卡，专注模式由用户显式进入", async () => {
  const app = await openTimer();
  await app.press("开始专注");
  await app.wait(350);
  const running = app.texts();
  expect(running).toContain("专注中");
  expect(running).toContain("暂停");
  expect(running).toContain("提前结束");
  // 开始后没有自动掉进沉浸层：主卡、节律与完成回流仍然可见。
  expect(running.some((text) => text.includes("强制模式"))).toBe(false);
  expect(running).toContain("本次节律");

  await app.press("进入专注模式");
  await app.wait(350);
  const immersive = app.texts();
  expect(immersive.some((text) => /^2[45]:\d\d$/.test(text))).toBe(true);
  expect(immersive).toContain("暂停");
  expect(immersive).toContain("提前结束");
  expect(immersive).toContain("退出");
});

test("强制模式默认关闭，且说明它会结束本段", async () => {
  const app = await openImmersive();
  const texts = app.texts();
  expect(texts).toContain("🔒 强制模式已关");
  expect(texts.some((text) => text.includes("离开这个窗口会结束本段"))).toBe(true);
});

test("打开强制模式后状态如实反映", async () => {
  const app = await openImmersive();
  await app.press("开启强制模式");
  await app.wait(250);
  expect(app.texts()).toContain("🔒 强制模式已开");
});

test("强制模式从 Storage 读回上次保存的开启状态", async () => {
  const app = await openImmersive({ "rein.focus.forced.v1": "on" });
  expect(app.texts()).toContain("🔒 强制模式已开");

  await app.press("关闭强制模式");
  await app.wait(250);
  expect(app.texts()).toContain("🔒 强制模式已关");
});

test("完全沉浸去掉控制簇，点击任意处返回专注层", async () => {
  const app = await openImmersive();
  await app.press("进入完全沉浸");
  await app.wait(300);
  const deep = app.texts();
  expect(deep).toContain("点击任意处返回专注层");
  // L2 不渲染沉浸层自己的控制簇（页面在背后仍留在可访问树里，不能拿页面按钮判断）。
  expect(deep).not.toContain("🔒 强制模式已关");
  expect(deep).not.toContain("退出");

  await app.press("返回专注层");
  await app.wait(300);
  expect(app.texts()).toContain("提前结束");
  expect(app.texts()).toContain("退出");
});

test("退出沉浸层回到计时页运行态", async () => {
  const app = await openImmersive();
  await app.press("退出专注模式");
  await app.wait(350);
  const texts = app.texts();
  expect(texts).toContain("暂停");
  expect(texts).toContain("提前结束");
  expect(texts).toContain("本次节律");
  expect(texts.some((text) => text.includes("强制模式"))).toBe(false);
});

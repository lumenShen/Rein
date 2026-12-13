// 沉浸层：整屏、大读数、工具簇，以及 🔒 强制模式的默认关闭。
//
// 强制模式在这条用例里锁定的是**默认值**：旧版是无条件生效的（离开前台就结束本段），
// 那是个破坏性默认值——用户切窗口看一眼课表就被判作中途停下。v3 里它必须由用户显式打开，
// 且打开后也要说清「会结束本段」。

import { open, expect, test } from "nsh/test";

async function openImmersive() {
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
  await app.press("进入专注模式");
  await app.wait(350);
  return app;
}

test("进入沉浸层：整屏读数 + 工具簇", async () => {
  const app = await openImmersive();
  const texts = app.texts();
  expect(texts.some((text) => text.includes("25:00"))).toBe(true);
  expect(texts).toContain("暂停");
  expect(texts).toContain("结束这一段");
  expect(texts).toContain("退出");
  // 注意：底下的计时页**仍在无障碍树里**（浮层只是视觉遮挡），所以这里不能断言
  // 「页面的文字都消失」——那会逼着实现去做 `visibility` 切换，而它会让读屏软件
  // 在退出浮层后丢掉焦点。锁住的是「浮层自己的东西在」。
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

test("退出沉浸层回到计时页", async () => {
  const app = await openImmersive();
  await app.press("退出专注模式");
  await app.wait(350);
  const texts = app.texts();
  expect(texts).toContain("开始专注");
  expect(texts).toContain("安排");
  expect(texts.some((text) => text.includes("强制模式"))).toBe(false);
});

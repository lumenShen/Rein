// 运动主页的界面验收：肌肉热力图就长在主页里（用户要求），桌面与窄屏都要在。
//
// 入口是 `fitness-home-entry.tsx`（只画这一页）：无宿主的演示态拿不到热力图数据，
// 走 App.tsx 这一块不会渲染，测不到「在主页里」这件事。

import { open, expect, test } from "nsh/test";

function has(app: { texts(): string[] }, needle: string): boolean {
  return app.texts().some((text) => text.includes(needle));
}

test("桌面：热力图在主页里，两块状态板跟在后面", async () => {
  const app = await open("./fitness-home-entry.tsx", {
    platform: "windows",
    width: 900,
    height: 1600,
    network: {},
  });

  await app.waitFor("text:本周运动");
  await app.waitFor("text:训练课程");

  // 热力图与它的两块板都在这一页上，而不是被挪到左二栏。
  await app.waitFor("text:肌肉热力图");
  expect(has(app, "大机群")).toBe(true);
  expect(has(app, "小肌群")).toBe(true);
  expect(has(app, "分 · 10 群平均")).toBe(true);

  // 上面几块内容也都还在（热力图的加入没有把主页挤掉）。
  expect(has(app, "本周运动")).toBe(true);
  expect(has(app, "快速入口") || has(app, "开始训练")).toBe(true);
  expect(has(app, "推日")).toBe(true);
});

test("窄屏：同一块热力图，两块板落成一列 / 两列", async () => {
  const app = await open("./fitness-home-entry.tsx", {
    platform: "windows",
    width: 390,
    height: 2200,
    network: {},
  });

  await app.waitFor("text:本周运动");
  await app.waitFor("text:肌肉热力图");
  expect(has(app, "大机群")).toBe(true);
  expect(has(app, "小肌群")).toBe(true);
  expect(has(app, "未练")).toBe(true);
});

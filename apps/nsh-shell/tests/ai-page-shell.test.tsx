// 手机 AI 页必须走标准页面壳：标题栏由 PageShell 绘制在悬浮玻璃层，
// 内容从顶部渐隐带下方起排，不被自绘顶栏或渐进模糊挡住。

import { open, expect, test } from "nsh/test";

test("手机 AI 页使用标准页面壳标题栏，标题不被顶部渐隐挡住", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
  });
  await app.wait(400);
  await app.press("id:tabbar-main >> AI");
  await app.waitFor("id:ai-proactive-shell");
  await app.wait(300);

  expect(app.shows("id:shell-toolbar-title")).toBe(true);
  expect(app.texts()).toContain("AI");
  const title = app.layout("id:shell-toolbar-title");
  expect(title === null).toBe(false);
  expect(title!.y >= 0).toBe(true);
  const shell = app.layout("id:ai-proactive-shell");
  expect(shell === null).toBe(false);
  expect(shell!.y >= 58).toBe(true);
  expect(app.shows("label:AI 设置")).toBe(true);
  expect(app.shows("label:历史记录搜索")).toBe(true);
});

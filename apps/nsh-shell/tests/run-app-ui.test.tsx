// App 级跑步入口：运动主页 → 去跑步 → 开始 → 暂停。
//
// 这一条只走演示回放（没有 `__REIN_RUN__`），验证入口、浮层、与心率卡共存；
// 保存需要真实 Service，不在无宿主测试里假装成功。

import { expect, open, test } from "nsh/test";

test("运动主页能进跑步，开始与暂停都在浮层里", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
  });

  await app.press("运动");
  await app.waitFor("text:本周运动");
  expect(app.texts()).toContain("去跑步");

  await app.press("去跑步");
  await app.waitFor("text:设定目标");
  expect(app.texts()).toContain("开始跑步");

  await app.press("id:run-start");
  await app.waitFor("text:暂停");
  let texts = app.texts();
  // 有 nshm 时走真实定位（无 fix），没有时走回放；两者都允许。
  expect(texts.includes("演示") || texts.includes("正在准备定位…")).toBe(true);
  expect(texts).toContain("时长");
  expect(texts).toContain("心率");

  await app.press("id:run-pause");
  await app.waitFor("text:继续");
  expect(app.texts()).toContain("已暂停 · 计时停止");
});

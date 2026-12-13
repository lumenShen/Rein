// 跑步页交互：准备 → 开始 → 暂停 → 继续 → 结算。
//
// 走真实的 ReplayRunSource 与 Canvas（无 Service、无 GPS），验证：
// 1) 准备页目标控件存在；
// 2) 开始后 HUD 出现距离/配速/时长/心率卡；
// 3) 暂停/继续切换按钮与徽标；
// 4) 结算页出现逐公里分段与保存入口。

import { expect, open, test } from "nsh/test";

test("跑步：准备、开始、暂停、继续、结算", async () => {
  const app = await open("./run-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });

  await app.waitFor("text:设定目标");
  expect(app.texts()).toContain("自由跑");
  expect(app.texts()).toContain("开始跑步");

  await app.press("id:run-start");
  await app.waitFor("text:暂停");
  let texts = app.texts();
  expect(texts).toContain("时长");
  expect(texts).toContain("平均配速");
  expect(texts).toContain("心率");
  expect(texts).toContain("演示");
  expect(texts).toContain("专业数据");
  expect(texts).toContain("等强配速 GAP");
  expect(texts).toContain("配速趋势");
  expect(texts).toContain("海拔剖面");

  // 抽屉把手可切换档位（medium → expanded → peek）
  await app.press("id:run-drawer-grabber");
  await app.waitFor("text:下拉收起看地图");
  await app.press("id:run-drawer-grabber");
  await app.waitFor("text:上拉查看更多数据");

  await app.press("id:run-pause");
  await app.waitFor("text:继续");
  expect(app.texts()).toContain("已暂停 · 计时停止");

  await app.press("id:run-resume");
  await app.waitFor("text:暂停");

  // 测试专用按钮：跳过 5 秒长按
  await app.press("id:test-finish");
  await app.waitFor("text:本次结果");
  texts = app.texts();
  expect(texts).toContain("逐公里分段");
  expect(texts).toContain("保存训练");
  expect(texts).toContain("放弃不保存");
});

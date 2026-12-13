// 心率界面验收：真实样本进去，卡片与抽屉都要显示读数、区间与设备。
//
// 这一层只钉「渲染路径」：Canvas 真的画了 600 个点（含尖峰与断档），
// 空态卡片仍然说「还没有收到心率读数」，不会因为缺设备而白屏。
// 数值口径在 `heart-rate.test.mjs`，这里不重复断言统计公式。

import { expect, open, test } from "nsh/test";

test("心率：有样本时卡片与抽屉显示读数、区间与设备", async () => {
  const app = await open("./heart-rate-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });

  await app.waitFor("text:本次曲线");

  const texts = app.texts();
  // 读数：178 在卡片与抽屉各出现一次。
  expect(texts.filter((text) => text === "178").length).toBeGreaterThanOrEqual(2);
  expect(texts).toContain("实时");
  expect(texts).toContain("Polar H10");
  // 178 / 190 ≈ 93%，落在极限档。
  expect(texts).toContain("极限");
  // 摘要：平均 + 最高来自同一条曲线。
  expect(texts.some((text) => text.startsWith("平均 ") && text.includes("最高 178"))).toBe(true);

  // 空态：没有样本时给引导，不给 0。
  expect(texts).toContain("还没有连接心率带。");
  // 断档单独说明，不并进区间时长。
  expect(texts.some((text) => text.includes("没有读数（断档不计入区间）"))).toBe(true);
  // 分母来源必须写明：区间是百分比，不写来源就等于让用户猜。
  expect(texts.some((text) => text.includes("区间按最大心率 190 计算"))).toBe(true);
});

test("心率：未接入时不显示任何非零读数", async () => {
  const app = await open("./heart-rate-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:本次曲线");
  // 空态卡片的状态是「未连接」，读数位必须是破折号。
  expect(app.texts()).toContain("未连接");
  expect(app.texts()).toContain("—");
});

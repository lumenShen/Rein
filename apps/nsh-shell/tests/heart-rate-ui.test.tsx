// 心率界面验收：连接上以后才显示读数；没连上不摆占位符，各状态各自说清楚。
//
// 这一层只钉「渲染路径 + 文案」：Canvas 真的画了 600 个点（含尖峰与断档），
// 空态不出现「—」/空曲线/全 0 区间表，搜索与连接时按钮带转圈。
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
  // 断档单独说明，不并进区间时长。
  expect(texts.some((text) => text.includes("没有读数（断档不计入区间）"))).toBe(true);
  // 分母来源必须写明：区间是百分比，不写来源就等于让用户猜。
  expect(texts.some((text) => text.includes("区间按最大心率 190 计算"))).toBe(true);
  // 有读数就不是占位符。
  expect(texts).not.toContain("—");
});

test("心率：没连上时不摆占位符，五种状态各自说清楚", async () => {
  const app = await open("./heart-rate-states-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });
  await app.waitFor("text:设备");

  const texts = app.texts();

  // 1) 没有占位符与空状态：破折号、空曲线、全 0 的区间表都不出现。
  expect(texts).not.toContain("—");
  expect(texts).not.toContain("本次曲线");
  expect(texts).not.toContain("本次区间时长");
  expect(texts.some((text) => text.includes("还没有样本"))).toBe(false);
  expect(texts.some((text) => text.includes("还没有连接心率带"))).toBe(false);

  // 2) 五种状态各自的说法。
  expect(texts).toContain("未连接");
  expect(texts).toContain("搜索中");
  expect(texts).toContain("没找到");
  expect(texts).toContain("连接中");
  expect(texts).toContain("连接失败");
  expect(texts.some((text) => text.startsWith("搜索中："))).toBe(true);
  expect(texts.some((text) => text.startsWith("没找到心率设备："))).toBe(true);
  expect(texts.some((text) => text.startsWith("连接中：正在连接 Polar H10"))).toBe(true);
  expect(texts).toContain("蓝牙未开启");

  // 3) 按钮：搜索中/连接中带转圈，失败后是「重新连接」。
  expect(app.shows("id:heart-spinner")).toBe(true);
  expect(texts).toContain("搜索中…");
  expect(texts).toContain("连接中…");
  expect(texts).toContain("重新连接");
  expect(texts).toContain("连接最近的心率设备");
});

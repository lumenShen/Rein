// 运动主页纯计算小工具看板 UI 冒烟测试。
import { expect, open, test } from "nsh/test";

test("运动主页显示纯计算小工具看板", async () => {
  const app = await open("./fitness-home-entry.tsx", {
    platform: "windows",
    width: 900,
    height: 1800,
    network: {},
  });
  await app.waitFor("text:本周运动");
  await app.waitFor("text:运动计算小工具");
  const texts = app.texts();
  expect(texts).toContain("配速 / 完赛换算");
  expect(texts).toContain("坡度 GAP 计算");
  expect(texts).toContain("最大心率 / 区间");
  expect(texts).toContain("周训练负荷速算");
});

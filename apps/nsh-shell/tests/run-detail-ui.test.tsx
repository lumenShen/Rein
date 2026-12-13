import { expect, open, test } from "nsh/test";

test("跑步详情：摘要、分段与手动距离提示", async () => {
  const app = await open("./run-detail-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });

  await app.waitFor("text:跑步 · 5.00 km");
  const texts = app.texts();
  expect(texts).toContain("5.00");
  expect(texts).toContain("5'54\"");
  expect(texts).toContain("逐公里分段");
  expect(texts).toContain("1 km");
  expect(texts).toContain("这场没有轨迹（手动距离）");
});

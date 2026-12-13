import { expect, open, test } from "nsh/test";

test("关闭守卫：列出任务、说明与两个底线动作", async () => {
  const app = await open("./close-guard-entry.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
  });

  await app.waitFor("text:有存在的任务未结束");
  const texts = app.texts();
  expect(texts).toContain("1. 户外跑 · 5.23 km");
  expect(texts).toContain("正在记录 · 12:34 · GPS 良好");
  expect(texts).toContain("2. 番茄钟 · 专注 18:42");
  expect(texts).toContain("远端 · 代管");
  expect(texts).toContain("停止并保存");
  expect(texts).toContain("查看情况");
  expect(texts).toContain("关闭程序");
  expect(texts).toContain("取消，继续当前任务");
});

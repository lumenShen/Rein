// 页面橡皮筋滚动容器（RubberBandScrollView）真实手势验收：
// 顶部下拉、底部上推时内容做纯位移偏移（阻尼小于手拽距离），松手目标回 0；
// 列表中段正常往下拖时把手势留给原生滚动，不触发越界拉伸。

import { expect, open, test } from "nsh/test";

function readNumber(texts: readonly string[], prefix: string): number {
  const line = texts.find((t) => t.startsWith(prefix));
  if (!line) throw new Error(`missing text with prefix ${prefix}: ${texts.join(" | ")}`);
  return Number(line.slice(prefix.length).trim());
}

test("顶部边界下拉：拖出去是纯位移阻尼偏移，松手回弹到 0", async () => {
  const app = await open("./rubber-band-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);
  expect(readNumber(app.texts(), "OFFSET")).toBe(0);

  await app.dragAndHold("id:rb-top-card", { y: 140 });
  try {
    await app.wait(100);
    const pulled = readNumber(app.texts(), "OFFSET");
    expect(pulled).toBeGreaterThan(30);
    expect(pulled).toBeLessThan(140);
  } finally {
    await app.drop();
  }
  expect(readNumber(app.texts(), "OFFSET")).toBe(0);
  await app.wait(700);
});

test("中段鼠标拖拽不触发越界，底部边界上推松手回弹到 0", async () => {
  const app = await open("./rubber-band-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);

  // 在中段往上拽：不在顶部边界，不得误触发下拉橡皮筋（OFFSET 保持 0）。
  await app.dragAndHold("id:rb-top-card", { y: -140 });
  try {
    await app.wait(120);
    expect(readNumber(app.texts(), "OFFSET")).toBe(0);
  } finally {
    await app.drop();
  }

  // 滚到底部（app.scroll 正数朝内容末尾），再往上拽进入底部橡皮筋。
  try {
    await app.scroll("id:rb-scroll", 10000);
  } catch {
    // 到底时原生 scroll 拒绝继续滚出范围。
  }
  await app.wait(500);

  await app.dragAndHold("id:rb-scroll-content", { y: -120 });
  try {
    await app.wait(100);
    const pulled = readNumber(app.texts(), "OFFSET");
    expect(pulled).toBeLessThan(-30);
  } finally {
    await app.drop();
  }
  expect(readNumber(app.texts(), "OFFSET")).toBe(0);
  await app.wait(700);
});

// 动作库卡片区「一行几张」的验收：窗口越宽，一行越多张；卡片有自己的 max-width。
//
// 为什么不走 App.tsx：那条路要过整棵壳、演示数据与宿主。这里直接喂一份 12 张卡的样本
// （两个器械分组，7 + 5），窗口里只有动作库本身，量出来的就是卡片区的真实布局
// （`app.layout` 读的是布局后的框），不依赖截图与像素对比。

import { open, expect, test } from "nsh/test";

/** 一次开窗：量出「第一行的卡片数」和「每张卡的宽度」。 */
async function measure(width: number): Promise<{
  columns: number;
  widths: number[];
  firstX: number;
}> {
  const app = await open("./library-grid-entry.tsx", { platform: "windows", width, height: 900 });
  await app.waitFor("id:library-list");
  const boxes = Array.from({ length: 12 }, (_, index) => app.layout(`id:library-points-c${index}`))
    .filter((box) => box !== null);
  expect(boxes.length).toBeGreaterThan(0);
  const rows = new Map<number, number[]>();
  for (const box of boxes) {
    const key = Math.round(box!.y);
    rows.set(key, [...(rows.get(key) ?? []), Math.round(box!.width)]);
  }
  const ordered = [...rows.entries()].sort((a, b) => a[0] - b[0]);
  // 每一行里的卡片同宽：最后一行不满也不会被拉宽（这就是 max-width 的作用）。
  for (const [, widths] of ordered) {
    expect(Math.min(...widths)).toBe(Math.max(...widths));
  }
  return { columns: ordered[0][1].length, widths: ordered[0][1], firstX: Math.round(boxes[0]!.x) };
}

test("窄屏（手机宽度）保持一行两张", async () => {
  const { columns, widths } = await measure(390);
  expect(columns).toBe(2);
  expect(Math.max(...widths)).toBeLessThanOrEqual(340);
});

test("宽窗口一行三张、四张、五张", async () => {
  expect((await measure(900)).columns).toBe(3);
  expect((await measure(1200)).columns).toBe(4);
  expect((await measure(1900)).columns).toBe(5);
});

test("再宽也不超过 5 张：卡片封顶 340，整块内容居中", async () => {
  const wide = await measure(2560);
  expect(wide.columns).toBe(5);
  expect(Math.max(...wide.widths)).toBeLessThanOrEqual(340);
  // 左栏 112 + 居中留白：卡片区不应该还贴着左栏（那说明没居中、右端留了一大块空白）。
  expect(wide.firstX).toBeGreaterThan(300);
});

test("卡片区外面多套了一层：列表照常滚动", async () => {
  // 窗口矮到一屏放不下 12 张：滚到底之后，最后一张卡应该真的在窗口里（外层 `View`
  // 没有把高度撑开、也没有把列表压成不可滚）。
  const app = await open("./library-grid-entry.tsx", { platform: "windows", width: 1200, height: 420 });
  await app.waitFor("id:library-list");
  try {
    await app.scroll("id:library-list", 4000);
  } catch {
    // 内容不够长时 `scroll` 会拒绝，滚到底就行。
  }
  await app.waitFor("id:library-points-c11");
  const last = app.layout("id:library-points-c11");
  expect(last).not.toBeNull();
  expect(last!.y).toBeLessThan(420);
  expect(last!.y + last!.height).toBeGreaterThan(0);
});

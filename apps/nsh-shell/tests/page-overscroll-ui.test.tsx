// 页面橡皮筋滚动容器（RubberBandScrollView）真实手势验收：
// 1. 顶部边界下拉：纯位移阻尼偏移，松手回弹到 0；
// 2. 任意位置起拖（鼠标/手指）：界内正常滚动，不再要求起手就在顶/底；
// 3. 中途拖过边界：同一手势内连续进入越界超伸，松手拉回；
// 4. 松手惯性滑到边界：撞边后超伸再拉回（不是瞬间硬停）。

import { expect, open, test } from "nsh/test";

function readNumber(texts: readonly string[], prefix: string): number {
  const line = texts.find((t) => t.startsWith(prefix));
  if (!line) throw new Error(`missing text with prefix ${prefix}: ${texts.join(" | ")}`);
  return Number(line.slice(prefix.length).trim());
}

function readPeaks(texts: readonly string[]): { down: number; up: number } {
  const line = texts.find((t) => t.startsWith("PEAKS "));
  if (!line) throw new Error(`missing PEAKS: ${texts.join(" | ")}`);
  const [down, up] = line.slice("PEAKS ".length).trim().split(/\s+/u).map(Number);
  return { down, up };
}

const SPACER_DOWN = { type: "down", target: "id:rb-spacer", position: { x: 180, y: 700 } } as const;

function upwardMoves(count: number, step = 40) {
  return Array.from({ length: count }, (_, i) => ({
    type: "move" as const,
    position: { x: 180, y: 700 - step * (i + 1) },
  }));
}

test("顶部边界鼠标下拉：拖出去是纯位移阻尼偏移，松手回弹到 0", async () => {
  const app = await open("./rubber-band-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);
  expect(readNumber(app.texts(), "OFFSET")).toBe(0);

  await app.dragAndHold("id:rb-top-card", { y: 140 });
  try {
    await app.wait(80);
    const pulled = readNumber(app.texts(), "OFFSET");
    expect(pulled).toBeGreaterThan(30);
    expect(pulled).toBeLessThan(140);
  } finally {
    await app.drop();
  }
  expect(readNumber(app.texts(), "OFFSET")).toBe(0);
  await app.wait(700);
});

test("任意位置起拖（鼠标）：界内拖动直接滚动内容，不要求起手在边界", async () => {
  const app = await open("./rubber-band-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);
  expect(readNumber(app.texts(), "SCROLLY")).toBe(0);

  // 从页面中段（不在顶也不在底）按住往下拽：内容跟着滚动，而不是什么都发生不了。
  await app.dragAndHold("id:rb-top-card", { y: -140 });
  try {
    await app.wait(80);
    const scrolled = readNumber(app.texts(), "SCROLLY");
    expect(scrolled).toBeGreaterThan(60);
    expect(readNumber(app.texts(), "OFFSET")).toBe(0);
  } finally {
    await app.drop();
  }
  await app.wait(300);
  expect(readNumber(app.texts(), "OFFSET")).toBe(0);
  const peaks = readPeaks(app.texts());
  expect(peaks.down).toBe(0);
  expect(peaks.up).toBe(0);
});

test("任意位置起拖并在中途拖过边界：连续超伸，松手拉回", async () => {
  const app = await open("./rubber-band-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);

  try {
    await app.scroll("id:rb-scroll", 10000);
  } catch {
    // 到底时原生 scroll 拒绝继续滚出范围。
  }
  await app.wait(150);
  const maxScroll = readNumber(app.texts(), "SCROLLY");
  try {
    await app.scroll("id:rb-scroll", -500);
  } catch {
    // 已经在顶部。
  }
  await app.wait(150);
  const startScroll = readNumber(app.texts(), "SCROLLY");
  expect(startScroll).toBeGreaterThan(300);
  expect(startScroll).toBeLessThan(maxScroll - 200);

  // 起手位置在列表中部；一口气上拖，越过底部后同一个手势直接进入负向超伸。
  await app.touch([{ id: 1, actions: [SPACER_DOWN, ...upwardMoves(18)] }]);
  await app.wait(40);
  const held = app.texts();
  expect(readNumber(held, "SCROLLY")).toBe(maxScroll);
  expect(readNumber(held, "OFFSET")).toBeLessThan(-20);
  expect(readPeaks(held).down).toBeLessThan(-20);

  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  await app.wait(1200);
  const settled = app.texts();
  expect(readNumber(settled, "OFFSET")).toBe(0);
  expect(readNumber(settled, "SCROLLY")).toBe(maxScroll);
});

test("松手惯性滑到边界：撞边后超伸再拉回，不是瞬间硬停", async () => {
  const app = await open("./rubber-band-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);

  try {
    await app.scroll("id:rb-scroll", 10000);
  } catch {
    // 已经到底。
  }
  await app.wait(150);
  const maxScroll = readNumber(app.texts(), "SCROLLY");
  // 退到离底部约 300px 的中段。
  try {
    await app.scroll("id:rb-scroll", -300);
  } catch {
    // 已经在顶部。
  }
  await app.wait(150);
  const startScroll = readNumber(app.texts(), "SCROLLY");
  expect(startScroll).toBeLessThan(maxScroll - 150);

  // 快速上甩（每帧 40pt），松手后靠惯性滑到底部。
  await app.touch([
    {
      id: 2,
      actions: [SPACER_DOWN, ...upwardMoves(4), { type: "up" }],
    },
  ]);
  await app.wait(1400);

  const texts = app.texts();
  expect(readNumber(texts, "SCROLLY")).toBe(maxScroll);
  expect(readNumber(texts, "OFFSET")).toBe(0);
  const peaks = readPeaks(texts);
  // 惯性撞到底部后先朝外（负向）超伸，再被弹簧拉回；回弹到 0 时还有轻微正向过冲。
  expect(peaks.down).toBeLessThan(-15);
  expect(peaks.up).toBeGreaterThan(0.5);
});

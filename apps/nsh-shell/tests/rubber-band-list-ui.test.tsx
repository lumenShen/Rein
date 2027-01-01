// 虚拟化列表宿主（RubberBandList）真实手势验收：
// - 任意位置起拖 + 松手惯性滑到底部 → 撞边超伸再拉回；
// - 中途拖过底部边界 → 连续进入越界；达到阈值松手 → 跨层提交（带回调 detail）；
// - 未达阈值松手 → 不提交、弹簧收回、阶段回落 idle；
// - 句柄 scrollToIndex 仍可程序化跳转（保留虚拟化列表能力）。
//
// 触摸坐标（相对 down 目标 id:rb-list）始终留在视口范围内（y 600 → 40），
// 列表仍是真实虚拟化 List（30 行，只渲染视口附近的行）。

import { expect, open, test } from "nsh/test";

function num(texts: readonly string[], prefix: string): number {
  const line = texts.find((t) => t.startsWith(prefix));
  if (!line) throw new Error(`missing ${prefix}: ${texts.join(" | ")}`);
  return Number(line.slice(prefix.length).trim());
}

function textOf(texts: readonly string[], prefix: string): string {
  const line = texts.find((t) => t.startsWith(prefix));
  if (!line) throw new Error(`missing ${prefix}: ${texts.join(" | ")}`);
  return line.slice(prefix.length).trim();
}

function peaks(texts: readonly string[]): { down: number; up: number } {
  const [down, up] = textOf(texts, "PEAKS ").split(/\s+/u).map(Number);
  return { down, up };
}

/** 从行内 y=600 起手，每帧上移 40pt（手指始终留在行内，坐标非负）。 */
function upwardMoves(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    type: "move" as const,
    position: { x: 120, y: 600 - 40 * (i + 1) },
  }));
}

test("虚拟列表：任意位置起拖，松手惯性滑到底部会超伸再拉回", async () => {
  const app = await open("./rubber-band-list-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(250);

  try {
    await app.scroll("id:rb-list", 10000);
  } catch {
    // 已经到底。
  }
  await app.wait(150);
  const maxScroll = num(app.texts(), "SCROLLY");
  expect(maxScroll).toBeGreaterThan(1500);

  try {
    await app.scroll("id:rb-list", -450);
  } catch {
    // 已经在顶部。
  }
  await app.wait(150);
  const startY = num(app.texts(), "SCROLLY");
  expect(startY).toBeLessThan(maxScroll - 200);

  // 在列表中部某一行上快速上甩（每帧 40pt）。
  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: "id:rb-list", position: { x: 120, y: 600 } },
        ...upwardMoves(4),
        { type: "up" },
      ],
    },
  ]);
  await app.wait(1400);

  const texts = app.texts();
  expect(num(texts, "SCROLLY")).toBe(maxScroll);
  expect(num(texts, "OFFSET")).toBe(0);
  const p = peaks(texts);
  // 惯性撞到底部：先负向超伸（整块列表向上位移），再被弹簧拉回。
  expect(p.down).toBeLessThan(-12);
});

test("虚拟列表：中途拖过底部边界 → 阶段 armed → 松手跨层提交并带回调细节", async () => {
  const app = await open("./rubber-band-list-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(250);
  try {
    await app.scroll("id:rb-list", 10000);
  } catch {
    // 已经到底。
  }
  await app.wait(150);
  expect(textOf(app.texts(), "STAGE ")).toBe("IDLE");

  // 贴着底部继续上拖 14 帧（raw 越界约 520pt → 阻尼 >72pt 进入 armed）。
  await app.touch([
    {
      id: 2,
      actions: [
        { type: "down", target: "id:rb-list", position: { x: 120, y: 600 } },
        ...upwardMoves(14),
      ],
    },
  ]);
  await app.wait(60);
  const held = app.texts();
  const pulled = num(held, "OFFSET");
  expect(pulled).toBeLessThan(-70);
  expect(textOf(held, "STAGE ")).toBe("ARMED");
  expect(num(held, "COMMITS")).toBe(0);

  // 按住停顿 80ms 再松手：速度为 0，仍靠阻尼位移达到阈值提交。
  await app.wait(80);
  await app.touch([{ id: 2, actions: [{ type: "up" }] }]);
  const after = app.texts();
  expect(num(after, "COMMITS")).toBe(1);
  expect(textOf(after, "STAGE ")).toBe("COMMITTED");
  const [detailOffset, detailVelocity] = textOf(after, "DETAIL ").split(/\s+/u).map(Number);
  expect(detailOffset).toBeGreaterThan(70);
  expect(detailVelocity).toBeLessThan(0.05);
  await app.wait(1000);
  expect(num(app.texts(), "OFFSET")).toBe(0);
});

test("虚拟列表：未达阈值的轻拉不提交，松手弹簧收回", async () => {
  const app = await open("./rubber-band-list-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(250);
  try {
    await app.scroll("id:rb-list", 10000);
  } catch {
    // 已经到底。
  }
  await app.wait(150);

  // 只拉 2 帧（raw 越界 40pt → 阻尼约 32pt，处于 pulling 但未 armed）。
  await app.touch([
    {
      id: 3,
      actions: [
        { type: "down", target: "id:rb-list", position: { x: 120, y: 600 } },
        ...upwardMoves(2),
      ],
    },
  ]);
  await app.wait(60);
  const held = app.texts();
  expect(num(held, "OFFSET")).toBeLessThan(-10);
  expect(textOf(held, "STAGE ")).toBe("PULLING");

  await app.wait(80);
  await app.touch([{ id: 3, actions: [{ type: "up" }] }]);
  await app.wait(900);
  const texts = app.texts();
  expect(num(texts, "COMMITS")).toBe(0);
  expect(num(texts, "OFFSET")).toBe(0);
  expect(textOf(texts, "STAGE ")).toBe("IDLE");
});

test("虚拟列表：scrollToIndex 句柄仍可程序化跳转", async () => {
  const app = await open("./rubber-band-list-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(250);
  expect(app.texts()).toContain("ROW 0");
  await app.press("label:跳到第26行");
  await app.wait(400);
  expect(app.texts()).toContain("ROW 26");
  expect(num(app.texts(), "SCROLLY")).toBeGreaterThan(1500);
});

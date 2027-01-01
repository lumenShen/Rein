// ElasticScrollView（跨层滚动容器）验收：底层已统一为 RubberBandScrollView。
// - 顶部下拉越过 72px 阻尼 → 阶段 armed、触发 onTopPullStart 预取一次 → 松手提交并带 detail；
// - 未达阈值的轻拉 → 只报 pulling → 松手不提交、弹簧收回；
// - 任意位置起拖同样能滚内容（不再只在边界才接管）。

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

function downwardMoves(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    type: "move" as const,
    position: { x: 120, y: 50 + 40 * (i + 1) },
  }));
}

test("ElasticScrollView：顶部下拉达到阈值 → armed → 松手提交跨层细节", async () => {
  const app = await open("./elastic-pull-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);
  expect(num(app.texts(), "OFFSET")).toBe(0);
  expect(textOf(app.texts(), "STAGE ")).toBe("IDLE");

  await app.touch([
    {
      id: 1,
      actions: [
        { type: "down", target: "id:ep-scroll-content", position: { x: 120, y: 50 } },
        ...downwardMoves(6),
      ],
    },
  ]);
  await app.wait(60);
  const held = app.texts();
  expect(num(held, "OFFSET")).toBeGreaterThan(70);
  expect(num(held, "PEAK ")).toBeGreaterThan(70);
  expect(textOf(held, "STAGE ")).toBe("ARMED");
  expect(num(held, "STARTS")).toBe(1);
  expect(num(held, "COMMITS")).toBe(0);

  // 按住停顿后再松手：速度为 0，靠阻尼位移 ≥72px 提交。
  await app.wait(80);
  await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
  const after = app.texts();
  expect(num(after, "COMMITS")).toBe(1);
  expect(textOf(after, "STAGE ")).toBe("COMMITTED");
  const [offsetPx, velocityPxMs] = textOf(after, "DETAIL ").split(/\s+/u).map(Number);
  expect(offsetPx).toBeGreaterThan(70);
  expect(velocityPxMs).toBeLessThan(0.05);
  expect(num(after, "STARTS")).toBe(1);

  await app.wait(1000);
  expect(num(app.texts(), "OFFSET")).toBe(0);
});

test("ElasticScrollView：轻拉不提交并回弹；任意位置起拖照常滚动", async () => {
  const app = await open("./elastic-pull-fixture.tsx", { platform: "windows", width: 390, height: 700 });
  await app.wait(200);

  // 1) 轻拉 40pt（阻尼约 32pt）：只到 pulling，不 armed。
  await app.touch([
    {
      id: 2,
      actions: [
        { type: "down", target: "id:ep-scroll-content", position: { x: 120, y: 50 } },
        ...downwardMoves(2),
      ],
    },
  ]);
  await app.wait(60);
  const held = app.texts();
  expect(num(held, "OFFSET")).toBeGreaterThan(10);
  expect(textOf(held, "STAGE ")).toBe("PULLING");
  await app.wait(80);
  await app.touch([{ id: 2, actions: [{ type: "up" }] }]);
  await app.wait(1000);
  const settled = app.texts();
  expect(num(settled, "COMMITS")).toBe(0);
  expect(num(settled, "OFFSET")).toBe(0);
  expect(textOf(settled, "STAGE ")).toBe("IDLE");

  // 2) 从内容中段（非边界）起手上拖：直接滚动内容，OFFSET 保持 0。
  await app.touch([
    {
      id: 3,
      actions: [
        { type: "down", target: "id:ep-scroll-content", position: { x: 120, y: 500 } },
        { type: "move", position: { x: 120, y: 460 } },
        { type: "move", position: { x: 120, y: 420 } },
        { type: "move", position: { x: 120, y: 380 } },
        { type: "move", position: { x: 120, y: 340 } },
        { type: "move", position: { x: 120, y: 300 } },
      ],
    },
  ]);
  await app.wait(60);
  const dragged = app.texts();
  expect(num(dragged, "SCROLLY")).toBeGreaterThan(100);
  expect(num(dragged, "OFFSET")).toBe(0);
  await app.wait(80);
  await app.touch([{ id: 3, actions: [{ type: "up" }] }]);
});

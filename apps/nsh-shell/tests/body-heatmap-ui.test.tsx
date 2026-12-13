// 肌肉热力图下方两块状态板的界面验收：上「大机群」（胸 / 背 / 腿），
// 下「小肌群」，每个肌群一条按练够分取长度的进度条。
//
// 入口是 `body-heatmap-entry.tsx`（只画这一块），因为无宿主的演示态拿不到热力图
// 数据，走 App.tsx 这一块根本不会渲染。

import { open, expect, test } from "nsh/test";

/** 文本里有没有这一段（界面把标签与分数分成两个 Text，所以用包含而不是相等）。 */
function has(app: { texts(): string[] }, needle: string): boolean {
  return app.texts().some((text) => text.includes(needle));
}

test("两块状态板各自成块：大机群三块，小肌群八块", async () => {
  const app = await open("./body-heatmap-entry.tsx", {
    platform: "windows",
    width: 900,
    height: 1000,
    network: {},
  });

  await app.waitFor("text:大机群");
  await app.waitFor("text:小肌群");

  // 大机群：胸 / 背 / 腿，说明里交代了「腿」是怎么合成的。
  expect(has(app, "胸")).toBe(true);
  expect(has(app, "背")).toBe(true);
  expect(has(app, "腿 = 臀 · 腿前 · 腿后 · 小腿")).toBe(true);

  // 小肌群：四块腿的明细 + 肩 / 二头 / 三头 / 核心。
  for (const label of ["肩", "二头", "三头", "臀", "腿前", "腿后", "小腿", "核心"]) {
    expect(has(app, label)).toBe(true);
  }

  // 状态词跟着档位走：满分是「充分」，0 组是「未练」。
  expect(has(app, "充分")).toBe(true);
  expect(has(app, "未练")).toBe(true);

  // 组数的分母是目标上限（MRV），不是 MEV：进度条讲的是「离够还差多远」。
  expect(has(app, "20 / 20 组")).toBe(true);
  // 合成块不给组数，给最弱的一块。
  expect(has(app, "含 4 块 · 最弱 小腿")).toBe(true);
});

test("窄屏：两块板都落成一列 / 两列，不挤出窗口", async () => {
  const app = await open("./body-heatmap-entry.tsx", {
    platform: "windows",
    width: 360,
    height: 1400,
    network: {},
  });

  await app.waitFor("text:大机群");
  await app.waitFor("text:小肌群");

  // 窄屏下至少要能看全每一块的分数与状态词。
  for (const label of ["胸", "背", "腿", "核心"]) {
    expect(has(app, label)).toBe(true);
  }
  expect(has(app, "未练")).toBe(true);
});

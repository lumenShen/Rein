// 托举容器过渡的确定性性能守门（用 `app.workCounts()`，不依赖机器计时）。
//
// 关注点：飞行期间每一帧只改浮层外框与透明度——不应触发文字重测、不应重排整页；
// 真正的大头只有 commit 时切换页面本身（与缩短/即时切页同一份成本，已在
// `docs/performance.md` §18 记录实测数字）。

import { expect, open, test } from "nsh/test";

interface Delta {
  readonly ops: number;
  readonly commits: number;
  readonly mount: number;
  readonly layouts: number;
  readonly text: number;
}

function deltaOf(prev: ReturnType<Awaited<ReturnType<typeof open>>["workCounts"]>, cur: ReturnType<Awaited<ReturnType<typeof open>>["workCounts"]>): Delta {
  return {
    ops: cur.ops - prev.ops,
    commits: cur.commits - prev.commits,
    mount: cur.mountItems - prev.mountItems,
    layouts: cur.layouts - prev.layouts,
    text: cur.textMeasures - prev.textMeasures,
  };
}

async function openFitnessHome(extra: { readonly reducedMotion?: boolean } = {}) {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    network: {},
    clock: {},
    reducedMotion: extra.reducedMotion === true,
  });
  await app.clock.pause();
  await app.clock.runFor(120);
  await app.press("运动");
  await app.clock.runFor(420);
  return app;
}

test("托举容器 400ms 过渡的性能预算：逐帧只改浮层与透明度，不重测文字、不整页重排", async () => {
  const app = await openFitnessHome();
  await app.press("id:fitness-stats-button");

  const frames: Delta[] = [];
  let prev = app.workCounts();
  // 400ms ≈ 24 帧 @60fps；多跑几帧覆盖收尾卸载。
  for (let i = 0; i < 30; i++) {
    await app.clock.runFor(16);
    const cur = app.workCounts();
    frames.push(deltaOf(prev, cur));
    prev = cur;
  }

  // 页面切换那一帧（挂载历史统计页）成本单独统计；其余活跃帧都是飞行帧。
  const commitFrames = frames.filter((f) => f.ops > 200);
  const steady = frames.filter((f) => f.ops > 0 && f.ops <= 200);
  expect(commitFrames.length).toBe(1);
  expect(steady.length >= 20).toBe(true);

  let totalOps = 0;
  let totalMount = 0;
  let totalLayouts = 0;
  let totalText = 0;
  for (const f of steady) {
    // 单帧飞行预算（浮层外框 + 透明度合成）：不触碰文字测量，不重建整页。
    expect(f.text).toBe(0);
    expect(f.commits).toBeLessThanOrEqual(2);
    expect(f.ops).toBeLessThanOrEqual(32);
    expect(f.layouts).toBeLessThanOrEqual(24);
    totalOps += f.ops;
    totalMount += f.mount;
    totalLayouts += f.layouts;
    totalText += f.text;
  }
  // 整段动画（不含页面挂载帧）的总工作量预算，防止以后不小心把页面/列表塞进每帧。
  expect(totalOps).toBeLessThanOrEqual(500);
  expect(totalMount).toBeLessThanOrEqual(900);
  expect(totalLayouts).toBeLessThanOrEqual(500);
  expect(totalText).toBe(0);

  const cf = commitFrames[0]!;
  console.log(
    `[morph perf] steadyFrames=${steady.length} perFrame(ops≈${(totalOps / steady.length).toFixed(1)}, layouts≈${(totalLayouts / steady.length).toFixed(1)}, mount≈${(totalMount / steady.length).toFixed(1)}, text=${totalText}) ; commitFrame(ops=${cf.ops}, layouts=${cf.layouts}, mount=${cf.mount}, text=${cf.text})`,
  );
});

test("减弱动态效果下 140ms 原地淡入：只有透明度提交，零重排、零文字重测", async () => {
  const app = await openFitnessHome({ reducedMotion: true });
  await app.press("id:fitness-stats-button");
  await app.clock.runFor(16);

  const frames: Delta[] = [];
  let prev = app.workCounts();
  for (let i = 0; i < 8; i++) {
    await app.clock.runFor(16);
    const cur = app.workCounts();
    frames.push(deltaOf(prev, cur));
    prev = cur;
  }
  const active = frames.filter((f) => f.ops > 0);
  expect(active.length >= 4).toBe(true);
  for (const f of active) {
    expect(f.text).toBe(0);
    expect(f.layouts).toBe(0);
    expect(f.ops).toBeLessThanOrEqual(8);
  }
  console.log(
    `[morph perf] reducedFrames=${active.length} perFrame(ops≈${(active.reduce((s, f) => s + f.ops, 0) / active.length).toFixed(1)}, layouts=${active.reduce((s, f) => s + f.layouts, 0)}, text=${active.reduce((s, f) => s + f.text, 0)})`,
  );
});

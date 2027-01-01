// 容器遮罩 / 托举容器共享动画的无头运行时测试（手动时钟逐帧推进）。

import { expect, open, test } from "nsh/test";

async function openFixture(reducedMotion = false) {
  const app = await open("./container-motion-fixture.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
    reducedMotion,
    clock: {},
  });
  await app.clock.pause();
  return app;
}

function lineOf(app: Awaited<ReturnType<typeof openFixture>>, prefix: string): string {
  return app.texts().find((t) => t.startsWith(prefix)) ?? "";
}

function rectFromLine(line: string): { x: number; y: number; width: number; height: number } {
  const body = line.slice(line.indexOf(":") + 1).split("|")[0] ?? "";
  const nums = body.split(",").map(Number);
  return { x: nums[0] ?? 0, y: nums[1] ?? 0, width: nums[2] ?? 0, height: nums[3] ?? 0 };
}

test("无共享元素 A→B：托举容器连续从 A 形变到 B、commit 时机准确、指针穿透且收完卸载", async () => {
  const app = await openFixture();
  await app.press("id:btn-crossfade");
  await app.clock.runFor(30);

  // 30ms：仍在 commitDelay(64ms) 之前，A 未卸载，托举容器已从源出发但未跳终点。
  expect(lineOf(app, "STATUS:")).toContain("commits=|");
  expect(app.shows("id:source-card")).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  const early = rectFromLine(lineOf(app, "FRAME:"));
  expect(early.x).toBe(20);
  expect(early.y > 60 && early.y < 220).toBe(true);
  expect(early.width > 120 && early.width < 350).toBe(true);

  // 托举容器正在覆盖 (75,170) 一带（B 尚未挂载于此区域），pointerEvents:none 应放行点击。
  await app.press("id:under-btn");
  expect(lineOf(app, "STATUS:")).toContain("taps=1");

  // 推进到 120ms：commit 已触发（104ms），B 挂载，A 透明度归零；托举容器仍在飞行中，B 的透明度正在渐入。
  await app.clock.runFor(90);
  expect(lineOf(app, "STATUS:")).toContain("commits=B,");
  expect(app.viewStyle("id:source-card")?.opacity).toBe(0);
  expect(lineOf(app, "FRAME:")).toContain("out=0.0000");
  expect(app.shows("id:view-b")).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(true);
  const midLine = lineOf(app, "FRAME:");
  const mid = rectFromLine(midLine);
  expect(mid.y > 60 && mid.y < 220).toBe(true);
  expect(mid.height > 80 && mid.height < 420).toBe(true);
  const midRadius = Number(/r=([\d.]+)/.exec(midLine)?.[1]);
  expect(midRadius > 14 && midRadius < 28).toBe(true);
  expect(Number(/in=([\d.]+)/.exec(midLine)?.[1])).toBeGreaterThan(0);
  expect(Number(/in=([\d.]+)/.exec(midLine)?.[1])).toBeLessThan(1);
  // 飞行中共享元素框不存在（crossfade 不伪造共享元素内容）
  expect(lineOf(app, "SHARED:")).toBe("SHARED:none");

  // 托举层全程 pointerEvents:none（不额外拦截点击）。

  // 推完剩余时间：B 满透明度、托举层整层卸载、Promise 正常完成。
  await app.clock.runFor(300);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.shows("id:container-transition-shell")).toBe(false);
  expect(app.shows("id:view-b")).toBe(true);
  expect(lineOf(app, "STATUS:")).toContain("STATUS:finished");
  expect(lineOf(app, "STATUS:")).toContain("commits=B,");
  expect(lineOf(app, "STATUS:")).not.toContain("commits=B,B");
  expect(lineOf(app, "FRAME:")).toContain("in=1.0000");
});

test("retarget：飞行中途精修目标矩形时当前外框不跳变、透明度进度不重播，终点落在修正后的位置", async () => {
  const app = await openFixture();
  await app.press("id:btn-crossfade");
  await app.clock.runFor(110);
  const beforeLine = lineOf(app, "FRAME:");
  const before = rectFromLine(beforeLine);
  const beforeIn = Number(/in=([\d.]+)/.exec(beforeLine)?.[1]);

  await app.press("id:btn-retarget");
  const afterLine = lineOf(app, "FRAME:");
  const after = rectFromLine(afterLine);
  const afterIn = Number(/in=([\d.]+)/.exec(afterLine)?.[1]);

  expect(Math.abs(after.x - before.x)).toBeLessThan(0.01);
  expect(Math.abs(after.y - before.y)).toBeLessThan(0.01);
  expect(Math.abs(after.width - before.width)).toBeLessThan(0.01);
  expect(Math.abs(afterIn - beforeIn)).toBeLessThan(0.0001);

  await app.clock.runFor(340);
  // 结束后帧数据停在修正后的 TARGET_RETARGETED（0/120/半径 24）
  expect(rectFromLine(lineOf(app, "FRAME:"))).toEqual({ x: 0, y: 120, width: 390, height: 640 });
  expect(lineOf(app, "FRAME:")).toContain("r=24.00");
  expect(app.shows("id:container-transition")).toBe(false);
});

test("有共享元素（组件卡 → 整页）：托举底框展开到整页，同时共享头像幽灵飞到目标头像位置", async () => {
  const app = await openFixture();
  await app.press("id:btn-shared");
  await app.clock.runFor(130);

  // 已 commit 到详情页（page 预设 112ms），托举外框与共享幽灵都还在半路上。
  expect(app.shows("id:detail-page")).toBe(true);
  expect(lineOf(app, "STATUS:")).toContain("commits=D,");
  expect(app.shows("id:container-transition-shell")).toBe(true);
  expect(app.shows("id:container-transition-shared")).toBe(true);

  const shellMid = rectFromLine(lineOf(app, "FRAME:"));
  expect(shellMid.y > 0 && shellMid.y < 60).toBe(true);
  expect(shellMid.height > 80 && shellMid.height < 844).toBe(true);
  expect(Number(/r=([\d.]+)/.exec(lineOf(app, "FRAME:"))?.[1])).toBeLessThan(20);

  const sharedLine = lineOf(app, "SHARED:");
  expect(sharedLine).not.toBe("SHARED:none");
  const sharedMid = rectFromLine(sharedLine);
  expect(sharedMid.x > 24 && sharedMid.x < 36).toBe(true);
  expect(sharedMid.width > 44 && sharedMid.width < 80).toBe(true);

  // 落位卸载后：整页详情与目标头像在位，托举层与幽灵一起消失，内容透明度已为 1。
  await app.clock.runFor(320);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.shows("id:detail-page")).toBe(true);
  expect(app.shows("id:target-avatar")).toBe(true);
  expect(lineOf(app, "FRAME:")).toContain("in=1.0000");
  expect(lineOf(app, "STATUS:")).toContain("STATUS:finished");
});

test("打断与取消：commit 之前打断旧 run 时旧 commit 绝不触发、旧 Promise 以 finished:false 结算", async () => {
  const app = await openFixture();
  await app.press("id:btn-first");
  await app.clock.runFor(20); // 距 commitDelay 64ms 还有 44ms

  await app.press("id:btn-alt"); // 改去 C（新一轮 run 顶掉旧的）
  expect(lineOf(app, "STATUS:")).toContain("first=superseded");
  await app.clock.runFor(460);
  expect(lineOf(app, "STATUS:")).toContain("commits=C,");
  expect(lineOf(app, "STATUS:")).not.toContain("First");
  expect(lineOf(app, "STATUS:")).toContain("STATUS:finished");
  expect(app.shows("id:container-transition")).toBe(false);

  // cancel()：立即收起且不补发未触发的 commit
  await app.press("id:btn-first");
  await app.clock.runFor(20);
  await app.press("id:btn-cancel");
  expect(app.shows("id:container-transition")).toBe(false);
  expect(lineOf(app, "STATUS:")).toContain("first=superseded");
  await app.clock.runFor(400);
  expect(lineOf(app, "STATUS:")).not.toContain("First");
});

test("容器裁切遮罩在 NSH 里真实生效：形状内拦截下层点击，形状外放行，展开后恢复全屏遮挡", async () => {
  const app = await open("./container-clip-fixture.tsx", {
    platform: "windows",
    width: 390,
    height: 844,
  });
  const state = () => app.texts().find((t) => t.startsWith("under=")) ?? "";
  expect(state()).toBe("under= open=0");

  // 形状内（40,40 在 180×120 内）：铺满全屏的命中层被裁切后仍覆盖这里，下层按钮被挡住。
  await app.press("id:clip-under-in").then(
    () => { throw new Error("裁切形状内的下层按钮应被盖层挡住"); },
    () => undefined,
  );
  expect(state()).toBe("under= open=0");

  // 形状外（280,490）：盖层被裁掉，不拦截命中，下层按钮可点。
  await app.press("id:clip-under-out");
  expect(state()).toBe("under=out open=0");

  // 形状外（0,800）的展开按钮同样未被盖层挡住。
  await app.press("id:clip-toggle");
  expect(state()).toBe("under=out open=1");

  // 展开后裁切为 none：盖层铺满全屏，原本形状外的下层按钮也被挡住。
  await app.press("id:clip-under-out").then(
    () => { throw new Error("展开后下层按钮应被全屏盖层挡住"); },
    () => undefined,
  );
  expect(state()).toBe("under=out open=1");

  // 直接点命中层仍可工作（全屏可点）。
  await app.press("id:clip-mask-hit", { position: { x: 300, y: 500 } });
  expect(state()).toBe("under=mask open=1");
});

test("减弱动态效果：不出现移动托举外框与共享幽灵，只播 140ms 原地透明度渐变并立即 commit", async () => {
  const app = await openFixture(true);
  await app.press("id:btn-crossfade");
  await app.clock.runFor(1);

  // 立即 commit：B 已挂载，且没有任何移动托举壳子渲染出来。
  expect(app.shows("id:view-b")).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(false);
  expect(lineOf(app, "FRAME:")).toContain("co=0.00");

  await app.clock.runFor(60);
  const mid = lineOf(app, "FRAME:");
  const inMid = Number(/in=([\d.]+)/.exec(mid)?.[1]);
  expect(inMid > 0.1 && inMid < 0.95).toBe(true);
  expect(app.shows("id:container-transition-shell")).toBe(false);

  await app.clock.runFor(120);
  expect(app.shows("id:container-transition")).toBe(false);
  expect(app.shows("id:view-b")).toBe(true);
  expect(lineOf(app, "STATUS:")).toContain("STATUS:finished");
  expect(lineOf(app, "FRAME:")).toContain("in=1.0000");
});

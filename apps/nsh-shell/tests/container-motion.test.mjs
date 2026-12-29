// 托举容器 / 容器遮罩共享动画（`src/ui/containerMotionTokens.ts`）纯函数单测与守门。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  CONTAINER_LIFT,
  CONTAINER_PRESETS,
  computeContainerFrame,
  cubicBezierAt,
  lerpRect,
  mixSurfaceColor,
  resolveContainerDuration,
} from "../src/ui/containerMotionTokens.ts";
import { DURATION, EASE } from "../src/ui/motionTokens.ts";

const SRC = resolve(import.meta.dirname, "../src");

const SOURCE = { x: 20, y: 40, width: 120, height: 72 };
const TARGET = { x: 16, y: 140, width: 358, height: 420 };
const SHARED_FROM = { x: 36, y: 54, width: 44, height: 44 };
const SHARED_TO = { x: 40, y: 164, width: 72, height: 72 };

test("容器时长令牌：展开 <=300ms，收回 < 展开，减弱动态效果用 140ms 纯淡化", () => {
  for (const name of ["component", "page", "exit"]) {
    const p = CONTAINER_PRESETS[name];
    assert.ok(p.durationMs <= 300, `${name} 时长不能超过 300ms`);
    assert.ok(p.commitDelayMs > 0 && p.commitDelayMs < p.durationMs * 0.4, "commit 应发生在形变初段");
    assert.ok(p.curve[1] > p.curve[0], `${name} 曲线必须前快后慢，不能 ease-in 起步`);
    assert.ok(p.outWindow[1] <= p.inWindow[1], "旧内容应先于新内容收完淡出");
    assert.ok(p.inWindow[0] >= 0.2 && p.inWindow[1] < 1, "新内容必须预留收尾窗口再卸载托举层");
    assert.equal(p.travelUnderReduce, false);
  }
  assert.ok(DURATION.containerOut < DURATION.container);
  assert.equal(resolveContainerDuration("component", true), DURATION.hover);
});

test("cubicBezierAt：端点精确、单调递增，强 ease-out 前段推进快", () => {
  for (const curve of [EASE.out, EASE.drawer, EASE.inOut]) {
    assert.equal(cubicBezierAt(curve, 0), 0);
    assert.equal(cubicBezierAt(curve, 1), 1);
    assert.equal(cubicBezierAt(curve, -1), 0);
    assert.equal(cubicBezierAt(curve, 2), 1);
    let prev = -0.001;
    for (let i = 0; i <= 50; i++) {
      const y = cubicBezierAt(curve, i / 50);
      assert.ok(y >= prev - 1e-6, `曲线在 x=${i / 50} 处非单调`);
      assert.ok(y >= -0.001 && y <= 1.001);
      prev = y;
    }
  }
  assert.ok(cubicBezierAt(EASE.drawer, 0.3) > 0.5, "drawer 曲线在 30% 时刻应已走完大半");
});

test("crossfade 场景：托举容器从 A 矩形连续长到 B 矩形，底色溶解与 B 淡入互补，无跳变交接", () => {
  const base = {
    preset: "component",
    kind: "crossfade",
    reduceMotion: false,
    startRect: SOURCE,
    targetRect: TARGET,
    startRadius: 14,
    targetRadius: 28,
    surfaceFrom: "#ffffff",
    surfaceTo: "#f2f2f4",
  };
  const f0 = computeContainerFrame({ ...base, elapsedMs: 0 });
  assert.deepEqual(f0.rect, SOURCE);
  assert.equal(f0.radius, 14);
  assert.equal(f0.outOpacity, 1);
  assert.equal(f0.inOpacity, 0);
  assert.equal(f0.containerOpacity, 1);
  assert.equal(f0.shared, null, "crossfade 模式不应出现共享元素幽灵框");
  assert.equal(f0.shouldCommit, false);
  assert.equal(f0.done, false);

  const mid = computeContainerFrame({ ...base, elapsedMs: 120 });
  assert.ok(mid.rect.y > SOURCE.y && mid.rect.y < TARGET.y, "中段 y 必须严格位于起止之间");
  assert.ok(mid.rect.height > SOURCE.height && mid.rect.height < TARGET.height, "中段高度应在两者之间");
  assert.ok(mid.outOpacity < 0.05, "120ms 时旧内容应已基本淡出干净");
  assert.ok(mid.inOpacity > 0 && mid.inOpacity < 1, "120ms 时新内容正在渐入");
  assert.ok(mid.shadowAlpha > 0.05, "中段应有托举抬升阴影");
  assert.ok(mid.shadowAlpha <= CONTAINER_LIFT.peakAlpha + 1e-6);

  // 溶解过程互补：不会出现底色未褪而内容已全亮造成的双层实色叠加突兀。
  for (let t = 0; t <= 280; t += 10) {
    const f = computeContainerFrame({ ...base, elapsedMs: t });
    assert.ok(f.outOpacity >= 0 && f.outOpacity <= 1);
    assert.ok(f.inOpacity >= 0 && f.inOpacity <= 1);
  }

  // commit 恰好落在 A 已基本透明、B 淡入尚未开始的窗口内
  const fCommit = computeContainerFrame({ ...base, elapsedMs: CONTAINER_PRESETS.component.commitDelayMs });
  assert.equal(fCommit.shouldCommit, true);
  assert.ok(fCommit.outOpacity < 0.08);

  const end = computeContainerFrame({ ...base, elapsedMs: 280 });
  assert.equal(end.done, true);
  assert.deepEqual(end.rect, TARGET);
  assert.equal(end.radius, 28);
  assert.equal(end.inOpacity, 1);
  assert.equal(end.outOpacity, 0);
  assert.equal(end.shadowAlpha, 0, "结束时抬升阴影必须归零，避免卸载瞬间阴影跳变");
});

test("shared 场景：容器展开同时共享元素从源矩形飞到目标矩形，支持 retarget 平滑改终点", () => {
  const base = {
    preset: "page",
    kind: "shared",
    reduceMotion: false,
    startRect: SOURCE,
    targetRect: TARGET,
    startRadius: 20,
    targetRadius: 0,
    surfaceFrom: "#ffffff",
    surfaceTo: "#ffffff",
    startSharedRect: SHARED_FROM,
    targetSharedRect: SHARED_TO,
    startSharedRadius: 22,
    targetSharedRadius: 36,
  };
  const fStart = computeContainerFrame({ ...base, elapsedMs: 0 });
  assert.ok(fStart.shared !== null);
  assert.deepEqual(fStart.shared?.rect, SHARED_FROM);

  const fMid = computeContainerFrame({ ...base, elapsedMs: 110 });
  assert.ok(fMid.shared !== null);
  assert.ok(fMid.shared.rect.x > SHARED_FROM.x && fMid.shared.rect.x < SHARED_TO.x);
  assert.ok(fMid.shared.rect.width > SHARED_FROM.width && fMid.shared.rect.width < SHARED_TO.width);
  assert.equal(
    computeContainerFrame({ ...base, elapsedMs: 60 }).inOpacity,
    0,
    "commit 之前新内容应保持透明，防止目标文字与源文字叠影",
  );
  assert.ok(fMid.inOpacity > 0 && fMid.inOpacity < 1, "commit 后新内容应已渐入");

  // 模拟 retarget：在 100ms 处记录当前帧外框，以此为新起点、剩余时长继续走到新目标
  const nowElapsed = 100;
  const before = computeContainerFrame({ ...base, elapsedMs: nowElapsed });
  const newTarget = { x: 0, y: 100, width: 390, height: 700 };
  const retargetBase = {
    ...base,
    startRect: before.rect,
    startRadius: before.radius,
    startSharedRect: before.shared?.rect ?? SHARED_FROM,
    segStartMs: nowElapsed,
    segDurationMs: 280 - nowElapsed,
    targetRect: newTarget,
  };
  const afterSameInstant = computeContainerFrame({ ...retargetBase, elapsedMs: nowElapsed });
  assert.ok(Math.abs(afterSameInstant.rect.x - before.rect.x) < 1e-6, "retarget 瞬间外框 x 不得跳变");
  assert.ok(Math.abs(afterSameInstant.rect.y - before.rect.y) < 1e-6, "retarget 瞬间外框 y 不得跳变");
  assert.ok(afterSameInstant.inOpacity === before.inOpacity, "retarget 不得重置内容淡入透明度");
  const finalAfterRetarget = computeContainerFrame({ ...retargetBase, elapsedMs: 280 });
  assert.deepEqual(finalAfterRetarget.rect, newTarget);
  assert.deepEqual(computeContainerFrame({ ...base, elapsedMs: 280 }).shared?.rect, SHARED_TO);
});

test("减弱动态效果：不飞容器也不飞共享元素，只做 140ms 原地透明度交叉淡化且立即 commit", () => {
  const f = computeContainerFrame({
    preset: "page",
    kind: "shared",
    elapsedMs: 70,
    reduceMotion: true,
    startRect: SOURCE,
    targetRect: TARGET,
    startRadius: 20,
    targetRadius: 0,
    surfaceFrom: "#ffffff",
    surfaceTo: "#f2f2f4",
    startSharedRect: SHARED_FROM,
    targetSharedRect: SHARED_TO,
  });
  assert.equal(f.containerOpacity, 0, "减弱动态效果下不应渲染托举容器");
  assert.equal(f.shared, null, "减弱动态效果下不应渲染共享元素幽灵框");
  assert.deepEqual(f.rect, TARGET);
  assert.ok(f.outOpacity > 0.4 && f.outOpacity < 0.6);
  assert.ok(f.inOpacity > 0.4 && f.inOpacity < 0.6);
  assert.equal(f.shouldCommit, true);
  assert.equal(f.done, false);
  const fEnd = computeContainerFrame({
    preset: "page",
    kind: "shared",
    elapsedMs: 140,
    reduceMotion: true,
    startRect: SOURCE,
    targetRect: TARGET,
    startRadius: 20,
    targetRadius: 0,
    surfaceFrom: "#ffffff",
    surfaceTo: "#f2f2f4",
    startSharedRect: SHARED_FROM,
    targetSharedRect: SHARED_TO,
  });
  assert.equal(fEnd.inOpacity, 1);
  assert.equal(fEnd.done, true);
});

test("lerpRect 与 mixSurfaceColor：支持 rgba/#hex、异常输入安全回退且颜色插值正确", () => {
  assert.deepEqual(lerpRect({ x: 0, y: 0, width: 10, height: 20 }, { x: 10, y: 20, width: 30, height: 40 }, 0.5), {
    x: 5,
    y: 10,
    width: 20,
    height: 30,
  });
  assert.equal(mixSurfaceColor("#000000", "#ffffff", 0.5), "rgba(128,128,128,1)");
  assert.equal(mixSurfaceColor("rgba(0,0,0,0)", "rgba(0,0,0,1)", 0.5, 0.5), "rgba(0,0,0,0.25)");
  assert.equal(mixSurfaceColor("not-a-color", "#112233", 0.2), "not-a-color");
  assert.equal(mixSurfaceColor("not-a-color", "#112233", 0.8), "#112233");
});

test("App 级托举过渡接线：运动入口 → 页面/全屏浮层、内容透明度与浮层淡入", () => {
  const appText = readFileSync(resolve(import.meta.dirname, "../App.tsx"), "utf8");
  assert.match(appText, /createContainerTransition\(/u);
  assert.match(appText, /<ContainerTransitionLayer controller=\{containerMorph\}/u);
  assert.match(appText, /opacity: pageContentOpacity\(\)/u);
  assert.match(appText, /morphOpenOverlay\(/u);
  assert.match(appText, /morphOpenPage\(/u);
  assert.match(appText, /overlayMorphOpacity/u);
  const homeText = readFileSync(resolve(SRC, "pages/FitnessHome.tsx"), "utf8");
  assert.match(homeText, /measureMotionRect\(/u);
  assert.match(homeText, /fitness-quick-\$\{action\.id\}/u);
  const statsText = readFileSync(resolve(SRC, "pages/FitnessStats.tsx"), "utf8");
  assert.match(statsText, /onOpenRun\?: \(itemId: string, origin\?: MotionRect \| null\) => void/u);
  for (const rel of [
    "pages/SessionPage.tsx",
    "pages/RunPage.tsx",
    "pages/RunDetail.tsx",
    "pages/course/CourseListPage.tsx",
    "pages/course/CourseEditorPage.tsx",
  ]) {
    const text = readFileSync(resolve(SRC, rel), "utf8");
    assert.match(text, /opacity\?: \(\) => number/u, `${rel} 应接收壳注入的过渡透明度`);
  }
});

test("纯函数与接线守门：containerMotionTokens 不 import nsh，运行时与叠加层接线完整", () => {
  const pureText = readFileSync(resolve(SRC, "ui/containerMotionTokens.ts"), "utf8");
  assert.ok(!/from\s*"nsh/u.test(pureText), "containerMotionTokens.ts 不能 import nsh");
  assert.ok(!pureText.includes('"ease-in"'), "纯令牌模块禁止 ease-in");
  const runtimeText = readFileSync(resolve(SRC, "lib/containerMotionRuntime.ts"), "utf8");
  assert.match(runtimeText, /createContainerTransition\(/u);
  assert.match(runtimeText, /retarget/u);
  assert.match(runtimeText, /cleanup\(cancel\)/u);
  const layerText = readFileSync(resolve(SRC, "components/ContainerTransitionLayer.tsx"), "utf8");
  assert.match(layerText, /pointerEvents:\s*"none"/u);
  assert.match(layerText, /position:\s*"fixed"/u);
});

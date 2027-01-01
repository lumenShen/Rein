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
import { containerClipInsets, containerClipPath } from "../src/ui/containerClip.ts";
import { DURATION, EASE } from "../src/ui/motionTokens.ts";

const SRC = resolve(import.meta.dirname, "../src");

const SOURCE = { x: 20, y: 40, width: 120, height: 72 };
const TARGET = { x: 16, y: 140, width: 358, height: 420 };
const SHARED_FROM = { x: 36, y: 54, width: 44, height: 44 };
const SHARED_TO = { x: 40, y: 164, width: 72, height: 72 };

test("容器时长令牌：整页/组件展开 400ms（大面例外），收回更快，减弱动态效果用 140ms 纯淡化", () => {
  for (const name of ["component", "page", "exit"]) {
    const p = CONTAINER_PRESETS[name];
    const limit = name === "exit" ? 300 : 420;
    assert.ok(p.durationMs <= limit, `${name} 时长超出预算`);
    if (name === "exit") assert.ok(p.durationMs < DURATION.container, "收回应快于展开");
    assert.ok(p.commitDelayMs > 0 && p.commitDelayMs < p.durationMs * 0.4, "commit 应发生在形变初段");
    // 平缓曲线：起步仍要动、半程不能几乎收完、80% 时刻仍保留可感知位移。
    assert.ok(cubicBezierAt(p.curve, 0.1) > 0.02, `${name} 起步不能停滞`);
    const mid = cubicBezierAt(p.curve, 0.5);
    assert.ok(mid > 0.55 && mid < 0.88, `${name} 半程进度应平缓（约 0.6–0.8），不能前 1/3 就冲到终点`);
    assert.ok(cubicBezierAt(p.curve, 0.8) < 0.99, `${name} 80% 时刻仍需有可见收尾位移`);
    assert.ok(p.outWindow[1] <= p.inWindow[1], "旧内容应先于新内容收完淡出");
    assert.ok(p.inWindow[0] >= 0.2 && p.inWindow[1] < 1, "新内容必须预留收尾窗口再卸载托举层");
    assert.equal(p.travelUnderReduce, false);
  }
  assert.ok(DURATION.container >= 360 && DURATION.container <= 420, "整页/组件展开给足 360–420ms，避免过快结束");
  assert.ok(DURATION.containerOut < DURATION.container);
  assert.equal(resolveContainerDuration("component", true), DURATION.hover);
});

test("cubicBezierAt：端点精确、单调递增，托举容器专用 glide 曲线更平缓", () => {
  for (const curve of [EASE.out, EASE.drawer, EASE.glide, EASE.inOut]) {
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
  // 新曲线把运动分摊到全程：同一时刻进度明显低于旧 drawer 曲线，80% 才接近落位。
  assert.ok(cubicBezierAt(EASE.glide, 0.5) < cubicBezierAt(EASE.drawer, 0.5) - 0.12);
  assert.ok(cubicBezierAt(EASE.glide, 0.5) > 0.65 && cubicBezierAt(EASE.glide, 0.5) < 0.85);
  assert.ok(cubicBezierAt(EASE.glide, 0.8) < 0.985);
  for (const name of ["component", "page"]) {
    assert.deepEqual(CONTAINER_PRESETS[name].curve, EASE.glide, `${name} 应使用平缓的 glide 曲线`);
  }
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
  for (let t = 0; t <= 400; t += 10) {
    const f = computeContainerFrame({ ...base, elapsedMs: t });
    assert.ok(f.outOpacity >= 0 && f.outOpacity <= 1);
    assert.ok(f.inOpacity >= 0 && f.inOpacity <= 1);
  }

  // commit 恰好落在 A 已基本透明、B 淡入尚未开始的窗口内
  const fCommit = computeContainerFrame({ ...base, elapsedMs: CONTAINER_PRESETS.component.commitDelayMs });
  assert.equal(fCommit.shouldCommit, true);
  assert.ok(fCommit.outOpacity < 0.08);
  assert.ok(fCommit.inOpacity < 0.05, "commit 时新内容还不该出现，避免与旧内容叠影");

  const end = computeContainerFrame({ ...base, elapsedMs: 400 });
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
    segDurationMs: 400 - nowElapsed,
    targetRect: newTarget,
  };
  const afterSameInstant = computeContainerFrame({ ...retargetBase, elapsedMs: nowElapsed });
  assert.ok(Math.abs(afterSameInstant.rect.x - before.rect.x) < 1e-6, "retarget 瞬间外框 x 不得跳变");
  assert.ok(Math.abs(afterSameInstant.rect.y - before.rect.y) < 1e-6, "retarget 瞬间外框 y 不得跳变");
  assert.ok(afterSameInstant.inOpacity === before.inOpacity, "retarget 不得重置内容淡入透明度");
  const finalAfterRetarget = computeContainerFrame({ ...retargetBase, elapsedMs: 400 });
  assert.deepEqual(finalAfterRetarget.rect, newTarget);
  assert.deepEqual(computeContainerFrame({ ...base, elapsedMs: 400 }).shared?.rect, SHARED_TO);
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

test("容器裁切遮罩：inset 相对内容盒子计算、四边夹紧、圆角不越界、完全露出返回 undefined", () => {
  const box = { x: 16, y: 112, width: 358, height: 2000 };
  const mid = { x: 16, y: 160, width: 358, height: 420 };
  assert.deepEqual(containerClipInsets(mid, box), { top: 48, right: 0, bottom: 1532, left: 0 });
  assert.equal(containerClipPath(mid, box, 16), "inset(48px 0px 1532px 0px round 16px)");

  // 小裁切阶段：圆角夹到当前可见短边的一半，不越界。
  const tiny = { x: 16, y: 112, width: 40, height: 20 };
  assert.equal(containerClipPath(tiny, box, 28), "inset(0px 318px 1980px 0px round 10px)");

  // 容器在盒子外：整边夹到盒尺寸（内容完全不可见），不产生负值/越界。
  const left = { x: -200, y: 100, width: 100, height: 100 };
  assert.deepEqual(containerClipInsets(left, { x: 16, y: 112, width: 358, height: 2000 }), {
    top: 0,
    right: 358,
    bottom: 1912,
    left: 0,
  });
  assert.match(containerClipPath(left, { x: 16, y: 112, width: 358, height: 2000 }, 12), /^inset\(0px 358px 1912px 0px round 0px\)$/u);

  // 容器包住整个盒子：不需要裁切，返回 undefined（调用方写 none）。
  const cover = { x: 0, y: 0, width: 390, height: 900 };
  assert.equal(containerClipPath(cover, { x: 16, y: 20, width: 358, height: 800 }, 0), undefined);
  // 非法输入安全回退。
  assert.equal(containerClipPath(mid, { x: 0, y: 0, width: 0, height: 10 }, 8), undefined);
  assert.equal(containerClipPath({ ...mid, x: Number.NaN }, box, 8), undefined);
  // 半径非法/负数回退 0。
  assert.equal(containerClipPath(mid, box, Number.NaN), "inset(48px 0px 1532px 0px round 0px)");
  assert.equal(containerClipPath(mid, box, -4), "inset(48px 0px 1532px 0px round 0px)");

  // 与整段帧数学衔接：过渡中段面积在盒子内扩张，末帧完全贴合目标内容区。
  const fMid = computeContainerFrame({
    preset: "page",
    kind: "crossfade",
    elapsedMs: 200,
    reduceMotion: false,
    startRect: { x: 16, y: 165, width: 358, height: 300 },
    targetRect: { x: 16, y: 112, width: 358, height: 732 },
    startRadius: 16,
    targetRadius: 0,
    surfaceFrom: "#ffffff",
    surfaceTo: "#ffffff",
  });
  const clipMid = containerClipPath(fMid.rect, box, fMid.radius);
  assert.ok(clipMid !== undefined && clipMid.startsWith("inset("), "中段必须启用容器裁切");
  const fEnd = computeContainerFrame({
    preset: "page",
    kind: "crossfade",
    elapsedMs: 400,
    reduceMotion: false,
    startRect: { x: 16, y: 165, width: 358, height: 300 },
    targetRect: { x: 16, y: 112, width: 358, height: 732 },
    startRadius: 16,
    targetRadius: 0,
    surfaceFrom: "#ffffff",
    surfaceTo: "#ffffff",
  });
  // 末帧目标等于内容区可见矩形（宽度与盒子一致、顶部对齐、底部到视口外），左右/顶部已不裁。
  const endBox = { x: 16, y: 112, width: 358, height: 732 };
  assert.equal(containerClipPath(fEnd.rect, endBox, fEnd.radius), undefined);
});

test("App 级托举过渡接线：运动入口 → 页面/全屏浮层、内容透明度与浮层淡入", () => {
  const appText = readFileSync(resolve(import.meta.dirname, "../App.tsx"), "utf8");
  assert.match(appText, /createContainerTransition\(/u);
  assert.match(appText, /<ContainerTransitionLayer controller=\{containerMorph\}/u);
  assert.match(appText, /opacity: pageContentOpacity\(\)/u);
  assert.match(appText, /clipPath: pageContentClip\(\)/u);
  assert.match(appText, /morphOpenOverlay\(/u);
  assert.match(appText, /morphOpenPage\(/u);
  assert.match(appText, /overlayMorphOpacity/u);
  assert.match(appText, /overlayMorphClip/u);
  assert.match(appText, /containerClipPath\(/u);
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
    assert.match(text, /clipPath\?: \(\) => string \| undefined/u, `${rel} 应接收壳注入的容器裁切遮罩`);
  }
});

test("纯函数与接线守门：containerMotionTokens / containerClip 不 import nsh，运行时与叠加层接线完整", () => {
  for (const rel of ["ui/containerMotionTokens.ts", "ui/containerClip.ts"]) {
    const pureText = readFileSync(resolve(SRC, rel), "utf8");
    assert.ok(!/from\s*"nsh/u.test(pureText), `${rel} 不能 import nsh`);
    assert.ok(!pureText.includes('"ease-in"'), `${rel} 禁止 ease-in`);
  }
  const runtimeText = readFileSync(resolve(SRC, "lib/containerMotionRuntime.ts"), "utf8");
  assert.match(runtimeText, /createContainerTransition\(/u);
  assert.match(runtimeText, /retarget/u);
  assert.match(runtimeText, /cleanup\(cancel\)/u);
  const layerText = readFileSync(resolve(SRC, "components/ContainerTransitionLayer.tsx"), "utf8");
  assert.match(layerText, /pointerEvents:\s*"none"/u);
  assert.match(layerText, /position:\s*"fixed"/u);
});

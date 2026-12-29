// 整页边界橡皮筋（Rubber-banding，纯 translateY 位移）守门测试：
// - 纯函数：边界判定、滚轮归一、越界拉伸/回退/限幅、初速度钳制；
// - 源码契约：PageShell 主滚动容器走 RubberBandScrollView，组件只用 translateY、关闭原生 scale stretch。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  PAGE_OVERSCROLL,
  clampSpringVelocity,
  inverseRubberband,
  nextWheelOverscroll,
  normalizeWheelDeltaY,
  rubberband,
  scrollEdgeMetrics,
} from "../src/lib/overscroll.ts";
import { SPRING } from "../src/ui/motionTokens.ts";

const SRC = resolve(import.meta.dirname, "../src");

test("scrollEdgeMetrics：顶部、底部与不足一屏的边界判定", () => {
  assert.deepEqual(scrollEdgeMetrics(0, 2000, 600), { maxScroll: 1400, atTop: true, atEnd: false });
  assert.deepEqual(scrollEdgeMetrics(1400, 2000, 600), { maxScroll: 1400, atTop: false, atEnd: true });
  assert.deepEqual(scrollEdgeMetrics(500, 2000, 600), { maxScroll: 1400, atTop: false, atEnd: false });
  // 内容比视口短：两端都是边界，往上往下都能拉
  const short = scrollEdgeMetrics(0, 300, 600);
  assert.equal(short.maxScroll, 0);
  assert.equal(short.atTop, true);
  assert.equal(short.atEnd, true);
});

test("normalizeWheelDeltaY：lines 模式按 line 点数折算，points 原样", () => {
  assert.equal(normalizeWheelDeltaY(3, "lines"), 3 * PAGE_OVERSCROLL.wheelLinePoints);
  assert.equal(normalizeWheelDeltaY(-24, "points"), -24);
  assert.equal(normalizeWheelDeltaY(Number.NaN, "points"), 0);
});

test("nextWheelOverscroll：普通滚动与刚好到边界不弹，只有越过边界的部分位移", () => {
  // 中段滚轮：完全不影响视觉位移
  assert.equal(nextWheelOverscroll(0, 48, 500, 1400), 0);
  // 刚好滚到顶部/底部边界（target === 0 或 max）：不产生拉伸
  assert.equal(nextWheelOverscroll(0, -48, 48, 1400), 0);
  assert.equal(nextWheelOverscroll(0, 48, 1352, 1400), 0);

  // 顶部越界：translateY 为正，连续滚轮单调增长且低于渐近线
  const first = nextWheelOverscroll(0, -48, 0, 1400);
  assert.ok(first > 30 && first < 60, `单格越界位移合理: ${first}`);
  const second = nextWheelOverscroll(first, -48, 0, 1400);
  assert.ok(second > first);
  assert.ok(second - first < first, "越拉越费力（阻尼递增）");

  // 底部越界：translateY 为负，对称
  const bottom = nextWheelOverscroll(0, 48, 1400, 1400);
  assert.ok(bottom < 0 && Math.abs(bottom - -first) < 1e-6);

  // 反向滚轮：先抵消拉伸，不会一下跳到反向拉伸
  const unwound = nextWheelOverscroll(second, 24, 0, 1400);
  assert.ok(unwound >= 0 && unwound < second);
  assert.equal(nextWheelOverscroll(first, 500, 0, 1400), 0);
});

test("rubberband / inverseRubberband 与弹簧速度钳制", () => {
  for (const raw of [0, 8, 48, 120, 400]) {
    assert.ok(Math.abs(inverseRubberband(rubberband(raw)) - raw) < 1e-6);
  }
  assert.equal(clampSpringVelocity(Number.NaN), 0);
  assert.equal(clampSpringVelocity(Infinity), 0);
  assert.equal(clampSpringVelocity(999999), PAGE_OVERSCROLL.maxReleaseVelocity);
  assert.equal(clampSpringVelocity(-99999), -PAGE_OVERSCROLL.maxReleaseVelocity);
  assert.equal(clampSpringVelocity(320), 320);

  // 回弹弹簧允许轻微过冲（阻尼比约 0.5–0.9），但不做夸张弹跳
  const { stiffness, damping, mass } = SPRING.elastic;
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  assert.ok(zeta > 0.5 && zeta < 0.9, `橡皮筋回弹阻尼比适中: ${zeta}`);
});

test("整页滚动容器契约：PageShell 接入 RubberBandScrollView，纯 translateY、关闭 scale 拉伸、尊重 reduceMotion", () => {
  const shellSource = readFileSync(resolve(SRC, "shell/PageShell.tsx"), "utf8");
  assert.ok(shellSource.includes("<RubberBandScrollView"), "PageShell 主内容区应使用 RubberBandScrollView");
  assert.ok(shellSource.includes("chrome().fill === true"), "fill / composer 分支保持不变");

  const viewSource = readFileSync(resolve(SRC, "components/RubberBandScrollView.tsx"), "utf8");
  assert.ok(viewSource.includes("bounces={false}"), "关闭原生 stretch/bounces，避免双层越界叠加");
  assert.ok(viewSource.includes("transform: [{ translateY }]"), "只用 translateY 位移");
  assert.equal(/scale[XY]?\s*:/u.test(viewSource), false, "样式里不允许出现 scale 拉伸属性");
  assert.ok(viewSource.includes("onWheel={handleWheel}"), "滚轮越界监听");
  assert.ok(viewSource.includes("reduceMotion()"), "尊重系统减弱动态效果");

  const pureSource = readFileSync(resolve(SRC, "lib/overscroll.ts"), "utf8");
  assert.equal(/from\s+["']nsh["']/u.test(pureSource), false, "overscroll.ts 保持纯模块不 import nsh");
});

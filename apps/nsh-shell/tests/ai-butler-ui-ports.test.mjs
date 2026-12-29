// AI-Bulter UI 1:1 移植核心纯函数单元测试：
// 覆盖 2.5D 光场、PillTrack 物理弹簧、ElasticScroll 橡皮筋与跨层手势、
// SheetStack 叠层缩放、AnimatedBubble 临界阻尼弹簧、SummaryQueue 轮次隔离、
// MessageFlight 贝塞尔抛物线飞行、SmoothScroll 跟随与滞回、MemoryBuckets 时间分桶。

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const lightField = await import("../src/lib/lightField.ts");
const pillPhysics = await import("../src/lib/pillPhysics.ts");
const overscroll = await import("../src/lib/overscroll.ts");
const sheetStack = await import("../src/lib/sheetStack.ts");
const animatedBubble = await import("../src/lib/animatedBubble.ts");
const summaryQueue = await import("../src/lib/summaryQueue.ts");
const messageFlight = await import("../src/lib/messageFlightMath.ts");
const smoothScroll = await import("../src/lib/smoothScroll.ts");
const memoryBuckets = await import("../src/lib/memoryBuckets.ts");

// --- 1. 2.5D Point-Light Field ---

test("LightFieldEngine: 脉冲光在 200ms 爬升并在 380ms 衰减回 0", () => {
  const engine = new lightField.LightFieldEngine();
  engine.registerReceiver("card", { left: 0, top: 0, width: 200, height: 80 }, "global");
  engine.emitPulse({ x: 100, y: 40, intensity: 1, group: "global" }, 1000);

  const atPeak = engine.step(1200).get("card");
  assert.ok(atPeak && atPeak.slot0.intensity > 0.9, `expected peak > 0.9, got ${atPeak?.slot0.intensity}`);

  const atMidDecay = engine.step(1390).get("card");
  assert.ok(
    atMidDecay && atMidDecay.slot0.intensity > 0 && atMidDecay.slot0.intensity < atPeak.slot0.intensity,
  );

  const afterDecay = engine.step(1700).get("card");
  assert.equal(afterDecay?.slot0.intensity ?? 0, 0);
  assert.equal(engine.hasActiveLights(), false);
});

test("LightFieldEngine: modal 光组与 global 光组完全隔离，且超出 radius+padding 剔除", () => {
  const engine = new lightField.LightFieldEngine();
  engine.registerReceiver("bg", { left: 0, top: 0, width: 100, height: 100 }, "global");
  engine.registerReceiver("dlg", { left: 0, top: 0, width: 100, height: 100 }, "modal");
  engine.registerReceiver("far", { left: 900, top: 900, width: 100, height: 100 }, "modal");

  engine.emitPulse({ x: 50, y: 50, intensity: 1, group: "modal" }, 0);
  const frame = engine.step(200);

  assert.equal(frame.get("bg")?.slot0.intensity ?? 0, 0);
  assert.ok((frame.get("dlg")?.slot0.intensity ?? 0) > 0.9);
  assert.equal(frame.get("far")?.slot0.intensity ?? 0, 0);
});

// --- 2. PillTrack Physics ---

test("PillPhysics: 按下展开 +2.5px、拖动超 8px 进入 dragging、松手吸附目标槽位", () => {
  const slots = [
    { start: 0, size: 80 },
    { start: 80, size: 80 },
    { start: 160, size: 80 },
  ];
  let st = pillPhysics.createPillState(slots, 0);
  assert.equal(st.phase, "idle");

  st = pillPhysics.pressPill(st, 40);
  assert.equal(st.phase, "pressed");
  assert.equal(st.targetHeightOffset, pillPhysics.PILL_CONSTANTS.heightExpandPx);

  // 移动超过 8px 进入 dragging（dt 单位为秒）
  st = pillPhysics.movePill(st, slots, 140, 1 / 60);
  assert.equal(st.phase, "dragging");

  // 释放并按动量投射目标槽位
  const released = pillPhysics.releasePill(st, slots);
  assert.equal(released.state.phase, "snapping");
  assert.ok(released.targetIndex >= 1);

  // 多帧步进后收敛回 idle
  let cur = released.state;
  let settled = false;
  for (let i = 0; i < 180; i++) {
    const step = pillPhysics.stepPillFrame(cur, 1 / 60);
    cur = step.state;
    settled = step.settled;
    if (settled) break;
  }
  assert.equal(settled, true);
  assert.equal(cur.phase, "idle");
});

test("PillPhysics: 速度耦合厚度与边界橡皮筋阻尼", () => {
  assert.ok(pillPhysics.targetHeightOffsetForSpeed(0) > 0);
  assert.ok(pillPhysics.targetHeightOffsetForSpeed(200) < 0);
  const damped = pillPhysics.pillRubberband(100, 32);
  assert.ok(damped > 0 && damped < 32);
});

// --- 3. ElasticScroll & Layer Pull ---

test("overscroll: rubberband 与 inverseRubberband 互逆且单调有界", () => {
  const asymptote =
    overscroll.OVERSCROLL_RUBBERBAND.constant / overscroll.OVERSCROLL_RUBBERBAND.resistance;
  for (const raw of [10, 48, 120, 300]) {
    const d = overscroll.rubberband(raw);
    assert.ok(d > 0 && d < asymptote);
    const inv = overscroll.inverseRubberband(d);
    assert.ok(Math.abs(inv - raw) < 1e-6, `roundtrip mismatch for ${raw}: ${inv}`);
  }
});

test("overscroll: 下拉跨层评估、提交判定与 380ms 滚轮提交锁", () => {
  assert.equal(overscroll.evaluateLayerPull(0).stage, "idle");
  assert.equal(overscroll.evaluateLayerPull(30).stage, "pulling");
  // damped >= 72px 需要 rawDistance >= inverseRubberband(72) ≈ 87.8px
  assert.equal(overscroll.evaluateLayerPull(120).stage, "armed");
  assert.equal(overscroll.shouldCommitLayerPull(120, 0), true);
  assert.equal(overscroll.shouldCommitLayerPull(30, 0.5), true);
  assert.equal(overscroll.shouldCommitLayerPull(10, 0.1), false);

  const lock = new overscroll.SharedWheelCommitLock();
  assert.equal(lock.isLocked(1000), false);
  lock.lock(1000);
  assert.equal(lock.isLocked(1200), true);
  assert.equal(lock.isLocked(1400), false);
});

// --- 4. SheetStack ---

test("SheetStack: 深度变换 scale/translateY/radius/veil 与入栈出栈顺序", () => {
  const stack = new sheetStack.SheetStack();
  stack.push("s1");
  stack.push("s2");
  stack.push("s3");
  assert.equal(stack.size(), 3);
  assert.equal(stack.depthOf("s3"), 0);
  assert.equal(stack.depthOf("s2"), 1);
  assert.equal(stack.depthOf("s1"), 2);

  const d0 = sheetStack.sheetTransformForDepth(0);
  const d1 = sheetStack.sheetTransformForDepth(1);
  const d4 = sheetStack.sheetTransformForDepth(4);
  assert.equal(d0.scale, 1);
  assert.equal(d0.veilOpacity, 0);
  assert.ok(d1.scale < 1 && d1.translateY < 0 && d1.veilOpacity > 0);
  assert.equal(d4.scale, sheetStack.SHEET_STACK_CONSTANTS.minScale);

  stack.remove("s3");
  assert.equal(stack.size(), 2);
  assert.equal(stack.depthOf("s2"), 0);
});

// --- 5. AnimatedBubble ---

test("AnimatedBubble: 临界阻尼弹簧无过冲收敛且生成有效 inset clipPath", () => {
  let axis = { current: 0, velocity: 0, target: 120 };
  let settled = false;
  for (let i = 0; i < 90; i++) {
    const res = animatedBubble.stepCriticallyDamped(axis, 1 / 60);
    axis = res.axis;
    settled = res.settled;
    assert.ok(axis.current <= 120.5, `unexpected overshoot: ${axis.current}`);
    if (settled) break;
  }
  assert.equal(settled, true);
  assert.ok(Math.abs(axis.current - 120) < 0.5);

  const clip = animatedBubble.buildBubbleClipPath(160, 200, "left", "18px");
  assert.ok(clip && clip.startsWith("inset(") && clip.includes("round 18px"));
});

// --- 6. SummaryQueue ---

test("SummaryQueueController: 轮次隔离与 300ms 最小驻留节奏", () => {
  const q = new summaryQueue.SummaryQueueController();
  const changed1 = q.enqueue({ id: "1", roundId: "r1", kind: "thinking", label: "思考中" }, 1000);
  assert.equal(changed1, true);
  assert.equal(q.getCurrent()?.label, "思考中");

  const changed2 = q.enqueue({ id: "2", roundId: "r1", kind: "tool", label: "查询日程" }, 1050);
  // 未满 300ms 时排队不立即抢占
  assert.equal(changed2, false);
  assert.equal(q.getCurrent()?.label, "思考中");
  assert.equal(q.pendingCount(), 1);

  // 推进超过 300ms 后切换到下一条
  const tick = q.tick(1350);
  assert.equal(tick.changed, true);
  assert.equal(q.getCurrent()?.label, "查询日程");

  // 切换到新轮次 r2 时重置队列并立即生效
  const changed3 = q.enqueue({ id: "3", roundId: "r2", kind: "done", label: "新一轮" }, 1400);
  assert.equal(changed3, true);
  assert.equal(q.getCurrent()?.label, "新一轮");
});

// --- 7. MessageFlightMath ---

test("MessageFlightMath: 起止位置准确且中段有轻微上浮缩放", () => {
  const from = { left: 20, top: 700, width: 280, height: 40 };
  const to = { left: 100, top: 200, width: 220, height: 48 };

  const f0 = messageFlight.computeFlightFrame(from, to, 0);
  const fMid = messageFlight.computeFlightFrame(from, to, 0.5);
  const f1 = messageFlight.computeFlightFrame(from, to, 1);

  assert.equal(f0.x, from.left);
  assert.equal(f0.y, from.top);
  assert.equal(f0.scale, 1);

  assert.ok(fMid.scale > 1.005, `expected mid-flight lift scale > 1.005, got ${fMid.scale}`);
  assert.equal(f1.x, to.left);
  assert.equal(f1.y, to.top);
  assert.equal(f1.scale, 1);
  assert.equal(f1.progress, 1);
});

// --- 8. SmoothScroll ---

test("SmoothScroll: 底部跟随指数收敛与 120px/64px 滞回显隐", () => {
  let state = { virtualTop: 0, stallFrames: 0, settled: false };
  for (let i = 0; i < 80; i++) {
    state = smoothScroll.stepBottomFollower(state, 500, 16);
    if (state.settled) break;
  }
  assert.equal(state.settled, true);
  assert.ok(Math.abs(state.virtualTop - 500) < 1);

  // 隐藏态需要离开底部 >= 120px 才显示；显示态回到 <= 64px 才隐藏
  assert.equal(smoothScroll.nextScrollToBottomVisible(false, 100), false);
  assert.equal(smoothScroll.nextScrollToBottomVisible(false, 130), true);
  assert.equal(smoothScroll.nextScrollToBottomVisible(true, 90), true);
  assert.equal(smoothScroll.nextScrollToBottomVisible(true, 60), false);
});

// --- 9. MemoryBuckets ---

test("MemoryBuckets: 按今天/近7天/近30天/更早分桶，且支持来源与关键词筛选", () => {
  const now = new Date(2026, 11, 28, 15, 0, 0).getTime();
  const day = 24 * 60 * 60 * 1000;
  const items = [
    { memory_id: "m1", content: "晚上九点后不开会", source: "user_explicit", confidence: 0.95, created_at: now - 3600_000 },
    { memory_id: "m2", content: "偏好深色模式", source: "model_candidate", confidence: 0.8, created_at: now - 3 * day },
    { memory_id: "m3", content: "每周五写周报", source: "user_explicit", confidence: 0.9, created_at: now - 15 * day },
    { memory_id: "m4", content: "旧约定", source: "model_candidate", confidence: 0.7, created_at: now - 60 * day },
  ];

  const buckets = memoryBuckets.bucketMemoriesByTime(items, now);
  assert.deepEqual(
    buckets.map((b) => b.id),
    ["today", "last7d", "last30d", "older"],
  );

  const filtered = memoryBuckets.filterMemories(items, "user_explicit", "周报");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].memory_id, "m3");
});

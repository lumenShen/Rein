// 共享组件动画令牌（`src/ui/motionTokens.ts`）与纯逻辑（`src/lib/motion.ts`）守门测试。
//
// `motionTokens.ts` 不 import `nsh`，Node 26 原生类型剥离直接加载。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  DURATION,
  EASE,
  PRESS_PRESETS,
  REVEAL_PRESETS,
  SPRING,
  STAGGER,
  TOGGLE_LENS,
  cssBezier,
  cssSpring,
  disclosureAngle,
  pressMotionPlan,
  revealFrame,
  shakeKeyframes,
  staggerDelayMs,
  toastExitTarget,
  toggleKnobFrame,
  transitionSpec,
} from "../src/ui/motionTokens.ts";
import { LAYER_MOTION } from "../src/lib/motion.ts";

const SRC = resolve(import.meta.dirname, "../src");

test("时长令牌：按压 < 控件 < 展开，UI 过渡不超过 300ms", () => {
  assert.ok(DURATION.pressIn >= 80 && DURATION.pressIn < DURATION.pressOut);
  assert.ok(DURATION.pressOut <= DURATION.hover + 80);
  assert.ok(DURATION.hover < DURATION.control);
  assert.ok(DURATION.control <= 300);
  assert.ok(DURATION.expand <= 300);
  assert.ok(DURATION.toastOut < DURATION.toastIn);
  assert.ok(DURATION.toastIn <= 300);
});

test("曲线令牌：ease-out 起步快（y1 >= x1），不使用 ease-in 做入场或退场", () => {
  assert.ok(EASE.out[1] > EASE.out[0], "强 ease-out 必须前快后慢");
  assert.equal(EASE.out[1], 1);
  assert.ok(EASE.exit[1] > EASE.exit[0], "退场也不能用先慢后快的 ease-in 卡住最后几帧");
  assert.match(cssBezier(EASE.out), /^cubic-bezier\([^)]+\)$/u);
  assert.match(cssSpring(SPRING.snappy), /^spring\(320, 30, 1\)$/u);
  assert.equal(transitionSpec("opacity", 140, EASE.out).timing, "cubic-bezier(0.23, 1, 0.32, 1)");
  assert.equal(transitionSpec("opacity", Number.NaN, EASE.out).durationMs, 0);
  assert.equal(transitionSpec("opacity", -50, EASE.out).durationMs, 0);
  assert.ok(SPRING.elastic.damping < 2 * Math.sqrt(SPRING.elastic.stiffness * SPRING.elastic.mass));
});

test("浮层 LAYER_MOTION 与组件令牌不冲突：收回都不慢于展开，且没有 scale(0)", () => {
  for (const [kind, m] of Object.entries(LAYER_MOTION)) {
    assert.ok(m.exitMs <= m.enterMs, `${kind} 收回不该比展开慢`);
    assert.ok(m.scaleFrom >= 0.3, `${kind} 起始缩放不能接近 0`);
  }
});

test("按压反馈预设：绝不 scale(0)，减弱动态效果时去掉 transform 缩放并保留透明度反馈", () => {
  for (const name of Object.keys(PRESS_PRESETS)) {
    const normal = pressMotionPlan(name, false);
    assert.ok(normal.active.transform?.[0]?.scale > 0.8, `${name} 按压缩放过小`);
    assert.ok(normal.active.transform?.[0]?.scale < 1, `${name} 按下应该收缩`);
    assert.match(normal.transition.properties, /transform/u);
    assert.ok(normal.transition.durationMs >= 100 && normal.transition.durationMs <= 200);
    assert.equal(normal.active.transitionDuration, DURATION.pressIn);
    assert.ok(normal.active.transitionDuration < normal.transition.durationMs, "按下应比松手回弹更快");

    const reduced = pressMotionPlan(name, true);
    assert.equal(reduced.active.transform, undefined, `${name} 减弱动态效果时不该缩放`);
    assert.ok(reduced.active.opacity < 1, `${name} 减弱动态效果时仍保留不透明度反馈`);
    assert.equal(reduced.active.transitionDuration, DURATION.hover);
    assert.ok(!reduced.transition.properties.includes("transform"));
  }
});

test("开关滑块：进度线性映射位移，按压透镜放大在减弱动态效果时关闭", () => {
  assert.equal(toggleKnobFrame(22, 0, false, false).translateX, 0);
  assert.equal(toggleKnobFrame(22, 1, false, false).translateX, 22);
  const pressed = toggleKnobFrame(22, 0.5, true, false);
  assert.equal(pressed.translateX, 11);
  assert.equal(pressed.scaleX, TOGGLE_LENS.pressedScaleX);
  assert.equal(pressed.scaleY, TOGGLE_LENS.pressedScaleY);

  const reduced = toggleKnobFrame(22, 0.5, true, true);
  assert.equal(reduced.scaleX, 1);
  assert.equal(reduced.scaleY, 1);
  assert.equal(toggleKnobFrame(22, Number.NaN, false, false).translateX, 0);
});

test("折叠箭头与级联延迟：角度确定性、延迟单调递增且封顶防长列表拖沓", () => {
  assert.equal(disclosureAngle(true), 90);
  assert.equal(disclosureAngle(false), 0);

  let prev = -1;
  for (let i = 0; i < 30; i++) {
    const d = staggerDelayMs(i);
    assert.ok(d >= prev, "级联延迟必须单调不减");
    prev = d;
  }
  assert.equal(staggerDelayMs(STAGGER.maxItems + 20), STAGGER.maxItems * STAGGER.stepMs);
  assert.equal(staggerDelayMs(-3), 0);
  assert.equal(staggerDelayMs(Number.NaN), 0);
});

test("页面内渐进入场帧：progress=0 不可见、progress=1 落终值，减弱动态效果只淡入", () => {
  for (const preset of Object.values(REVEAL_PRESETS)) {
    assert.ok(preset.scaleFrom >= 0.9, `${preset.kind} 起始缩放不能太小`);
    const start = revealFrame(preset, 0, false);
    assert.equal(start.opacity, 0);
    const end = revealFrame(preset, 1, false);
    assert.deepEqual(end, { opacity: 1, translateY: 0, scale: 1 });
    const reducedMid = revealFrame(preset, 0.5, true);
    assert.equal(reducedMid.translateY, 0);
    assert.equal(reducedMid.scale, 1);
    assert.ok(reducedMid.opacity > 0 && reducedMid.opacity < 1);
  }
  const card = REVEAL_PRESETS.card;
  assert.deepEqual(revealFrame(card, Number.NaN, false), { opacity: 0, translateY: card.shiftY, scale: card.scaleFrom });
  assert.deepEqual(revealFrame(card, 5, false), { opacity: 1, translateY: 0, scale: 1 });
});

test("注意反馈与 Toast 退场：摇头对称回零、单周期不超过 300ms，退场沿进场方向（向下）退回", () => {
  const kf = shakeKeyframes();
  assert.equal(kf[0], 0);
  assert.equal(kf[kf.length - 1], 0);
  assert.ok(kf[1] < 0 && kf[2] > 0);
  assert.ok(DURATION.attention <= 300, "摇头注意反馈时长必须遵守 <=300ms 令牌上限");
  const exit = toastExitTarget(false);
  assert.equal(exit.opacity, 0);
  assert.ok(exit.translateY > 0, "Toast 从底部进来，退场也应向底部走");
  assert.equal(toastExitTarget(true).translateY, 0);
});

test("共享组件已接入动画运行时（按压过渡、开关滑块弹簧、折叠旋转、Toast 在场）", () => {
  const checks = [
    ["ui/ios27/Button.tsx", /pressStyle\(/u],
    ["ui/ios27/Toggle.tsx", /createToggleMotion\(/u],
    ["ui/ios27/List.tsx", /createDisclosureMotion\(/u],
    ["ui/ios27/SegmentedControl.tsx", /pressStyle\(/u],
    ["ui/ios27/Stepper.tsx", /pressStyle\(/u],
    ["ui/ios27/EmptyState.tsx", /createRevealMotion\(/u],
    ["components/Toast.tsx", /createToastPresence(?:<[^>]+>)?\(/u],
  ];
  for (const [rel, re] of checks) {
    const text = readFileSync(resolve(SRC, rel), "utf8");
    assert.match(text, re, `${rel} 应接入共享组件动画运行时`);
  }
  const appText = readFileSync(resolve(import.meta.dirname, "../App.tsx"), "utf8");
  assert.match(appText, /toast=\{appToast\(\)\}/u, "App 应把 toast 原样交给常驻 ToastOverlay（退场动画由组件内部完成）");
  assert.doesNotMatch(appText, /if \(current === null\) return null;\s*const isNarrow = narrow\(\);/u);
});

test("纯函数守门：motionTokens.ts 与 motion.ts 均不 import nsh", () => {
  for (const rel of ["ui/motionTokens.ts", "lib/motion.ts"]) {
    const text = readFileSync(resolve(SRC, rel), "utf8");
    assert.ok(!/from\s*"nsh/u.test(text), `${rel} 不允许 import nsh（纯函数必须可被 node --test 直接断言）`);
  }
});

test("无 `transition: all` 与无 `ease-in` 入场（在新增动效模块中）", () => {
  const text = readFileSync(resolve(SRC, "ui/motionTokens.ts"), "utf8");
  assert.ok(!/properties:\s*"all"/u.test(text), "禁止 transition all");
  assert.ok(!text.includes('"ease-in"'), "UI 不用 ease-in 入场");
});

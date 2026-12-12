// 两步确认状态机的单元测试。
//
// 纯函数用 `node --test` 跑（与 tests/agenda.test.mjs 同一套 registerHooks），
// 不需要 NSH 渲染——状态机与 UI 无关，能在这里测清楚就不该拖到 UI 测试。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  IDLE_TWO_STEP,
  TWO_STEP_TIMEOUT_MS,
  expireTwoStep,
  isTwoStepArmed,
  pressTwoStep,
} = await import("../src/lib/twoStepConfirm.ts");

test("第一次点击只 arm，不执行", () => {
  const result = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000);
  assert.equal(result.confirm, false);
  assert.equal(result.state.pending, "item-1");
  assert.equal(result.state.armedUntil, 1_000 + TWO_STEP_TIMEOUT_MS);
});

test("同一目标在窗口内再点会放行", () => {
  const first = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000);
  const second = pressTwoStep(first.state, "item-1", 2_000);
  assert.equal(second.confirm, true);
  assert.equal(second.state.pending, null, "放行后必须清空，否则第三次点会重复执行");
});

test("不同目标不会误放行", () => {
  const first = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000);
  const other = pressTwoStep(first.state, "item-2", 1_200);
  assert.equal(other.confirm, false);
  assert.equal(other.state.pending, "item-2", "攻击/误点另一个目标应重新 arm");
});

test("超时后再点只 arm，不放行", () => {
  const first = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000);
  const late = pressTwoStep(first.state, "item-1", 1_000 + TWO_STEP_TIMEOUT_MS + 1);
  assert.equal(late.confirm, false);
});

test("恰好等于截止时刻仍算有效", () => {
  const first = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000);
  const edge = pressTwoStep(first.state, "item-1", 1_000 + TWO_STEP_TIMEOUT_MS);
  assert.equal(edge.confirm, true, "边界用 <=，避免用户刚好卡在最后一毫秒失败");
});

test("expireTwoStep 只清理过期状态", () => {
  const armed = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000).state;
  assert.deepEqual(expireTwoStep(armed, 2_000), armed);
  assert.deepEqual(expireTwoStep(armed, 1_000 + TWO_STEP_TIMEOUT_MS + 1), IDLE_TWO_STEP);
  assert.deepEqual(expireTwoStep(IDLE_TWO_STEP, 9_999), IDLE_TWO_STEP);
});

test("isTwoStepArmed 与 pressTwoStep 的判定一致", () => {
  const armed = pressTwoStep(IDLE_TWO_STEP, "item-1", 1_000).state;
  assert.equal(isTwoStepArmed(armed, "item-1", 1_000), true);
  assert.equal(isTwoStepArmed(armed, "item-2", 1_000), false);
  assert.equal(isTwoStepArmed(armed, "item-1", 1_000 + TWO_STEP_TIMEOUT_MS + 1), false);
});

test("自定义超时时间生效", () => {
  const result = pressTwoStep(IDLE_TWO_STEP, "slow", 0, 10_000);
  assert.equal(result.state.armedUntil, 10_000);
});

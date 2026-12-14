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

const { RECONNECT_DELAYS_MS, RECONNECT_MAX_ATTEMPTS, reconnectDelayMs } = await import(
  "../src/lib/reconnect.ts"
);

test("自动重连退避：逐次递增，达到上限后停止返回时间", () => {
  assert.deepEqual(RECONNECT_DELAYS_MS, [3000, 8000, 15000, 30000, 60000]);
  assert.equal(RECONNECT_MAX_ATTEMPTS, RECONNECT_DELAYS_MS.length);
  for (let attempt = 0; attempt < RECONNECT_DELAYS_MS.length; attempt += 1) {
    assert.equal(reconnectDelayMs(attempt), RECONNECT_DELAYS_MS[attempt]);
  }
  assert.equal(reconnectDelayMs(RECONNECT_DELAYS_MS.length), null);
  assert.equal(reconnectDelayMs(99), null);
  assert.equal(reconnectDelayMs(-1), null);
  assert.equal(reconnectDelayMs(1.5), null);
  assert.equal(reconnectDelayMs(Number.NaN), null);
});

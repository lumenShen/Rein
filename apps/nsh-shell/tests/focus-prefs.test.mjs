// 专注沉浸层偏好（强制模式）的本地存储解析/序列化单测。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

const {
  FOCUS_FORCED_MODE_DEFAULT,
  FOCUS_FORCED_MODE_STORAGE_KEY,
  parseFocusForcedMode,
  serializeFocusForcedMode,
} = await import("../src/lib/focusPrefs.ts");

test("强制模式默认关闭，序列化与解析往返一致", () => {
  assert.equal(FOCUS_FORCED_MODE_DEFAULT, false);
  assert.equal(FOCUS_FORCED_MODE_STORAGE_KEY, "rein.focus.forced.v1");
  assert.equal(parseFocusForcedMode(serializeFocusForcedMode(true)), true);
  assert.equal(parseFocusForcedMode(serializeFocusForcedMode(false)), false);
});

test("强制模式读取容错：缺失或脏值回退为关闭", () => {
  assert.equal(parseFocusForcedMode(null), false);
  assert.equal(parseFocusForcedMode(undefined), false);
  assert.equal(parseFocusForcedMode(""), false);
  assert.equal(parseFocusForcedMode("broken"), false);
  assert.equal(parseFocusForcedMode("on"), true);
  assert.equal(parseFocusForcedMode(" TRUE "), true);
  assert.equal(parseFocusForcedMode("1"), true);
  assert.equal(parseFocusForcedMode("off"), false);
});

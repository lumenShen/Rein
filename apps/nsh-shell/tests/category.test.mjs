// 分类名展示化的测试。
//
// 起因：插件页把 `v2://workout_plan/ppl-push` 原样摆在界面上，用户看到的是内部路由。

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

const { humanizeCategory } = await import("../src/lib/category.ts");

test("普通分类原样保留", () => {
  assert.equal(humanizeCategory("study"), "study");
  assert.equal(humanizeCategory("work"), "work");
});

test("v2://category/ 前缀只取分类本身", () => {
  assert.equal(humanizeCategory("v2://category/study"), "study");
  assert.equal(humanizeCategory("v2://category/work"), "work");
});

test("已知路由段翻成中文，其余留原值", () => {
  assert.equal(humanizeCategory("v2://workout_plan/ppl-push"), "训练计划 / ppl-push");
  assert.equal(humanizeCategory("v2://campus/880"), "课程 / 880");
  assert.equal(humanizeCategory("v2://unknown/xyz"), "unknown / xyz");
});

test("只有一段时只显示那一段", () => {
  assert.equal(humanizeCategory("v2://workout_plan"), "训练计划");
  assert.equal(humanizeCategory("v2://whatever"), "whatever");
});

test("空值统一成未分类", () => {
  assert.equal(humanizeCategory(undefined), "未分类");
  assert.equal(humanizeCategory(null), "未分类");
  assert.equal(humanizeCategory(""), "未分类");
  assert.equal(humanizeCategory("   "), "未分类");
});

test("裸的 v2:// 不崩", () => {
  assert.equal(humanizeCategory("v2://"), "v2://");
  assert.equal(humanizeCategory("v2:///"), "v2:///");
});

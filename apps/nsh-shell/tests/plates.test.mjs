// 杠铃片计算的边界测试。
//
// 用 `node --test` + TS 转译钩子跑（与 `tests/agenda.test.mjs` 同一套约定）。
// 这个文件里不写任何 TS 语法——`.mjs` 是纯 JavaScript。

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"), "..", specifier);
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { DEFAULT_BAR_KG, describeSolution, solvePlates } = await import("../src/lib/plates.ts");

test("100kg 用默认片：每边 40kg = 25 + 15", () => {
  const solution = solvePlates(100);
  assert.ok(solution !== null);
  assert.deepEqual(solution.perSide, [25, 15]);
  assert.equal(solution.achievedKg, 100);
  assert.equal(solution.exact, true);
});

test("空杆目标：每边不挂片，且算精确命中", () => {
  const solution = solvePlates(DEFAULT_BAR_KG);
  assert.ok(solution !== null);
  assert.deepEqual(solution.perSide, []);
  assert.equal(solution.achievedKg, 20);
  assert.equal(solution.exact, true);
});

test("目标低于空杆：返回 null 而不是负数配重", () => {
  assert.equal(solvePlates(15), null);
  assert.equal(solvePlates(0), null);
});

test("非有限输入：返回 null，不抛异常", () => {
  assert.equal(solvePlates(Number.NaN), null);
  assert.equal(solvePlates(Number.POSITIVE_INFINITY), null);
  assert.equal(solvePlates(100, Number.NaN), null);
});

test("精确命中优先于近似：103kg 用默认片没有精确解，仍返回最接近的", () => {
  const solution = solvePlates(103);
  assert.ok(solution !== null);
  // 每边目标 41.5kg；默认片最小 1.25，能凑出 41.25（25+15+1.25）→ 总 102.5
  assert.equal(solution.exact, false);
  assert.ok(Math.abs(solution.deltaKg) <= 0.5, `delta=${String(solution.deltaKg)}`);
});

test("片数受限时组合搜索优于贪心（贪心会漏掉精确解）", () => {
  // 每边目标 30kg，可用 25×1、20×1、10×1。
  // 贪心从 25 开始，剩 5，无片可用 → 只能给 25（误差 5）。
  // 组合搜索能找到 20 + 10 = 30（精确）。
  const stock = [
    { kg: 25, count: 1 },
    { kg: 20, count: 1 },
    { kg: 10, count: 1 },
  ];
  const solution = solvePlates(80, 20, stock); // 每边 (80-20)/2 = 30
  assert.ok(solution !== null);
  assert.equal(solution.exact, true, `应精确命中，实际 ${String(solution.achievedKg)}kg`);
  assert.deepEqual(solution.perSide, [20, 10]);
});

test("片数不足时给出最接近的方案，而不是 null", () => {
  const stock = [{ kg: 20, count: 1 }];
  const solution = solvePlates(100, 20, stock); // 每边需要 40，只有一片 20
  assert.ok(solution !== null);
  assert.deepEqual(solution.perSide, [20]);
  assert.equal(solution.achievedKg, 60);
  assert.equal(solution.exact, false);
});

test("方案从重到轻排列，便于先挂大片", () => {
  const solution = solvePlates(120); // 每边 50 = 25 + 20 + 5
  assert.ok(solution !== null);
  const sorted = solution.perSide.slice().sort((left, right) => right - left);
  assert.deepEqual(solution.perSide, sorted);
  assert.equal(solution.achievedKg, 120);
});

test("非法片清单被忽略：零重量、负片数、NaN 重量", () => {
  const stock = [
    { kg: 0, count: 2 },
    { kg: -5, count: 2 },
    { kg: Number.NaN, count: 2 },
    { kg: 10, count: 2 },
  ];
  const solution = solvePlates(40, 20, stock); // 每边 10
  assert.ok(solution !== null);
  assert.deepEqual(solution.perSide, [10]);
  assert.equal(solution.exact, true);
});

test("描述文案：空杆要明说，不能渲染成空字符串", () => {
  const solution = solvePlates(20);
  assert.ok(solution !== null);
  const text = describeSolution(solution, 20);
  assert.ok(text.includes("空杆"), text);
  assert.ok(text.includes("20kg"), text);
});

test("描述文案：近似方案要带差值", () => {
  const stock = [{ kg: 20, count: 1 }];
  const solution = solvePlates(100, 20, stock);
  assert.ok(solution !== null);
  const text = describeSolution(solution, 20);
  assert.ok(text.includes("60kg"), text);
  assert.ok(text.includes("差"), text);
});

test("默认片清单是 200kg 内的常用配置，且每边片数够用", () => {
  // 200kg = 空杆 20 + 每边 90 = 25+20+25+20（但默认各 2 片）
  // 25+25+20+20 = 90 → 精确
  const solution = solvePlates(200);
  assert.ok(solution !== null);
  assert.equal(solution.exact, true, `200kg 应精确，实际 ${String(solution.achievedKg)}`);
  assert.equal(solution.perSide.length, 4);
});

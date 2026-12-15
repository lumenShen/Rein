// `Palette` 的文字对比度回归测试。
//
// 上一轮发现浅色 `label3` 只有 1.83:1（AA 要求 4.5:1），而它在 24 处渲染
// 真实文字。修好之后必须守住：任何人调暗 `label*` 都应该让这个测试红。
//
// 测试**直接读 `theme.ts` 源码**，而不是 import 它——因为 `theme.ts` 依赖
// NSH 运行时（`colorScheme()`），在 `node --test` 里跑不起来。解析源码
// 反而更贴近「值本身是否合规」这个问题。

import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFileSync } from "node:fs";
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

const { AA_NORMAL_TEXT, contrastRatio, parseColor, tokenContrast } = await import("../src/lib/contrast.ts");

const source = readFileSync(resolve(import.meta.dirname, "../src/theme.ts"), "utf8");

/** 取出一个模式块（从 `const NAME: Palette` 到下一条 `};`）。 */
function block(name) {
  const start = source.indexOf(`const ${name}: Palette`);
  assert.ok(start !== -1, `找不到 ${name}`);
  const end = source.indexOf("\n};", start);
  assert.ok(end !== -1, `${name} 没有结束标记`);
  return source.slice(start, end);
}

/** 取一个令牌的字面量。 */
function token(name, key) {
  const match = new RegExp(`\\b${key}:\\s*"([^"]+)"`, "u").exec(block(name));
  assert.ok(match !== null, `${name}.${key} 未找到`);
  return match[1];
}

for (const mode of ["LIGHT", "DARK"]) {
  for (const key of ["label1", "label2", "label3"]) {
    test(`${mode}.${key} 达到 WCAG AA（4.5:1）`, () => {
      const background = token(mode, "winBg");
      const ratio = tokenContrast(token(mode, key), background);
      assert.ok(ratio !== null, `${mode}.${key} 无法解析（背景 ${background}）`);
      assert.ok(
        ratio >= AA_NORMAL_TEXT,
        `${mode}.${key} 对比度 ${ratio.toFixed(2)}:1 低于 ${AA_NORMAL_TEXT}:1（背景 ${background}）`,
      );
    });
  }

  test(`${mode} 的文字层级 label1 > label2 > label3`, () => {
    const background = token(mode, "winBg");
    const read = (key) => {
      const ratio = tokenContrast(token(mode, key), background);
      assert.ok(ratio !== null);
      return ratio;
    };
    const [first, second, third] = [read("label1"), read("label2"), read("label3")];
    assert.ok(first > second, `label1(${first.toFixed(2)}) 应高于 label2(${second.toFixed(2)})`);
    assert.ok(second > third, `label2(${second.toFixed(2)}) 应高于 label3(${third.toFixed(2)})`);
  });
}

test("对比度计算与已知值一致：纯黑对纯白是 21:1", () => {
  const ratio = contrastRatio([0, 0, 0], [255, 255, 255]);
  assert.ok(Math.abs(ratio - 21) < 0.01, `实际 ${ratio.toFixed(3)}`);
});

test("同一个颜色对比度是 1:1", () => {
  assert.equal(contrastRatio([30, 30, 30], [30, 30, 30]), 1);
});

test("半透明文字先合成再算，不直接用 RGB", () => {
  // 白 25% 叠在 #1e1e1e 上，肉眼接近 #565656；直接拿 (255,255,255) 算会得到 15:1，
  // 那是错的——这正是上一轮低估问题严重性的原因之一。
  const blended = tokenContrast("rgba(255,255,255,0.25)", "#1e1e1e");
  assert.ok(blended !== null);
  assert.ok(blended < 3, `应低于 3:1，实际 ${blended.toFixed(2)}`);
  assert.ok(blended > 2, `应高于 2:1，实际 ${blended.toFixed(2)}`);
});

test("无法解析的颜色返回 null，调用方必须当成失败", () => {
  assert.equal(tokenContrast("not-a-color", "#1e1e1e"), null);
  assert.equal(tokenContrast("rgba(255,255,255,0.5)", "rgba(0,0,0,0.5)"), null);
});

test("parseColor 支持 rgba 与 #rrggbb", () => {
  assert.deepEqual(parseColor("#1e1e1e")?.rgb, [30, 30, 30]);
  const rgba = parseColor("rgba(0,0,0,0.62)");
  assert.deepEqual(rgba?.rgb, [0, 0, 0]);
  assert.equal(rgba?.alpha, 0.62);
});

test("inputThemeColors 同时提供正文与占位符配色，避免暗色主题回落到黑字", () => {
  assert.ok(source.includes("export function inputThemeColors"), "theme.ts 缺少 inputThemeColors");
  assert.ok(source.includes("placeholderColor:"), "inputThemeColors 必须显式给出 placeholderColor");
  assert.ok(source.includes("caretColor:"), "inputThemeColors 必须显式给出 caretColor");
});

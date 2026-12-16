// 动作说明懒加载：索引与长段说明拆分、id 对齐、动态 import 可用。
//
// 为什么盯这个：exercises.ts 原来 820KB 全量字面量在冷启动就被解析与分配；拆出
// exerciseInstructions.ts（约 480KB）后启动只解析约 330KB 的索引，步骤只在打开详情时按需加载。
// 若有人把 instructions 又塞回索引、或两份生成的 id 对不上，这里直接报红。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync, statSync } from "node:fs";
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

const { EXERCISE_LIBRARY } = await import("../src/data/exercises.ts");
const { EXERCISE_INSTRUCTIONS } = await import("../src/data/exerciseInstructions.ts");
const loader = await import("../src/lib/exerciseInstructions.ts");

test("动作索引不含 instructions，说明表与索引 id 一一对应且非空", () => {
  assert.equal(EXERCISE_LIBRARY.length, 1324);
  for (const entry of EXERCISE_LIBRARY) {
    assert.equal("instructions" in entry, false, `索引仍带 instructions：${entry.id}`);
    assert.ok(typeof entry.name === "string" && entry.name.length > 0);
  }
  const instructionIds = Object.keys(EXERCISE_INSTRUCTIONS);
  assert.equal(instructionIds.length, 1324);
  const indexIds = new Set(EXERCISE_LIBRARY.map((entry) => entry.id));
  for (const id of instructionIds) {
    assert.ok(indexIds.has(id), `说明表出现索引外 id：${id}`);
    const steps = EXERCISE_INSTRUCTIONS[id];
    assert.ok(Array.isArray(steps) && steps.length > 0, `${id} 的说明为空`);
    assert.ok(steps.every((line) => typeof line === "string" && line.length > 0));
  }
});

test("拆分后的索引文件明显小于拆出前，说明文件单独成块", () => {
  const indexBytes = statSync(new URL("../src/data/exercises.ts", import.meta.url)).size;
  const instructionBytes = statSync(new URL("../src/data/exerciseInstructions.ts", import.meta.url)).size;
  assert.ok(indexBytes < 420 * 1024, `索引仍太大（${indexBytes} bytes），疑似又把说明塞回来了`);
  assert.ok(instructionBytes > 300 * 1024, `说明文件过小（${instructionBytes} bytes），疑似拆分不完整`);
});

test("按需加载器：初始未加载，ensure 后动态 import 完成并注入", async () => {
  assert.equal(loader.exerciseInstructionsLoaded(), false);
  let notified = 0;
  loader.ensureExerciseInstructions(() => {
    notified += 1;
  });
  for (let i = 0; i < 50 && !loader.exerciseInstructionsLoaded(); i += 1) {
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.equal(loader.exerciseInstructionsLoaded(), true);
  assert.equal(notified, 1, "加载完成后应通知一次");
  // 已加载后再调用：不重复 import，通知直接同步发生。
  loader.ensureExerciseInstructions(() => {
    notified += 1;
  });
  assert.equal(notified, 2);
});

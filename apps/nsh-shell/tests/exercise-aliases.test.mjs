// 口语别名层（`src/data/exerciseAliases.ts`）与搜索接入的测试。
//
// 这层的价值全在**准**：一条别名指错动作，比搜不到更糟（用户照着练错肌群）。
// 所以除了「能搜到」，这里还钉住几条反向断言：明确不该命中的动作必须搜不到。
//
// 转译钩子与 `exercise-library.test.mjs` 同一套：node 直接跑 .ts 需要把无扩展名的
// 相对路径补成 `.ts`。

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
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
  ALIAS_COUNT,
  ALIAS_TERMS_BY_ID,
  aliasTargets,
  aliasesOf,
  normalizeAlias,
} = await import("../src/data/exerciseAliases.ts");
const { filterLibrary, matchedAlias } = await import("../src/data/exerciseLibrary.ts");
const { EXERCISE_LIBRARY } = await import("../src/data/exercises.ts");

const byId = new Map(EXERCISE_LIBRARY.map((entry) => [entry.id, entry]));

/** 按搜索词取结果（跨部位：传当前部位只是占位）。 */
function search(query) {
  return filterLibrary({ part: "chest", muscle: null, query });
}

test("每条别名都指向存在的动作，且同一个词不会指向两条", () => {
  assert.ok(ALIAS_COUNT > 0, "别名表不能是空的");
  for (const [id, terms] of ALIAS_TERMS_BY_ID) {
    assert.ok(byId.has(id), `别名表里的 id ${id} 不在动作库中`);
    assert.ok(terms.length > 0, `${id} 登记了空别名`);
  }
  // 反向：一个词只能有一个目标（多个目标时排序会变得不可预测）。
  const seen = new Map();
  for (const [id, terms] of ALIAS_TERMS_BY_ID) {
    for (const term of terms) {
      const previous = seen.get(term);
      assert.equal(previous, undefined, `别名「${term}」同时指向 ${previous} 与 ${id}`);
      seen.set(term, id);
    }
  }
});

test("归一化：大小写与空白不影响命中", () => {
  assert.equal(normalizeAlias("  RDL "), "rdl");
  assert.equal(normalizeAlias("Face Pull"), "facepull");
  assert.deepEqual(
    aliasTargets(" RDL ").sort(),
    aliasTargets("rdl").sort(),
  );
});

test("「面拉」搜得到，且就是 cable standing rear delt row", () => {
  const hits = search("面拉");
  assert.ok(hits.length > 0, "搜「面拉」不该是空结果");
  const first = hits[0];
  assert.equal(first.id, "0233");
  assert.equal(first.name_en, "cable standing rear delt row (with rope)");
  // 不能错配到练腰腹的那条。
  assert.ok(!hits.some((entry) => entry.id === "0230"), "0230 是 standing lift（腰腹），不能算面拉");
});

test("「中束提拉」是 upright row，不是 standing lift", () => {
  const hits = search("中束提拉");
  assert.ok(hits.length > 0);
  assert.equal(hits[0].id, "0246");
  assert.equal(hits[0].name_en, "cable upright row");
  assert.equal(hits[0].target, "delts");
  assert.ok(!hits.some((entry) => entry.id === "0230"));
});

test("常用口语词都能一步命中", () => {
  const cases = [
    ["蝴蝶机夹胸", "0596"],
    ["反向蝴蝶机", "0602"],
    ["倒蹬机", "0739"],
    ["罗马尼亚硬拉", "0085"],
    ["高位下拉", "2330"],
    ["窄距卧推", "0030"],
    ["坐姿腿弯举", "0599"],
    ["悬垂举腿", "0472"],
    ["壶铃摆荡", "0549"],
    ["农夫行走", "2133"],
    ["波比跳", "1160"],
    ["碎颅者", "0060"],
  ];
  for (const [term, id] of cases) {
    const hits = search(term);
    assert.ok(hits.length > 0, `搜「${term}」没有结果`);
    assert.equal(hits[0].id, id, `搜「${term}」的第一条应该是 ${id}（${byId.get(id)?.name_en}）`);
  }
});

test("官方名能搜到的仍然正常（别名层不抢占、也不丢结果）", () => {
  const hits = search("卧推");
  assert.ok(hits.length > 10);
  assert.ok(hits.every((entry) => entry.name.includes("卧推") || entry.name_en.includes("卧推")));
  // 「杠铃弯举」既是别名、又是官方名：结果里不能重复。
  const ids = hits.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "搜索结果不能有重复动作");
});

test("搜索词只命中别名一部分时不误报（整词匹配）", () => {
  // 「面」不是登记过的别名，不该把面拉那条拉出来。
  const hits = search("面");
  assert.ok(!hits.some((entry) => entry.id === "0233"), "别名必须整词命中");
});

test("别名提示：只在官方名搜不到时给出", () => {
  const entry = byId.get("0233");
  assert.equal(matchedAlias(entry, "面拉"), "面拉");
  // 官方名里有的词不算「靠别名命中」。
  assert.equal(matchedAlias(entry, "绳索站姿后束划船"), null);
  // 别的动作、不相关的词：没有提示。
  assert.equal(matchedAlias(byId.get("0025"), "面拉"), null);
});

test("「面拉」的详情文案说的是同一件事", () => {
  // 防止将来有人把别名指到别处：别名与动作的 target / 器械要对得上。
  const entry = byId.get("0233");
  assert.equal(entry.target, "delts");
  assert.equal(entry.equipment, "cable");
  assert.ok(aliasesOf("0233").includes("面拉"));
});

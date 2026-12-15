// 动作库索引与媒体地址的测试。
//
// 纯函数，用 node:test 直接跑——与 `load-basis.test.mjs` 同一套转译钩子。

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
  LIBRARY_PARTS,
  LIBRARY_SEARCH_LIMIT,
  filterLibrary,
  groupByEquipment,
  libraryEntry,
} = await import("../src/data/exerciseLibrary.ts");
const {
  EXERCISE_MEDIA_REMOTE_BASE,
  EXERCISE_MEDIA_REMOTE_FALLBACK,
  exerciseGifUrl,
  exerciseImageFallbackUrl,
  exerciseImageUrl,
  exerciseMediaUrl,
} = await import("../src/data/exerciseMedia.ts");
const { EXERCISE_LIBRARY } = await import("../src/data/exercises.ts");

test("侧栏是两级：部位 → 肌群，顺序按训练习惯而不是字母", () => {
  assert.equal(LIBRARY_PARTS[0].id, "chest");
  assert.equal(LIBRARY_PARTS[0].label, "胸部");
  assert.equal(LIBRARY_PARTS[1].id, "back");
  const chest = LIBRARY_PARTS[0];
  assert.equal(chest.muscles[0].id, "pectorals");
  assert.ok(chest.muscles[0].count > chest.muscles[1].count);
  // 10 个部位全覆盖，条数加起来等于动作库总数。
  assert.equal(LIBRARY_PARTS.length, 10);
  assert.equal(
    LIBRARY_PARTS.reduce((sum, part) => sum + part.count, 0),
    EXERCISE_LIBRARY.length,
  );
});

test("按部位 + 肌群收窄", () => {
  const all = filterLibrary({ part: "chest", muscle: null, query: "" });
  assert.ok(all.length > 100);
  assert.ok(all.every((entry) => entry.part === "chest"));

  const muscle = filterLibrary({ part: "chest", muscle: "serratus anterior", query: "" });
  assert.ok(muscle.length > 0);
  assert.ok(muscle.every((entry) => entry.target === "serratus anterior"));
  assert.ok(muscle.length < all.length);
});

test("搜索词非空时跨部位搜，中英文都能命中", () => {
  const zh = filterLibrary({ part: "chest", muscle: "pectorals", query: "卧推" });
  assert.ok(zh.length > 0);
  assert.ok(zh.every((entry) => entry.name.includes("卧推")));
  // 搜的是全身，不受当前选中的部位限制。
  assert.ok(zh.some((entry) => entry.part !== "chest"));

  const en = filterLibrary({ part: "chest", muscle: null, query: "bench press" });
  assert.ok(en.length > 0);
  assert.ok(en.every((entry) => entry.name_en.toLowerCase().includes("bench press")));

  assert.equal(filterLibrary({ part: "chest", muscle: null, query: "   " }).length > 100, true);
});

test("搜索结果有上限，避免一次画几百张卡片", () => {
  const hits = filterLibrary({ part: "chest", muscle: null, query: "a" });
  assert.ok(hits.length <= LIBRARY_SEARCH_LIMIT);
});

test("按器械分组：多的排前面，组内不丢动作", () => {
  const items = filterLibrary({ part: "chest", muscle: null, query: "" });
  const sections = groupByEquipment(items);
  assert.ok(sections.length > 1);
  assert.ok(sections[0].items.length >= sections[1].items.length);
  assert.equal(
    sections.reduce((sum, section) => sum + section.items.length, 0),
    items.length,
  );
  assert.ok(sections.every((section) => section.title.length > 0));
});

test("按 id 取动作", () => {
  const first = EXERCISE_LIBRARY[0];
  assert.equal(libraryEntry(first.id)?.name, first.name);
  assert.equal(libraryEntry("没有这个 id"), undefined);
});

test("媒体地址：默认走远程按需（jsDelivr 固定 commit），空路径给 null", () => {
  const base = EXERCISE_MEDIA_REMOTE_BASE;
  assert.ok(base.startsWith("https://cdn.jsdelivr.net/gh/hasaneyldrm/exercises-dataset@"));
  assert.equal(exerciseMediaUrl("videos/0001-2gPfomN.gif"), `${base}/videos/0001-2gPfomN.gif`);
  assert.equal(exerciseMediaUrl("/images/x.jpg"), `${base}/images/x.jpg`);
  assert.equal(exerciseMediaUrl("   "), null);
  assert.equal(exerciseGifUrl({ gif: "" }), null);
  assert.equal(exerciseImageUrl({ image: "images/a.jpg" }), `${base}/images/a.jpg`);
  // 单张失败时的回退：同 commit 的 raw（也在数据集仓库，内容与主地址一致）。
  assert.equal(
    exerciseImageFallbackUrl({ image: "images/a.jpg" }),
    `${EXERCISE_MEDIA_REMOTE_FALLBACK}/images/a.jpg`,
  );
});

test("动作库里每条都带媒体路径（文件本身不在仓库里）", () => {
  const withGif = EXERCISE_LIBRARY.filter((entry) => entry.gif.length > 0).length;
  const withImage = EXERCISE_LIBRARY.filter((entry) => entry.image.length > 0).length;
  assert.equal(withGif, EXERCISE_LIBRARY.length);
  assert.equal(withImage, EXERCISE_LIBRARY.length);
});

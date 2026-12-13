// 状态板（大机群 / 小肌群 + 进度条）的纯函数测试。
//
// 与 `exercise-library.test.mjs` 同一套转译钩子：直接 import `.ts`，用 node:test 跑，
// 不拉起 UI。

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

const { BIG_GROUPS, HEAT_STATUS_LABELS, buildMuscleBoards, heatLevelOf } = await import(
  "../src/data/muscleBoards.ts"
);

/** 服务端 `heatmap.groups` 的一份典型样本：10 个评估组，顺序就是 `SCORE_GROUPS`。 */
function sampleGroups() {
  return [
    { key: "Chest", label: "胸", score: 100, level: 4, sets: 20, mev: 10, mav: 16, mrv: 20 },
    { key: "Back", label: "背", score: 84, level: 3, sets: 16, mev: 12, mav: 18, mrv: 24 },
    { key: "Shoulder", label: "肩", score: 62, level: 2, sets: 6, mev: 6, mav: 9, mrv: 12 },
    { key: "Biceps", label: "二头", score: 40, level: 1, sets: 4, mev: 4, mav: 8, mrv: 10 },
    { key: "Triceps", label: "三头", score: 78, level: 3, sets: 8, mev: 4, mav: 8, mrv: 10 },
    { key: "Glutes", label: "臀", score: 90, level: 4, sets: 10, mev: 4, mav: 10, mrv: 14 },
    { key: "Quads", label: "腿前", score: 100, level: 4, sets: 18, mev: 8, mav: 14, mrv: 18 },
    { key: "Hamstrings", label: "腿后", score: 55, level: 1, sets: 6, mev: 6, mav: 10, mrv: 14 },
    { key: "Calves", label: "小腿", score: 30, level: 1, sets: 4, mev: 6, mav: 10, mrv: 14 },
    { key: "Core", label: "核心", score: 0, level: 0, sets: 0, mev: 8, mav: 12, mrv: 16 },
  ];
}

test("大机群板固定三块：胸 / 背 / 腿", () => {
  const boards = buildMuscleBoards(sampleGroups());
  assert.deepEqual(
    boards.big.map((row) => row.label),
    ["胸", "背", "腿"],
  );
  assert.equal(BIG_GROUPS.length, 3);
});

test("腿 = 臀 + 腿前 + 腿后 + 小腿，按组数加权而不是相加", () => {
  const legs = buildMuscleBoards(sampleGroups()).big[2];
  // (90×10 + 100×18 + 55×6 + 30×4) / (10 + 18 + 6 + 4) = 3150 / 38 ≈ 82.9
  assert.equal(legs.score, 83);
  // 相加会得到 275 分——那正是这里要挡住的错。
  assert.ok(legs.score < 100);
  assert.equal(legs.level, heatLevelOf(83, 38));
  assert.equal(legs.level, 3);
  assert.equal(legs.status, "足够");
  assert.ok(Math.abs(legs.ratio - 0.83) < 1e-9);
});

test("腿的说明给「最弱的一块」而不是四块组数之和", () => {
  const legs = buildMuscleBoards(sampleGroups()).big[2];
  // 四块的组数直接相加是 38，但同一次深蹲会同时进腿前/腿后/臀的账，所以不给总数。
  assert.equal(legs.caption, "含 4 块 · 最弱 小腿");
  assert.ok(!legs.caption.includes("38"));
});

test("小肌群板不重复胸 / 背，四块腿的明细留着", () => {
  const boards = buildMuscleBoards(sampleGroups());
  assert.deepEqual(
    boards.small.map((row) => row.key),
    ["Shoulder", "Biceps", "Triceps", "Glutes", "Quads", "Hamstrings", "Calves", "Core"],
  );
  assert.equal(boards.small.some((row) => row.key === "Chest" || row.key === "Back"), false);
});

test("满分则满：练够分 100 的条子长度是 1", () => {
  const chest = buildMuscleBoards(sampleGroups()).big[0];
  assert.equal(chest.score, 100);
  assert.equal(chest.ratio, 1);
  assert.equal(chest.level, 4);
  assert.equal(chest.status, "充分");
  assert.equal(chest.idle, false);
});

test("未练：0 分 0 组 = 0 档、空条、文案「未练」", () => {
  const core = buildMuscleBoards(sampleGroups()).small.find((row) => row.key === "Core");
  assert.ok(core !== undefined);
  assert.equal(core.score, 0);
  assert.equal(core.ratio, 0);
  assert.equal(core.level, 0);
  assert.equal(core.status, HEAT_STATUS_LABELS[0]);
  assert.equal(core.idle, true);
  // 组数给「本周 / 目标上限」，不必为 0 分特殊处理。
  assert.equal(core.caption, "0 / 16 组");
});

test("组数带小数时只留一位，整数不拖 .0", () => {
  const groups = sampleGroups().map((group) =>
    group.key === "Shoulder" ? { ...group, sets: 6.5 } : group,
  );
  const shoulder = buildMuscleBoards(groups).small.find((row) => row.key === "Shoulder");
  assert.equal(shoulder.caption, "6.5 / 12 组");
});

test("整周没练的腿：0 档、不编分数、说明只报块数", () => {
  const groups = sampleGroups().map((group) =>
    ["Glutes", "Quads", "Hamstrings", "Calves"].includes(group.key)
      ? { ...group, score: 0, level: 0, sets: 0 }
      : group,
  );
  const legs = buildMuscleBoards(groups).big[2];
  assert.equal(legs.score, 0);
  assert.equal(legs.level, 0);
  assert.equal(legs.ratio, 0);
  assert.equal(legs.idle, true);
  assert.equal(legs.caption, "含 4 块");
});

test("服务端缺块时腿仍然画出来（灰条），不静默消失", () => {
  const boards = buildMuscleBoards([
    { key: "Chest", label: "胸", score: 50, level: 1, sets: 5, mev: 10, mav: 14, mrv: 18 },
  ]);
  assert.deepEqual(
    boards.big.map((row) => row.label),
    ["胸", "背", "腿"],
  );
  const back = boards.big[1];
  assert.equal(back.score, 0);
  assert.equal(back.level, 0);
  assert.equal(back.caption, "本周 0 组");
  const legs = boards.big[2];
  assert.equal(legs.label, "腿");
  assert.equal(legs.idle, true);
});

test("服务端以后新增的评估组自动落到小肌群板", () => {
  const boards = buildMuscleBoards([
    ...sampleGroups(),
    { key: "Forearm", label: "前臂", score: 20, level: 1, sets: 2, mev: 4, mav: 8, mrv: 10 },
  ]);
  assert.equal(boards.small.some((row) => row.key === "Forearm"), true);
  assert.deepEqual(
    boards.big.map((row) => row.key),
    ["Chest", "Back", "Legs"],
  );
});

test("分数越界也不会把条子画到轨道外面", () => {
  const boards = buildMuscleBoards([
    { key: "Chest", label: "胸", score: 130, level: 4, sets: 30, mev: 10, mav: 20, mrv: 24 },
    { key: "Back", label: "背", score: -8, level: 0, sets: 1, mev: 10, mav: 20, mrv: 24 },
  ]);
  assert.equal(boards.big[0].ratio, 1);
  assert.equal(boards.big[0].score, 100);
  assert.equal(boards.big[1].ratio, 0);
  assert.equal(boards.big[1].score, 0);
});

test("档位口径与服务端 heat_level_of 一致", () => {
  assert.equal(heatLevelOf(100, 20), 4);
  assert.equal(heatLevelOf(90, 20), 4);
  assert.equal(heatLevelOf(89, 20), 3);
  assert.equal(heatLevelOf(75, 20), 3);
  assert.equal(heatLevelOf(74, 20), 2);
  assert.equal(heatLevelOf(60, 20), 2);
  assert.equal(heatLevelOf(59, 20), 1);
  // 没有组数就没有档位：0 组永远是「未练」，哪怕分数是 0。
  assert.equal(heatLevelOf(0, 0), 0);
  assert.equal(heatLevelOf(100, 0), 0);
});

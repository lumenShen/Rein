// 把 v2 的人体 SVG 拆成「底色 + 按肌群分层的白色蒙版」。
//
// v2 的 `assets/muscles/rein/{front,back}.svg` 是 660×1500 的矢量人体，肌肉按
// `data-m` 分组（40 个肌肉，带 `data-depth` 说明层次）。v2 在 Vue 里内联这份 SVG
// 再按肌群上色；v3 没有内联 SVG 的能力，但 **NSH 支持直接 import .svg 并用
// `tintColor` 着色**，所以拆成图层再叠起来等价：
//
//   base-front.svg        灰色人形轮廓（一层，不动）
//   front-<group>.svg     只含该肌群的白色路径（透明底，运行时 tint 成热力色）
//
// 这样只需 2 + 10×2 = 22 个文件，而不用为「10 组 × 5 档」生成 100 个成品。
//
// 用法：node scripts/build-body-layers.mjs

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const SRC = "C:/Users/Administrator/Documents/Rein/src/assets/muscles/rein";
const OUT = join(repo, "apps/nsh-shell/assets/muscles");

/** v2 的 40 个肌肉 → v3 的 10 个评估组。没列的归入 `null`（不参与热力）。 */
const MUSCLE_GROUP = {
  "chest-low": "Chest",
  "chest-up": "Chest",
  "serratus-ant": "Chest",

  lats: "Back",
  "lower-back": "Back",
  rhomboids: "Back",
  "traps-low": "Back",
  "traps-mid": "Back",
  "traps-up": "Back",
  "teres-major": "Back",

  "delt-ant": "Shoulder",
  "delt-lat": "Shoulder",
  "delt-post": "Shoulder",
  "rotator-cuff": "Shoulder",
  "levator-scapulae": "Shoulder",
  scm: "Shoulder",

  biceps: "Biceps",
  triceps: "Triceps",

  "glute-max": "Glutes",
  "glute-med": "Glutes",
  "glute-min": "Glutes",

  "quads-lat": "Quads",
  "quads-med": "Quads",
  "quads-rec": "Quads",
  "quadratus-femoris": "Quads",
  "vastus-intermedius": "Quads",
  iliopsoas: "Quads",

  hamstrings: "Hamstrings",
  popliteus: "Hamstrings",
  plantaris: "Hamstrings",
  adductors: "Hamstrings",

  calves: "Calves",
  soleus: "Calves",
  fibularis: "Calves",
  tibialis: "Calves",
  "tibialis-post": "Calves",

  abs: "Core",
  obliques: "Core",

  // forearm 不在 10 组里：它是独立的小肌群，热力图的口径里没有它。
  forearm: null,
};

const GROUPS = ["Chest", "Back", "Shoulder", "Biceps", "Triceps", "Glutes", "Quads", "Hamstrings", "Calves", "Core"];

/** 把 `<g class="m" ...>…</g>` 逐个切出来（SVG 里没有嵌套的同名 g）。 */
function splitMuscleGroups(svg) {
  const out = [];
  const re = /<g class="m"[^>]*data-m="([^"]+)"[^>]*>([\s\S]*?)<\/g>/g;
  let match;
  while ((match = re.exec(svg)) !== null) {
    out.push({ muscle: match[1], body: match[2] });
  }
  return out;
}

/** `<g id="base">…</g>`：轮廓层。 */
function extractBase(svg) {
  const match = svg.match(/<g id="base">([\s\S]*?)<\/g>/);
  return match === null ? "" : match[1];
}

function wrapper(inner, fill) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 660 1500"><g fill="${fill}">${inner}</g></svg>`;
}

mkdirSync(OUT, { recursive: true });

const report = [];
for (const side of ["front", "back"]) {
  const svg = readFileSync(join(SRC, `${side}.svg`), "utf8");
  const base = extractBase(svg);
  if (base.length === 0) {
    throw new Error(`${side}.svg 里找不到 <g id="base">`);
  }
  // 轮廓：浅灰。用 v3 的中性色，深浅模式都由透明度承担。
  writeFileSync(join(OUT, `base-${side}.svg`), wrapper(base, "#D8D8DD"), "utf8");

  const muscles = splitMuscleGroups(svg);
  const byGroup = new Map(GROUPS.map((group) => [group, []]));
  let unmapped = 0;
  for (const { muscle, body } of muscles) {
    const group = MUSCLE_GROUP[muscle];
    if (group === undefined) {
      unmapped += 1;
      continue;
    }
    if (group === null) {
      continue;
    }
    byGroup.get(group).push(body);
  }
  for (const group of GROUPS) {
    const paths = byGroup.get(group);
    // 白色蒙版：运行时用 tintColor 换成热力色。
    writeFileSync(join(OUT, `${side}-${group}.svg`), wrapper(paths.join(""), "#FFFFFF"), "utf8");
  }
  report.push(`${side}: ${muscles.length} 个肌肉，${unmapped} 个未分配`);
}

// 校验：每个组的文件都必须真的有内容，空文件在界面上等于「这块永远不着色」。
const bad = [];
for (const side of ["front", "back"]) {
  for (const group of GROUPS) {
    const text = readFileSync(join(OUT, `${side}-${group}.svg`), "utf8");
    if (text.length < 120) {
      bad.push(`${side}-${group}`);
    }
  }
}
console.log(report.join("\n"));
console.log(bad.length === 0 ? "所有肌群图层非空" : `空图层: ${bad.join(", ")}`);

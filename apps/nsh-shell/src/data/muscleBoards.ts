// 肌肉热力图下面「状态板」的数据：把服务端算好的 10 个评估组，重排成上下两块板。
//
//   上：大机群 —— 胸 / 背 / 腿
//   下：小肌群 —— 其余评估组（肩 / 二头 / 三头 / 臀 / 腿前 / 腿后 / 小腿 / 核心）
//
// ## 为什么「腿」要在壳里合成
//
// 服务端的 `SCORE_GROUPS`（`crates/training-score/src/muscles/groups.rs`）没有「腿」：
// 它把腿拆成 臀 / 腿前 / 腿后 / 小腿 四块。但人看自己身体是「胸 / 背 / 腿」三段，
// 所以这里合一块放上面；四块明细仍留在下面的小肌群板里。
// **两层粒度不重复**：上面看分区有没有落下，下面看具体缺哪一块。
//
// ## 合成用「组数加权」，不是相加
//
// 一次深蹲同时进 腿前 / 腿后 / 臀 的账：
// - 把四块的分**相加**，会得出 3 倍于实际的分数；
// - **直接平均**又让只练了一组的 小腿 与练了 15 组的 腿前 等权。
//
// 按本周组数加权才对得上「这个分区实际被练到什么程度」。整周没练（组数合计 0）
// 时退回算术平均——那时每块的分都是 0，权重没有意义。
//
// ## 颜色与文案同源
//
// 档位（0..4）既决定进度条颜色，也决定状态词。两者都由同一个 `level` 派生，
// 所以「橙色的条」永远配着「基本够」这三个字，不会出现文案说够、颜色说不够。
// 服务端还额外给一档更细的六段名（`band`：运动充分 / 高度充分 / 足够 / …），
// 但把 6 段的文案配 5 档的颜色必然对不齐，板子上只留 5 档那套。

/** 计算状态板需要的字段（结构上是 `HeatGroupView` 的子集）。 */
export interface MuscleScoreInput {
  readonly key: string;
  readonly label: string;
  /** 练够分 0..100，100 = 当前目标下已经练够 */
  readonly score: number;
  /** 热力档位 0..4（未练 / 不足 / 基本够 / 足够 / 充分） */
  readonly level: number;
  /** 本周加权正式组数（有氧折算已含在内） */
  readonly sets: number;
  readonly mev?: number | null;
  readonly mav?: number | null;
  readonly mrv?: number | null;
}

/** 5 档状态词：与 `HEAT_COLORS` 一一对应，未练也单独占一档。 */
export const HEAT_STATUS_LABELS: readonly string[] = ["未练", "不足", "基本够", "足够", "充分"];

export interface MuscleBoardRow {
  readonly key: string;
  readonly label: string;
  readonly score: number;
  /** 0..4，决定颜色与状态词 */
  readonly level: number;
  /** 0..1，进度条长度：练够分满分即满 */
  readonly ratio: number;
  readonly status: string;
  /** 第三行说明：「12.5 / 20 组」或「含 4 块 · 最弱 腿后」 */
  readonly caption: string;
  /** 本周一次没练（没有数据 ≠ 练得差） */
  readonly idle: boolean;
}

export interface MuscleBoards {
  readonly big: readonly MuscleBoardRow[];
  readonly small: readonly MuscleBoardRow[];
}

interface BigGroupDef {
  readonly key: string;
  readonly label: string;
  /** 服务端的评估组 key；多于一个就是「要合成的分区」 */
  readonly members: readonly string[];
}

/** 大机群：胸 / 背 / 腿。腿 = 臀 + 腿前 + 腿后 + 小腿。 */
export const BIG_GROUPS: readonly BigGroupDef[] = [
  { key: "Chest", label: "胸", members: ["Chest"] },
  { key: "Back", label: "背", members: ["Back"] },
  { key: "Legs", label: "腿", members: ["Glutes", "Quads", "Hamstrings", "Calves"] },
];

/** 已经在大机群板里当过「一整块」的评估组：小肌群板不再重复画。 */
const BIG_KEYS: readonly string[] = ["Chest", "Back"];

/**
 * 与 `crates/training-score` 的 `heat_level_of` 同一套口径。
 *
 * **未练（0 组）单独占 0 档**：「没有数据」与「练了但只有 20 分」必须在颜色上
 * 分开——前者不是值，后者是。
 */
export function heatLevelOf(score: number, sets: number): number {
  if (!(sets > 0)) {
    return 0;
  }
  if (score >= 90) {
    return 4;
  }
  if (score >= 75) {
    return 3;
  }
  if (score >= 60) {
    return 2;
  }
  return 1;
}

function clampLevel(level: number): number {
  if (!Number.isFinite(level)) {
    return 0;
  }
  return Math.min(4, Math.max(0, Math.round(level)));
}

/** 组数保留一位小数，整数不拖 `.0`。 */
function formatSets(sets: number): string {
  const value = Number.isFinite(sets) ? Math.max(0, sets) : 0;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** 进度条长度：0..1，满分即满。 */
function ratioOf(score: number): number {
  if (!Number.isFinite(score) || score <= 0) {
    return 0;
  }
  return Math.min(1, score / 100);
}

function statusOf(level: number): string {
  return HEAT_STATUS_LABELS[clampLevel(level)] ?? HEAT_STATUS_LABELS[0] ?? "";
}

function roundScore(score: number): number {
  if (!Number.isFinite(score) || score <= 0) {
    return 0;
  }
  return Math.min(100, Math.round(score));
}

/** 组数 / 目标上限：比「分数」更像行动指令，所以留在条子下面。 */
function targetCaption(group: MuscleScoreInput): string {
  const upper = group.mrv ?? group.mav ?? group.mev;
  if (upper === null || upper === undefined) {
    return `本周 ${formatSets(group.sets)} 组`;
  }
  return `${formatSets(group.sets)} / ${formatSets(upper)} 组`;
}

function rowOf(group: MuscleScoreInput): MuscleBoardRow {
  const level = clampLevel(group.level);
  return {
    key: group.key,
    label: group.label,
    score: roundScore(group.score),
    level,
    ratio: ratioOf(group.score),
    status: statusOf(level),
    caption: targetCaption(group),
    idle: !(group.sets > 0),
  };
}

/** 服务端没给这块（历史里没有这个 key）时的空行：灰色、0 组，不编分数。 */
function emptyRow(key: string, label: string): MuscleBoardRow {
  return {
    key,
    label,
    score: 0,
    level: 0,
    ratio: 0,
    status: statusOf(0),
    caption: "本周 0 组",
    idle: true,
  };
}

/** 把四块腿合成「腿」：分数按组数加权，最弱的一块写进说明里。 */
function mergeRow(def: BigGroupDef, groups: readonly MuscleScoreInput[]): MuscleBoardRow {
  const members = def.members
    .map((key) => groups.find((group) => group.key === key))
    .filter((group): group is MuscleScoreInput => group !== undefined);
  if (members.length === 0) {
    return emptyRow(def.key, def.label);
  }
  if (members.length === 1) {
    const only = members[0] as MuscleScoreInput;
    return { ...rowOf(only), key: def.key, label: def.label };
  }

  let totalSets = 0;
  let weighted = 0;
  for (const member of members) {
    const sets = member.sets > 0 ? member.sets : 0;
    totalSets += sets;
    weighted += member.score * sets;
  }
  // 整周没练：权重全为 0，退回算术平均（那时每块的分本来也都是 0）。
  const score =
    totalSets > 0
      ? weighted / totalSets
      : members.reduce((sum, member) => sum + member.score, 0) / members.length;
  // 档位与条长都跟着**四舍五入后的分**走：界面上写 90 分、条子却按 89.4 取了
  // 「足够」的绿，就是文字和颜色互相打脸。先定格，再由它派生另外两样。
  const rounded = roundScore(score);
  const level = heatLevelOf(rounded, totalSets);

  let weakest = members[0] as MuscleScoreInput;
  for (const member of members) {
    if (member.score < weakest.score) {
      weakest = member;
    }
  }

  return {
    key: def.key,
    label: def.label,
    score: rounded,
    level,
    ratio: ratioOf(rounded),
    status: statusOf(level),
    // 合成块不给组数：四块的组数相加会把同一次深蹲算三遍，数字看着像「练爆了」。
    // 给「最弱的一块」——那才是这个分区真正要补的地方。
    caption: totalSets > 0 ? `含 ${members.length} 块 · 最弱 ${weakest.label}` : `含 ${members.length} 块`,
    idle: !(totalSets > 0),
  };
}

/**
 * 两块板。
 *
 * 大机群固定三块（缺数据也画，灰条 + 未练），小肌群按服务端给的顺序排——
 * 服务端以后加评估组时，新的组自动落到小肌群板，不用改这里。
 */
export function buildMuscleBoards(groups: readonly MuscleScoreInput[]): MuscleBoards {
  return {
    big: BIG_GROUPS.map((def) => mergeRow(def, groups)),
    small: groups.filter((group) => !BIG_KEYS.includes(group.key)).map(rowOf),
  };
}

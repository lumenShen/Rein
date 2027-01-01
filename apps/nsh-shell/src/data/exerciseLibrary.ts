// 动作库的索引与筛选（纯函数，不依赖 NSH）。
//
// 视图层只管画：部位 → 肌群的两级侧栏、按器械分组的卡片、搜索，都从这里取。
// 动作库是生成文件（`exercises.ts`），这里不复制数据，只在模块加载时建一次索引。
//
// **不做「精选 / 常用」**：v3 没有动作级的使用记录，编一个「精选」出来只是把
// 排序偏好伪装成数据。界面上对应的两个页签是「全部动作 / 已选」。

import { EXERCISE_LIBRARY } from "./exercises";
import type { LibraryExercise } from "./exercises";
import { ALIAS_TERMS_BY_ID, aliasTargets, normalizeAlias } from "./exerciseAliases";
import { equipmentLabel, partLabel, targetLabel } from "./exerciseLabels";

export interface LibraryMuscle {
  readonly id: string;
  readonly label: string;
  readonly count: number;
}

export interface LibraryPart {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly muscles: readonly LibraryMuscle[];
}

/** 侧栏顺序按训练习惯排（胸 → 背 → 腿 → 肩 → 手臂 → 腰腹 …），不按字母。 */
const PART_ORDER: readonly string[] = [
  "chest",
  "back",
  "upper legs",
  "lower legs",
  "shoulders",
  "upper arms",
  "lower arms",
  "waist",
  "neck",
  "cardio",
];

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = key(item);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function buildParts(): readonly LibraryPart[] {
  const byPart = new Map<string, LibraryExercise[]>();
  for (const entry of EXERCISE_LIBRARY) {
    const list = byPart.get(entry.part) ?? [];
    list.push(entry);
    byPart.set(entry.part, list);
  }
  const ordered = [
    ...PART_ORDER.filter((id) => byPart.has(id)),
    ...[...byPart.keys()].filter((id) => !PART_ORDER.includes(id)).sort(),
  ];
  return ordered.map((id) => {
    const items = byPart.get(id) ?? [];
    const muscles = [...countBy(items, (entry) => entry.target).entries()]
      .map(([muscleId, count]) => ({ id: muscleId, label: targetLabel(muscleId), count }))
      // 多的排前面：胸大肌 158 条、前锯肌 5 条，先看到能练的。
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-Hans-CN"));
    return { id, label: partLabel(id), count: items.length, muscles };
  });
}

/** 部位 → 肌群两级索引（模块加载时建一次）。 */
export const LIBRARY_PARTS: readonly LibraryPart[] = buildParts();

/** 左栏顶部的「全部」分类：不按部位收窄，方便用户一次浏览整个动作库。 */
export const LIBRARY_ALL_PART_ID = "all";

export const LIBRARY_ALL_PART: LibraryPart = {
  id: LIBRARY_ALL_PART_ID,
  label: "全部",
  count: EXERCISE_LIBRARY.length,
  muscles: [],
};

export interface LibraryFilter {
  readonly part: string;
  /** 肌群（`target`）；null = 这个部位的全部 */
  readonly muscle: string | null;
  readonly query: string;
}

/** 搜索命中上限：手机上再往下滚也没有意义。 */
export const LIBRARY_SEARCH_LIMIT = 60;

/**
 * 名称匹配：官方中文名 / 英文原名 / 口语别名。
 *
 * 别名的命中规则与名字略有不同：名字按「包含」算（搜「卧推」也出「杠铃下斜卧推」），
 * 别名按**整词**算（搜「面」不该把「面拉」全拉出来，那条动作的官方名里根本没有「面」字）。
 * 别名命中由 `aliasTargets` 提供 id 集合，这里只多做一次集合判断。
 */
function matches(entry: LibraryExercise, needle: string, aliasHit: boolean): boolean {
  if (aliasHit) return true;
  return (
    entry.name.toLowerCase().includes(needle) ||
    entry.name_en.toLowerCase().includes(needle)
  );
}

/**
 * 按筛选条件取动作。
 *
 * 搜索词非空时**跨部位**搜：用户搜「卧推」是想找动作，不是想先猜它属于哪个部位。
 * 搜索为空时才按部位 / 肌群收窄。
 *
 * 别名命中排在前面：搜「面拉」时第一条必须是 `cable standing rear delt row`，而不是
 * 恰好名字里带「拉」的十几条动作。排序稳定（同分保持动作库原顺序），不额外抖动。
 */
export function filterLibrary(filter: LibraryFilter): readonly LibraryExercise[] {
  const needle = filter.query.trim().toLowerCase();
  if (needle.length > 0) {
    const aliasIds = new Set(aliasTargets(needle));
    const hits: LibraryExercise[] = [];
    // 先放别名精确命中：它们就是用户要的那一条。
    for (const entry of EXERCISE_LIBRARY) {
      if (!aliasIds.has(entry.id)) continue;
      hits.push(entry);
      if (hits.length >= LIBRARY_SEARCH_LIMIT) return hits;
    }
    // 再放名字包含匹配，跳过已经放过的别名命中。
    for (const entry of EXERCISE_LIBRARY) {
      if (aliasIds.has(entry.id)) continue;
      if (matches(entry, needle, false)) {
        hits.push(entry);
        if (hits.length >= LIBRARY_SEARCH_LIMIT) break;
      }
    }
    return hits;
  }
  if (filter.part === LIBRARY_ALL_PART_ID) {
    if (filter.muscle === null) {
      return EXERCISE_LIBRARY;
    }
    return EXERCISE_LIBRARY.filter((entry) => entry.target === filter.muscle);
  }
  return EXERCISE_LIBRARY.filter(
    (entry) =>
      entry.part === filter.part && (filter.muscle === null || entry.target === filter.muscle),
  );
}

/**
 * 一条动作在搜索结果里为什么被搜到（用于卡片副标题的「别名」提示）。
 *
 * 返回第一个命中搜索词的口语别名；没有就是 `null`。界面只在**官方名里搜不到**时用它，
 * 免得每张卡都挂一行冗余说明。
 */
export function matchedAlias(entry: LibraryExercise, query: string): string | null {
  const needle = normalizeAlias(query);
  if (needle.length === 0) return null;
  if (entry.name.toLowerCase().includes(query.trim().toLowerCase())) return null;
  if (entry.name_en.toLowerCase().includes(query.trim().toLowerCase())) return null;
  const terms = ALIAS_TERMS_BY_ID.get(entry.id);
  if (terms === undefined) return null;
  return terms.find((term) => term.includes(needle)) ?? null;
}

export interface LibrarySection {
  readonly id: string;
  readonly title: string;
  readonly items: readonly LibraryExercise[];
}

/** 按器械分组：同一器械的动作放一起，组内保持动作库原有顺序。 */
export function groupByEquipment(items: readonly LibraryExercise[]): readonly LibrarySection[] {
  const groups = new Map<string, LibraryExercise[]>();
  for (const entry of items) {
    const list = groups.get(entry.equipment) ?? [];
    list.push(entry);
    groups.set(entry.equipment, list);
  }
  return [...groups.entries()]
    .map(([id, list]) => ({ id, title: equipmentLabel(id), items: list }))
    .sort((a, b) => b.items.length - a.items.length || a.title.localeCompare(b.title, "zh-Hans-CN"));
}

const BY_ID = new Map(EXERCISE_LIBRARY.map((entry) => [entry.id, entry]));

export function libraryEntry(id: string): LibraryExercise | undefined {
  return BY_ID.get(id);
}

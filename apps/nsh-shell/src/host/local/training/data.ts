// 本机训练计算引擎：重量建议、10 肌群热力图（练够分）与单次训练三重得分。
//
// 算法与 `crates/training-score`、`apps/server/src/routes_advice.rs` 及
// `apps/server/src/routes_agenda.rs::score_view` 逐条对齐：
// - 39 块细肌束、10 个评估组、36 条动作名规则 + 19 个英文 target 映射；
// - 练够分：频率 × 30% + 强度（组数 40% / 次数 30% / 重量 30%）× 50% + 体感 × 20%；
// - 重量建议：Epley / Brzycki e1RM、近 3 次加权基线、恢复/容量/趋势/自评四因子、
//   双重渐进 + 今日极限封顶 + 同肌群器械换算外推 + 连续两周超 MRV 减载侦测；
// - 三重得分：肌肉 50% / 动作 30% / 器械 20%。
//
// 边界：纯函数，不碰存储、网络与 NSH 运行时，供 `LocalHostApi`、`local/model.ts` 与 `node --test` 共用。

import type { ApiInput, ApiResult } from "../../api.ts";
import type { AgendaItemDto } from "../../http.ts";

export type MuscleKey =
  | "scm"
  | "delt-ant"
  | "delt-lat"
  | "delt-post"
  | "traps-up"
  | "traps-mid"
  | "traps-low"
  | "lats"
  | "lower-back"
  | "chest-up"
  | "chest-low"
  | "abs"
  | "obliques"
  | "biceps"
  | "triceps"
  | "forearm"
  | "glute-max"
  | "glute-med"
  | "quads-lat"
  | "quads-rec"
  | "quads-med"
  | "adductors"
  | "hamstrings"
  | "calves"
  | "soleus"
  | "tibialis"
  | "teres-major"
  | "rhomboids"
  | "rotator-cuff"
  | "serratus-ant"
  | "iliopsoas"
  | "glute-min"
  | "vastus-intermedius"
  | "levator-scapulae"
  | "tibialis-post"
  | "fibularis"
  | "plantaris"
  | "popliteus"
  | "quadratus-femoris";

/** 激活档位：3 主攻 / 2 辅助 / 1 稳定。 */
export type ActivationLevel = 1 | 2 | 3;

/** 与服务端 `format!("{:?}", ScoreGroupKey)` 一致的 10 个评估组键。 */
export type ScoreGroupKey =
  | "Chest"
  | "Back"
  | "Shoulder"
  | "Biceps"
  | "Triceps"
  | "Glutes"
  | "Quads"
  | "Hamstrings"
  | "Calves"
  | "Core";

export interface ScoreGroupDef {
  readonly key: ScoreGroupKey;
  readonly label: string;
  readonly members: readonly MuscleKey[];
}

export const SCORE_GROUPS: readonly ScoreGroupDef[] = [
  { key: "Chest", label: "胸", members: ["chest-up", "chest-low"] },
  {
    key: "Back",
    label: "背",
    members: [
      "lats",
      "traps-up",
      "traps-mid",
      "traps-low",
      "lower-back",
      "teres-major",
      "rhomboids",
      "serratus-ant",
    ],
  },
  {
    key: "Shoulder",
    label: "肩",
    members: [
      "delt-ant",
      "delt-lat",
      "delt-post",
      "rotator-cuff",
      "levator-scapulae",
      "scm",
    ],
  },
  { key: "Biceps", label: "二头", members: ["biceps", "forearm"] },
  { key: "Triceps", label: "三头", members: ["triceps"] },
  {
    key: "Glutes",
    label: "臀",
    members: ["glute-max", "glute-med", "glute-min", "quadratus-femoris"],
  },
  {
    key: "Quads",
    label: "腿前",
    members: ["quads-rec", "quads-lat", "quads-med", "vastus-intermedius", "adductors"],
  },
  { key: "Hamstrings", label: "腿后", members: ["hamstrings", "popliteus"] },
  {
    key: "Calves",
    label: "小腿",
    members: ["calves", "soleus", "tibialis", "tibialis-post", "fibularis", "plantaris"],
  },
  { key: "Core", label: "核心", members: ["abs", "obliques", "iliopsoas"] },
];

export const GROUP_BY_MUSCLE: Readonly<Record<MuscleKey, ScoreGroupKey>> = (() => {
  const map = {} as Record<MuscleKey, ScoreGroupKey>;
  for (const group of SCORE_GROUPS) {
    for (const muscle of group.members) {
      map[muscle] = group.key;
    }
  }
  return map;
})();

export const GROUP_LABEL: Readonly<Record<ScoreGroupKey, string>> = (() => {
  const map = {} as Record<ScoreGroupKey, string>;
  for (const group of SCORE_GROUPS) {
    map[group.key] = group.label;
  }
  return map;
})();

export const MUSCLE_LABELS: Readonly<Record<MuscleKey, string>> = {
  scm: "胸锁乳突肌",
  "delt-ant": "三角肌前束",
  "delt-lat": "三角肌中束",
  "delt-post": "三角肌后束",
  "traps-up": "斜方肌上束",
  "traps-mid": "斜方肌中束",
  "traps-low": "斜方肌下束",
  lats: "背阔肌",
  "lower-back": "竖脊肌",
  "chest-up": "胸大肌上束",
  "chest-low": "胸大肌下束",
  abs: "腹直肌",
  obliques: "腹斜肌",
  biceps: "肱二头肌",
  triceps: "肱三头肌",
  forearm: "前臂肌群",
  "glute-max": "臀大肌",
  "glute-med": "臀中肌",
  "quads-lat": "股外侧肌",
  "quads-rec": "股直肌",
  "quads-med": "股内侧肌",
  adductors: "内收肌群",
  hamstrings: "腘绳肌",
  calves: "腓肠肌",
  soleus: "比目鱼肌",
  tibialis: "胫骨前肌",
  "teres-major": "大圆肌",
  rhomboids: "菱形肌",
  "rotator-cuff": "肩袖肌群",
  "serratus-ant": "前锯肌",
  iliopsoas: "髂腰肌",
  "glute-min": "臀小肌",
  "vastus-intermedius": "股中间肌",
  "levator-scapulae": "肩胛提肌",
  "tibialis-post": "胫骨后肌",
  fibularis: "腓骨肌群",
  plantaris: "跖肌",
  popliteus: "腘肌",
  "quadratus-femoris": "股方肌",
};

export interface VolumeTarget {
  readonly mev: number;
  readonly mav: number;
  readonly mrv: number;
}

export const MUSCLE_VOLUME_TARGETS: readonly (readonly [MuscleKey, VolumeTarget])[] = [
  ["chest-up", { mev: 4, mav: 9, mrv: 14 }],
  ["chest-low", { mev: 4, mav: 9, mrv: 14 }],
  ["lats", { mev: 8, mav: 16, mrv: 22 }],
  ["traps-up", { mev: 2, mav: 8, mrv: 14 }],
  ["traps-mid", { mev: 4, mav: 10, mrv: 16 }],
  ["traps-low", { mev: 2, mav: 8, mrv: 14 }],
  ["delt-ant", { mev: 4, mav: 10, mrv: 16 }],
  ["delt-lat", { mev: 4, mav: 12, mrv: 18 }],
  ["delt-post", { mev: 4, mav: 10, mrv: 16 }],
  ["lower-back", { mev: 4, mav: 10, mrv: 16 }],
  ["glute-max", { mev: 4, mav: 12, mrv: 20 }],
  ["glute-med", { mev: 2, mav: 8, mrv: 14 }],
  ["biceps", { mev: 6, mav: 14, mrv: 20 }],
  ["triceps", { mev: 6, mav: 14, mrv: 20 }],
  ["forearm", { mev: 2, mav: 8, mrv: 14 }],
  ["quads-lat", { mev: 4, mav: 10, mrv: 16 }],
  ["quads-rec", { mev: 4, mav: 10, mrv: 16 }],
  ["quads-med", { mev: 2, mav: 8, mrv: 14 }],
  ["adductors", { mev: 2, mav: 8, mrv: 14 }],
  ["hamstrings", { mev: 6, mav: 14, mrv: 20 }],
  ["calves", { mev: 6, mav: 14, mrv: 20 }],
  ["soleus", { mev: 4, mav: 10, mrv: 16 }],
  ["tibialis", { mev: 2, mav: 8, mrv: 14 }],
  ["abs", { mev: 4, mav: 12, mrv: 20 }],
  ["obliques", { mev: 2, mav: 8, mrv: 14 }],
  ["scm", { mev: 2, mav: 6, mrv: 10 }],
  ["teres-major", { mev: 2, mav: 8, mrv: 14 }],
  ["rhomboids", { mev: 2, mav: 8, mrv: 14 }],
  ["rotator-cuff", { mev: 2, mav: 6, mrv: 12 }],
  ["serratus-ant", { mev: 1, mav: 4, mrv: 8 }],
  ["iliopsoas", { mev: 1, mav: 4, mrv: 8 }],
  ["glute-min", { mev: 1, mav: 4, mrv: 10 }],
  ["vastus-intermedius", { mev: 2, mav: 8, mrv: 14 }],
  ["levator-scapulae", { mev: 1, mav: 4, mrv: 8 }],
  ["tibialis-post", { mev: 1, mav: 4, mrv: 8 }],
  ["fibularis", { mev: 1, mav: 4, mrv: 8 }],
  ["plantaris", { mev: 0, mav: 2, mrv: 6 }],
  ["popliteus", { mev: 0, mav: 2, mrv: 6 }],
  ["quadratus-femoris", { mev: 0, mav: 2, mrv: 6 }],
];

export type ActivationMap = Map<MuscleKey, ActivationLevel>;

export interface ActivationRule {
  readonly patterns: readonly string[];
  readonly act: readonly (readonly [MuscleKey, ActivationLevel])[] | null;
}

export const EQUIPMENT_RULES: readonly (readonly [string, string])[] = [
  ["史密斯", "smith machine"],
  ["六角", "trap bar"],
  ["史密斯机", "smith machine"],
  ["EZ", "ez barbell"],
  ["杠铃", "barbell"],
  ["哑铃", "dumbbell"],
  ["绳索", "cable"],
  ["龙门", "cable"],
  ["弹力带", "band"],
  ["壶铃", "kettlebell"],
  ["药球", "medicine ball"],
  ["瑞士球", "stability ball"],
  ["器械", "leverage machine"],
  ["蝴蝶机", "leverage machine"],
  ["哈克", "leverage machine"],
  ["倒蹬", "leverage machine"],
  ["滚轮", "roller"],
  ["健腹轮", "wheel roller"],
  ["自重", "body weight"],
];


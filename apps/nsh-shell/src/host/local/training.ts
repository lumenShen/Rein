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

import type { ApiInput, ApiResult } from "../api";
import type { AgendaItemDto } from "../http";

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

interface ScoreGroupDef {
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

const GROUP_BY_MUSCLE: Readonly<Record<MuscleKey, ScoreGroupKey>> = (() => {
  const map = {} as Record<MuscleKey, ScoreGroupKey>;
  for (const group of SCORE_GROUPS) {
    for (const muscle of group.members) {
      map[muscle] = group.key;
    }
  }
  return map;
})();

const GROUP_LABEL: Readonly<Record<ScoreGroupKey, string>> = (() => {
  const map = {} as Record<ScoreGroupKey, string>;
  for (const group of SCORE_GROUPS) {
    map[group.key] = group.label;
  }
  return map;
})();

const MUSCLE_LABELS: Readonly<Record<MuscleKey, string>> = {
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

interface VolumeTarget {
  readonly mev: number;
  readonly mav: number;
  readonly mrv: number;
}

const MUSCLE_VOLUME_TARGETS: readonly (readonly [MuscleKey, VolumeTarget])[] = [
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

type ActivationMap = Map<MuscleKey, ActivationLevel>;

interface ActivationRule {
  readonly patterns: readonly string[];
  readonly act: readonly (readonly [MuscleKey, ActivationLevel])[] | null;
}

/** 顺序即优先级（与 `crates/training-score/src/muscles/rules.rs` 逐条一致）。 */
const ACTIVATION_RULES: readonly ActivationRule[] = [
  {
    patterns: ["反向飞鸟", "俯身飞鸟", "后束"],
    act: [
      ["delt-post", 3],
      ["traps-mid", 2],
      ["rhomboids", 2],
      ["rotator-cuff", 1],
      ["traps-low", 1],
    ],
  },
  {
    patterns: ["面拉"],
    act: [
      ["delt-post", 3],
      ["rotator-cuff", 3],
      ["traps-mid", 2],
      ["traps-low", 2],
    ],
  },
  {
    patterns: ["外旋", "肩袖"],
    act: [
      ["rotator-cuff", 3],
      ["delt-post", 1],
    ],
  },
  {
    patterns: ["耸肩"],
    act: [
      ["traps-up", 3],
      ["levator-scapulae", 2],
      ["forearm", 2],
    ],
  },
  { patterns: ["腕弯举", "腕屈伸"], act: [["forearm", 3]] },
  {
    patterns: ["腿弯举"],
    act: [
      ["hamstrings", 3],
      ["popliteus", 1],
      ["calves", 1],
    ],
  },
  {
    patterns: ["腿屈伸", "腿伸展"],
    act: [
      ["quads-rec", 3],
      ["quads-med", 2],
      ["quads-lat", 2],
    ],
  },
  {
    patterns: ["髋外展", "蚌式", "臀中"],
    act: [
      ["glute-med", 3],
      ["glute-min", 2],
      ["glute-max", 2],
    ],
  },
  {
    patterns: ["臀推", "臀冲", "臀桥"],
    act: [
      ["glute-max", 3],
      ["glute-med", 2],
      ["glute-min", 1],
      ["hamstrings", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["后踢", "踢腿"],
    act: [
      ["glute-max", 3],
      ["glute-med", 2],
      ["hamstrings", 1],
    ],
  },
  {
    patterns: ["内收", "夹腿"],
    act: [
      ["adductors", 3],
      ["hamstrings", 1],
    ],
  },
  {
    patterns: ["举腿", "提膝"],
    act: [
      ["abs", 3],
      ["iliopsoas", 2],
      ["forearm", 2],
      ["lats", 1],
    ],
  },
  {
    patterns: ["坐姿提踵", "屈膝提踵"],
    act: [
      ["soleus", 3],
      ["calves", 1],
    ],
  },
  {
    patterns: ["提踵", "踮"],
    act: [
      ["calves", 3],
      ["soleus", 2],
      ["tibialis-post", 1],
      ["fibularis", 1],
    ],
  },
  {
    patterns: ["侧平板", "侧桥"],
    act: [
      ["obliques", 3],
      ["glute-med", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["上斜俯卧撑", "手垫高俯卧撑"],
    act: [
      ["chest-low", 3],
      ["chest-up", 1],
      ["triceps", 2],
      ["delt-ant", 1],
    ],
  },
  {
    patterns: ["脚垫高", "下斜俯卧撑"],
    act: [
      ["chest-up", 3],
      ["chest-low", 1],
      ["delt-ant", 2],
      ["triceps", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["上斜", "斜板"],
    act: [
      ["chest-up", 3],
      ["chest-low", 1],
      ["delt-ant", 2],
      ["triceps", 2],
    ],
  },
  {
    patterns: ["前平举"],
    act: [
      ["delt-ant", 3],
      ["chest-up", 1],
      ["traps-up", 1],
    ],
  },
  {
    patterns: ["侧平举", "中束提拉"],
    act: [
      ["delt-lat", 3],
      ["traps-up", 1],
    ],
  },
  {
    patterns: ["颈桥", "卷颈", "颈部"],
    act: [
      ["scm", 3],
      ["traps-up", 2],
    ],
  },
  {
    patterns: ["双杠", "凳上臂屈伸", "椅式臂屈伸"],
    act: [
      ["triceps", 3],
      ["chest-low", 2],
      ["delt-ant", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["臂屈伸", "下压", "三头", "碎颅"],
    act: [
      ["triceps", 3],
      ["forearm", 1],
    ],
  },
  {
    patterns: ["卧推", "俯卧撑", "飞鸟", "夹胸", "推胸"],
    act: [
      ["chest-low", 3],
      ["chest-up", 2],
      ["triceps", 2],
      ["delt-ant", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["直立划船"],
    act: [
      ["delt-lat", 3],
      ["traps-up", 2],
      ["delt-ant", 1],
      ["forearm", 1],
    ],
  },
  {
    patterns: ["肩推", "推肩", "推举", "平举", "阿诺德"],
    act: [
      ["delt-ant", 3],
      ["delt-lat", 2],
      ["triceps", 2],
      ["serratus-ant", 2],
      ["traps-up", 1],
      ["traps-low", 1],
      ["delt-post", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["划船机", "测功仪"],
    act: [
      ["lats", 3],
      ["teres-major", 2],
      ["rhomboids", 2],
      ["traps-mid", 2],
      ["delt-post", 2],
      ["traps-low", 2],
      ["biceps", 2],
      ["quads-rec", 2],
      ["glute-max", 2],
      ["hamstrings", 1],
      ["lower-back", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["引体", "下拉", "划船"],
    act: [
      ["lats", 3],
      ["teres-major", 2],
      ["rhomboids", 2],
      ["traps-mid", 2],
      ["delt-post", 2],
      ["traps-low", 2],
      ["biceps", 2],
      ["forearm", 2],
      ["lower-back", 1],
    ],
  },
  {
    patterns: ["弯举", "锤式"],
    act: [
      ["biceps", 3],
      ["forearm", 2],
    ],
  },
  {
    patterns: ["挺身", "山羊", "超伸"],
    act: [
      ["lower-back", 3],
      ["glute-max", 2],
      ["hamstrings", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["壶铃", "摇摆"],
    act: [
      ["glute-max", 3],
      ["hamstrings", 2],
      ["lower-back", 2],
      ["glute-med", 1],
      ["quads-lat", 1],
      ["abs", 1],
      ["forearm", 2],
      ["traps-up", 1],
    ],
  },
  {
    patterns: ["农夫", "搬运", "提握"],
    act: [
      ["forearm", 3],
      ["traps-up", 2],
      ["abs", 2],
      ["glute-med", 1],
      ["lower-back", 1],
    ],
  },
  {
    patterns: ["罗马尼亚", "直腿硬拉", "rdl"],
    act: [
      ["hamstrings", 3],
      ["glute-max", 3],
      ["lower-back", 3],
      ["glute-med", 1],
      ["abs", 1],
      ["lats", 2],
      ["traps-up", 2],
      ["forearm", 2],
    ],
  },
  {
    patterns: ["硬拉", "早安"],
    act: [
      ["hamstrings", 3],
      ["glute-max", 3],
      ["lower-back", 3],
      ["quads-lat", 2],
      ["adductors", 2],
      ["glute-med", 1],
      ["abs", 1],
      ["lats", 2],
      ["traps-up", 2],
      ["forearm", 2],
    ],
  },
  {
    patterns: ["跳箱", "深蹲跳", "跳蹲"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["quads-med", 2],
      ["glute-max", 3],
      ["glute-med", 2],
      ["hamstrings", 2],
      ["calves", 3],
      ["soleus", 2],
      ["tibialis", 1],
      ["plantaris", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["开合跳"],
    act: [
      ["delt-lat", 3],
      ["glute-med", 3],
      ["calves", 3],
      ["soleus", 2],
      ["quads-rec", 2],
      ["glute-max", 2],
      ["traps-up", 1],
      ["tibialis", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["波比"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["glute-max", 2],
      ["glute-med", 1],
      ["chest-low", 2],
      ["delt-ant", 2],
      ["triceps", 2],
      ["abs", 2],
      ["calves", 2],
      ["soleus", 2],
      ["tibialis", 1],
    ],
  },
  {
    patterns: ["高抬腿"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["iliopsoas", 2],
      ["abs", 2],
      ["calves", 2],
      ["soleus", 1],
      ["tibialis", 2],
      ["glute-med", 1],
    ],
  },
  {
    patterns: ["登阶", "台阶", "上凳"],
    act: [
      ["quads-rec", 3],
      ["glute-max", 3],
      ["glute-med", 2],
      ["hamstrings", 1],
      ["calves", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["深蹲", "蹲", "弓步", "保加利亚", "腿举", "哈克", "倒蹬"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["quads-med", 2],
      ["vastus-intermedius", 2],
      ["glute-max", 3],
      ["glute-med", 2],
      ["hamstrings", 2],
      ["adductors", 2],
      ["quadratus-femoris", 1],
      ["lower-back", 1],
      ["abs", 1],
      ["calves", 1],
    ],
  },
  {
    patterns: ["登山", "爬楼", "爬坡"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["glute-max", 2],
      ["glute-med", 1],
      ["iliopsoas", 2],
      ["serratus-ant", 2],
      ["delt-ant", 1],
      ["triceps", 1],
      ["calves", 2],
      ["tibialis", 1],
      ["abs", 2],
    ],
  },
  {
    patterns: ["快走", "健走", "步行", "散步"],
    act: [
      ["quads-lat", 2],
      ["glute-max", 2],
      ["glute-med", 2],
      ["calves", 3],
      ["soleus", 2],
      ["tibialis", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["hiit", "间歇"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["glute-max", 3],
      ["glute-med", 2],
      ["hamstrings", 2],
      ["calves", 3],
      ["soleus", 2],
      ["tibialis", 2],
      ["abs", 2],
    ],
  },
  {
    patterns: ["空中自行车", "蹬车", "踏车"],
    act: [
      ["abs", 3],
      ["obliques", 2],
      ["iliopsoas", 1],
    ],
  },
  {
    patterns: ["转体", "旋转", "俄罗斯"],
    act: [
      ["obliques", 3],
      ["abs", 2],
    ],
  },
  {
    patterns: ["死虫"],
    act: [
      ["abs", 3],
      ["obliques", 2],
      ["iliopsoas", 1],
    ],
  },
  {
    patterns: ["平板", "plank"],
    act: [
      ["abs", 3],
      ["obliques", 1],
      ["serratus-ant", 2],
      ["glute-max", 1],
    ],
  },
  {
    patterns: ["卷腹", "仰卧", "核心", "腹", "crunch"],
    act: [
      ["abs", 3],
      ["obliques", 1],
    ],
  },
  {
    patterns: ["跑"],
    act: [
      ["quads-rec", 2],
      ["quads-lat", 2],
      ["hamstrings", 2],
      ["glute-max", 2],
      ["glute-med", 2],
      ["iliopsoas", 2],
      ["calves", 3],
      ["soleus", 2],
      ["tibialis", 2],
      ["abs", 1],
    ],
  },
  {
    patterns: ["爬绳", "战绳"],
    act: [
      ["forearm", 3],
      ["delt-lat", 2],
      ["traps-up", 2],
      ["abs", 2],
      ["lats", 1],
      ["delt-ant", 1],
    ],
  },
  {
    patterns: ["跳绳"],
    act: [
      ["quads-rec", 2],
      ["calves", 3],
      ["soleus", 2],
      ["tibialis", 2],
      ["forearm", 2],
      ["glute-med", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["单车", "骑行", "自行车"],
    act: [
      ["quads-rec", 3],
      ["quads-lat", 2],
      ["glute-max", 2],
      ["hamstrings", 1],
      ["calves", 2],
      ["soleus", 2],
    ],
  },
  {
    patterns: ["游泳"],
    act: [
      ["lats", 3],
      ["delt-lat", 2],
      ["delt-post", 2],
      ["traps-low", 1],
      ["teres-major", 1],
      ["abs", 2],
    ],
  },
  {
    patterns: ["篮球", "足球", "羽毛球", "网球", "乒乓", "排球", "球类"],
    act: [
      ["quads-rec", 2],
      ["glute-max", 2],
      ["glute-med", 2],
      ["calves", 2],
      ["tibialis", 1],
      ["delt-ant", 1],
      ["abs", 1],
    ],
  },
  {
    patterns: ["拳击", "搏击", "沙袋", "打拳"],
    act: [
      ["delt-ant", 2],
      ["delt-lat", 2],
      ["triceps", 2],
      ["obliques", 2],
      ["abs", 2],
      ["quads-rec", 2],
      ["glute-med", 2],
      ["calves", 2],
    ],
  },
  {
    patterns: ["椭圆"],
    act: [
      ["quads-rec", 3],
      ["glute-max", 2],
      ["hamstrings", 2],
      ["glute-med", 1],
      ["calves", 2],
      ["abs", 1],
    ],
  },
  { patterns: ["伸展", "拉伸", "放松", "瑜伽", "热身", "泡沫轴"], act: null },
];

const EQUIPMENT_RULES: readonly (readonly [string, string])[] = [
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

/* ───────────────────── 基础工具函数 ───────────────────── */

export function activationWeight(level: ActivationLevel): number {
  if (level === 3) return 1.0;
  if (level === 2) return 0.5;
  return 0.25;
}

export function scoreGroupOf(muscle: MuscleKey): ScoreGroupKey {
  return GROUP_BY_MUSCLE[muscle];
}

export function resolveActivation(name: string): ActivationMap | null {
  if (!name) return null;
  const lowered = name.toLowerCase();
  for (const rule of ACTIVATION_RULES) {
    if (rule.patterns.some((pattern) => lowered.includes(pattern))) {
      if (rule.act === null) return null;
      return new Map(rule.act);
    }
  }
  return null;
}

export function musclesFromTarget(target: string): ActivationMap {
  const map: ActivationMap = new Map();
  switch (target.trim().toLowerCase()) {
    case "abs":
      map.set("abs", 3);
      map.set("obliques", 2);
      break;
    case "pectorals":
      map.set("chest-low", 3);
      map.set("chest-up", 2);
      break;
    case "biceps":
      map.set("biceps", 3);
      map.set("forearm", 2);
      break;
    case "triceps":
      map.set("triceps", 3);
      break;
    case "delts":
      map.set("delt-ant", 3);
      map.set("delt-lat", 2);
      map.set("delt-post", 2);
      break;
    case "lats":
      map.set("lats", 3);
      map.set("teres-major", 2);
      break;
    case "upper back":
      map.set("rhomboids", 3);
      map.set("traps-mid", 2);
      map.set("teres-major", 2);
      break;
    case "traps":
      map.set("traps-up", 3);
      map.set("traps-mid", 2);
      break;
    case "spine":
      map.set("lower-back", 3);
      break;
    case "glutes":
      map.set("glute-max", 3);
      map.set("glute-med", 2);
      break;
    case "abductors":
      map.set("glute-med", 3);
      break;
    case "adductors":
      map.set("adductors", 3);
      break;
    case "quads":
      map.set("quads-rec", 3);
      map.set("quads-lat", 2);
      map.set("quads-med", 2);
      break;
    case "hamstrings":
      map.set("hamstrings", 3);
      break;
    case "calves":
      map.set("calves", 3);
      map.set("soleus", 2);
      break;
    case "forearms":
      map.set("forearm", 3);
      break;
    case "serratus anterior":
      map.set("serratus-ant", 3);
      break;
    case "levator scapulae":
      map.set("traps-up", 3);
      break;
    default:
      break;
  }
  return map;
}

export function equipmentOf(name: string): string | null {
  for (const [needle, equipment] of EQUIPMENT_RULES) {
    if (name.includes(needle)) return equipment;
  }
  return null;
}

function weightStepFor(name: string): number {
  if (
    name.includes("器械") ||
    name.includes("蝴蝶机") ||
    name.includes("哈克") ||
    name.includes("倒蹬") ||
    name.includes("绳索") ||
    name.includes("龙门") ||
    name.includes("滑轮")
  ) {
    return 5;
  }
  if (name.includes("自重") || name.includes("空手")) {
    return 0;
  }
  return 2.5;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function fmtNum(value: number): string {
  return Number.isInteger(value) ? String(value) : String(round1(value));
}

function fmtAdvice(value: number): string {
  const rounded = round1(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function parseYmdDays(ymd: string): number {
  const parts = ymd.split("-").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return 0;
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86_400_000);
}

function formatYmdFromDays(days: number): string {
  const d = new Date(days * 86_400_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysYmd(ymd: string, delta: number): string {
  return formatYmdFromDays(parseYmdDays(ymd) + delta);
}

function daysBetweenYmd(from: string, to: string): number {
  return parseYmdDays(to) - parseYmdDays(from);
}

function todayYmd(nowMs: number): string {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function musclesFor(name: string, target: string | undefined): ActivationMap {
  if (target) {
    const byTarget = musclesFromTarget(target);
    if (byTarget.size > 0) return byTarget;
  }
  return resolveActivation(name) ?? new Map();
}

/* ───────────────────── e1RM 与建议公式 ───────────────────── */

const MAX_E1RM_REPS = 20;

export function estimateOneRepMax(weightKg: number, reps: number): number {
  if (!Number.isFinite(weightKg) || !Number.isFinite(reps) || weightKg <= 0 || reps <= 0) {
    return 0;
  }
  if (reps > MAX_E1RM_REPS) return 0;
  return reps > 12 ? (weightKg * 36) / (37 - reps) : weightKg * (1 + reps / 30);
}

export function weightForReps(e1rm: number, reps: number): number {
  if (!Number.isFinite(e1rm) || !Number.isFinite(reps) || e1rm <= 0 || reps <= 0) {
    return 0;
  }
  if (reps > MAX_E1RM_REPS) return 0;
  return reps > 12 ? (e1rm * (37 - reps)) / 36 : e1rm / (1 + reps / 30);
}

export function roundToStep(kg: number, step: number): number {
  if (!Number.isFinite(kg)) return kg;
  if (!(step > 0)) return round1(kg);
  return Math.round(Math.floor(kg / step + 1e-6) * step * 10) / 10;
}

function weightedBaseline(e1rms: readonly number[]): number | null {
  const recent = e1rms.length > 3 ? e1rms.slice(e1rms.length - 3) : e1rms;
  if (recent.length === 0) return null;
  const weights = recent.length === 3 ? [0.2, 0.3, 0.5] : recent.length === 2 ? [0.35, 0.65] : [1.0];
  let sum = 0;
  let totalWeight = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const w = weights[i] ?? 0.5;
    sum += recent[i] * w;
    totalWeight += w;
  }
  return totalWeight > 0 ? sum / totalWeight : null;
}

function recoveryFactor(hoursSince: number | null): number {
  if (hoursSince === null || !Number.isFinite(hoursSince)) return 1.0;
  if (hoursSince < 24) return 0.9;
  if (hoursSince < 48) return 0.95;
  if (hoursSince < 72) return 1.0;
  if (hoursSince < 120) return 1.02;
  return 0.98;
}

function equipmentFamily(equipment: string | null): "free" | "guided" | "other" {
  if (
    equipment === "barbell" ||
    equipment === "dumbbell" ||
    equipment === "ez barbell" ||
    equipment === "kettlebell"
  ) {
    return "free";
  }
  if (
    equipment === "cable" ||
    equipment === "leverage machine" ||
    equipment === "machine" ||
    equipment === "smith" ||
    equipment === "smith machine"
  ) {
    return "guided";
  }
  return "other";
}

function equipmentFactor(from: string | null, to: string | null): number {
  if (!from || !to || from === to) return 1.0;
  const isFree = (e: string) => e === "barbell" || e === "dumbbell" || e === "ez barbell" || e === "smith";
  const isGuided = (e: string) => e === "cable" || e === "leverage machine" || e === "machine";
  if (isFree(from) && isFree(to)) return 0.85;
  if (isFree(from) && isGuided(to)) return 0.9;
  if (isGuided(from) && isFree(to)) return 1.1;
  return 1.0;
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function learnedOrDefaultFactor(
  group: ScoreGroupKey,
  from: string | null,
  to: string | null,
  e1rms: ReadonlyMap<ScoreGroupKey, { readonly free: number[]; readonly guided: number[] }>,
): number {
  const fromFam = equipmentFamily(from);
  const toFam = equipmentFamily(to);
  if (fromFam === toFam) return equipmentFactor(from, to);
  const entry = e1rms.get(group);
  if (entry && entry.free.length >= 2 && entry.guided.length >= 2) {
    const freeMed = medianOf(entry.free);
    const guidedMed = medianOf(entry.guided);
    if (freeMed !== null && guidedMed !== null && freeMed > 0) {
      const ratio = Math.max(0.01, clamp(guidedMed / freeMed, 0.5, 1.8));
      if (toFam === "guided") return ratio;
      if (toFam === "free") return 1 / ratio;
    }
  }
  return equipmentFactor(from, to);
}

/* ───────────────────── 练够分（热力图） ───────────────────── */

const SCORE_BANDS: readonly { readonly min: number; readonly label: string }[] = [
  { min: 100, label: "运动充分" },
  { min: 90, label: "高度充分" },
  { min: 75, label: "足够" },
  { min: 60, label: "基本够" },
  { min: 40, label: "不够" },
  { min: 0, label: "明显不足" },
];

function scoreBandLabel(score: number): string {
  return (SCORE_BANDS.find((band) => score >= band.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]).label;
}

function heatLevelOf(score: number, sets: number): number {
  if (!(sets > 0)) return 0;
  if (score >= 90) return 4;
  if (score >= 75) return 3;
  if (score >= 60) return 2;
  return 1;
}

function freqScoreBulk(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 55;
  if (count === 2 || count === 3) return 100;
  if (count === 4) return 85;
  return 70;
}

export function setsScoreBulk(sets: number): number {
  if (sets <= 0) return 0;
  if (sets <= 4) return 30;
  if (sets <= 9) return 60;
  if (sets <= 14) return 85;
  if (sets <= 20) return 100;
  if (sets <= 24) return 85;
  return 60;
}

function repsScoreBulk(avgReps: number): number {
  if (avgReps <= 5) return 50;
  if (avgReps <= 12) return 100;
  if (avgReps <= 20) return 85;
  if (avgReps <= 30) return 60;
  return 40;
}

function weightScoreOf(avgWeight: number | null, baseWeight: number | null): number {
  if (avgWeight === null || avgWeight <= 0) return 50;
  if (baseWeight === null || baseWeight <= 0) return 70;
  const ratio = avgWeight / baseWeight;
  if (ratio >= 1.05) return 100;
  if (ratio >= 0.95) return 80;
  if (ratio >= 0.85) return 60;
  return 40;
}

interface NormalizedSet {
  readonly date: string;
  readonly name: string;
  readonly weightKg: number;
  readonly reps: number;
  readonly workoutId: number;
}

interface HeatmapResult {
  readonly average: number;
  readonly summary: string;
  readonly trained: number;
  readonly total: number;
  readonly groups: {
    readonly key: ScoreGroupKey;
    readonly label: string;
    readonly score: number;
    readonly level: number;
    readonly band: string;
    readonly sets: number;
    readonly mev: number | null;
    readonly mav: number | null;
    readonly mrv: number | null;
  }[];
}

function computeHeatmap(
  sets: readonly NormalizedSet[],
  targets: Readonly<Record<string, string>>,
  today: string,
  groupTargets: ReadonlyMap<ScoreGroupKey, VolumeTarget>,
): HeatmapResult {
  const weekStart = addDaysYmd(today, -6);
  const baseStart = addDaysYmd(weekStart, -28);

  const week = new Map<
    ScoreGroupKey,
    { sets: number; repsSum: number; repsW: number; weightSum: number; weightW: number; days: Set<string> }
  >();
  const base = new Map<ScoreGroupKey, { sum: number; n: number }>();
  for (const group of SCORE_GROUPS) {
    week.set(group.key, { sets: 0, repsSum: 0, repsW: 0, weightSum: 0, weightW: 0, days: new Set() });
    base.set(group.key, { sum: 0, n: 0 });
  }

  for (const set of sets) {
    const muscles = musclesFor(set.name, targets[set.name]);
    if (muscles.size === 0) continue;
    // 同一组里，一个评估组只按最高激活档计一次。
    const byGroup = new Map<ScoreGroupKey, ActivationLevel>();
    for (const [muscle, level] of muscles) {
      const group = scoreGroupOf(muscle);
      const prev = byGroup.get(group);
      if (prev === undefined || level > prev) byGroup.set(group, level);
    }

    const inWeek = set.date >= weekStart;
    const inBase = set.date >= baseStart && set.date < weekStart;
    if (!inWeek && !inBase) continue;

    for (const [group, level] of byGroup) {
      const w = activationWeight(level);
      if (inWeek) {
        const acc = week.get(group)!;
        acc.sets += w;
        if (set.weightKg > 0) {
          acc.weightSum += w * set.weightKg;
          acc.weightW += w;
        }
        if (set.reps > 0) {
          acc.repsSum += w * set.reps;
          acc.repsW += w;
        }
        if (level >= 2) acc.days.add(set.date);
      } else if (inBase && set.weightKg > 0) {
        const acc = base.get(group)!;
        acc.sum += w * set.weightKg;
        acc.n += w;
      }
    }
  }

  const groups = SCORE_GROUPS.map((def) => {
    const acc = week.get(def.key)!;
    const baseAcc = base.get(def.key)!;
    const target = groupTargets.get(def.key);
    const mev = target ? round1(target.mev) : null;
    const mav = target ? round1(target.mav) : null;
    const mrv = target ? round1(target.mrv) : null;
    if (acc.sets <= 0) {
      return {
        key: def.key,
        label: def.label,
        score: 0,
        level: 0,
        band: "明显不足",
        sets: 0,
        mev,
        mav,
        mrv,
      };
    }
    const freqScore = freqScoreBulk(acc.days.size);
    const setsScore = setsScoreBulk(acc.sets);
    const avgReps = acc.repsW > 0 ? round1(acc.repsSum / acc.repsW) : null;
    const avgWeight = acc.weightW > 0 ? round1(acc.weightSum / acc.weightW) : null;
    const baseWeight = baseAcc.n > 0 ? round1(baseAcc.sum / baseAcc.n) : null;
    const repsScore = avgReps === null ? 60 : repsScoreBulk(avgReps);
    const weightScore = weightScoreOf(avgWeight, baseWeight);
    const intensityRaw = setsScore * 0.4 + repsScore * 0.3 + weightScore * 0.3;
    const feelingRaw = 60;
    const total = Math.min(100, Math.round(freqScore * 0.3 + intensityRaw * 0.5 + feelingRaw * 0.2));
    return {
      key: def.key,
      label: def.label,
      score: total,
      level: heatLevelOf(total, acc.sets),
      band: scoreBandLabel(total),
      sets: round1(acc.sets),
      mev,
      mav,
      mrv,
    };
  });

  const trained = groups.filter((g) => g.sets > 0);
  const average =
    trained.length === 0
      ? 0
      : Math.round(trained.reduce((sum, g) => sum + g.score, 0) / trained.length);
  const low = trained.filter((g) => g.score < 60).length;
  const idle = groups.length - trained.length;
  let summary = "各肌群基本练够，个别有短板";
  if (trained.length === 0) summary = "本周还没有力量训练记录";
  else if (low > 0) summary = `${low} 个肌群练得不够，建议补量`;
  else if (idle > 0 && average >= 75) summary = `已练的肌群都够了 · ${idle} 个本周未练`;
  else if (average >= 90) summary = "各肌群都练得很充分";
  else if (idle > 0) summary = `${idle} 个肌群本周未练`;

  return { average, summary, trained: trained.length, total: groups.length, groups };
}

/* ───────────────────── 重量建议主入口 ───────────────────── */

interface SessionPerf {
  readonly workoutId: number;
  readonly date: string;
  topWeight: number;
  topReps: number;
  e1rm: number;
  readonly working: { readonly weight: number; readonly reps: number }[];
}

export function computeLocalAdvice(
  input: ApiInput<"requestAdvice">,
  nowMs: number = Date.now(),
): ApiResult<"requestAdvice"> {
  const targets = input.targets ?? {};
  const today = todayYmd(nowMs);

  // 过滤有效历史组，同时按动作名统计历史中位次数（对齐 routes_advice.rs）。
  const sets: NormalizedSet[] = [];
  const repsByName = new Map<string, number[]>();
  for (const row of input.history) {
    if (row.reps !== null && Number.isFinite(row.reps) && row.reps > 0) {
      const list = repsByName.get(row.name) ?? [];
      list.push(row.reps);
      repsByName.set(row.name, list);
    }
    if (
      row.weight_kg === null ||
      row.reps === null ||
      !Number.isFinite(row.weight_kg) ||
      !Number.isFinite(row.reps) ||
      row.weight_kg <= 0 ||
      row.reps <= 0
    ) {
      continue;
    }
    sets.push({
      date: row.date,
      name: row.name,
      weightKg: row.weight_kg,
      reps: row.reps,
      workoutId: row.workout_id,
    });
  }

  const medianReps = new Map<string, number>();
  for (const [name, list] of repsByName) {
    const med = medianOf(list);
    if (med !== null) medianReps.set(name, med);
  }

  // 1) 按动作聚合会话历史
  const stats = new Map<string, SessionPerf[]>();
  for (const set of sets) {
    const sessions = stats.get(set.name) ?? [];
    let perf = sessions.find((s) => s.workoutId === set.workoutId);
    if (!perf) {
      perf = {
        workoutId: set.workoutId,
        date: set.date,
        topWeight: set.weightKg,
        topReps: set.reps,
        e1rm: 0,
        working: [],
      };
      sessions.push(perf);
      stats.set(set.name, sessions);
    }
    perf.working.push({ weight: set.weightKg, reps: set.reps });
    const oneRm = estimateOneRepMax(set.weightKg, set.reps);
    if (oneRm > perf.e1rm) {
      perf.e1rm = oneRm;
      perf.topWeight = set.weightKg;
      perf.topReps = set.reps;
    }
  }
  for (const sessions of stats.values()) {
    sessions.sort((a, b) => a.date.localeCompare(b.date) || a.workoutId - b.workoutId);
  }

  // 2) 每肌群本周 / 上周加权组数 + 最近训练日
  const windowStart = addDaysYmd(today, -6);
  const prevWindowStart = addDaysYmd(today, -13);
  const weekly = new Map<MuscleKey, number>();
  const weeklyPrev = new Map<MuscleKey, number>();
  const lastTrained = new Map<MuscleKey, string>();
  const primaryLast = new Map<MuscleKey, string>();

  for (const set of sets) {
    const muscles = musclesFor(set.name, targets[set.name]);
    for (const [muscle, level] of muscles) {
      const w = activationWeight(level);
      if (set.date >= windowStart) {
        weekly.set(muscle, (weekly.get(muscle) ?? 0) + w);
      } else if (set.date >= prevWindowStart) {
        weeklyPrev.set(muscle, (weeklyPrev.get(muscle) ?? 0) + w);
      }
      const prevDate = lastTrained.get(muscle);
      if (prevDate === undefined || set.date > prevDate) lastTrained.set(muscle, set.date);
      if (level === 3) {
        const prevPrimary = primaryLast.get(muscle);
        if (prevPrimary === undefined || set.date > prevPrimary) primaryLast.set(muscle, set.date);
      }
    }
  }

  // 3) 肌群容量表 + 合并到 10 个评估组（取最大值，不求和）
  const muscleLoad = MUSCLE_VOLUME_TARGETS.map(([muscle, target]) => {
    const setsDone = round1(weekly.get(muscle) ?? 0);
    const status =
      setsDone > target.mrv
        ? "over"
        : setsDone > target.mav
          ? "high"
          : setsDone < target.mev
            ? "low"
            : "ok";
    return {
      muscle,
      label: MUSCLE_LABELS[muscle],
      sets: setsDone,
      mev: target.mev,
      mav: target.mav,
      mrv: target.mrv,
      status,
      lastDate: lastTrained.get(muscle) ?? null,
    };
  });
  const groupLoadTargets = new Map<ScoreGroupKey, VolumeTarget>();
  for (const row of muscleLoad) {
    const group = scoreGroupOf(row.muscle);
    const prev = groupLoadTargets.get(group) ?? { mev: 0, mav: 0, mrv: 0 };
    groupLoadTargets.set(group, {
      mev: Math.max(prev.mev, row.mev),
      mav: Math.max(prev.mav, row.mav),
      mrv: Math.max(prev.mrv, row.mrv),
    });
  }

  // 4) 用户自定义器械换算比 + 同肌群外推索引
  const e1rmsByGroup = new Map<ScoreGroupKey, { free: number[]; guided: number[] }>();
  const transfer = new Map<
    ScoreGroupKey,
    { name: string; weight: number; equipment: string | null; date: string }
  >();
  for (const [name, sessions] of stats) {
    const fam = equipmentFamily(equipmentOf(name));
    const activation = musclesFor(name, targets[name]);
    if (fam !== "other" && activation.size > 0) {
      for (const [muscle, level] of activation) {
        if (level !== 3) continue;
        const group = scoreGroupOf(muscle);
        const entry = e1rmsByGroup.get(group) ?? { free: [], guided: [] };
        for (const s of sessions) {
          if (!(s.e1rm > 0)) continue;
          if (fam === "free") entry.free.push(s.e1rm);
          else entry.guided.push(s.e1rm);
        }
        e1rmsByGroup.set(group, entry);
      }
    }

    const last = sessions[sessions.length - 1];
    if (!last || sessions.length < 2 || !(last.topWeight > 0) || activation.size === 0) continue;
    for (const [muscle, level] of activation) {
      if (level !== 3) continue;
      const group = scoreGroupOf(muscle);
      const prev = transfer.get(group);
      if (!prev || last.date > prev.date) {
        transfer.set(group, {
          name,
          weight: last.topWeight,
          equipment: equipmentOf(name),
          date: last.date,
        });
      }
    }
  }

  // 5) 逐动作建议
  const readinessList: number[] = [];
  const perExercise: NonNullable<ApiResult<"requestAdvice">["per_exercise"]>[number][] = [];

  for (const name of input.exercises) {
    const sessions = stats.get(name) ?? [];
    const last = sessions.length > 0 ? sessions[sessions.length - 1] : null;
    const weightStep = weightStepFor(name);
    const targetReps = medianReps.get(name) ?? 8;
    const targetSets = 3;
    const rationale: string[] = [];

    const map = musclesFor(name, targets[name]);
    const primaries = [...map.entries()].filter(([, lvl]) => lvl === 3).map(([m]) => m);
    const relevant = primaries.length > 0 ? primaries : [...map.keys()];

    let hoursSince: number | null = null;
    let recoveryMuscle: MuscleKey | null = null;
    for (const muscle of relevant) {
      const date = primaryLast.get(muscle) ?? lastTrained.get(muscle);
      if (!date) continue;
      const hours = Math.max(0, daysBetweenYmd(date, today)) * 24;
      if (hoursSince === null || hours < hoursSince) {
        hoursSince = hours;
        recoveryMuscle = muscle;
      }
    }
    const recovery = recoveryFactor(hoursSince);
    const recoveryNote =
      hoursSince === null
        ? "该肌群近期无训练记录"
        : (() => {
            const label = recoveryMuscle ? MUSCLE_LABELS[recoveryMuscle] : "肌群";
            const state =
              hoursSince < 48
                ? "尚未恢复"
                : hoursSince > 336
                  ? "久未训练，按保守值起步"
                  : recovery >= 1.02
                    ? "超量恢复窗口"
                    : "已恢复";
            return `${label}距上次训练 ${fmtNum(Math.round(hoursSince))}h（${state}）`;
          })();

    let volumeFactor = 1.0;
    let volumeNote = "本周容量适中";
    let worst: (typeof muscleLoad)[number] | null = null;
    for (const muscle of relevant) {
      const row = muscleLoad.find((r) => r.muscle === muscle);
      if (!row || row.mav <= 0) continue;
      if (!worst || row.sets / row.mav > worst.sets / worst.mav) worst = row;
    }
    if (worst) {
      volumeFactor = worst.sets > worst.mrv ? 0.92 : worst.sets > worst.mav ? 0.97 : 1.0;
      volumeNote = `本周${worst.label} ${fmtNum(worst.sets)} 组${
        volumeFactor < 1 ? "，容量偏高，今日建议重量已相应下调" : ""
      }`;
    }

    const baselineE1rm = weightedBaseline(sessions.map((s) => s.e1rm));
    const trendFactor =
      last && baselineE1rm !== null && last.e1rm < baselineE1rm * 0.95 ? 0.97 : 1.0;
    const trendNote = last
      ? `上次 ${fmtAdvice(last.topWeight)}kg × ${fmtAdvice(last.topReps)}（估算 1RM ${fmtNum(Math.round(last.e1rm))}kg）`
      : "暂无历史记录";

    const readiness = clamp(recovery * volumeFactor * trendFactor, 0.85, 1.06);
    const todayCeiling = baselineE1rm !== null ? baselineE1rm * readiness : null;
    readinessList.push(readiness);

    rationale.push(trendNote, recoveryNote);
    if (worst) rationale.push(volumeNote);
    rationale.push(
      `今日状态 ×${readiness.toFixed(2)} = 恢复 ×${recovery.toFixed(2)} · 容量 ×${volumeFactor.toFixed(2)} · 趋势 ×${trendFactor.toFixed(2)}`,
    );

    let suggestedWeight: number | null = null;
    let confidence = last ? "measured" : "first";
    let transferFrom: string | null = null;

    if (last && todayCeiling !== null) {
      const allSetsDone =
        last.working.length >= targetSets && last.working.every((w) => w.reps >= targetReps);
      let base = last.topWeight;
      let intent: "up" | "down" | "hold" = "hold";
      let upSteps = 0;
      if (allSetsDone && weightStep > 0) {
        upSteps = readiness >= 1.03 ? 2 : 1;
        base += weightStep * upSteps;
        intent = "up";
      }
      if (readiness < 0.95) {
        base = last.topWeight * readiness;
        intent = "down";
      } else if (readiness < 0.98 && !allSetsDone) {
        base = last.topWeight;
        intent = "hold";
      }
      let cap = Math.max(last.topWeight, weightForReps(todayCeiling, targetReps));
      if (intent === "up") cap = Math.max(cap, base);
      const lo = Math.max(0, last.topWeight * 0.85);
      const clamped = clamp(base, lo, cap);
      suggestedWeight = weightStep > 0 ? roundToStep(clamped, weightStep) : round1(clamped);
      const delta = round1(suggestedWeight - last.topWeight);
      rationale.push(
        `建议 ${fmtAdvice(suggestedWeight)}kg × ${fmtAdvice(targetReps)} × ${fmtAdvice(targetSets)} 组 · 约留 1–2 次余力（按上次表现估计）`,
      );
      if (intent === "up") {
        rationale.push(
          delta > 0
            ? `上次全部做满 ${fmtAdvice(targetReps)} 次 → 递增${upSteps === 2 ? "两档（今日状态很好）" : "一个步进"}（+${fmtAdvice(delta)}kg）`
            : `上次全部做满 ${fmtAdvice(targetReps)} 次，但今日极限封顶在 ${fmtAdvice(suggestedWeight)}kg —— 这次维持，不加档`,
        );
      } else if (intent === "down") {
        rationale.push(
          `今日状态 ×${readiness.toFixed(2)} 明显偏低 → 主动降载到 ${fmtAdvice(suggestedWeight)}kg（下限为上次的 85%）`,
        );
      } else {
        rationale.push("今日状态略低 → 维持上次重量，不做递增");
      }
    } else {
      for (const muscle of relevant) {
        const group = scoreGroupOf(muscle);
        const cand = transfer.get(group);
        if (!cand) continue;
        const factor = learnedOrDefaultFactor(group, cand.equipment, equipmentOf(name), e1rmsByGroup);
        const raw = cand.weight * factor;
        suggestedWeight = weightStep > 0 ? roundToStep(raw, weightStep) : round1(raw);
        transferFrom = cand.name;
        confidence = "transferred";
        rationale.push(
          `同类外推：${cand.name} 上次 ${fmtAdvice(cand.weight)}kg，按器械换算 ×${factor.toFixed(2)} → ${fmtAdvice(suggestedWeight)}kg`,
        );
        break;
      }
      if (suggestedWeight === null) {
        rationale.push("没有历史记录：先按能完成目标次数的重量试一组");
      }
    }

    perExercise.push({
      name,
      has_history: last !== null,
      suggested_weight: suggestedWeight,
      suggested_reps: targetReps,
      suggested_sets: targetSets,
      last_weight: last ? last.topWeight : null,
      last_reps: last ? last.topReps : null,
      last_date: last ? last.date : null,
      baseline_e1rm: baselineE1rm !== null ? round1(baselineE1rm) : null,
      rationale,
      confidence,
      transfer_from: transferFrom,
    });
  }

  const globalReadiness =
    readinessList.length === 0
      ? 1.0
      : readinessList.reduce((sum, v) => sum + v, 0) / readinessList.length;
  const lowCount = muscleLoad.filter((r) => r.status === "low" && r.lastDate !== null).length;
  const overCount = muscleLoad.filter((r) => r.status === "over").length;
  const overTwoWeeks = muscleLoad.filter(
    (r) => r.sets > r.mrv && (weeklyPrev.get(r.muscle) ?? 0) > r.mrv,
  );
  let summary = "本周各肌群容量都在合理区间";
  if (overTwoWeeks.length > 0) {
    const first = overTwoWeeks[0];
    summary = `「${overTwoWeeks.map((r) => r.label).join("、")}」连续两周超过可恢复上限（本周 ${fmtNum(first.sets)} 组 / 上限 ${fmtNum(first.mrv)} 组），建议下周减载：组数降到约 60%，重量不动`;
  } else if (overCount > 0) {
    summary = `${overCount} 个肌群本周容量偏高，建议减量或增加休息`;
  } else if (input.exercises.length > 0) {
    const base = `今日状态 ×${globalReadiness.toFixed(2)}，按建议重量训练即可`;
    summary = lowCount > 0 ? `${base}；${lowCount} 个肌群容量偏低` : base;
  } else if (lowCount > 0) {
    summary = `${lowCount} 个肌群本周容量偏低`;
  }

  return {
    summary,
    per_exercise: perExercise,
    heatmap: computeHeatmap(sets, targets, today, groupLoadTargets),
  };
}

/* ───────────────────── 单次训练三重得分 ───────────────────── */

/** 与服务端 `routes_agenda.rs::score_view` 等价的读时派生得分。 */
export function computeLocalWorkoutScore(
  workout: AgendaItemDto["workout"],
): AgendaItemDto["score"] {
  const exercises = workout?.exercises;
  if (!exercises || exercises.length === 0) return null;

  const groupTotals = new Map<ScoreGroupKey, number>();
  for (const def of SCORE_GROUPS) groupTotals.set(def.key, 0);

  const distinctEquipment: string[] = [];
  let unknownEquipment = 0;
  let knownCount = 0;
  let exWeightedSum = 0;
  let exTotalSets = 0;

  for (const exercise of exercises) {
    const name = exercise.name ?? "";
    const workSets = (exercise.sets ?? []).filter((s) => s.warmup !== true).length;
    const activation = resolveActivation(name);
    const matched = activation !== null;
    if (matched) {
      knownCount += 1;
      for (const [muscle, level] of activation) {
        const group = scoreGroupOf(muscle);
        groupTotals.set(group, (groupTotals.get(group) ?? 0) + workSets * activationWeight(level));
      }
    }
    const equip = equipmentOf(name);
    if (!equip) {
      unknownEquipment += 1;
    } else if (!distinctEquipment.includes(equip)) {
      distinctEquipment.push(equip);
    }
    if (workSets > 0) {
      // 与 `from_workout.rs::match_quality` 一致：命中词表为 Fuzzy (60)，否则 Miss (0)。
      const rowScore = round1(0.7 * setsScoreBulk(workSets) + 0.3 * (matched ? 60 : 0));
      exTotalSets += workSets;
      exWeightedSum += rowScore * workSets;
    }
  }

  const groups: { key: ScoreGroupKey; label: string; sets: number }[] = [];
  let muscleTotalSets = 0;
  let muscleWeighted = 0;
  for (const def of SCORE_GROUPS) {
    const rawSets = groupTotals.get(def.key) ?? 0;
    if (rawSets <= 0) continue;
    muscleTotalSets += rawSets;
    muscleWeighted += setsScoreBulk(rawSets) * rawSets;
    groups.push({ key: def.key, label: GROUP_LABEL[def.key], sets: round1(rawSets) });
  }

  const muscle = muscleTotalSets > 0 ? round1(muscleWeighted / muscleTotalSets) : 0;
  const exercise = exTotalSets > 0 ? round1(exWeightedSum / exTotalSets) : 0;
  const equipment = round1(Math.min(1, distinctEquipment.length / 3) * 100);
  const total = round1(0.5 * muscle + 0.3 * exercise + 0.2 * equipment);

  const dims: readonly (readonly [string, number])[] = [
    ["肌肉", muscle],
    ["动作", exercise],
    ["器械", equipment],
  ];
  const minVal = Math.min(muscle, exercise, equipment);
  const maxVal = Math.max(muscle, exercise, equipment);
  const weakest =
    maxVal - minVal < Number.EPSILON
      ? null
      : (dims.find(([, val]) => Math.abs(val - minVal) < Number.EPSILON)?.[0] ?? null);

  const notes: string[] = [];
  if (weakest !== null) notes.push(`短板：${weakest}`);
  if (distinctEquipment.length <= 1 && equipment < 100) {
    notes.push(`只用到 ${distinctEquipment.length} 种器械，动作选择面偏窄。`);
  }
  const missed = exercises.length - knownCount;
  if (missed > 0) notes.push(`${missed} 个动作在动作库里对不上，没有可参考说明。`);
  if (unknownEquipment > 0) notes.push(`${unknownEquipment} 个动作没有记录器械。`);

  return { total, muscle, exercise, equipment, weakest, notes, groups };
}

// 动作名 / 英文 target → 肌束激活映射。
//
// 顺序即优先级，与 `crates/training-score/src/muscles/rules.rs` 逐条一致。
// 从 `local/training.ts` 拆出：这张表在 1783 行的原文件里占了 581 行。

import type { ActivationLevel, ActivationRule, MuscleKey } from "./data.ts";

/** 顺序即优先级（与 `crates/training-score/src/muscles/rules.rs` 逐条一致）。 */
export const ACTIVATION_RULES: readonly ActivationRule[] = [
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

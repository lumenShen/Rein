// 动作库的**封闭集合**标签中文化。
//
// 三个字段的取值都是可枚举的（10 个身体部位 / 28 种器械 / 19 个目标肌群），
// 所以这里是**全量手写映射**，不是猜。
//
// ## 动作名不在这里
//
// 动作名的中文来自 `assets/exercises/names-zh.json`（1324 条逐条人工译名，
// 由 `scripts/build-exercise-names.mjs` 合并进 `exercises.ts` 的 `name` 字段，
// 英文原名保留在 `name_en`）。
//
// 这里**曾经**有一张 `WORD_ZH` 词表，按词拼接翻译动作名，结果拼出
// 「交替 侧向 下拉」「air 单车」这类中英混杂的东西。已经删掉：机翻式拼接
// 比英文原名更难读，而且容易被当成官方译名。

/** 身体部位（10 个，封闭集合）。 */
export const BODY_PART_ZH: Readonly<Record<string, string>> = {
  back: "背部",
  cardio: "有氧",
  chest: "胸部",
  "lower arms": "前臂",
  "lower legs": "小腿",
  neck: "颈部",
  shoulders: "肩部",
  "upper arms": "上臂",
  "upper legs": "大腿",
  waist: "腰腹",
};

/** 器械（28 个，封闭集合）。 */
export const EQUIPMENT_ZH: Readonly<Record<string, string>> = {
  assisted: "辅助器械",
  band: "弹力带",
  barbell: "杠铃",
  "body weight": "自重",
  "bosu ball": "波速球",
  cable: "绳索",
  dumbbell: "哑铃",
  "elliptical machine": "椭圆机",
  "ez barbell": "EZ 杠铃",
  hammer: "锤式器械",
  kettlebell: "壶铃",
  "leverage machine": "固定器械",
  "medicine ball": "药球",
  "olympic barbell": "奥林匹克杠铃",
  "resistance band": "阻力带",
  roller: "滚轮",
  rope: "绳索",
  "skierg machine": "滑雪机",
  "sled machine": "雪橇机",
  "smith machine": "史密斯机",
  "stability ball": "瑞士球",
  "stationary bike": "动感单车",
  "stepmill machine": "登山机",
  tire: "轮胎",
  "trap bar": "六角杠",
  "upper body ergometer": "上肢功率车",
  weighted: "负重",
  "wheel roller": "健腹轮",
};

/** 目标肌群（19 个，封闭集合）。 */
export const TARGET_ZH: Readonly<Record<string, string>> = {
  abductors: "髋外展肌",
  abs: "腹肌",
  adductors: "髋内收肌",
  biceps: "肱二头肌",
  calves: "小腿三头肌",
  "cardiovascular system": "心血管",
  delts: "三角肌",
  forearms: "前臂肌群",
  glutes: "臀大肌",
  hamstrings: "腘绳肌",
  lats: "背阔肌",
  "levator scapulae": "肩胛提肌",
  pectorals: "胸大肌",
  quads: "股四头肌",
  "serratus anterior": "前锯肌",
  spine: "竖脊肌",
  traps: "斜方肌",
  triceps: "肱三头肌",
  "upper back": "上背",
};

/** 认不出的值原样返回：显示英文比显示「未知」有用。 */
export const partLabel = (raw: string): string => BODY_PART_ZH[raw] ?? raw;
export const equipmentLabel = (raw: string): string => EQUIPMENT_ZH[raw] ?? raw;
export const targetLabel = (raw: string): string => TARGET_ZH[raw] ?? raw;

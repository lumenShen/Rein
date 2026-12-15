// 系统预设课程：从 v2（`com.gozaoo.rein` 0.12.2）导出的五门课。
//
// ## 为什么是常量而不是随包种一份到本地存储
//
// 预设是**产品自带的内容**，不是用户数据。种进 `rein.courses.v1` 会带来三个问题：
// 用户删掉之后下次启动又回来；改一版预设得跟旧存储做迁移；`MAX_COURSES` 会被预先
// 占掉 5 个名额。所以它们始终留在代码里，列表里按「只读」渲染，开练走自己的
// `sessionOfCourse` 那条路（`sourceItemId` 为 null 就说明它不是从记录派生的）。
//
// ## 名字与动作库 id 的关系
//
// v2 的动作是用户自己敲的中文名（「碎颅者」「倒蹬机」「中束提拉」），动作库里是
// 数据集的标准译名（「杠铃仰卧碎颅者」「雪橇机45度腿举」）。这里**保留 v2 的原名**：
// 用户认的就是这几个字，`crates/training-score` 的肌群规则也是按这些口语名建的
// （见 `tests/real_names.rs`）。`id` 单独取动作库的值，用来查器械、演示图与说明。
//
// 对不上任何动作库条目的，`id` 留空串：课程照样能开练，只是没有器械与配图——这比硬塞
// 一个形近但练的不是同一块肌肉的动作要好。
//
// 2026-12 复核：原先留空的「面拉」「中束提拉」其实是**译名遮蔽**，不是数据缺失——
// 「面拉」就是 `0233 cable standing rear delt row (with rope)`（直译成「后束划船」），
// 「中束提拉」是 `0246 cable upright row`（直译成「绳索直立划船」）。两者都已回填 id；
// 注意不要填 `0230 cable standing lift`，那是练腰腹的动作。同一批口语叫法也进了
// `src/data/exerciseAliases.ts` 的别名表，搜索「面拉」现在能直接命中。
//
// ## 数值是照抄，不是重算
//
// 组数 × 次数、重量、组间休息、热身组数都按 v2 卡片上的字面值录入。v2 只给
// 「热身 N 组」这个数、不给每组的重量，所以热身组记 `weightKg: null`
// （界面上是「—」，现场填），而不是编一个百分比出来。

import type { CourseExerciseTemplate, CourseSetTemplate, TrainingCourse } from "../lib/courses";

/** 一条动作处方：v2 卡片上的一行。 */
interface PresetLine {
  /** v2 里的名字，原样保留 */
  readonly name: string;
  /** 动作库 id；空串 = 库里没有对应动作 */
  readonly libraryId: string;
  /** 正式组数 */
  readonly workSets: number;
  /** 每组次数 */
  readonly reps: number;
  /** 正式组重量（kg）；null = 自重 */
  readonly weightKg: number | null;
  /** 组间休息（秒） */
  readonly restSec: number;
  /** 热身组数（v2 的「热身 N 组」；不给重量） */
  readonly warmupSets: number;
}

function line(
  name: string,
  libraryId: string,
  workSets: number,
  reps: number,
  weightKg: number | null,
  restSec: number,
  warmupSets = 0,
): PresetLine {
  return { name, libraryId, workSets, reps, weightKg, restSec, warmupSets };
}

/** 一行处方 → 课程里的若干组：热身在前，正式组在后（与 v2 的顺序一致）。 */
function setsOf(entry: PresetLine): CourseSetTemplate[] {
  const sets: CourseSetTemplate[] = [];
  for (let index = 0; index < entry.warmupSets; index += 1) {
    sets.push({ weightKg: null, reps: null, warmup: true, restSec: entry.restSec });
  }
  for (let index = 0; index < entry.workSets; index += 1) {
    sets.push({
      weightKg: entry.weightKg,
      reps: entry.reps,
      warmup: false,
      restSec: entry.restSec,
    });
  }
  return sets;
}

function exerciseOf(entry: PresetLine): CourseExerciseTemplate {
  return {
    // 库里没有这个动作时用名字当 id：`sessionOfCourse` 查不到就退化成「只有名字」，
    // 与历史里的自建动作同一条路。
    id: entry.libraryId.length > 0 ? entry.libraryId : entry.name,
    name: entry.name,
    sets: setsOf(entry),
  };
}

function courseOf(id: string, name: string, lines: readonly PresetLine[]): TrainingCourse {
  return {
    id,
    name,
    exercises: lines.map(exerciseOf),
    // 从没开练过：首页那三门按「最近使用」排，预设不该一上来就占掉用户自己的课。
    lastUsedAt: null,
    updatedAt: 0,
    sourceItemId: null,
  };
}

/**
 * 推日 · 11 个动作 · 约 66 分钟（v2 卡片的副标题：胸 · 肩 · 肱三头）。
 *
 * 顺序本身就是处方的一部分（后束打头、卧推第四），不要按肌群重排。
 */
const PUSH = courseOf("preset-push", "推日", [
  line("反向蝴蝶机飞鸟", "0602", 3, 15, 5, 60),
  line("中束提拉", "0246", 4, 15, 10, 60),
  line("哑铃侧平举", "0334", 3, 15, 10, 60),
  line("杠铃卧推", "0025", 4, 8, 55, 150, 2),
  line("挂片式上斜推胸", "1299", 4, 10, 22.5, 90, 1),
  line("坐姿肩推机", "0603", 4, 10, 15, 90, 1),
  line("蝴蝶机夹胸", "0596", 3, 12, 25, 60, 1),
  line("双杠臂屈伸", "0251", 3, 10, null, 90),
  line("绳索下压", "0201", 3, 12, 20, 60, 1),
  line("碎颅者", "0060", 3, 12, 15, 60, 1),
  line("绳索肩外旋", "0235", 2, 15, 5, 60),
]);

/**
 * 肩臂日 · 全臂 · 10 个动作 · 约 60 分钟（v2 副标题：后束优先（反向蝴蝶机打头）·
 * 中束提拉+站姿飞鸟 · 肩推第四 · 三头/二头/前臂收尾）。
 */
const ARMS = courseOf("preset-arms", "肩臂日 · 全臂", [
  line("反向蝴蝶机飞鸟", "0602", 4, 15, 40, 60, 2),
  line("中束提拉", "0246", 4, 15, 17.5, 60, 1),
  line("哑铃侧平举", "0334", 4, 15, 7.5, 60),
  line("坐姿肩推机", "0603", 4, 10, 50, 90, 2),
  line("绳索下压", "0201", 3, 12, 47.5, 60, 2),
  line("颈后绳索臂屈伸", "0194", 3, 12, 30, 60, 2),
  line("杠铃弯举", "0031", 3, 10, 35, 60, 2),
  line("锤式弯举", "0313", 3, 12, 10, 60),
  line("腕弯举", "0126", 3, 15, 12.5, 60, 1),
  line("反握腕弯举", "0082", 3, 15, 8, 60),
]);

/** 拉日 · 11 个动作 · 约 66 分钟（v2 副标题：背 · 肱二头 · 前臂）。 */
const PULL = courseOf("preset-pull", "拉日", [
  line("引体向上", "0652", 5, 3, null, 90),
  line("高位下拉", "2330", 3, 12, 35, 90, 2),
  line("胸支撑T杠划船", "1349", 4, 10, 60, 90, 2),
  line("坐姿绳索划船", "0861", 3, 12, 50, 90, 2),
  line("直臂下拉", "0238", 3, 12, 15, 60, 1),
  line("杠铃耸肩", "0095", 3, 15, 50, 60, 2),
  line("面拉", "0233", 3, 15, 15, 60, 1),
  line("杠铃弯举", "0031", 3, 10, 20, 60, 1),
  line("锤式弯举", "0313", 3, 12, 12, 60, 1),
  line("腕弯举", "0126", 3, 20, 10, 45),
  line("反握腕弯举", "0082", 3, 20, 6, 45),
]);

/** 肩日 · 7 个动作 · 约 35 分钟（v2 副标题：后束优先 · 中束堆量 · 前束只留一个推举）。 */
const SHOULDER = courseOf("preset-shoulder", "肩日", [
  line("反向蝴蝶机飞鸟", "0602", 3, 15, 40, 60),
  line("俯身反向飞鸟", "0378", 3, 12, 7.5, 60),
  line("挂片式侧平举", "0584", 4, 15, 10, 60),
  line("中束提拉", "0246", 3, 12, 10, 60),
  line("哑铃侧平举", "0334", 3, 15, 10, 60),
  line("坐姿肩推机", "0603", 4, 10, 40, 90, 2),
  line("绳索肩外旋", "0235", 2, 15, 5, 60),
]);

/** 腿日 · 10 个动作 · 约 70 分钟（v2 副标题：全腿 · 臀 · 核心）。 */
const LEGS = courseOf("preset-legs", "腿日", [
  line("杠铃深蹲", "0043", 4, 8, 70, 150, 2),
  line("罗马尼亚硬拉", "0085", 3, 10, 60, 120, 2),
  line("倒蹬机", "0739", 4, 10, 100, 120, 2),
  line("坐姿腿弯举", "0599", 3, 12, 30, 60, 2),
  line("腿屈伸", "0585", 3, 15, 35, 60, 2),
  line("站姿提踵", "1372", 4, 15, 40, 60, 2),
  line("坐姿提踵", "1371", 3, 15, 25, 45, 1),
  line("坐姿髋外展", "0597", 3, 15, 60, 60, 2),
  line("坐姿髋内收", "0598", 3, 15, 65, 60, 2),
  line("悬垂举腿", "0472", 3, 12, null, 60),
]);

/** 五门预设，按 v2「全部课程」里的顺序（最近用过的在前）。 */
export const COURSE_PRESETS: readonly TrainingCourse[] = [PUSH, ARMS, PULL, SHOULDER, LEGS];

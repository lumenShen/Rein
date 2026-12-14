// 训练课程：用户自己的「动作 + 组数 / 重量 / 次数」模板（纯数据与纯函数）。
//
// ## 课程是什么、不是什么
//
// 历史记录回答「上周三练了什么」，课程回答「下次进来先做哪几个动作、做几组、多重」。
// 两者共用同一份动作与组的形状（见 `courseOfSession` / `sessionOfCourse`），区别只在
// 课程**没有**完成状态：组上只有计划值（`weightKg` / `reps` / `warmup`）。
//
// ## 三种来源
//
//   1. 从一条历史记录存下来（`courseOfRecord`）：动作与组直接照搬那次的做法；
//   2. 新建（`draftCourse` + 编辑页里从动作库挑）：每组给默认处方；
//   3. 从历史自动派生的「课程」（`coursesFromRecords`）：壳不落库也能先有东西可点。
//
// 第三种是**降级路径**：用户一个课程都没存时，首页按记录标题分组给出的那几门课。
// 一旦用户自己存了同名课程，画面里以用户的那份为准（用户改过的处方不能被历史覆盖）。
//
// ## 为什么排序看「最近使用」而不是「创建时间」
//
// 首页只留三门课，留的必须是「现在要练的那几门」。刚建出来还没练过的课用 `updatedAt`
// 顶上，练过一次之后就按 `lastUsedAt` 走——所以「新建 → 马上开练 → 明天还在第一」是
// 连贯的，不会因为别的课改了名就被挤下去。

import {
  DEFAULT_REP_SECONDS,
  DEFAULT_REST_SECONDS,
  defaultSet,
} from "./sessionMachine";
import type { SessionExercise } from "./sessionMachine";

/** 首页「训练课程」只显示这么多个。 */
export const HOME_COURSE_LIMIT = 3;

/** 一门课最多存这么多个，超了先来先出（本地存储只有 5 MB）。 */
export const MAX_COURSES = 40;

/** 课程里的一组：只有计划值，没有「做没做」。 */
export interface CourseSetTemplate {
  readonly weightKg: number | null;
  readonly reps: number | null;
  readonly warmup: boolean;
  /**
   * 这组做完后的休息秒数；null = 跟着默认值（`DEFAULT_REST_SECONDS`）。
   *
   * 为什么不按动作存：v2 的课程是「每个动作一个休息」，但 v3 的会话是**按组**走
   * （`SessionSet.restSec`），同一动作的后几组常比第一组歇得久。按组存才能原样
   * 带进训练；写成 null 的老课程行为完全不变。
   */
  readonly restSec: number | null;
}

export interface CourseExerciseTemplate {
  /** 动作库 id；库里没有这个 id 时也保留（历史里的自建动作） */
  readonly id: string;
  readonly name: string;
  readonly sets: readonly CourseSetTemplate[];
}

export interface TrainingCourse {
  readonly id: string;
  readonly name: string;
  readonly exercises: readonly CourseExerciseTemplate[];
  /** 最近一次拿它开练（毫秒）；从没开练过 = null */
  readonly lastUsedAt: number | null;
  readonly updatedAt: number;
  /** 从哪条历史记录存下来的；自建 / 新建 = null */
  readonly sourceItemId: string | null;
}

/** 一堂课的规模：动作数 / 组数 / 预计分钟。 */
export interface CourseStats {
  readonly exerciseCount: number;
  readonly setCount: number;
  readonly minutes: number;
}

/** 历史记录里一条动作的样子（`demo` 的 `workoutExercises`）。 */
export interface RecordExerciseLike {
  readonly name: string;
  readonly sets: readonly {
    readonly weight_kg?: number | null;
    readonly reps?: number | null;
    readonly warmup?: boolean;
  }[];
}

/** 一条历史记录里能拿来当课程的字段。 */
export interface RecordLike {
  readonly id: string;
  readonly title: string;
  readonly exercises: readonly RecordExerciseLike[];
}

const FALLBACK_REPS = 8;

/**
 * 组数 → 预计分钟。
 *
 * 只按「做的秒数 + 组间休息」估：热身组与正式组一样算，因为热身也要占场地时间。
 * 这不是训练计划里的时长（那个要按容量与强度算），只是给卡片右下角一个量级。
 */
export function courseStats(course: TrainingCourse): CourseStats {
  let setCount = 0;
  let seconds = 0;
  for (const exercise of course.exercises) {
    for (const set of exercise.sets) {
      setCount += 1;
      seconds += (set.reps ?? FALLBACK_REPS) * DEFAULT_REP_SECONDS + (set.restSec ?? DEFAULT_REST_SECONDS);
    }
  }
  return {
    exerciseCount: course.exercises.length,
    setCount,
    minutes: Math.max(1, Math.round(seconds / 60)),
  };
}

/** 有动作才能开练：空课程对用户来说等于「按钮点了没反应」。 */
export function courseUsable(course: TrainingCourse): boolean {
  return course.exercises.some((exercise) => exercise.sets.length > 0);
}

/** 排序键：练过按「最近使用」，没练过按「最近编辑」。 */
function recencyOf(course: TrainingCourse): number {
  return course.lastUsedAt ?? course.updatedAt;
}

/** 最近用过的在前；同刻按名字，保证顺序稳定（列表不会自己跳）。 */
export function recentFirst(courses: readonly TrainingCourse[]): TrainingCourse[] {
  return [...courses].sort(
    (left, right) => recencyOf(right) - recencyOf(left) || left.name.localeCompare(right.name, "zh"),
  );
}

/** 首页那三张。 */
export function topCourses(
  courses: readonly TrainingCourse[],
  limit: number = HOME_COURSE_LIMIT,
): TrainingCourse[] {
  return recentFirst(courses).slice(0, limit);
}

/** 改名重名时接一个序号：`推日` → `推日 2` → `推日 3`；`ownId` 是自己（编辑时不算重名）。 */
export function uniqueCourseName(
  base: string,
  courses: readonly TrainingCourse[],
  ownId: string | null = null,
): string {
  const trimmed = base.trim();
  const name = trimmed.length === 0 ? "未命名课程" : trimmed;
  const taken = new Set(
    courses.filter((course) => course.id !== ownId).map((course) => course.name),
  );
  if (!taken.has(name)) {
    return name;
  }
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${name} ${index}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  return `${name} ${Date.now()}`;
}

/** 新课程 id：`course-1`、`course-2`……（本地库按 id 覆盖写，重复只会在同一序列里）。 */
export function newCourseId(courses: readonly TrainingCourse[]): string {
  let next = 1;
  for (const course of courses) {
    const match = /^course-(\d+)$/.exec(course.id);
    if (match !== null) {
      next = Math.max(next, Number(match[1]) + 1);
    }
  }
  return `course-${next}`;
}

/** 一组历史记录 → 一组课程计划。空的组没有意义，直接丢掉。 */
function templateSets(sets: RecordExerciseLike["sets"]): CourseSetTemplate[] {
  return sets.map((set) => ({
    weightKg: set.weight_kg ?? null,
    reps: set.reps ?? null,
    warmup: set.warmup === true,
    restSec: null,
  }));
}

/** 历史记录 → 课程（不落库；调用方决定是直接存还是先打开编辑页让人改）。 */
export function courseOfRecord(
  record: RecordLike,
  now: number,
  name: string,
  /**
   * 动作名 → 动作库 id（对不上就返回 null）。
   *
   * 由调用方注入而不是在这里 import 动作库：历史里的名字与库里的名字对不上时
   * 要保留原名（自建动作），而这一步需要动作库的索引，属于壳的组装层。
   */
  resolveId: (name: string) => string | null = () => null,
): TrainingCourse {
  const exercises: CourseExerciseTemplate[] = record.exercises
    .filter((exercise) => exercise.sets.length > 0)
    .map((exercise) => ({
      id: resolveId(exercise.name) ?? exercise.name,
      name: exercise.name,
      sets: templateSets(exercise.sets),
    }));
  return {
    id: `record-${record.id}`,
    name,
    exercises,
    lastUsedAt: null,
    updatedAt: now,
    sourceItemId: record.id,
  };
}

/** 这一场（或这一份草稿）里的动作 → 课程计划。 */
export function courseExercisesOf(
  exercises: readonly SessionExercise[],
): CourseExerciseTemplate[] {
  return exercises.map((exercise) => ({
    id: exercise.id,
    name: exercise.name,
    sets: exercise.sets.map((set) => ({
      // 计划值优先：现场改过重量之后，`weightKg` 才是「这次做了多重」，
      // 而课程要存的是「下次该多重」——开练时带过来的那个处方值。
      weightKg: set.plannedWeightKg ?? set.weightKg,
      reps: set.reps,
      warmup: set.kind === "warmup",
      restSec: set.restSec,
    })),
  }));
}

/** 草稿 → 课程（`id` 由调用方给：新建时取 `newCourseId`，编辑时沿用原 id）。 */
export function courseOfDraft(input: {
  readonly id: string;
  readonly name: string;
  readonly exercises: readonly SessionExercise[];
  readonly now: number;
  readonly lastUsedAt?: number | null;
  readonly sourceItemId?: string | null;
}): TrainingCourse {
  return {
    id: input.id,
    name: input.name,
    exercises: courseExercisesOf(input.exercises),
    lastUsedAt: input.lastUsedAt ?? null,
    updatedAt: input.now,
    sourceItemId: input.sourceItemId ?? null,
  };
}

/**
 * 课程 → 开练用的动作清单。
 *
 * `resolve` 把动作 id 换回动作库信息（器械、节拍、说明）；库里没有这个 id（历史里的
 * 自建动作）就退化成只有名字的空动作——不因为查不到就丢掉用户写下的组数。
 */
export function sessionOfCourse(
  course: TrainingCourse,
  resolve: (id: string, name: string) => { readonly id: string; readonly name: string; readonly equipment: string } | null,
): SessionExercise[] {
  return course.exercises.map((exercise) => {
    const entry = resolve(exercise.id, exercise.name);
    return {
      id: entry?.id ?? exercise.id,
      name: entry?.name ?? exercise.name,
      equipment: entry?.equipment ?? "",
      note: "",
      repSec: DEFAULT_REP_SECONDS,
      sets:
        exercise.sets.length === 0
          ? [defaultSet()]
          : exercise.sets.map((set) =>
              defaultSet({
                kind: set.warmup ? ("warmup" as const) : ("work" as const),
                weightKg: set.weightKg,
                plannedWeightKg: set.weightKg,
                reps: set.reps,
                restSec: set.restSec ?? DEFAULT_REST_SECONDS,
              }),
            ),
    };
  });
}

/** 存一门课：同 id 覆盖，否则追加；超出上限时挤掉最久没用的那门。 */
export function upsertCourse(
  courses: readonly TrainingCourse[],
  course: TrainingCourse,
): TrainingCourse[] {
  const without = courses.filter((item) => item.id !== course.id);
  const next = [...without, course];
  if (next.length <= MAX_COURSES) {
    return next;
  }
  // 挤掉「最不可能被点」的那门：没练过的按创建时间，练过的按最近使用。
  const ordered = recentFirst(next);
  return ordered.slice(0, MAX_COURSES);
}

export function removeCourse(
  courses: readonly TrainingCourse[],
  id: string,
): TrainingCourse[] {
  return courses.filter((course) => course.id !== id);
}

/** 用它开练了：记下「最近使用」，首页的排序跟着它走。 */
export function touchCourse(
  courses: readonly TrainingCourse[],
  id: string,
  at: number,
): TrainingCourse[] {
  return courses.map((course) =>
    course.id === id ? { ...course, lastUsedAt: at } : course,
  );
}

/* ───────── 编辑页里的草稿改动（课程没有阶段，所以不复用状态机的 reducer） ───────── */

function replaceAt<T>(items: readonly T[], index: number, next: T): T[] {
  return items.map((item, at) => (at === index ? next : item));
}

function replaceExercise(
  exercises: readonly SessionExercise[],
  index: number,
  update: (exercise: SessionExercise) => SessionExercise,
): SessionExercise[] {
  const target = exercises[index];
  if (target === undefined) {
    return [...exercises];
  }
  return replaceAt(exercises, index, update(target));
}

/** 改某一组的计划重量。空串 / 非法输入落成 null（「还没定」）。 */
export function draftSetWeight(
  exercises: readonly SessionExercise[],
  exerciseIndex: number,
  setIndex: number,
  weightKg: number | null,
): SessionExercise[] {
  return replaceExercise(exercises, exerciseIndex, (exercise) => ({
    ...exercise,
    sets: exercise.sets.map((set, at) =>
      at === setIndex ? { ...set, weightKg, plannedWeightKg: weightKg } : set,
    ),
  }));
}

/** 改某一组的计划次数。 */
export function draftSetReps(
  exercises: readonly SessionExercise[],
  exerciseIndex: number,
  setIndex: number,
  reps: number | null,
): SessionExercise[] {
  return replaceExercise(exercises, exerciseIndex, (exercise) => ({
    ...exercise,
    sets: exercise.sets.map((set, at) => (at === setIndex ? { ...set, reps } : set)),
  }));
}

/** 热身组 ⇄ 正式组。 */
export function draftSetKind(
  exercises: readonly SessionExercise[],
  exerciseIndex: number,
  setIndex: number,
  kind: "warmup" | "work",
): SessionExercise[] {
  return replaceExercise(exercises, exerciseIndex, (exercise) => ({
    ...exercise,
    sets: exercise.sets.map((set, at) => (at === setIndex ? { ...set, kind } : set)),
  }));
}

/** 追加一组：沿用最后一组的重量与次数，改次数比改重量更常见。 */
export function draftAddSet(
  exercises: readonly SessionExercise[],
  exerciseIndex: number,
  maxSets: number,
): SessionExercise[] {
  return replaceExercise(exercises, exerciseIndex, (exercise) => {
    if (exercise.sets.length >= maxSets) {
      return exercise;
    }
    const last = exercise.sets[exercise.sets.length - 1];
    return {
      ...exercise,
      sets: [
        ...exercise.sets,
        defaultSet({
          kind: "work",
          weightKg: last?.weightKg ?? null,
          plannedWeightKg: last?.plannedWeightKg ?? null,
          reps: last?.reps ?? null,
          restSec: last?.restSec ?? DEFAULT_REST_SECONDS,
        }),
      ],
    };
  });
}

/** 拖动换位（编辑页的长按拖动）。 */
export function draftMove(
  exercises: readonly SessionExercise[],
  from: number,
  to: number,
): SessionExercise[] {
  if (from === to || exercises[from] === undefined) {
    return [...exercises];
  }
  const next = [...exercises];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) {
    return [...exercises];
  }
  next.splice(Math.min(Math.max(0, to), next.length), 0, moved);
  return next;
}

/** 从课程里删掉一张动作卡片（编辑页的「移出课程」）。 */
export function removeCourseExercise(
  exercises: readonly SessionExercise[],
  index: number,
): SessionExercise[] {
  return exercises.filter((_, at) => at !== index);
}

/** 加一门动作进来：已经在课程里的不再重复加（同一份课程不该出现两张同名卡）。 */
export function addCourseExercise(
  exercises: readonly SessionExercise[],
  exercise: SessionExercise,
): SessionExercise[] {
  if (exercises.some((item) => item.id === exercise.id)) {
    return [...exercises];
  }
  return [...exercises, exercise];
}

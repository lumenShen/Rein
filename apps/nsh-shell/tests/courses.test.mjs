// 训练课程的纯函数与本地存储测试。
//
// 与 `exercise-library.test.mjs` 同一套转译钩子：直接 import `.ts`，用 node:test 跑。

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

const {
  HOME_COURSE_LIMIT,
  MAX_COURSES,
  addCourseExercise,
  courseExercisesOf,
  courseOfDraft,
  courseOfRecord,
  courseStats,
  courseUsable,
  draftAddSet,
  draftMove,
  draftSetKind,
  draftSetReps,
  draftSetWeight,
  newCourseId,
  recentFirst,
  removeCourse,
  removeCourseExercise,
  sessionOfCourse,
  topCourses,
  touchCourse,
  uniqueCourseName,
  upsertCourse,
} = await import("../src/lib/courses.ts");
const { COURSE_STORE_KEY, parseCourses, serializeCourses } = await import(
  "../src/lib/courseStore.ts"
);
const { defaultSet } = await import("../src/lib/sessionMachine.ts");

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

/** 一条历史记录：两个动作，第一个带热身组。 */
function record(id = "w1") {
  return {
    id,
    title: "推日 · 9 个动作 · 68 分钟",
    exercises: [
      {
        name: "杠铃卧推",
        sets: [
          { weight_kg: 40, reps: 12, warmup: true },
          { weight_kg: 60, reps: 8, warmup: false },
          { weight_kg: 60, reps: 8, warmup: false },
        ],
      },
      { name: "自建动作", sets: [{ weight_kg: null, reps: 15, warmup: false }] },
      // 没有组 = 没练，不能进课程
      { name: "空动作", sets: [] },
    ],
  };
}

function course(overrides = {}) {
  return {
    id: "course-1",
    name: "推日",
    exercises: [
      {
        id: "0001",
        name: "杠铃卧推",
        sets: [
          { weightKg: 40, reps: 12, warmup: true, restSec: null },
          { weightKg: 60, reps: 8, warmup: false, restSec: null },
        ],
      },
    ],
    lastUsedAt: null,
    updatedAt: NOW,
    sourceItemId: null,
    ...overrides,
  };
}

test("历史记录 → 课程：动作名解析成库 id，空的组不进来", () => {
  const parsed = courseOfRecord(record(), NOW, "推日", (name) =>
    name === "杠铃卧推" ? "0001" : null,
  );
  assert.equal(parsed.id, "record-w1");
  assert.equal(parsed.sourceItemId, "w1");
  assert.equal(parsed.name, "推日");
  // 「空动作」被丢掉，自建动作保留原名当 id。
  assert.deepEqual(
    parsed.exercises.map((exercise) => exercise.id),
    ["0001", "自建动作"],
  );
  assert.deepEqual(parsed.exercises[0].sets[0], {
    weightKg: 40,
    reps: 12,
    warmup: true,
    restSec: null,
  });
  assert.equal(parsed.lastUsedAt, null);
  assert.equal(parsed.updatedAt, NOW);
});

test("课程规模：组数相加，分钟按时长 + 组间休息估", () => {
  const stats = courseStats(course());
  assert.equal(stats.exerciseCount, 1);
  assert.equal(stats.setCount, 2);
  // (12×4+90) + (8×4+90) = 138 + 122 = 260 秒 ≈ 4 分钟
  assert.equal(stats.minutes, 4);
});

test("空课程不可开练（按钮该是灰的）", () => {
  assert.equal(courseUsable(course()), true);
  assert.equal(courseUsable(course({ exercises: [] })), false);
  assert.equal(courseUsable(course({ exercises: [{ id: "x", name: "x", sets: [] }] })), false);
});

test("重名加序号；编辑自己不算重名", () => {
  const others = [course(), course({ id: "course-2", name: "推日 2" })];
  assert.equal(uniqueCourseName("腿日", others), "腿日");
  assert.equal(uniqueCourseName("推日", others), "推日 3");
  assert.equal(uniqueCourseName("推日", others, "course-1"), "推日");
  assert.equal(uniqueCourseName("   ", others), "未命名课程");
});

test("新课程 id 按已有最大序号 +1", () => {
  assert.equal(newCourseId([]), "course-1");
  assert.equal(newCourseId([course()]), "course-2");
  assert.equal(newCourseId([course(), course({ id: "course-7" })]), "course-8");
  // 派生课程的 id（record-…）不参与计数
  assert.equal(newCourseId([course({ id: "record-w1" })]), "course-1");
});

test("首页只留三门：练过的按最近使用，没练过的按最近编辑", () => {
  const courses = [
    course({ id: "a", name: "A", lastUsedAt: NOW - 3 * DAY }),
    course({ id: "b", name: "B", lastUsedAt: NOW - DAY }),
    course({ id: "c", name: "C", updatedAt: NOW }),
    course({ id: "d", name: "D", lastUsedAt: NOW - 10 * DAY }),
  ];
  assert.deepEqual(
    recentFirst(courses).map((item) => item.id),
    ["c", "b", "a", "d"],
  );
  assert.equal(HOME_COURSE_LIMIT, 3);
  assert.deepEqual(
    topCourses(courses).map((item) => item.id),
    ["c", "b", "a"],
  );
});

test("同刻顺序稳定（按名字），列表不会自己跳", () => {
  const same = NOW;
  const courses = [
    course({ id: "z", name: "腿日", updatedAt: same }),
    course({ id: "a", name: "背日", updatedAt: same }),
  ];
  assert.deepEqual(
    recentFirst(courses).map((item) => item.name),
    ["背日", "腿日"],
  );
});

test("存课程：同 id 覆盖，不同 id 追加", () => {
  const base = [course()];
  const replaced = upsertCourse(base, course({ name: "推日 · 改" }));
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].name, "推日 · 改");
  const added = upsertCourse(base, course({ id: "course-2", name: "腿日" }));
  assert.equal(added.length, 2);
});

test("课程超过上限时挤掉最久没用的那门", () => {
  const many = Array.from({ length: MAX_COURSES }, (_, index) =>
    course({ id: `course-${index}`, name: `课 ${index}`, lastUsedAt: NOW - index * DAY }),
  );
  const next = upsertCourse(many, course({ id: "course-new", name: "新课", updatedAt: NOW }));
  assert.equal(next.length, MAX_COURSES);
  assert.equal(next.some((item) => item.id === "course-new"), true);
  // 最久没用的那门（最后一个）被挤掉。
  assert.equal(next.some((item) => item.id === `course-${MAX_COURSES - 1}`), false);
});

test("删课程 / 记最近使用", () => {
  const base = [course(), course({ id: "course-2", name: "腿日" })];
  assert.deepEqual(
    removeCourse(base, "course-1").map((item) => item.id),
    ["course-2"],
  );
  const touched = touchCourse(base, "course-1", NOW);
  assert.equal(touched[0].lastUsedAt, NOW);
  assert.equal(touched[1].lastUsedAt, null);
});

test("课程 → 开练：计划重量同时进「实际」与「计划」，热身组保留", () => {
  const exercises = sessionOfCourse(course(), (id, name) => ({
    id,
    name,
    equipment: "barbell",
  }));
  assert.equal(exercises.length, 1);
  assert.equal(exercises[0].name, "杠铃卧推");
  assert.equal(exercises[0].equipment, "barbell");
  assert.equal(exercises[0].sets.length, 2);
  assert.equal(exercises[0].sets[0].kind, "warmup");
  assert.equal(exercises[0].sets[0].weightKg, 40);
  assert.equal(exercises[0].sets[0].plannedWeightKg, 40);
  assert.equal(exercises[0].sets[1].reps, 8);
});

test("动作库查不到也照样开练：只少器械与说明", () => {
  const exercises = sessionOfCourse(course(), () => null);
  assert.equal(exercises[0].id, "0001");
  assert.equal(exercises[0].name, "杠铃卧推");
  assert.equal(exercises[0].equipment, "");
  assert.equal(exercises[0].sets.length, 2);
});

test("一组都没有的课程也会给一组默认处方，不生成空动作", () => {
  const exercises = sessionOfCourse(
    course({ exercises: [{ id: "x", name: "悬垂举腿", sets: [] }] }),
    () => null,
  );
  assert.equal(exercises[0].sets.length, 1);
  assert.equal(exercises[0].sets[0].kind, "work");
});

test("草稿 → 课程：计划值取 plannedWeightKg（现场改过重量也不污染课程）", () => {
  const exercises = [
    {
      id: "0001",
      name: "杠铃卧推",
      equipment: "barbell",
      note: "",
      repSec: 4,
      sets: [
        defaultSet({ kind: "warmup", weightKg: 40, plannedWeightKg: 40, reps: 12 }),
        // 计划 60、现场加到 70：课程要存的仍是 60
        defaultSet({ weightKg: 70, plannedWeightKg: 60, reps: 8 }),
      ],
    },
  ];
  const built = courseOfDraft({ id: "course-9", name: "推日", exercises, now: NOW });
  assert.deepEqual(
    built.exercises[0].sets.map((set) => set.weightKg),
    [40, 60],
  );
  assert.equal(built.exercises[0].sets[0].warmup, true);
  assert.equal(courseExercisesOf(exercises)[0].sets[1].weightKg, 60);
});

test("编辑页的草稿改动都是纯函数", () => {
  const base = sessionOfCourse(course(), (id, name) => ({ id, name, equipment: "" }));
  const weighted = draftSetWeight(base, 0, 1, 62.5);
  assert.equal(weighted[0].sets[1].weightKg, 62.5);
  assert.equal(weighted[0].sets[1].plannedWeightKg, 62.5);
  assert.equal(base[0].sets[1].weightKg, 60, "原数组不能被改");

  assert.equal(draftSetReps(weighted, 0, 0, 15)[0].sets[0].reps, 15);
  assert.equal(draftSetKind(base, 0, 1, "warmup")[0].sets[1].kind, "warmup");

  const added = draftAddSet(base, 0, 12);
  assert.equal(added[0].sets.length, 3);
  assert.equal(added[0].sets[2].weightKg, 60, "新组沿用最后一组的重量");
  assert.equal(draftAddSet(base, 0, 2)[0].sets.length, 2, "到上限就不加");

  assert.deepEqual(
    draftMove([{ ...base[0], id: "a" }, { ...base[0], id: "b" }], 0, 1).map((item) => item.id),
    ["b", "a"],
  );

  assert.equal(removeCourseExercise(base, 0).length, 0);
});

test("同一个动作不会在课程里出现两次", () => {
  const one = sessionOfCourse(course(), (id, name) => ({ id, name, equipment: "" }))[0];
  const two = addCourseExercise([one], one);
  assert.equal(two.length, 1);
});

test("本地存储：坏数据一条一条丢，不把整页课程清空", () => {
  assert.deepEqual(parseCourses(null), []);
  assert.deepEqual(parseCourses(""), []);
  assert.deepEqual(parseCourses("{ 不是 JSON"), []);
  assert.deepEqual(parseCourses("{}"), []);

  const raw = JSON.stringify([
    course(),
    { id: "", name: "没有 id" },
    { id: "x", name: "" },
    { id: "y", name: "组坏了", exercises: [{ id: "1", name: "动作", sets: "oops" }] },
    // 同一 id 只留最后一条
    course({ id: "course-1", name: "推日 · 新" }),
    course({ id: "course-3", name: "腿日", lastUsedAt: NOW }),
    "垃圾",
  ]);
  const parsed = parseCourses(raw);
  // 没 id / 没名字的两条被丢掉；坏组只丢组（课程还在，用户能进去补），同 id 留最后一条。
  assert.deepEqual(
    parsed.map((item) => item.name),
    ["推日 · 新", "腿日", "组坏了"],
  );
  assert.deepEqual(parsed.find((item) => item.id === "y").exercises[0].sets, []);
});

test("本地存储：序列化 → 解析回来是同一份（含 null 与来源）", () => {
  const saved = [
    course({ lastUsedAt: NOW, sourceItemId: "w1" }),
    course({ id: "course-2", name: "腿日", exercises: [] }),
  ];
  const round = parseCourses(serializeCourses(saved));
  assert.deepEqual(round, saved);
});

test("存储键带 v1：解析规则变了换键，旧值留着不读", () => {
  assert.equal(COURSE_STORE_KEY, "rein.courses.v1");
});

/* ───────── 系统预设（v2 那五门课） ───────── */

const { COURSE_PRESETS } = await import("../src/data/coursePresets.ts");
const { EXERCISE_LIBRARY } = await import("../src/data/exercises.ts");

/** v2 «全部课程» 卡片上的五门，顺序也照抄。 */
const PRESET_NAMES = ["推日", "肩臂日 · 全臂", "拉日", "肩日", "腿日"];

test("系统预设：五门课，名字与顺序照 v2 的列表", () => {
  assert.deepEqual(
    COURSE_PRESETS.map((course) => course.name),
    PRESET_NAMES,
  );
  // id 是产品的，不能和用户课程（course-N）或记录派生（record-…）撞。
  for (const course of COURSE_PRESETS) {
    assert.match(course.id, /^preset-[a-z]+$/);
    assert.equal(course.lastUsedAt, null);
    assert.equal(course.sourceItemId, null);
  }
});

test("系统预设：每门都能开练（动作、组、次数都在）", () => {
  for (const course of COURSE_PRESETS) {
    assert.equal(courseUsable(course), true, `${course.name} 不能开练`);
    const stats = courseStats(course);
    assert.ok(stats.exerciseCount > 0, `${course.name} 没有动作`);
    assert.ok(stats.minutes > 0, `${course.name} 估不出时长`);
    for (const exercise of course.exercises) {
      assert.ok(exercise.name.trim().length > 0, `${course.name} 有匿名动作`);
      assert.ok(exercise.sets.length > 0, `${course.name} / ${exercise.name} 没有组`);
      for (const set of exercise.sets) {
        // 正式组必须写清次数；热身组是「—」（v2 不给热身的重量和次数）。
        if (!set.warmup) {
          assert.ok((set.reps ?? 0) > 0, `${course.name} / ${exercise.name} 正式组没有次数`);
        }
        assert.ok((set.restSec ?? 0) > 0, `${course.name} / ${exercise.name} 没有休息`);
      }
    }
  }
});

test("系统预设：动作 id 要么对得上动作库，要么用原名当自建动作", () => {
  const libraryIds = new Set(EXERCISE_LIBRARY.map((entry) => entry.id));
  const libraryNames = new Set(EXERCISE_LIBRARY.map((entry) => entry.name));
  for (const course of COURSE_PRESETS) {
    for (const exercise of course.exercises) {
      const resolved = libraryIds.has(exercise.id) || libraryNames.has(exercise.name);
      const fallback = exercise.id === exercise.name;
      assert.ok(
        resolved || fallback,
        `${course.name} / ${exercise.name}：id ${exercise.id} 既不在动作库，也不是原名作自建动作`,
      );
    }
  }
});

test("系统预设：没有重复动作（同一个动作在一门课里只该出现一次）", () => {
  for (const course of COURSE_PRESETS) {
    const ids = course.exercises.map((exercise) => exercise.id);
    assert.equal(new Set(ids).size, ids.length, `${course.name} 有重复动作`);
  }
});

test("系统预设：转成训练清单后，休息与热身组原样带过去", () => {
  const push = COURSE_PRESETS.find((course) => course.name === "推日");
  const exercises = sessionOfCourse(push, () => null);
  // 第 4 个动作是杠铃卧推：2 组热身 + 4 组 55kg×8，休息 150s。
  const bench = exercises[3];
  assert.equal(bench.name, "杠铃卧推");
  assert.equal(bench.sets.length, 6);
  assert.deepEqual(
    bench.sets.map((set) => set.kind),
    ["warmup", "warmup", "work", "work", "work", "work"],
  );
  assert.equal(bench.sets[5].weightKg, 55);
  assert.equal(bench.sets[5].reps, 8);
  assert.equal(bench.sets[5].restSec, 150);
  // 自重动作的重量是 null，不是 0。
  const dip = exercises.find((exercise) => exercise.name === "双杠臂屈伸");
  assert.equal(dip.sets.every((set) => set.weightKg === null), true);
});

test("系统预设：落库再解析回来是同一份（以后「另存为我的课程」靠它）", () => {
  const round = new Map(parseCourses(serializeCourses(COURSE_PRESETS)).map((c) => [c.id, c]));
  assert.equal(round.size, COURSE_PRESETS.length);
  for (const course of COURSE_PRESETS) {
    assert.deepEqual(round.get(course.id), course);
  }
});

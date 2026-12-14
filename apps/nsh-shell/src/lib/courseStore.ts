// 课程的本地存储：一个 key、一段 JSON。
//
// ## 为什么先落本地，而不是服务端
//
// 课程是「我的处方」，不是训练事实。写服务端要新端点 + 新表 + 迁移，而这一版要让
// 「存课程 → 明天还在」先成立：`Storage` 是设备侧键值存储（跨启动保留，5 MB），
// 一门课 1–2 KB，几十门也远没到上限。
//
// ## 解析必须容错
//
// 本地存储是用户设备上的文件，可能被旧版本写过、也可能被手工改过。**坏一条丢一条**，
// 不能让一条脏数据把整页课程清空——那等于「我的课程都没了」。

import type {
  CourseExerciseTemplate,
  CourseSetTemplate,
  TrainingCourse,
} from "./courses";
import { MAX_COURSES, recentFirst } from "./courses";

/** 存储键。带 v1：解析规则变了就换一个键，旧的留着不读。 */
export const COURSE_STORE_KEY = "rein.courses.v1";

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function bool(value: unknown): boolean {
  return value === true;
}

function parseSet(raw: unknown): CourseSetTemplate | null {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const set = raw as Record<string, unknown>;
  return {
    weightKg: num(set.weightKg),
    reps: num(set.reps),
    warmup: bool(set.warmup),
    restSec: num(set.restSec),
  };
}

function parseExercise(raw: unknown): CourseExerciseTemplate | null {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const exercise = raw as Record<string, unknown>;
  const id = typeof exercise.id === "string" ? exercise.id : "";
  const name = typeof exercise.name === "string" ? exercise.name : "";
  if (name.length === 0) {
    return null;
  }
  const sets = Array.isArray(exercise.sets)
    ? exercise.sets
        .map(parseSet)
        .filter((set): set is CourseSetTemplate => set !== null)
    : [];
  return { id: id.length === 0 ? name : id, name, sets };
}

function parseCourse(raw: unknown): TrainingCourse | null {
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  const course = raw as Record<string, unknown>;
  const id = typeof course.id === "string" ? course.id : "";
  const name = typeof course.name === "string" ? course.name.trim() : "";
  if (id.length === 0 || name.length === 0) {
    return null;
  }
  const exercises = Array.isArray(course.exercises)
    ? course.exercises
        .map(parseExercise)
        .filter((exercise): exercise is CourseExerciseTemplate => exercise !== null)
    : [];
  return {
    id,
    name,
    exercises,
    lastUsedAt: num(course.lastUsedAt),
    updatedAt: num(course.updatedAt) ?? 0,
    sourceItemId: typeof course.sourceItemId === "string" ? course.sourceItemId : null,
  };
}

/** 存下来的 JSON → 课程清单。空、坏 JSON、非数组都给空清单。 */
export function parseCourses(raw: string | null): TrainingCourse[] {
  if (raw === null || raw.trim().length === 0) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // 被写坏的存储：当作没有课程，别让首页跟着崩。
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  const courses = parsed
    .map(parseCourse)
    .filter((course): course is TrainingCourse => course !== null);
  // 同一 id 只留最后一条：写坏的存储可能留下重复。
  const byId = new Map<string, TrainingCourse>();
  for (const course of courses) {
    byId.set(course.id, course);
  }
  return recentFirst([...byId.values()]).slice(0, MAX_COURSES);
}

export function serializeCourses(courses: readonly TrainingCourse[]): string {
  return JSON.stringify(
    courses.map((course) => ({
      id: course.id,
      name: course.name,
      exercises: course.exercises.map((exercise) => ({
        id: exercise.id,
        name: exercise.name,
        sets: exercise.sets.map((set) => ({
          weightKg: set.weightKg,
          reps: set.reps,
          warmup: set.warmup,
          restSec: set.restSec,
        })),
      })),
      lastUsedAt: course.lastUsedAt,
      updatedAt: course.updatedAt,
      sourceItemId: course.sourceItemId,
    })),
  );
}

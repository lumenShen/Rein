// 训练沉浸模式的状态机（纯函数）。
//
// v2 把动画、玻璃底簇、配重解算全塞在 `SessionOverlay.vue`（2560 行）里。这里只保留
// **可测的部分**：阶段流转、每组登记、计时与自动推进、动作排序。界面上的大号数字、
// 材质与过渡只消费这里的状态，不反过来影响它。
//
// 三个阶段对应用户体感：
//   prepare（准备开做 · 倒数）→ work（做组）→ rest（组间休息）→ … → done
//
// **刻意不做的事**：
// - 不在这里算重量建议（那是 `crates/training-score` 的职责，壳只显示宿主给的值）；
// - 不在 tick 里做副作用（计时由界面驱动，状态机只认「过去了几秒」）；
// - 不记心率、不记热量（v3 没有这两个模型）。

import { convertLoad, inferLoadSetup, withBasis, workloadOf } from "./loadBasis";
import type { LoadBasis, LoadSetup } from "./loadBasis";

export type SessionPhase = "prepare" | "work" | "rest" | "done";

/** 组的性质：热身组不计入容量与正式组计数。 */
export type SetKind = "warmup" | "work";

/** 练完一组的主观难度（截图里的「简单 / 正常 / 困难」）。 */
export type SetDifficulty = "easy" | "normal" | "hard";

/** 组数上限：再多的组在手机上也排不下。 */
export const MAX_SETS_PER_EXERCISE = 12;

/** 准备开做的默认倒计时（秒）。用户要的是 10 秒。 */
export const DEFAULT_PREPARE_SECONDS = 10;

/** 组间休息的默认秒数。 */
export const DEFAULT_REST_SECONDS = 90;

/** 同一个动作内连着做下一组时，休息不少于这么多秒（v2 的规则）。 */
export const MIN_REST_SECONDS = 45;

/** 休息上限：延长也不能无限累加。 */
export const MAX_REST_SECONDS = 600;

/** 预估本组时长时，一个 rep 的默认秒数（v2 的节拍兜底）。 */
export const DEFAULT_REP_SECONDS = 4;

/** 连节拍都没有时的本组时长兜底（v2 的 `FALLBACK_SET_SEC`）。 */
export const FALLBACK_SET_SECONDS = 40;

/** 一组。状态板与编辑页改的是**同一条**记录，所以只有这一处真值。 */
export interface SessionSet {
  readonly kind: SetKind;
  /** 登记重量（kg，按动作口径读）；null = 未填。现场加减改的是它。 */
  readonly weightKg: number | null;
  /**
   * 计划重量（kg，按动作口径读）：开练时从课程带过来的处方值。
   *
   * 与 `weightKg` 分开是因为状态板要同时显示「计划」与「实际」：现场调过重量之后
   * 还把计划值一起改掉，计划就永远等于实际，那一栏就没有意义了。
   */
  readonly plannedWeightKg: number | null;
  /** 目标次数；计时组为 null */
  readonly reps: number | null;
  /** 计时组的目标秒数；次数组为 null */
  readonly seconds: number | null;
  /** 本组做完后的休息秒数 */
  readonly restSec: number;
  readonly done: boolean;
  /** 跳过：推进流程但**不记**这组（没做的组不能记成做了） */
  readonly skipped: boolean;
  /** 实际用时（秒）；只有 done 的组有 */
  readonly durationSec: number | null;
  readonly difficulty: SetDifficulty | null;
}

export interface SessionExercise {
  /** 动作库 id：详情、描述与演示媒体都按它查 */
  readonly id: string;
  readonly name: string;
  /** 动作库里的原始器械值（`barbell` / `dumbbell` / `leverage machine` …），推断口径用 */
  readonly equipment: string;
  readonly note: string;
  /** 一个 rep 的秒数：用来预估「这一组大概要做多久」 */
  readonly repSec: number;
  readonly sets: readonly SessionSet[];
}

export interface SessionState {
  /** 本次训练的标题（可在编辑页改） */
  readonly title: string;
  readonly phase: SessionPhase;
  readonly exerciseIndex: number;
  readonly setIndex: number;
  /** 准备阶段剩余秒数 */
  readonly prepareLeft: number;
  /** 本组已用秒数（work 阶段累加；也是「本组总用时」的来源） */
  readonly setElapsed: number;
  /** 组间休息剩余秒数 */
  readonly restLeft: number;
  /** 正计时：整场训练已进行的秒数 */
  readonly elapsedSec: number;
  readonly prepareSec: number;
  readonly exercises: readonly SessionExercise[];
  /** 用户覆盖的负重口径（按动作 id）；没有覆盖时按器械推断 */
  readonly basisOverrides: Readonly<Record<string, LoadBasis>>;
  /** 开练时刻（毫秒）。结束时用它当 `start_at_utc`。 */
  readonly startedAt: number;
}

export type SessionAction =
  | { readonly type: "tick"; readonly seconds: number }
  | { readonly type: "startNow" }
  | { readonly type: "completeSet" }
  | { readonly type: "skipSet" }
  | { readonly type: "skipRest" }
  | { readonly type: "addRest"; readonly seconds: number }
  | { readonly type: "redoLast" }
  | { readonly type: "adjustWeight"; readonly delta: number }
  | {
      readonly type: "setWeight";
      readonly kg: number | null;
      readonly exerciseIndex?: number;
      readonly setIndex?: number;
    }
  | { readonly type: "adjustReps"; readonly delta: number }
  | {
      readonly type: "setReps";
      readonly reps: number | null;
      readonly exerciseIndex?: number;
      readonly setIndex?: number;
    }
  | { readonly type: "setSeconds"; readonly seconds: number | null }
  | {
      readonly type: "setKind";
      readonly kind: SetKind;
      readonly exerciseIndex: number;
      readonly setIndex: number;
    }
  /**
   * 编辑页补记某一组的完成状态。
   *
   * 只改这一组的记录，**不移动当前组的指针**：补记是记账，不是「跳到那一组去练」。
   */
  | {
      readonly type: "setDone";
      readonly done: boolean;
      readonly exerciseIndex: number;
      readonly setIndex: number;
    }
  | {
      readonly type: "setDifficulty";
      readonly difficulty: SetDifficulty | null;
      readonly exerciseIndex: number;
      readonly setIndex: number;
    }
  | { readonly type: "addSet"; readonly exerciseIndex: number }
  /** 练到一半从动作库补一个动作：追加到末尾，不动当前指针。 */
  | { readonly type: "addExercise"; readonly exercise: SessionExercise }
  | { readonly type: "setNote"; readonly note: string; readonly exerciseIndex: number }
  | { readonly type: "setTitle"; readonly title: string }
  | { readonly type: "moveExercise"; readonly from: number; readonly to: number }
  | { readonly type: "setBasis"; readonly basis: LoadBasis; readonly exerciseId: string }
  | { readonly type: "finish" };

export interface CreateSessionOptions {
  readonly title?: string;
  readonly startedAt?: number;
  readonly prepareSec?: number;
}

/** 构造一组默认的组：正式组、重量未填、次数 8、休息 90 秒。 */
export function defaultSet(overrides: Partial<SessionSet> = {}): SessionSet {
  return {
    kind: "work",
    weightKg: null,
    plannedWeightKg: null,
    reps: 8,
    seconds: null,
    restSec: DEFAULT_REST_SECONDS,
    done: false,
    skipped: false,
    durationSec: null,
    difficulty: null,
    ...overrides,
  };
}

/** 一次「按实际表现修正下一组」的结果。 */
export interface SetPrescription {
  /** 建议的下一组重量；自重动作为 `null` */
  readonly weightKg: number | null;
  /** 建议的下一组次数 */
  readonly reps: number | null;
  /** 相对上一组的重量变化（kg，正数为加） */
  readonly deltaKg: number;
  /** 一句话依据，直接显示给用户 */
  readonly reason: string;
}

/**
 * 按上一组的**实际表现**给出下一组的处方。
 *
 * 这是健身房里真正缺的反馈：练完一组，下一组该不该加、该不该减。
 * 规则刻意保守——只有「做满目标次数且感觉轻松」才加一档，其余保持；
 * 没做满就降一档，差得多就降两档。
 *
 * | 实际次数 vs 目标 | 难度 | 调整 |
 * |---|---|---|
 * | 达到 | 简单 | +1 档 |
 * | 达到 | 正常 / 未记 | 保持 |
 * | 达到 | 困难 | 保持（守住） |
 * | 少 1 次 | 任意 | −1 档 |
 * | 少 2 次以上 | 任意 | −2 档 |
 *
 * 自重动作没有重量可调，改为调次数（简单 +1、没做满 −1）。
 */
/**
 * 把「建议重量」写成当前动作的起始重量。
 *
 * 只动**还没做的实做组**：已经做完的是历史，热身的配重是另一件事。
 * 建议本来就是「今天该从多重开始」，让它停在卡片上不生效等于没做。
 *
 * 返回同一对象表示没变化，调用方据此跳过重渲染。
 */
export function applyAdviceWeight(state: SessionState, weight: number | null): SessionState {
  if (weight === null || !(weight > 0)) {
    return state;
  }
  const index = state.exerciseIndex;
  const exercise = state.exercises[index];
  if (exercise === undefined) {
    return state;
  }
  let changed = false;
  const sets = exercise.sets.map((set) => {
    if (set.kind !== "work" || set.done || set.skipped || set.weightKg === weight) {
      return set;
    }
    changed = true;
    return { ...set, weightKg: weight };
  });
  if (!changed) {
    return state;
  }
  return {
    ...state,
    exercises: state.exercises.map((entry, position) =>
      position === index ? { ...entry, sets } : entry,
    ),
  };
}

export function prescribeNextSet(
  completed: SessionSet,
  step: number,
  targetReps: number,
): SetPrescription {
  const actual = completed.reps;
  const weight = completed.weightKg;

  // 自重：没有重量可调，按次数推进。
  if (weight === null || weight <= 0) {
    const hit = actual !== null && actual >= targetReps;
    const easy = completed.difficulty === "easy";
    const nextReps = hit && easy ? targetReps + 1 : hit ? targetReps : Math.max(1, targetReps - 1);
    return {
      weightKg: null,
      reps: nextReps,
      deltaKg: 0,
      reason:
        nextReps > targetReps
          ? `上一组 ${actual} 次很轻松 → 下一组 ${nextReps} 次`
          : nextReps < targetReps
            ? `上一组没做满 → 下一组回到 ${nextReps} 次`
            : `上一组 ${actual} 次正好 → 下一组保持 ${nextReps} 次`,
    };
  }

  const hit = actual !== null && actual >= targetReps;
  const shortfall = actual === null ? 0 : Math.max(0, targetReps - actual);
  let steps = 0;
  let reason: string;
  if (!hit) {
    steps = shortfall >= 2 ? -2 : -1;
    reason = `上一组只做了 ${actual} 次（目标 ${targetReps}）→ 降 ${Math.abs(steps)} 档`;
  } else if (completed.difficulty === "easy") {
    steps = 1;
    reason = `上一组 ${actual} 次很轻松 → 加一档`;
  } else if (completed.difficulty === "hard") {
    steps = 0;
    reason = `上一组 ${actual} 次已经很吃力 → 守住不加`;
  } else {
    steps = 0;
    reason = `上一组 ${actual} 次正好 → 保持`;
  }

  const deltaKg = step > 0 ? step * steps : 0;
  const next = Math.max(0, Math.round((weight + deltaKg) * 10) / 10);
  return {
    weightKg: next,
    reps: targetReps,
    deltaKg: next - weight,
    reason,
  };
}

export function createSession(
  exercises: readonly SessionExercise[],
  options: CreateSessionOptions = {},
): SessionState {
  const prepareSec = options.prepareSec ?? DEFAULT_PREPARE_SECONDS;
  return {
    title: options.title ?? "训练",
    phase: exercises.length === 0 ? "done" : "prepare",
    exerciseIndex: 0,
    setIndex: 0,
    prepareLeft: prepareSec,
    setElapsed: 0,
    restLeft: 0,
    elapsedSec: 0,
    prepareSec,
    exercises,
    basisOverrides: {},
    startedAt: options.startedAt ?? Date.now(),
  };
}

function current(state: SessionState): SessionExercise | undefined {
  return state.exercises[state.exerciseIndex];
}

function replaceExercise(
  state: SessionState,
  exerciseIndex: number,
  update: (exercise: SessionExercise) => SessionExercise,
): SessionState {
  return {
    ...state,
    exercises: state.exercises.map((exercise, index) =>
      index === exerciseIndex ? update(exercise) : exercise,
    ),
  };
}

function replaceSet(
  state: SessionState,
  exerciseIndex: number,
  setIndex: number,
  update: (set: SessionSet) => SessionSet,
): SessionState {
  return replaceExercise(state, exerciseIndex, (exercise) => ({
    ...exercise,
    sets: exercise.sets.map((set, index) => (index === setIndex ? update(set) : set)),
  }));
}

/** 动作里的组是否都已有结论（做完或跳过）。 */
function isLastSetOfExercise(state: SessionState): boolean {
  const exercise = current(state);
  return exercise === undefined || state.setIndex + 1 >= exercise.sets.length;
}

/** 推进到下一组 / 下一个动作；没有下一个就结束。 */
function advance(state: SessionState): SessionState {
  const next: SessionState = {
    ...state,
    phase: "prepare",
    prepareLeft: state.prepareSec,
    setElapsed: 0,
    restLeft: 0,
  };
  if (!isLastSetOfExercise(state)) {
    return { ...next, setIndex: state.setIndex + 1 };
  }
  if (state.exerciseIndex + 1 < state.exercises.length) {
    return { ...next, exerciseIndex: state.exerciseIndex + 1, setIndex: 0 };
  }
  return { ...next, phase: "done" };
}

/** 本组做完后的休息秒数：同动作连做时不少于 45 秒。 */
function restSecondsFor(state: SessionState): number {
  const set = currentSet(state);
  const base = set?.restSec ?? DEFAULT_REST_SECONDS;
  return isLastSetOfExercise(state) ? Math.max(0, base) : Math.max(MIN_REST_SECONDS, base);
}

function toRest(state: SessionState): SessionState {
  return { ...state, phase: "rest", restLeft: restSecondsFor(state), setElapsed: 0 };
}

/**
 * 把上一组的表现写进下一组：加档 / 保持 / 降档。
 *
 * 只改「用户没动过」的下一组——如果他自己调过重量，说明有自己的判断，不覆盖。
 * 判定标准是「下一组重量等于刚才那组」或「还没填」，这也是复制前进的默认形态。
 */
function applyPrescription(
  state: SessionState,
  afterComplete: SessionState,
  completed: SessionSet,
): SessionState {
  const exercise = state.exercises[state.exerciseIndex];
  const nextIndex = state.setIndex + 1;
  const next = exercise?.sets[nextIndex];
  if (next === undefined || next.done || next.skipped || next.kind !== "work") {
    return afterComplete;
  }
  const untouched = next.weightKg === null || next.weightKg === completed.weightKg;
  if (!untouched) {
    return afterComplete;
  }
  const step = loadSetupFor(state, state.exerciseIndex).step;
  const targetReps = completed.reps ?? 8;
  const prescription = prescribeNextSet(completed, step > 0 ? step : 2.5, targetReps);
  return replaceSet(afterComplete, state.exerciseIndex, nextIndex, (set) => ({
    ...set,
    weightKg: prescription.weightKg,
    reps: prescription.reps ?? set.reps,
  }));
}

export function sessionReducer(state: SessionState, action: SessionAction): SessionState {
  switch (action.type) {
    case "tick": {
      const seconds = Math.max(0, action.seconds);
      if (state.phase === "done" || seconds === 0) {
        return state;
      }
      const elapsedSec = state.elapsedSec + seconds;
      if (state.phase === "prepare") {
        const prepareLeft = state.prepareLeft - seconds;
        return prepareLeft <= 0
          ? { ...state, elapsedSec, prepareLeft: 0, phase: "work", setElapsed: 0 }
          : { ...state, elapsedSec, prepareLeft };
      }
      if (state.phase === "work") {
        return { ...state, elapsedSec, setElapsed: state.setElapsed + seconds };
      }
      const restLeft = state.restLeft - seconds;
      return restLeft <= 0
        ? advance({ ...state, elapsedSec, restLeft: 0 })
        : { ...state, elapsedSec, restLeft };
    }
    case "startNow": {
      return state.phase === "prepare"
        ? { ...state, phase: "work", prepareLeft: 0, setElapsed: 0 }
        : state;
    }
    case "completeSet": {
      if (state.phase !== "work") {
        return state;
      }
      const finished = currentSet(state);
      const logged = replaceSet(state, state.exerciseIndex, state.setIndex, (set) => ({
        ...set,
        done: true,
        skipped: false,
        durationSec: state.setElapsed,
      }));
      // 自适应：按这一组的实际次数与难度，把下一组的重量定下来。
      const tuned = finished === undefined ? logged : applyPrescription(state, logged, finished);
      // 最后一场的最后一组做完直接结束，不插一段没人会看的休息。
      return isLastSetOfExercise(logged) && state.exerciseIndex + 1 >= state.exercises.length
        ? advance(tuned)
        : toRest(tuned);
    }
    case "skipSet": {
      if (state.phase !== "prepare" && state.phase !== "work") {
        return state;
      }
      const marked = replaceSet(state, state.exerciseIndex, state.setIndex, (set) => ({
        ...set,
        done: false,
        skipped: true,
        durationSec: null,
      }));
      return isLastSetOfExercise(marked) && state.exerciseIndex + 1 >= state.exercises.length
        ? advance(marked)
        : toRest(marked);
    }
    case "skipRest": {
      return state.phase === "rest" ? advance({ ...state, restLeft: 0 }) : state;
    }
    case "addRest": {
      if (state.phase !== "rest") {
        return state;
      }
      const restLeft = Math.min(MAX_REST_SECONDS, state.restLeft + Math.max(0, action.seconds));
      return { ...state, restLeft };
    }
    case "redoLast": {
      const exercise = current(state);
      if (exercise === undefined) {
        return state;
      }
      let last = -1;
      for (let index = exercise.sets.length - 1; index >= 0; index -= 1) {
        if (exercise.sets[index].done) {
          last = index;
          break;
        }
      }
      if (last < 0) {
        return state;
      }
      return {
        ...replaceSet(state, state.exerciseIndex, last, (set) => ({
          ...set,
          done: false,
          durationSec: null,
          difficulty: null,
        })),
        setIndex: last,
        phase: "prepare",
        prepareLeft: state.prepareSec,
        setElapsed: 0,
        restLeft: 0,
      };
    }
    case "adjustWeight": {
      const set = currentSet(state);
      if (set === undefined) {
        return state;
      }
      const next = Math.max(0, (set.weightKg ?? 0) + action.delta);
      return replaceSet(state, state.exerciseIndex, state.setIndex, (current) => ({
        ...current,
        weightKg: Math.round(next * 100) / 100,
      }));
    }
    case "setWeight": {
      const exerciseIndex = action.exerciseIndex ?? state.exerciseIndex;
      const setIndex = action.setIndex ?? state.setIndex;
      if (state.exercises[exerciseIndex]?.sets[setIndex] === undefined) {
        return state;
      }
      const kg = action.kg === null ? null : Math.max(0, Math.round(action.kg * 100) / 100);
      return replaceSet(state, exerciseIndex, setIndex, (set) => ({ ...set, weightKg: kg }));
    }
    case "adjustReps": {
      const set = currentSet(state);
      if (set === undefined) {
        return state;
      }
      // 次数至少 1：0 次的「组」没法记。
      const next = Math.max(1, Math.round((set.reps ?? 0) + action.delta));
      return replaceSet(state, state.exerciseIndex, state.setIndex, (current) => ({
        ...current,
        reps: next,
      }));
    }
    case "setReps": {
      const exerciseIndex = action.exerciseIndex ?? state.exerciseIndex;
      const setIndex = action.setIndex ?? state.setIndex;
      if (state.exercises[exerciseIndex]?.sets[setIndex] === undefined) {
        return state;
      }
      const reps = action.reps === null ? null : Math.max(1, Math.round(action.reps));
      return replaceSet(state, exerciseIndex, setIndex, (set) => ({ ...set, reps }));
    }
    case "setSeconds": {
      const seconds =
        action.seconds === null ? null : Math.max(1, Math.round(action.seconds));
      return replaceSet(state, state.exerciseIndex, state.setIndex, (set) => ({
        ...set,
        seconds,
        // 计时组不记次数：两个数字同时存在会让人不知道该按哪个做。
        reps: seconds === null ? set.reps : null,
      }));
    }
    case "setKind": {
      if (state.exercises[action.exerciseIndex]?.sets[action.setIndex] === undefined) {
        return state;
      }
      return replaceSet(state, action.exerciseIndex, action.setIndex, (set) => ({
        ...set,
        kind: action.kind,
      }));
    }
    case "setDone": {
      if (state.exercises[action.exerciseIndex]?.sets[action.setIndex] === undefined) {
        return state;
      }
      return replaceSet(state, action.exerciseIndex, action.setIndex, (set) => ({
        ...set,
        done: action.done,
        skipped: false,
        // 补记的组没有测过用时：保留已有的，没有就留空，不编一个。
        durationSec: action.done ? set.durationSec : null,
      }));
    }
    case "setDifficulty": {
      if (state.exercises[action.exerciseIndex]?.sets[action.setIndex] === undefined) {
        return state;
      }
      return replaceSet(state, action.exerciseIndex, action.setIndex, (set) => ({
        ...set,
        difficulty: action.difficulty,
      }));
    }
    case "addSet": {
      const exercise = state.exercises[action.exerciseIndex];
      if (exercise === undefined || exercise.sets.length >= MAX_SETS_PER_EXERCISE) {
        return state;
      }
      // 复制最后一组的处方：加练一组通常就是「再来一组一样的」。
      const template = exercise.sets[exercise.sets.length - 1] ?? defaultSet();
      return replaceExercise(state, action.exerciseIndex, (current) => ({
        ...current,
        sets: [
          ...current.sets,
          {
            ...template,
            done: false,
            skipped: false,
            durationSec: null,
            difficulty: null,
          },
        ],
      }));
    }
    case "addExercise": {
      // 训练已经结束就不再接动作：那一刻界面已经在落库，再改内容会写出一份对不上的记录。
      if (state.phase === "done") {
        return state;
      }
      return { ...state, exercises: [...state.exercises, action.exercise] };
    }
    case "setNote": {
      return replaceExercise(state, action.exerciseIndex, (exercise) => ({
        ...exercise,
        note: action.note,
      }));
    }
    case "setTitle": {
      return { ...state, title: action.title };
    }
    case "moveExercise": {
      const { from, to } = action;
      if (
        from === to ||
        state.exercises[from] === undefined ||
        state.exercises[to] === undefined
      ) {
        return state;
      }
      const exercises = state.exercises.slice();
      const [moved] = exercises.splice(from, 1);
      exercises.splice(to, 0, moved);
      // 指针要跟着被拖动的动作走，否则训练会跳到别的动作上。
      let exerciseIndex = state.exerciseIndex;
      if (from === state.exerciseIndex) {
        exerciseIndex = to;
      } else if (from < state.exerciseIndex && to >= state.exerciseIndex) {
        exerciseIndex -= 1;
      } else if (from > state.exerciseIndex && to <= state.exerciseIndex) {
        exerciseIndex += 1;
      }
      return { ...state, exercises, exerciseIndex };
    }
    case "setBasis": {
      const index = state.exercises.findIndex((exercise) => exercise.id === action.exerciseId);
      const exercise = state.exercises[index];
      if (exercise === undefined) {
        return state;
      }
      const from = loadSetupFor(state, index).basis;
      if (from === null || from === action.basis) {
        return state;
      }
      const setup = withBasis(inferLoadSetup(exercise.equipment, exercise.name), action.basis);
      // 换口径不换负荷：已登记的重量按新口径换算，物理上还是同一副片子。
      const converted = replaceExercise(state, index, (current) => ({
        ...current,
        sets: current.sets.map((set) => ({
          ...set,
          weightKg:
            set.weightKg === null
              ? null
              : convertLoad(set.weightKg, from, action.basis, setup.barKg),
          plannedWeightKg:
            set.plannedWeightKg === null
              ? null
              : convertLoad(set.plannedWeightKg, from, action.basis, setup.barKg),
        })),
      }));
      return {
        ...converted,
        basisOverrides: { ...state.basisOverrides, [action.exerciseId]: action.basis },
      };
    }
    case "finish":
      return { ...state, phase: "done", restLeft: 0, setElapsed: 0 };
    default:
      return state;
  }
}

/** 当前动作；`done` 阶段为 `undefined`。 */
/**
 * 休息中要展示的「下一组」。
 *
 * 休息期间 `setIndex` 还停在刚做完的那一组（真正前移发生在休息结束的 `advance()`），
 * 所以这里自己往后看一格：同一动作的下一组，或者下一个动作的第 1 组。都做完了就给
 * `state: "done"`——倒计时仍然有用（用户还要等这一轮休息结束）。
 */
export interface RestPreview {
  readonly state: "next" | "done";
  /** 剩余休息秒数 */
  readonly left: number;
  readonly nextExerciseName: string;
  readonly nextExerciseIndex: number;
  readonly nextSetIndex: number;
  readonly nextSetCount: number;
  readonly nextKind: SetKind;
  /** 下一组的计划重量；null = 没填，或这类动作不记重量 */
  readonly nextWeightKg: number | null;
  /** 下一组的次数 / 计时组的秒数（二选一，另一个是 null） */
  readonly nextReps: number | null;
  readonly nextSeconds: number | null;
}

export function restPreview(state: SessionState): RestPreview | null {
  if (state.phase !== "rest") {
    return null;
  }
  const base = { left: Math.max(0, state.restLeft) };
  const exercise = state.exercises[state.exerciseIndex];
  const lastSet = exercise?.sets[state.setIndex];
  // 同一动作还有下一组
  if (exercise !== undefined && state.setIndex + 1 < exercise.sets.length) {
    return {
      ...base,
      state: "next",
      nextExerciseName: exercise.name,
      nextExerciseIndex: state.exerciseIndex,
      nextSetIndex: state.setIndex + 1,
      nextSetCount: exercise.sets.length,
      nextKind: exercise.sets[state.setIndex + 1]?.kind ?? "work",
      nextWeightKg: exercise.sets[state.setIndex + 1]?.weightKg ?? lastSet?.weightKg ?? null,
      nextReps: exercise.sets[state.setIndex + 1]?.reps ?? lastSet?.reps ?? null,
      nextSeconds: exercise.sets[state.setIndex + 1]?.seconds ?? lastSet?.seconds ?? null,
    };
  }
  // 下一个动作的第 1 组
  const nextExercise = state.exercises[state.exerciseIndex + 1];
  const first = nextExercise?.sets[0];
  if (nextExercise !== undefined && first !== undefined) {
    return {
      ...base,
      state: "next",
      nextExerciseName: nextExercise.name,
      nextExerciseIndex: state.exerciseIndex + 1,
      nextSetIndex: 0,
      nextSetCount: nextExercise.sets.length,
      nextKind: first.kind,
      nextWeightKg: first.weightKg,
      nextReps: first.reps,
      nextSeconds: first.seconds,
    };
  }
  return {
    ...base,
    state: "done",
    nextExerciseName: "",
    nextExerciseIndex: state.exerciseIndex,
    nextSetIndex: 0,
    nextSetCount: 0,
    nextKind: "work",
    nextWeightKg: null,
    nextReps: null,
    nextSeconds: null,
  };
}

export function currentExercise(state: SessionState): SessionExercise | undefined {
  return state.phase === "done" ? undefined : current(state);
}

/** 当前组；`done` 阶段为 `undefined`。 */
export function currentSet(state: SessionState): SessionSet | undefined {
  return currentExercise(state)?.sets[state.setIndex];
}

/** 某个动作的负重口径：器械推断 + 用户覆盖。 */
export function loadSetupFor(state: SessionState, exerciseIndex: number): LoadSetup {
  const exercise = state.exercises[exerciseIndex];
  if (exercise === undefined) {
    return inferLoadSetup("", "");
  }
  const inferred = inferLoadSetup(exercise.equipment, exercise.name);
  const override = state.basisOverrides[exercise.id];
  return override === undefined ? inferred : withBasis(inferred, override);
}

/**
 * 这一组大概要做多久（秒）：次数 × 节拍；计时组用目标秒数。
 *
 * 这是「该结束了」的判定基准，也是「第几个」的换算基准——所以它必须来自
 * 处方而不是猜测：没有节拍时退回 v2 的 40 秒兜底。
 */
export function expectedSetSeconds(state: SessionState): number {
  const set = currentSet(state);
  const exercise = currentExercise(state);
  if (set === undefined || exercise === undefined) {
    return FALLBACK_SET_SECONDS;
  }
  if (set.seconds !== null && set.seconds > 0) {
    return set.seconds;
  }
  const reps = set.reps ?? 0;
  const repSec = exercise.repSec > 0 ? exercise.repSec : DEFAULT_REP_SECONDS;
  return reps > 0 ? Math.max(1, Math.round(reps * repSec)) : FALLBACK_SET_SECONDS;
}

/**
 * 当前组已完成的「单个动作」数（计时条闪烁的节拍）。
 *
 * - 计数组：`已完成 = floor(setElapsed / 目标总秒数 * 目标次数)`，每完成一次 +1，最多 n 次；
 *   与 `expectedSetSeconds`、`repIndex` 同一公式，所以「第 k 个」跳字和第 n 下闪烁同拍。
 * - 计时组 / 无次数组：整段算一个动作，到目标秒数记 1 次（到点闪一下）。
 * - 非做组阶段返回 0。
 */
export function completedBeats(state: SessionState): number {
  if (state.phase !== "work") {
    return 0;
  }
  const set = currentSet(state);
  if (set === undefined) {
    return 0;
  }
  if (set.reps !== null && set.reps > 0) {
    const expected = expectedSetSeconds(state);
    const progressed = Math.floor((state.setElapsed / expected) * set.reps);
    return Math.min(set.reps, Math.max(0, progressed));
  }
  return state.setElapsed >= expectedSetSeconds(state) ? 1 : 0;
}

/** 当前组一共有几个「单个动作」：计数组 = 目标次数；计时组 / 无次数组 = 1。 */
export function totalBeats(state: SessionState): number {
  if (state.phase === "done") {
    return 0;
  }
  const set = currentSet(state);
  if (set === undefined) {
    return 0;
  }
  return set.reps !== null && set.reps > 0 ? set.reps : 1;
}

/** 做组中的第几个（从 1 开始）；计时组没有「第几个」。 */
export function repIndex(state: SessionState): number | null {
  const set = currentSet(state);
  if (set === undefined || set.reps === null || set.reps <= 0) {
    return null;
  }
  return Math.min(set.reps, completedBeats(state) + 1);
}

/** 悬浮计时条的三态文案（准备 / 做组 / 该结束了）加休息。 */
export interface StageView {
  readonly kind: "prepare" | "act" | "due" | "rest" | "done";
  /** 主读数 */
  readonly title: string;
  /** 副标 */
  readonly detail: string;
  /** 计时数字：准备与休息是倒计时，做组是正计时 */
  readonly seconds: number;
  /** 本组已完成的单个动作数（闪烁节拍）；非做组阶段为 0 */
  readonly beatsDone: number;
  /** 本组一共几下：计数组 = 次数；计时组 = 1 */
  readonly beatsTotal: number;
}

export function stage(state: SessionState): StageView {
  if (state.phase === "done") {
    return { kind: "done", title: "训练结束", detail: "", seconds: 0, beatsDone: 0, beatsTotal: 0 };
  }
  if (state.phase === "prepare") {
    return {
      kind: "prepare",
      title: "准备开做",
      detail: `${state.prepareLeft} 秒后开始`,
      seconds: state.prepareLeft,
      beatsDone: 0,
      beatsTotal: totalBeats(state),
    };
  }
  if (state.phase === "rest") {
    return {
      kind: "rest",
      title: `休息 ${state.restLeft} 秒`,
      detail: restHint(state),
      seconds: state.restLeft,
      beatsDone: 0,
      beatsTotal: totalBeats(state),
    };
  }
  const expected = expectedSetSeconds(state);
  if (state.setElapsed >= expected) {
    return {
      kind: "due",
      title: "请结束休息",
      detail: `本组总用时 ${state.setElapsed} 秒`,
      seconds: state.setElapsed,
      beatsDone: completedBeats(state),
      beatsTotal: totalBeats(state),
    };
  }
  const index = repIndex(state);
  return {
    kind: "act",
    title: index === null ? `第 ${state.setElapsed} 秒` : `第 ${index} 个 · 第 ${state.setElapsed} 秒`,
    detail: index === null ? `目标 ${expected} 秒` : `共 ${currentSet(state)?.reps ?? 0} 个`,
    seconds: state.setElapsed,
    beatsDone: completedBeats(state),
    beatsTotal: totalBeats(state),
  };
}

/** 休息期间「接下来是什么」。 */
function restHint(state: SessionState): string {
  if (!isLastSetOfExercise(state)) {
    return `第 ${state.setIndex + 2} 组`;
  }
  const next = state.exercises[state.exerciseIndex + 1];
  return next === undefined ? "训练结束" : `下一个动作 · ${next.name}`;
}

/** 底部主按钮：语义上的「下一步」。 */
export function primaryAction(state: SessionState): {
  readonly label: string;
  readonly action: SessionAction;
} {
  switch (state.phase) {
    case "prepare":
      return { label: "立即开始", action: { type: "startNow" } };
    case "work":
      return { label: "完成本组", action: { type: "completeSet" } };
    case "rest":
      return { label: "跳过休息", action: { type: "skipRest" } };
    default:
      return { label: "结束训练", action: { type: "finish" } };
  }
}

/** 底部次按钮：休息时没有「可跳过的组」，所以不出现。 */
export function skipLabel(state: SessionState): string | null {
  return state.phase === "prepare" || state.phase === "work" ? "跳过本组" : null;
}

/** 某个动作的组数进度（热身组也计数——它们同样是「要做的组」）。 */
export function exerciseProgress(
  state: SessionState,
  exerciseIndex: number,
): { readonly total: number; readonly done: number; readonly current: number } {
  const exercise = state.exercises[exerciseIndex];
  if (exercise === undefined) {
    return { total: 0, done: 0, current: -1 };
  }
  return {
    total: exercise.sets.length,
    done: exercise.sets.filter((set) => set.done).length,
    current: exerciseIndex === state.exerciseIndex && state.phase !== "done" ? state.setIndex : -1,
  };
}

/** 整场统计：编辑页顶部那行「n/N 组 · n/N 动作 · 容量」。 */
export interface SessionStats {
  readonly doneSets: number;
  readonly totalSets: number;
  readonly doneExercises: number;
  readonly totalExercises: number;
  /** 容量（kg）：热身组不计（v2 的口径），重量按等效负荷折算 */
  readonly volumeKg: number;
}

export function sessionStats(state: SessionState): SessionStats {
  let doneSets = 0;
  let totalSets = 0;
  let doneExercises = 0;
  let volumeKg = 0;
  state.exercises.forEach((exercise, index) => {
    const setup = loadSetupFor(state, index);
    totalSets += exercise.sets.length;
    const done = exercise.sets.filter((set) => set.done).length;
    doneSets += done;
    if (done > 0) {
      doneExercises += 1;
    }
    for (const set of exercise.sets) {
      if (set.done && set.kind === "work") {
        volumeKg += workloadOf(set.weightKg, setup);
      }
    }
  });
  return {
    doneSets,
    totalSets,
    doneExercises,
    totalExercises: state.exercises.length,
    volumeKg: Math.round(volumeKg * 10) / 10,
  };
}

/** `90` → `1:30`。 */
export function formatRest(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

/** 正计时：不足一小时 `mm:ss`，超过一小时 `h:mm:ss`。 */
export function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const rest = safe % 60;
  const clock = `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}

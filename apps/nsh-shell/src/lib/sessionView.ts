// 把训练状态机（`sessionMachine`，按组建模）映射成沉浸页要的字符串字段。
//
// ## 为什么单独一层
//
// 状态机的数据结构是「动作 → 组[]，每组有重量/次数/完成/跳过/难度」；沉浸页要的是
// 「一个大数字 + 一行小字 + 一个主按钮」。这两件事经常各自演进：加字段、改文案、
// 换阶段，如果都写在 App 的 pageProps 里，改一次要读两百行 JSX 上下文。
//
// 这里只做纯函数映射，不碰状态、不发请求，可以单独测。

import {
  currentExercise,
  currentSet,
  formatElapsed,
  formatRest,
  sessionStats,
} from "./sessionMachine";
import type { SessionExercise, SessionSet, SessionState } from "./sessionMachine";

export interface SessionRunView {
  readonly phase: "warmup" | "work" | "rest";
  readonly exerciseName: string;
  readonly eyebrow: string;
  readonly meta: string;
  readonly weightLabel: string;
  readonly repsLabel: string;
  readonly restLabel: string;
  readonly progressLabel: string;
  /** `mm:ss` 正计时 */
  readonly elapsedLabel: string;
  readonly nextName: string;
  readonly nextMeta: string;
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
}

function label(weightKg: number | null): string {
  // `null` = 未填（自重或待定）。显示「自重」比显示 `0` 更像人话。
  return weightKg === null || weightKg === 0 ? "自重" : `${weightKg}`;
}

function describe(exercise: SessionExercise): string {
  const work = exercise.sets.filter((set) => set.kind === "work");
  const reps = work[0]?.reps ?? exercise.sets[0]?.reps ?? 0;
  const weight = label(work[0]?.weightKg ?? exercise.sets[0]?.weightKg ?? null);
  return `${work.length} 组 × ${reps} 次 · ${weight}${weight === "自重" ? "" : "kg"}`;
}

/** 当前这一组在「同类组」里的序号（热身只看热身，正式只看正式）。 */
function ordinal(sets: readonly SessionSet[], index: number, kind: SessionSet["kind"]) {
  const sameKind = sets.map((set, i) => ({ set, i })).filter((row) => row.set.kind === kind);
  const position = sameKind.findIndex((row) => row.i === index);
  return { position: position < 0 ? 0 : position, total: sameKind.length };
}

/**
 * 生成沉浸页的展示字段。
 *
 * `phase === "done"` 返回 `null`：训练结束不进沉浸页（由调用方回列表并落库）。
 */
export function sessionRunView(
  state: SessionState,
  advice?: { readonly weight: number | null; readonly reps: number | null } | null,
): (SessionRunView & { readonly suggestion: { readonly label: string; readonly note: string } }) | null {
  if (state.phase === "done") {
    return null;
  }
  const exercise = currentExercise(state);
  const set = currentSet(state);
  if (exercise === undefined || set === undefined) {
    return null;
  }

  const stats = sessionStats(state);
  const next = state.exercises[state.exerciseIndex + 1];
  const isRest = state.phase === "rest";
  const isPrepare = state.phase === "prepare";
  const isWarmup = set.kind === "warmup";

  const warm = ordinal(exercise.sets, state.setIndex, "warmup");
  const work = ordinal(exercise.sets, state.setIndex, "work");

  const eyebrow = isRest
    ? "组间休息"
    : isPrepare
      ? "准备开始"
      : isWarmup
        ? `激活热身 · 第 ${warm.position + 1} / ${warm.total} 组`
        : `当前动作 · 第 ${work.position + 1} / ${work.total} 组`;

  const primaryLabel = isRest
    ? "跳过休息"
    : isPrepare
      ? "开始训练"
      : isWarmup
        ? "完成热身组"
        : `完成第 ${work.position + 1} 组`;

  const suggestion =
    advice === undefined || advice === null || advice.weight === null
      ? { label: "", note: "" }
      : {
          label: `建议 ${advice.weight}kg${advice.reps === null ? "" : ` × ${Math.round(advice.reps)}`}`,
          note: "",
        };

  return {
    phase: isRest ? "rest" : isWarmup ? "warmup" : "work",
    exerciseName: exercise.name,
    eyebrow,
    meta: `目标 ${describe(exercise)}`,
    weightLabel: label(set.weightKg),
    repsLabel: set.reps === null ? "—" : `${set.reps}`,
    restLabel: formatRest(state.restLeft),
    progressLabel: `${stats.doneSets}/${stats.totalSets} 组`,
    elapsedLabel: formatElapsed(state.elapsedSec),
    nextName: next?.name ?? "",
    nextMeta: next === undefined ? "" : describe(next),
    primaryLabel,
    // 热身阶段才给「跳过」；休息与正式组只有一个主按钮，避免误触。
    secondaryLabel: isWarmup ? "跳过热身" : isPrepare ? "跳过准备" : "",
    suggestion,
  };
}

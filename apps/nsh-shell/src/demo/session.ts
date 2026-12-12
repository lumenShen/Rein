// 沉浸页的视图模型：把状态机 + 口径 + 动作库 + 宿主建议投成 `SessionPageProps`。
//
// 这里不做业务判断，只做形状转换：阶段文案、读法徽标、四个参考值、编辑页的每一行
// 都从已有的真值算出来。页面拿到的是纯展示数据加回调。

import { EXERCISE_LIBRARY } from "../data/exercises";
import type { LibraryExercise } from "../data/exercises";
import { equipmentLabel, partLabel, targetLabel } from "../data/exerciseLabels";
import { LIBRARY_PARTS, filterLibrary, groupByEquipment, libraryEntry } from "../data/exerciseLibrary";
import { exerciseGifUrl, exerciseImageUrl } from "../data/exerciseMedia";
import { LOAD_CHIP_LABELS, basisAlternatives, fmtKg, readLoad } from "../lib/loadBasis";
import type { LoadBasis } from "../lib/loadBasis";
import { solvePlates } from "../lib/plates";
import {
  DEFAULT_REP_SECONDS,
  MAX_SETS_PER_EXERCISE,
  currentExercise,
  currentSet,
  defaultSet,
  expectedSetSeconds,
  exerciseProgress,
  formatElapsed,
  loadSetupFor,
  primaryAction,
  sessionStats,
  skipLabel,
  stage,
} from "../lib/sessionMachine";
import type { SessionAction, SessionExercise, SessionSet, SessionState } from "../lib/sessionMachine";
import type { EditExerciseView, EditSetRowView } from "../pages/session/EditPane";
import type {
  ExerciseLibraryViewProps,
  LibraryCardView,
  LibraryMuscleView,
  LibrarySectionView,
} from "../pages/session/ExerciseLibraryView";
import type { ExerciseDetailViewProps } from "../pages/session/ExerciseDetailView";
import type { SetPillView, StatusPaneProps, WeightFieldView } from "../pages/session/StatusPane";
import type { SessionOrigin } from "../pages/session/origin";
import type { MoreItemView, SessionView } from "../pages/SessionPage";

/** 宿主给的重量建议（`POST /v1/training/advice` 的 `per_exercise` 第一条）。 */
export interface SessionAdviceView {
  readonly name: string;
  readonly suggestedWeight: number | null;
  readonly suggestedReps: number | null;
  readonly lastWeight: number | null;
  readonly lastReps: number | null;
  readonly lastDate: string | null;
  /** 近几次训练 e1RM 的加权基线：界面上叫「个人 1RM」 */
  readonly baselineE1rm: number | null;
  readonly note: string;
}

export interface SessionLibraryInput {
  readonly query: string;
  readonly part: string;
  readonly muscle: string | null;
  readonly tab: "all" | "chosen";
  /** 这一场里已有的动作库 id（自选：已选；训练中：状态机里的动作） */
  readonly chosenIds: readonly string[];
  /** 训练中：已经加入的动作不能再加 */
  readonly locked: boolean;
  readonly mediaReady: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onSelectPart: (part: string) => void;
  readonly onSelectMuscle: (muscle: string | null) => void;
  readonly onSelectTab: (tab: "all" | "chosen") => void;
  readonly onToggle: (id: string) => void;
  readonly onPrimary: () => void;
}

export interface SessionViewInput {
  /** null = 还没开练（自选动作） */
  readonly machine: SessionState | null;
  readonly narrow: boolean;
  readonly page: "status" | "edit";
  readonly origin: SessionOrigin | null;
  readonly advice: SessionAdviceView | null;
  /**
   * 动作库视图（壳里按筛选 key 记忆：状态机每秒 tick，但这一屏不该每秒重画，
   * 否则列表里的图片会重新解码、滚动位置会跳）。
   */
  readonly library: ExerciseLibraryViewProps;
  readonly dispatch: (action: SessionAction) => void;
  readonly onMinimize?: () => void;
  readonly onFinish?: () => void;
  readonly onPageChange?: (page: "status" | "edit") => void;
}

/** 加一个动作进来时给的默认处方：1 组热身 + 3 组正式。 */
export const DEFAULT_SET_PLAN = { warmup: 1, work: 3 } as const;

/** 动作库条目 → 这一场里的一个动作。库里没有这个 id 时返回 null。 */
export function sessionExerciseFromLibrary(id: string): SessionExercise | null {
  const entry = libraryEntry(id);
  if (entry === undefined) {
    return null;
  }
  return {
    id: entry.id,
    name: entry.name,
    equipment: entry.equipment,
    note: "",
    repSec: DEFAULT_REP_SECONDS,
    // 重量不填：动作库只知道「这个动作怎么做」，不知道「你该用多重」。
    // 编一个具体重量会让第一次练的人照着做。
    sets: [
      ...Array.from({ length: DEFAULT_SET_PLAN.warmup }, () =>
        defaultSet({ kind: "warmup" as const }),
      ),
      ...Array.from({ length: DEFAULT_SET_PLAN.work }, () => defaultSet()),
    ],
  };
}

export function sessionExercisesFromLibrary(ids: readonly string[]): SessionExercise[] {
  return ids
    .map((id) => sessionExerciseFromLibrary(id))
    .filter((exercise): exercise is SessionExercise => exercise !== null);
}

const LIBRARY_BY_ID = new Map(EXERCISE_LIBRARY.map((entry) => [entry.id, entry]));

export type DetailContent = Omit<
  ExerciseDetailViewProps,
  "narrow" | "open" | "onOpen" | "onClose" | "mediaReady"
>;

const EMPTY_DETAIL: DetailContent = {
  name: "—",
  nameEn: "",
  meta: "",
  target: "",
  secondary: [],
  instructions: [],
  hasMedia: false,
  gifUrl: null,
};

function detailFromLibrary(entry: LibraryExercise | undefined, fallbackName: string): DetailContent {
  if (entry === undefined) {
    return fallbackName.length === 0 ? EMPTY_DETAIL : { ...EMPTY_DETAIL, name: fallbackName };
  }
  return {
    name: entry.name,
    nameEn: entry.name_en,
    meta: `${partLabel(entry.part)} · ${equipmentLabel(entry.equipment)}`,
    target: targetLabel(entry.target),
    secondary: entry.secondary.map(partLabel),
    instructions: entry.instructions,
    hasMedia: entry.gif.length > 0,
    gifUrl: exerciseGifUrl(entry),
  };
}

function detailContent(machine: SessionState | null, index: number | null): DetailContent {
  const exercise =
    machine === null
      ? undefined
      : index === null
        ? currentExercise(machine)
        : machine.exercises[index];
  if (exercise === undefined) {
    return EMPTY_DETAIL;
  }
  // 自建动作对不上动作库：名字照显示，其余留空，不编。
  return detailFromLibrary(LIBRARY_BY_ID.get(exercise.id), exercise.name);
}

/** 动作库里按 id 取详情（动作库视图的「查看动作要点」）。 */
function detailForLibraryId(id: string): DetailContent {
  return detailFromLibrary(libraryEntry(id), "");
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    rows.push(items.slice(index, index + size));
  }
  return rows;
}

function libraryCard(entry: LibraryExercise, chosen: boolean, locked: boolean): LibraryCardView {
  return {
    id: entry.id,
    name: entry.name,
    nameEn: entry.name_en,
    meta: `${partLabel(entry.part)} · ${equipmentLabel(entry.equipment)}`,
    prescription: `${DEFAULT_SET_PLAN.warmup + DEFAULT_SET_PLAN.work} 组`,
    hasInstructions: entry.instructions.length > 0,
    imageUrl: exerciseImageUrl(entry),
    chosen,
    locked: locked && chosen,
  };
}

export function buildLibraryProps(lib: SessionLibraryInput): ExerciseLibraryViewProps {
  const running = lib.locked;
  const part = LIBRARY_PARTS.find((item) => item.id === lib.part) ?? LIBRARY_PARTS[0];
  const muscles: LibraryMuscleView[] = [
    { id: null, label: "全部", count: part.count },
    ...part.muscles,
  ];
  const chosen = new Set(lib.chosenIds);
  const chosenEntries = lib.chosenIds
    .map((id) => libraryEntry(id))
    .filter((entry): entry is LibraryExercise => entry !== undefined);
  const searching = lib.query.trim().length > 0;
  const items = filterLibrary({ part: part.id, muscle: lib.muscle, query: lib.query });
  const cards = (entries: readonly LibraryExercise[]): LibraryCardView[] =>
    entries.map((entry) => libraryCard(entry, chosen.has(entry.id), lib.locked));
  const sections: LibrarySectionView[] = groupByEquipment(
    lib.tab === "chosen" ? chosenEntries : items,
  ).map((section) => ({
    id: section.id,
    title: section.title,
    rows: chunk(cards(section.items), 2),
  }));
  const countLabel =
    lib.tab === "chosen"
      ? `已选 · ${chosenEntries.length} 个动作`
      : searching
        ? `搜索「${lib.query.trim()}」· ${items.length} 个动作`
        : `${part.label}${lib.muscle === null ? "" : ` · ${targetLabel(lib.muscle)}`} · ${items.length} 个动作`;
  return {
    title: running ? "添加动作" : "自选动作",
    query: lib.query,
    onQueryChange: lib.onQueryChange,
    parts: LIBRARY_PARTS.map((item) => ({ id: item.id, label: item.label, count: item.count })),
    partId: part.id,
    onSelectPart: lib.onSelectPart,
    muscles,
    muscleId: lib.muscle,
    onSelectMuscle: lib.onSelectMuscle,
    tabs: [
      { id: "all", label: "全部动作", count: items.length },
      { id: "chosen", label: "已选", count: chosenEntries.length },
    ],
    tabId: lib.tab,
    onSelectTab: lib.onSelectTab,
    countLabel,
    featuredTitle: running ? "这一场已有" : "已选动作",
    featured: lib.tab === "all" ? chunk(cards(chosenEntries), 2) : [],
    sections,
    emptyHint:
      lib.tab === "chosen"
        ? running
          ? "这一场还没有动作。"
          : "还没选动作：点卡片右下角的加号。"
        : "没有匹配的动作，换个词试试。",
    mediaReady: lib.mediaReady,
    onToggle: lib.onToggle,
    summaryLabel: running
      ? `这一场已有 ${chosenEntries.length} 个动作`
      : `已选 ${chosenEntries.length} 个动作`,
    primaryLabel: running ? "完成" : "开始训练",
    primaryDisabled: !running && chosenEntries.length === 0,
    onPrimary: lib.onPrimary,
  };
}

function setState(
  machine: SessionState,
  exerciseIndex: number,
  setIndex: number,
  set: SessionSet,
): EditSetRowView["state"] {
  if (set.done) {
    return "done";
  }
  if (set.skipped) {
    return "skipped";
  }
  return exerciseIndex === machine.exerciseIndex &&
    setIndex === machine.setIndex &&
    machine.phase !== "done"
    ? "current"
    : "pending";
}

function weightField(
  machine: SessionState,
  exerciseIndex: number,
  set: SessionSet,
  advice: SessionAdviceView | null,
  exerciseName: string,
): WeightFieldView | null {
  const setup = loadSetupFor(machine, exerciseIndex);
  if (setup.basis === null) {
    // 这类动作不记重量：界面连输入框都不该画。
    return null;
  }
  // 含杠总重才需要片组合：告诉用户每边挂什么。
  const plates =
    setup.basis === "total" && set.weightKg !== null
      ? (solvePlates(set.weightKg, setup.barKg)?.perSide ?? null)
      : null;
  const read = readLoad(set.weightKg, setup, plates);
  const mine = advice !== null && advice.name === exerciseName ? advice : null;
  return {
    main: read.main,
    unit: read.unit,
    chip: read.chip,
    sub: read.sub,
    step: setup.step > 0 ? setup.step : 2.5,
    basisOptions: basisAlternatives(setup).map((basis) => ({
      id: basis,
      label: LOAD_CHIP_LABELS[basis],
      active: basis === setup.basis,
    })),
    references: [
      {
        label: "建议重量",
        value:
          mine?.suggestedWeight === null || mine?.suggestedWeight === undefined
            ? "—"
            : `${fmtKg(mine.suggestedWeight)} kg`,
      },
      {
        label: "上次重量",
        value:
          mine?.lastWeight === null || mine?.lastWeight === undefined
            ? "—"
            : `${fmtKg(mine.lastWeight)} kg × ${mine.lastReps === null || mine.lastReps === undefined ? "—" : fmtKg(mine.lastReps)}`,
      },
      {
        label: "计划重量",
        value: set.plannedWeightKg === null ? "未设" : `${fmtKg(set.plannedWeightKg)} kg`,
      },
      {
        label: "个人 1RM",
        value:
          mine?.baselineE1rm === null || mine?.baselineE1rm === undefined
            ? "—"
            : `${fmtKg(mine.baselineE1rm)} kg`,
      },
    ],
    pendingConfirm: setup.pendingConfirm,
  };
}

function statusProps(input: SessionViewInput, machine: SessionState): Omit<StatusPaneProps, "heartRate" | "detail"> {
  const exercise = currentExercise(machine);
  const set = currentSet(machine);
  const progress = exerciseProgress(machine, machine.exerciseIndex);
  const pills: SetPillView[] =
    exercise?.sets.map((item, index) => ({
      label: String(index + 1),
      state: setState(machine, machine.exerciseIndex, index, item),
      warmup: item.kind === "warmup",
    })) ?? [];
  const eyebrow =
    machine.phase === "rest"
      ? "组间休息"
      : machine.phase === "done"
        ? "训练结束"
        : `当前动作 · 第 ${Math.min(machine.setIndex + 1, progress.total)} / ${progress.total} 组${
            set?.kind === "warmup" ? " · 热身组" : ""
          }`;
  const timed = set !== undefined && set.seconds !== null;
  return {
    narrow: input.narrow,
    exerciseName: exercise?.name ?? "",
    eyebrow,
    pills,
    weight:
      exercise === undefined || set === undefined
        ? null
        : weightField(machine, machine.exerciseIndex, set, input.advice, exercise.name),
    reps: {
      label: timed ? "时间" : "次数",
      main: timed ? String(set?.seconds ?? "—") : set?.reps === null || set === undefined ? "—" : String(set.reps),
      unit: timed ? "秒" : "次",
      hint:
        machine.phase === "work"
          ? `预计本组 ${expectedSetSeconds(machine)} 秒`
          : timed
            ? "计时组：做满时间再完成"
            : "做组时随时可以改",
    },
    onAdjustWeight: (delta) => input.dispatch({ type: "adjustWeight", delta }),
    onAdjustReps: (delta) => input.dispatch({ type: "adjustReps", delta }),
    onSelectBasis: (id) => {
      if (exercise === undefined) {
        return;
      }
      input.dispatch({ type: "setBasis", basis: id as LoadBasis, exerciseId: exercise.id });
    },
  };
}

function editExercise(
  machine: SessionState,
  exercise: SessionExercise,
  index: number,
): EditExerciseView {
  const current = index === machine.exerciseIndex && machine.phase !== "done";
  const focusSet = current ? machine.setIndex : exercise.sets.length - 1;
  const entry = LIBRARY_BY_ID.get(exercise.id);
  const focus = exercise.sets[focusSet];
  const weight = focus?.weightKg === null || focus === undefined ? "—" : fmtKg(focus.weightKg);
  const reps =
    focus === undefined
      ? "—"
      : focus.seconds !== null
        ? `${focus.seconds}秒`
        : focus.reps === null
          ? "—"
          : String(focus.reps);
  return {
    id: exercise.id,
    index,
    name: exercise.name,
    meta: entry === undefined ? "" : `${partLabel(entry.part)} · ${equipmentLabel(entry.equipment)}`,
    setCount: exercise.sets.length,
    // 截图里卡片右侧那两个数：这里取这一张卡片「正在做的组」的重量 / 次数。
    summary: `${weight}/${reps}`,
    note: exercise.note,
    imageUrl: entry === undefined ? null : exerciseImageUrl(entry),
    sets: exercise.sets.map((set, setIndex) => ({
      index: setIndex,
      label: String(setIndex + 1),
      kind: set.kind,
      weight: set.weightKg === null ? "" : fmtKg(set.weightKg),
      reps: set.seconds !== null ? String(set.seconds) : set.reps === null ? "" : String(set.reps),
      state: setState(machine, index, setIndex, set),
      durationLabel: set.durationSec === null ? "" : `${set.durationSec} 秒`,
      difficulty: set.difficulty,
    })),
    canAddSet: exercise.sets.length < MAX_SETS_PER_EXERCISE,
    difficultySetIndex: Math.max(0, focusSet),
    current,
  };
}

export function buildSessionProps(input: SessionViewInput): SessionView {
  const machine = input.machine;
  const detailFor = (index: number | null) => detailContent(machine, index);

  if (machine === null || machine.phase === "done") {
    return {
      mode: "pick",
      narrow: input.narrow,
      origin: input.origin,
      elapsedLabel: "00:00",
      page: input.page,
      status: {
        narrow: input.narrow,
        exerciseName: "",
        eyebrow: "",
        pills: [],
        weight: null,
        reps: { label: "次数", main: "—", unit: "次", hint: "" },
      },
      edit: { narrow: input.narrow, title: "", stats: [], mediaReady: false, exercises: [] },
      stage: { kind: "done", title: "", detail: "", seconds: 0 },
      primaryLabel: "",
      skipLabel: null,
      moreItems: [],
      detailContent: detailFor,
      detailForId: detailForLibraryId,
      heartRate: {},
      library: input.library,
    };
  }

  const stats = sessionStats(machine);
  const exercise = currentExercise(machine);
  const next = primaryAction(machine);
  const canSkipSet = machine.phase === "prepare" || machine.phase === "work";
  const resting = machine.phase === "rest";
  const moreItems: MoreItemView[] = [
    { id: "skip-set", label: "跳过当前组", disabled: !canSkipSet },
    { id: "rest-15", label: "延长休息 15 秒", disabled: !resting },
    { id: "rest-30", label: "延长休息 30 秒", disabled: !resting },
    { id: "rest-60", label: "延长休息 60 秒", disabled: !resting },
    { id: "extra-set", label: "再加一组", disabled: exercise === undefined },
    {
      id: "redo-last",
      label: "上一组（重做）",
      disabled: exercise?.sets.some((set) => set.done) !== true,
    },
    { id: "finish", label: "结束训练", danger: true },
  ];

  return {
    mode: "run",
    narrow: input.narrow,
    origin: input.origin,
    elapsedLabel: formatElapsed(machine.elapsedSec),
    onMinimize: input.onMinimize,
    onFinish: input.onFinish,
    page: input.page,
    onPageChange: input.onPageChange,
    status: statusProps(input, machine),
    edit: {
      narrow: input.narrow,
      title: machine.title,
      stats: [
        { label: "组", value: `${stats.doneSets}/${stats.totalSets}` },
        { label: "动作", value: `${stats.doneExercises}/${stats.totalExercises}` },
        { label: "容量 (kg)", value: String(stats.volumeKg) },
      ],
      mediaReady: input.library.mediaReady,
      exercises: machine.exercises.map((item, index) => editExercise(machine, item, index)),
      onTitleChange: (title) => input.dispatch({ type: "setTitle", title }),
      onNoteChange: (exerciseIndex, note) =>
        input.dispatch({ type: "setNote", exerciseIndex, note }),
      onWeightChange: (exerciseIndex, setIndex, text) =>
        input.dispatch({
          type: "setWeight",
          kg: text.trim().length === 0 ? null : Number.parseFloat(text),
          exerciseIndex,
          setIndex,
        }),
      onRepsChange: (exerciseIndex, setIndex, text) =>
        input.dispatch({
          type: "setReps",
          reps: text.trim().length === 0 ? null : Number.parseFloat(text),
          exerciseIndex,
          setIndex,
        }),
      onToggleDone: (exerciseIndex, setIndex, done) =>
        input.dispatch({ type: "setDone", done, exerciseIndex, setIndex }),
      onSetKind: (exerciseIndex, setIndex, kind) =>
        input.dispatch({ type: "setKind", kind, exerciseIndex, setIndex }),
      onDifficulty: (exerciseIndex, setIndex, difficulty) =>
        input.dispatch({ type: "setDifficulty", difficulty, exerciseIndex, setIndex }),
      onAddSet: (exerciseIndex) => input.dispatch({ type: "addSet", exerciseIndex }),
      onMove: (from, to) => input.dispatch({ type: "moveExercise", from, to }),
    },
    stage: stage(machine),
    primaryLabel: next.label,
    skipLabel: skipLabel(machine),
    onPrimary: () => input.dispatch(next.action),
    onSkip: () => input.dispatch({ type: "skipSet" }),
    moreItems,
    onMore: (id) => {
      switch (id) {
        case "skip-set":
          input.dispatch({ type: "skipSet" });
          break;
        case "rest-15":
          input.dispatch({ type: "addRest", seconds: 15 });
          break;
        case "rest-30":
          input.dispatch({ type: "addRest", seconds: 30 });
          break;
        case "rest-60":
          input.dispatch({ type: "addRest", seconds: 60 });
          break;
        case "extra-set":
          if (exercise !== undefined) {
            input.dispatch({ type: "addSet", exerciseIndex: machine.exerciseIndex });
          }
          break;
        case "redo-last":
          input.dispatch({ type: "redoLast" });
          break;
        case "finish":
          input.onFinish?.();
          break;
        default:
          break;
      }
    },
    detailContent: detailFor,
    detailForId: detailForLibraryId,
    heartRate: {},
    library: input.library,
  };
}

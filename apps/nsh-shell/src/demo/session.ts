// 沉浸页的视图模型：把状态机 + 口径 + 动作库 + 宿主建议投成 `SessionPageProps`。
//
// 这里不做业务判断，只做形状转换：阶段文案、读法徽标、四个参考值、编辑页的每一行
// 都从已有的真值算出来。页面拿到的是纯展示数据加回调。

import { EXERCISE_LIBRARY } from "../data/exercises";
import type { LibraryExercise } from "../data/exercises";
import { equipmentLabel, partLabel, targetLabel } from "../data/exerciseLabels";
import {
  LIBRARY_ALL_PART,
  LIBRARY_ALL_PART_ID,
  LIBRARY_PARTS,
  filterLibrary,
  groupByEquipment,
  libraryEntry,
  matchedAlias,
} from "../data/exerciseLibrary";
import { exerciseGifUrl, exerciseImageUrl } from "../data/exerciseMedia";
import { LOAD_CHIP_LABELS, basisAlternatives, fmtKg, readLoad } from "../lib/loadBasis";
import type { LoadBasis } from "../lib/loadBasis";
import { solvePlates } from "../lib/plates";
import type { SessionCueView } from "../lib/sessionCue";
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
  prescribeNextSet,
  primaryAction,
  sessionStats,
  skipLabel,
  stage,
  restPreview,
} from "../lib/sessionMachine";
import type { SessionAction, SessionExercise, SessionSet, SessionState } from "../lib/sessionMachine";
import type { EditExerciseView, EditSetRowView } from "../pages/session/EditPane";
import type {
  ExerciseLibraryViewProps,
  LibraryCardView,
  LibrarySectionView,
} from "../pages/session/ExerciseLibraryView";
import type { ExerciseDetailViewProps } from "../pages/session/ExerciseDetailView";
import type { RestCardView, SetPillView, StatusPaneProps, WeightFieldView } from "../pages/session/StatusPane";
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
  /**
   * 这条建议有多可信：`measured` 有本动作历史，`transferred` 靠同类外推。
   *
   * 界面必须区分：外推值写成「建议」会让人以为有实测依据。
   */
  readonly confidence: "measured" | "transferred" | "first";
  /** 外推时借用了哪个动作 */
  readonly transferFrom: string | null;
}

export interface SessionLibraryInput {
  readonly query: string;
  readonly part: string;
  readonly muscle: string | null;
  /** 这一场里已有的动作库 id（自选：已选；训练中：状态机里的动作） */
  readonly chosen: readonly { id: string; name?: string }[];
  /** 训练中：已经加入的动作不能再加 */
  readonly locked: boolean;
  /**
   * 这一屏是为谁挑动作：`session` = 这一场训练，`course` = 一门课程草稿。
   * 只影响措辞（「这一场已有」/「这门课已有」），不影响行为。缺省按训练算。
   */
  readonly context?: "session" | "course";
  readonly mediaReady: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onSelectPart: (part: string) => void;
  readonly onSelectMuscle: (muscle: string | null) => void;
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
  /** 心率视图的内容（开关由 `SessionPage` 注入）。 */
  readonly heartRate?: SessionView["heartRate"];
  /** 休息结束 / 下一组的全屏提示（壳里按转换事件发 id）。 */
  readonly cue?: SessionCueView | null;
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

/**
 * 懒加载的「动作说明」表（id → 中文步骤）。
 *
 * 启动期不加载（见 `src/lib/exerciseInstructions.ts`）：第一次打开动作详情时才动态
 * import `data/exerciseInstructions.ts` 并注入这里。未加载时详情只是暂时没有步骤。
 */
let EXERCISE_INSTRUCTIONS: Readonly<Record<string, readonly string[]>> = {};

/** 注入已加载的动作说明（由 `src/lib/exerciseInstructions.ts` 在 import 完成后调用）。 */
export function setExerciseInstructions(map: Readonly<Record<string, readonly string[]>>): void {
  EXERCISE_INSTRUCTIONS = map;
}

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
    instructions: EXERCISE_INSTRUCTIONS[entry.id] ?? [],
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

/** 动作库里按 id 取详情（动作库卡片的「查看要点」）。 */
function detailForLibraryId(id: string): DetailContent {
  return detailFromLibrary(libraryEntry(id), "");
}

function libraryCard(
  entry: LibraryExercise,
  chosen: boolean,
  locked: boolean,
  /** 课程草稿里说「这门课」，训练里说「这一场」 */
  noun: string,
  /** 这次搜索靠哪个口语别名命中的；不是别名命中就是 null */
  matchedAliasTerm: string | null = null,
): LibraryCardView {
  return {
    id: entry.id,
    name: entry.name,
    nameEn: entry.name_en,
    meta: `${partLabel(entry.part)} · ${equipmentLabel(entry.equipment)}`,
    prescription: `${DEFAULT_SET_PLAN.warmup + DEFAULT_SET_PLAN.work} 组`,
    imageUrl: exerciseImageUrl(entry),
    gifUrl: exerciseGifUrl(entry),
    chosen,
    locked: locked && chosen,
    lockedLabel: `${entry.name} 已经在${noun}里`,
    matchedAlias: matchedAliasTerm,
  };
}

export function buildLibraryProps(lib: SessionLibraryInput): ExerciseLibraryViewProps {
  const running = lib.locked;
  /** 草稿（课程）里的措辞不能说「这一场」：那里根本没有「场」。 */
  const course = lib.context === "course";
  const part =
    lib.part === LIBRARY_ALL_PART_ID
      ? LIBRARY_ALL_PART
      : (LIBRARY_PARTS.find((item) => item.id === lib.part) ?? LIBRARY_PARTS[0]);
  const chosen = new Set(lib.chosen.map((item) => item.id));
  // 按加入顺序展示；历史训练或课程中的自建动作也要保留。
  const selected = lib.chosen.map(({ id, name }) => {
    const entry = libraryEntry(id);
    if (entry) return libraryCard(entry, true, running, course ? "这门课" : "这一场");
    return {
      id, name: name || id, meta: "自建动作", imageUrl: null,
      locked: running, lockedLabel: "已添加", custom: true,
    };
  });
  const searching = lib.query.trim().length > 0;
  // 搜索永远跨部位：左栏同步选中「全部」，不让用户误以为结果只来自当前部位。
  const effectivePart = searching ? LIBRARY_ALL_PART : part;
  const effectiveMuscle = searching ? null : lib.muscle;
  const items = filterLibrary({ part: effectivePart.id, muscle: effectiveMuscle, query: lib.query });
  const cards = (entries: readonly LibraryExercise[]): LibraryCardView[] =>
    entries.map((entry) =>
      libraryCard(
        entry,
        chosen.has(entry.id),
        lib.locked,
        course ? "这门课" : "这一场",
        // 只有「官方名搜不到、靠别名命中」时才给提示（见 `matchedAlias`）。
        searching ? matchedAlias(entry, lib.query) : null,
      ),
    );
  const sections: LibrarySectionView[] = groupByEquipment(items).map((section) => ({
    id: section.id,
    title: section.title,
    // 一行放几张由视图按可用宽度算（卡片有 max-width，宽窗口自动 3/4/5 张）：
    // 数据层只管「这个器械下有哪些卡」，不替界面决定分栏。
    items: cards(section.items),
  }));
  const countLabel = searching
    ? `搜索「${lib.query.trim()}」· ${items.length} 个动作`
    : `${part.label}${effectiveMuscle === null ? "" : ` · ${targetLabel(effectiveMuscle)}`} · ${items.length} 个动作`;
  return {
    title: running ? "添加动作" : "自选动作",
    context: lib.context,
    query: lib.query,
    onQueryChange: lib.onQueryChange,
    // 左栏是「全部 + 部位 → 肌群」折叠树：肌群跟着部位一起投出去，视图不再单独拿一份。
    parts: [LIBRARY_ALL_PART, ...LIBRARY_PARTS].map((item) => ({
      id: item.id,
      label: item.label,
      count: item.count,
      muscles: item.muscles,
    })),
    partId: effectivePart.id,
    onSelectPart: lib.onSelectPart,
    muscleId: effectiveMuscle,
    onSelectMuscle: lib.onSelectMuscle,
    countLabel,
    selected,
    sections,
    emptyHint: "没有匹配的动作，换个词试试。",
    mediaReady: lib.mediaReady,
    onToggle: lib.onToggle,
    summaryLabel: running
      ? course
        ? `这门课已有 ${selected.length} 个动作`
        : `这一场已有 ${selected.length} 个动作`
      : `已选 ${selected.length} 个动作`,
    primaryLabel: running ? "完成" : "开始训练",
    primaryDisabled: !running && selected.length === 0,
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
        // 外推值不叫「建议」：没有本动作历史时，它只是同肌群动作的换算结果。
        label: mine?.confidence === "transferred" ? "参考重量" : "建议重量",
        value:
          mine?.suggestedWeight === null || mine?.suggestedWeight === undefined
            ? "—"
            : `${fmtKg(mine.suggestedWeight)} kg`,
      },
      ...(mine?.confidence === "transferred" && mine.transferFrom !== null
        ? [
            {
              label: "外推自",
              value: mine.transferFrom,
            },
          ]
        : []),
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

/**
 * 组间休息时顶掉「重量 / 次数」两张卡的内容：倒计时 + 下一组的建议。
 *
 * 休息期间机器还停在刚做完的那一组，下一组由 `restPreview()` 往后看一格算出来；
 * 计划重量优先，没填就用宿主的建议（同动作才有建议，跨动作只显示计划值）。
 */
/**
 * 休息卡上那句「为什么下一组是这个重量」。
 *
 * 只在**真的改过**的时候出现（自动改过 = 下一组重量与上一组不同）。
 * 没改动时保持安静——每次休息都冒一行解释会变成噪音。
 */
function coachNote(machine: SessionState): string {
  const exercise = currentExercise(machine);
  if (exercise === undefined) {
    return "";
  }
  // 找出刚做完的那一组：从当前下标往前找第一个 done 的实做组。
  // 从当前下标往前找**最近**做完的那一组：找第一个会把热身的结论拿出来用。
  let doneIndex = -1;
  for (let index = Math.min(machine.setIndex, exercise.sets.length) - 1; index >= 0; index -= 1) {
    const candidate = exercise.sets[index];
    if (candidate !== undefined && candidate.done && candidate.kind === "work") {
      doneIndex = index;
      break;
    }
  }
  const completed = doneIndex < 0 ? undefined : exercise.sets[doneIndex];
  const next = exercise.sets[machine.setIndex];
  if (completed === undefined || next === undefined || next.kind !== "work") {
    return "";
  }
  if (completed.weightKg === null || next.weightKg === null) {
    return "";
  }
  if (completed.weightKg === next.weightKg) {
    return "";
  }
  const step = loadSetupFor(machine, machine.exerciseIndex).step;
  return prescribeNextSet(completed, step > 0 ? step : 2.5, completed.reps ?? 8).reason;
}

function restCardView(
  machine: SessionState,
  advice: SessionAdviceView | null,
): RestCardView | null {
  const preview = restPreview(machine);
  if (preview === null) {
    return null;
  }
  const left = Math.max(0, preview.left);
  const clock = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : String(left);
  if (preview.state === "done") {
    return {
      left,
      clock,
      finished: true,
      nextExerciseName: "",
      nextSetLabel: "",
      nextWeight: null,
      nextReps: "",
      nextKindLabel: "",
      nextNote: "",
    };
  }
  const same = advice !== null && advice.name === preview.nextExerciseName ? advice : null;
  const kg = preview.nextWeightKg ?? same?.suggestedWeight ?? null;
  const reps = preview.nextReps ?? same?.suggestedReps ?? null;
  return {
    left,
    clock,
    finished: false,
    nextExerciseName: preview.nextExerciseName,
    nextSetLabel: `第 ${preview.nextSetIndex + 1} / ${preview.nextSetCount} 组`,
    nextWeight: kg === null ? null : `${fmtKg(kg)} kg`,
    nextReps: preview.nextSeconds !== null ? `${preview.nextSeconds} 秒` : reps === null ? "—" : `${reps} 次`,
    nextKindLabel: preview.nextKind === "warmup" ? "热身组" : "实做组",
    // 自适应依据：只有下一组是实做组、且上一组有结论时才有意义。
    nextNote: coachNote(machine),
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
    rest: restCardView(machine, input.advice),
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

/**
 * 课程编辑页（或任何「还没开练」的草稿）里的一张卡片。
 *
 * 与训练中的 `editExercise` 只差「哪一组正在做」：草稿里每一行都是待做（pending），
 * 没有难度、没有用时。抽出来是为了让课程编辑页**复用同一个 EditPane**——两处各画
 * 一套卡片，改一次版式就要改两个地方。
 */
export function pendingEditRows(exercises: readonly SessionExercise[]): EditExerciseView[] {
  return exercises.map((exercise, index) => {
    const entry = LIBRARY_BY_ID.get(exercise.id);
    const focus = exercise.sets[exercise.sets.length - 1];
    const weight = focus === undefined || focus.weightKg === null ? "—" : fmtKg(focus.weightKg);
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
      summary: `${weight}/${reps}`,
      note: exercise.note,
      imageUrl: entry === undefined ? null : exerciseImageUrl(entry),
      sets: exercise.sets.map((set, setIndex) => ({
        index: setIndex,
        label: String(setIndex + 1),
        kind: set.kind,
        weight: set.weightKg === null ? "" : fmtKg(set.weightKg),
        reps: set.seconds !== null ? String(set.seconds) : set.reps === null ? "" : String(set.reps),
        state: "pending" as const,
        durationLabel: "",
        difficulty: null,
      })),
      canAddSet: exercise.sets.length < MAX_SETS_PER_EXERCISE,
      difficultySetIndex: Math.max(0, exercise.sets.length - 1),
      current: false,
    };
  });
}

export function buildSessionProps(input: SessionViewInput): SessionView {
  const machine = input.machine;
  const detailFor = (index: number | null) => detailContent(machine, index);

  if (machine === null || machine.phase === "done") {
    return {
      mode: "pick",
      onMinimize: input.onMinimize,
      narrow: input.narrow,
      origin: input.origin,
      elapsedLabel: "00:00",
      page: input.page,
      status: {
        narrow: input.narrow,
        exerciseName: "",
        eyebrow: "",
        pills: [],
        rest: null,
        weight: null,
        reps: { label: "次数", main: "—", unit: "次", hint: "" },
      },
      edit: { narrow: input.narrow, title: "", stats: [], mediaReady: false, exercises: [] },
      stage: { kind: "done", title: "", detail: "", seconds: 0, beatsDone: 0, beatsTotal: 0 },
      cue: null,
      primaryLabel: "",
      skipLabel: null,
      moreItems: [],
      detailContent: detailFor,
      detailForId: detailForLibraryId,
      heartRate: input.heartRate ?? {},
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
    cue: input.cue ?? null,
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
    heartRate: input.heartRate ?? {},
    library: input.library,
  };
}

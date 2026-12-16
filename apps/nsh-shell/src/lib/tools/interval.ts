// 组间/热身循环器纯状态机。
//
// 不 import `nsh`、不读时钟、不访问 DOM；可直接被 `node --test` 加载。
// 会话状态不可变：start/pause/resume/skip/tick 都返回新会话（tick 同时返回事件）。
// 时间口径：暂停期间不计入当前步骤/总进度；tick 内部用墙钟差推进并夹取，
// 时间倒退不会回退进度；非法输入原样返回/返回空事件。

export type IntervalStepType = "warmup" | "work" | "rest" | "cooldown";

export type IntervalStatus = "idle" | "running" | "paused" | "finished";

/** 计划中的一步（可带自定义名称）。 */
export interface IntervalStepInput {
  readonly type: IntervalStepType;
  readonly durationSec: number;
  readonly label?: string;
}

/** 可重复块：例如 `repeat: 8, steps: [work 20s, rest 10s]`。 */
export interface IntervalBlock {
  readonly repeat: number;
  readonly steps: readonly IntervalStepInput[];
}

/** 训练计划：按块顺序展开为线性步骤序列。 */
export interface IntervalPlan {
  readonly id: string;
  readonly name: string;
  readonly blocks: readonly IntervalBlock[];
}

/** 展开后的单步（附带轮次信息）。 */
export interface ResolvedIntervalStep {
  readonly index: number;
  readonly type: IntervalStepType;
  readonly label: string;
  readonly durationSec: number;
  /** 当前步骤所在块的第几轮（1-based）。 */
  readonly round: number;
  /** 当前步骤所在块的总轮数。 */
  readonly rounds: number;
  readonly blockIndex: number;
}

/** 会话状态（不可变）。 */
export interface IntervalSession {
  readonly plan: IntervalPlan;
  readonly steps: readonly ResolvedIntervalStep[];
  readonly status: IntervalStatus;
  readonly stepIndex: number;
  /** 当前步骤在锚点时刻已经进行的毫秒数（不含暂停）。 */
  readonly stepElapsedMs: number;
  /** 锚点墙钟时间（毫秒）：running 时为时间基准。 */
  readonly anchorMs: number;
  /** 当前步骤已触发的倒计时位图：bit0=3 秒、bit1=2 秒、bit2=1 秒。 */
  readonly countdownMask: number;
}

/** tick 事件：可用于驱动提示音/语音/震动。 */
export type IntervalEvent =
  | {
      readonly type: "StepChanged";
      readonly atMs: number;
      readonly stepIndex: number;
      readonly stepType: IntervalStepType;
      readonly label: string;
      readonly round: number;
      readonly rounds: number;
    }
  | {
      readonly type: "Countdown3";
      readonly atMs: number;
      readonly stepIndex: number;
      readonly secondsLeft: 3 | 2 | 1;
    }
  | {
      readonly type: "Finished";
      readonly atMs: number;
    };

export interface TickResult {
  readonly session: IntervalSession;
  readonly events: readonly IntervalEvent[];
}

export interface IntervalStepSnapshot {
  readonly index: number;
  readonly totalSteps: number;
  readonly type: IntervalStepType;
  readonly label: string;
  readonly durationSec: number;
  readonly elapsedSec: number;
  readonly remainingSec: number;
  readonly round: number;
  readonly rounds: number;
  readonly status: IntervalStatus;
}

export interface IntervalTotalProgress {
  readonly elapsedSec: number;
  readonly totalSec: number;
  readonly remainingSec: number;
  /** 0–100，保留 1 位小数。 */
  readonly percent: number;
  readonly status: IntervalStatus;
}

const DEFAULT_LABELS: Readonly<Record<IntervalStepType, string>> = {
  warmup: "热身",
  work: "训练",
  rest: "休息",
  cooldown: "放松",
};

const MAX_STEP_DURATION_SEC = 86_400;
const MAX_TOTAL_STEPS = 2_000;

function isStepType(value: unknown): value is IntervalStepType {
  return value === "warmup" || value === "work" || value === "rest" || value === "cooldown";
}

/**
 * 校验并展开计划；任何非法值（空块、非正时长、非法重复次数、总步数超限）返回 null。
 */
export function resolveIntervalPlan(plan: IntervalPlan | null | undefined): ResolvedIntervalStep[] | null {
  if (plan === null || plan === undefined || typeof plan !== "object") return null;
  if (!Array.isArray(plan.blocks) || plan.blocks.length === 0) return null;

  const resolved: ResolvedIntervalStep[] = [];
  for (let blockIndex = 0; blockIndex < plan.blocks.length; blockIndex += 1) {
    const block = plan.blocks[blockIndex];
    if (block === null || typeof block !== "object") return null;
    const repeat = block.repeat;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 999) return null;
    if (!Array.isArray(block.steps) || block.steps.length === 0) return null;

    for (let round = 1; round <= repeat; round += 1) {
      for (const rawStep of block.steps) {
        if (rawStep === null || typeof rawStep !== "object") return null;
        const stepType = rawStep.type;
        if (!isStepType(stepType)) return null;
        const durationSec = rawStep.durationSec;
        if (
          typeof durationSec !== "number" ||
          !Number.isFinite(durationSec) ||
          durationSec <= 0 ||
          durationSec > MAX_STEP_DURATION_SEC
        ) {
          return null;
        }
        if (resolved.length >= MAX_TOTAL_STEPS) return null;
        const customLabel =
          typeof rawStep.label === "string" && rawStep.label.trim().length > 0
            ? rawStep.label.trim()
            : null;
        resolved.push({
          index: resolved.length,
          type: stepType,
          label: customLabel ?? DEFAULT_LABELS[stepType],
          durationSec,
          round,
          rounds: repeat,
          blockIndex,
        });
      }
    }
  }
  return resolved.length > 0 ? resolved : null;
}

/** 校验并创建自定义计划；非法输入返回 null。 */
export function createIntervalPlan(input: {
  readonly id?: string;
  readonly name?: string;
  readonly blocks: readonly IntervalBlock[];
} | null | undefined): IntervalPlan | null {
  if (input === null || input === undefined || typeof input !== "object") return null;
  const id = typeof input.id === "string" && input.id.trim().length > 0 ? input.id.trim() : "custom";
  const name =
    typeof input.name === "string" && input.name.trim().length > 0 ? input.name.trim() : "自定义训练";
  const candidate: IntervalPlan = { id, name, blocks: input.blocks };
  return resolveIntervalPlan(candidate) === null ? null : candidate;
}

function positiveDuration(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > MAX_STEP_DURATION_SEC) {
    return fallback;
  }
  return value;
}

function validRounds(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 99) {
    return fallback;
  }
  return value;
}

/**
 * 热身循环：热身 300s -> (work 30s + rest 30s) × 5（默认）。
 */
export function warmupCircuitPlan(options?: {
  readonly warmupSec?: number;
  readonly workSec?: number;
  readonly restSec?: number;
  readonly rounds?: number;
} | null): IntervalPlan {
  const opts: {
    readonly warmupSec?: number;
    readonly workSec?: number;
    readonly restSec?: number;
    readonly rounds?: number;
  } = options !== null && options !== undefined && typeof options === "object" ? options : {};
  const warmupSec = positiveDuration(opts.warmupSec, 300);
  const workSec = positiveDuration(opts.workSec, 30);
  const restSec = positiveDuration(opts.restSec, 30);
  const rounds = validRounds(opts.rounds, 5);
  return {
    id: "warmup-circuit",
    name: "热身循环",
    blocks: [
      { repeat: 1, steps: [{ type: "warmup", durationSec: warmupSec, label: "热身" }] },
      {
        repeat: rounds,
        steps: [
          { type: "work", durationSec: workSec, label: "训练" },
          { type: "rest", durationSec: restSec, label: "休息" },
        ],
      },
    ],
  };
}

/**
 * 跑步间歇：热身 300s -> (快跑 60s + 慢走 120s) × 6 -> 放松 180s（默认）。
 */
export function runningIntervalPlan(options?: {
  readonly warmupSec?: number;
  readonly workSec?: number;
  readonly restSec?: number;
  readonly rounds?: number;
  readonly cooldownSec?: number;
} | null): IntervalPlan {
  const opts: {
    readonly warmupSec?: number;
    readonly workSec?: number;
    readonly restSec?: number;
    readonly rounds?: number;
    readonly cooldownSec?: number;
  } = options !== null && options !== undefined && typeof options === "object" ? options : {};
  const warmupSec = positiveDuration(opts.warmupSec, 300);
  const workSec = positiveDuration(opts.workSec, 60);
  const restSec = positiveDuration(opts.restSec, 120);
  const rounds = validRounds(opts.rounds, 6);
  const cooldownSec = positiveDuration(opts.cooldownSec, 180);
  return {
    id: "running-intervals",
    name: "跑步间歇",
    blocks: [
      { repeat: 1, steps: [{ type: "warmup", durationSec: warmupSec, label: "热身" }] },
      {
        repeat: rounds,
        steps: [
          { type: "work", durationSec: workSec, label: "快跑" },
          { type: "rest", durationSec: restSec, label: "慢走" },
        ],
      },
      { repeat: 1, steps: [{ type: "cooldown", durationSec: cooldownSec, label: "放松" }] },
    ],
  };
}

/**
 * Tabata：热身 60s -> (高强度 20s + 休息 10s) × 8 -> 放松 60s。
 * 核心仍是经典 20/10 × 8（共 4 分钟），默认附带热身与放松。
 */
export function tabataPlan(options?: {
  readonly warmupSec?: number;
  readonly workSec?: number;
  readonly restSec?: number;
  readonly rounds?: number;
  readonly cooldownSec?: number;
} | null): IntervalPlan {
  const opts: {
    readonly warmupSec?: number;
    readonly workSec?: number;
    readonly restSec?: number;
    readonly rounds?: number;
    readonly cooldownSec?: number;
  } = options !== null && options !== undefined && typeof options === "object" ? options : {};
  const warmupSec = positiveDuration(opts.warmupSec, 60);
  const workSec = positiveDuration(opts.workSec, 20);
  const restSec = positiveDuration(opts.restSec, 10);
  const rounds = validRounds(opts.rounds, 8);
  const cooldownSec = positiveDuration(opts.cooldownSec, 60);
  return {
    id: "tabata",
    name: "Tabata",
    blocks: [
      { repeat: 1, steps: [{ type: "warmup", durationSec: warmupSec, label: "热身" }] },
      {
        repeat: rounds,
        steps: [
          { type: "work", durationSec: workSec, label: "高强度" },
          { type: "rest", durationSec: restSec, label: "休息" },
        ],
      },
      { repeat: 1, steps: [{ type: "cooldown", durationSec: cooldownSec, label: "放松" }] },
    ],
  };
}

/** 组间休息：单步 rest 计时，默认 90 秒，可自定义秒数/轮数/名称。 */
export function restBetweenSetsPlan(options?: {
  readonly seconds?: number;
  readonly rounds?: number;
  readonly label?: string;
} | null): IntervalPlan {
  const opts: {
    readonly seconds?: number;
    readonly rounds?: number;
    readonly label?: string;
  } = options !== null && options !== undefined && typeof options === "object" ? options : {};
  const seconds = positiveDuration(opts.seconds, 90);
  const rounds = validRounds(opts.rounds, 1);
  const label =
    typeof opts.label === "string" && opts.label.trim().length > 0 ? opts.label.trim() : "组间休息";
  return {
    id: "rest-between-sets",
    name: "组间休息",
    blocks: [{ repeat: rounds, steps: [{ type: "rest", durationSec: seconds, label }] }],
  };
}

/** 内置预设（默认参数）。 */
export const INTERVAL_PRESETS: readonly IntervalPlan[] = [
  warmupCircuitPlan(),
  runningIntervalPlan(),
  tabataPlan(),
  restBetweenSetsPlan(),
];

/** 创建会话（idle 状态）；计划非法返回 null。 */
export function createIntervalSession(
  plan: IntervalPlan,
  nowMs = 0,
): IntervalSession | null {
  const steps = resolveIntervalPlan(plan);
  if (steps === null) return null;
  return {
    plan,
    steps,
    status: "idle",
    stepIndex: 0,
    stepElapsedMs: 0,
    anchorMs: typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : 0,
    countdownMask: 0,
  };
}

function isValidSession(session: IntervalSession | null | undefined): session is IntervalSession {
  return (
    session !== null &&
    session !== undefined &&
    typeof session === "object" &&
    Array.isArray(session.steps) &&
    session.steps.length > 0 &&
    typeof session.stepIndex === "number" &&
    Number.isInteger(session.stepIndex) &&
    session.stepIndex >= 0 &&
    session.stepIndex < session.steps.length
  );
}

function stepDurationMs(session: IntervalSession, index: number): number {
  return session.steps[index].durationSec * 1_000;
}

function liveStepElapsedMs(session: IntervalSession, nowMs?: number): number {
  const index = Math.min(session.steps.length - 1, Math.max(0, session.stepIndex));
  const durMs = stepDurationMs(session, index);
  let elapsed = Number.isFinite(session.stepElapsedMs) ? session.stepElapsedMs : 0;
  if (
    session.status === "running" &&
    typeof nowMs === "number" &&
    Number.isFinite(nowMs) &&
    Number.isFinite(session.anchorMs) &&
    nowMs > session.anchorMs
  ) {
    elapsed += nowMs - session.anchorMs;
  }
  return Math.max(0, Math.min(durMs, elapsed));
}

/**
 * 开始会话：idle/finished 从头开始；paused 等价于恢复；running 或非法时间原样返回。
 */
export function start(session: IntervalSession, nowMs: number): IntervalSession {
  if (!isValidSession(session)) return session;
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return session;
  if (session.status === "running") return session;
  if (session.status === "paused") {
    return { ...session, status: "running", anchorMs: nowMs };
  }
  return {
    ...session,
    status: "running",
    stepIndex: 0,
    stepElapsedMs: 0,
    anchorMs: nowMs,
    countdownMask: 0,
  };
}

/** 暂停：把当前步骤实时进度固化下来，暂停期间不计时；非法时间原样返回。 */
export function pause(session: IntervalSession, nowMs: number): IntervalSession {
  if (!isValidSession(session)) return session;
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return session;
  if (session.status !== "running") return session;
  // 先处理暂停期间可能跨过的步骤边界（不向外抛事件），再固化为 paused。
  const advanced = tick(session, nowMs).session;
  if (advanced.status !== "running") return advanced;
  return { ...advanced, status: "paused" };
}

/** 恢复：从暂停时的进度继续，暂停时长不计入；非法时间原样返回。 */
export function resume(session: IntervalSession, nowMs: number): IntervalSession {
  if (!isValidSession(session)) return session;
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return session;
  if (session.status !== "paused") return session;
  return { ...session, status: "running", anchorMs: nowMs };
}

/**
 * 跳过当前步骤：进入下一步并从头计时；若跳过的是最后一步则直接完成。
 * 状态（running/paused）保持不变；idle/finished 或非法时间原样返回。
 */
export function skip(session: IntervalSession, nowMs: number): IntervalSession {
  if (!isValidSession(session)) return session;
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return session;
  if (session.status === "idle" || session.status === "finished") return session;

  const lastIndex = session.steps.length - 1;
  const nextIndex = session.stepIndex + 1;
  if (nextIndex > lastIndex) {
    return {
      ...session,
      status: "finished",
      stepIndex: lastIndex,
      stepElapsedMs: stepDurationMs(session, lastIndex),
      anchorMs: nowMs,
      countdownMask: 0,
    };
  }
  return {
    ...session,
    stepIndex: nextIndex,
    stepElapsedMs: 0,
    anchorMs: nowMs,
    countdownMask: 0,
  };
}

function emitCountdowns(
  mask: number,
  step: ResolvedIntervalStep,
  stepIndex: number,
  baseWallMs: number,
  baseElapsedMs: number,
  fromElapsedMs: number,
  toElapsedMs: number,
  events: IntervalEvent[],
): number {
  const durMs = step.durationSec * 1_000;
  // 不超过 3 秒的短步骤只播报步骤切换，不再叠 3-2-1 倒计时提示音。
  if (durMs <= 3_000) return mask;
  let nextMask = mask;
  const thresholds: readonly (readonly [3 | 2 | 1, number])[] = [
    [3, 1],
    [2, 2],
    [1, 4],
  ];
  for (const [secondsLeft, bit] of thresholds) {
    if ((nextMask & bit) !== 0) continue;
    const threshold = durMs - secondsLeft * 1_000;
    if (threshold <= 0 || threshold >= durMs) continue;
    if (fromElapsedMs < threshold && toElapsedMs >= threshold) {
      const atMs = baseWallMs + (threshold - baseElapsedMs);
      events.push({ type: "Countdown3", atMs, stepIndex, secondsLeft });
      nextMask |= bit;
    }
  }
  return nextMask;
}

/**
 * 推进时钟到 `nowMs`：处理步骤切换、最后 3 秒倒计时与完成事件。
 *
 * - 非 running、非法时间返回空事件；
 * - 时间倒退（nowMs < anchorMs）不扣时间，仅把锚点改到 nowMs 等待后续推进；
 * - 返回的事件按时间顺序排列（同一时刻先倒计时事件、再 StepChanged）。
 */
export function tick(session: IntervalSession, nowMs: number): TickResult {
  if (!isValidSession(session)) return { session, events: [] };
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
    return { session, events: [] };
  }
  if (session.status !== "running") return { session, events: [] };
  if (nowMs < session.anchorMs) {
    return { session: { ...session, anchorMs: nowMs }, events: [] };
  }

  let index = session.stepIndex;
  let elapsed = Math.max(0, Math.min(session.stepElapsedMs, stepDurationMs(session, index)));
  let wall = session.anchorMs;
  let mask = session.countdownMask;
  const targetWall = nowMs;
  const events: IntervalEvent[] = [];
  let finished = false;

  while (true) {
    const step = session.steps[index];
    const durMs = step.durationSec * 1_000;
    if (elapsed > durMs) elapsed = durMs;
    const remainingMs = durMs - elapsed;
    const available = targetWall - wall;

    if (available < remainingMs) {
      const newElapsed = elapsed + Math.max(0, available);
      mask = emitCountdowns(mask, step, index, wall, elapsed, elapsed, newElapsed, events);
      elapsed = newElapsed;
      wall = targetWall;
      break;
    }

    // 到达当前步骤末尾（可能跨过多个步骤）。
    const stepEndWall = wall + remainingMs;
    mask = emitCountdowns(mask, step, index, wall, elapsed, elapsed, durMs, events);
    wall = stepEndWall;
    elapsed = durMs;

    if (index >= session.steps.length - 1) {
      events.push({ type: "Finished", atMs: stepEndWall });
      finished = true;
      break;
    }

    index += 1;
    elapsed = 0;
    mask = 0;
    const nextStep = session.steps[index];
    events.push({
      type: "StepChanged",
      atMs: stepEndWall,
      stepIndex: index,
      stepType: nextStep.type,
      label: nextStep.label,
      round: nextStep.round,
      rounds: nextStep.rounds,
    });
  }

  return {
    session: {
      ...session,
      status: finished ? "finished" : "running",
      stepIndex: index,
      stepElapsedMs: elapsed,
      anchorMs: wall,
      countdownMask: mask,
    },
    events,
  };
}

/** 查询当前步骤快照（可传入 `nowMs` 获取运行中的实时进度）。 */
export function currentStep(
  session: IntervalSession,
  nowMs?: number,
): IntervalStepSnapshot | null {
  if (!isValidSession(session)) return null;
  const index = Math.min(session.steps.length - 1, Math.max(0, session.stepIndex));
  const step = session.steps[index];
  const durMs = step.durationSec * 1_000;
  const elapsedMs = liveStepElapsedMs(session, nowMs);
  const remainingMs = Math.max(0, durMs - elapsedMs);
  const elapsedSec = Math.min(step.durationSec, Math.floor((elapsedMs + 1e-6) / 1_000));
  const remainingSec = remainingMs <= 1e-6 ? 0 : Math.max(0, Math.ceil((remainingMs - 1e-6) / 1_000));
  return {
    index,
    totalSteps: session.steps.length,
    type: step.type,
    label: step.label,
    durationSec: step.durationSec,
    elapsedSec,
    remainingSec,
    round: step.round,
    rounds: step.rounds,
    status: session.status,
  };
}

/** 当前步骤剩余秒数（向上取整）；结束/非法会话返回 0。 */
export function remainingSeconds(session: IntervalSession, nowMs?: number): number {
  return currentStep(session, nowMs)?.remainingSec ?? 0;
}

/** 当前轮次进度；非法会话返回 null。 */
export function roundProgress(
  session: IntervalSession,
  nowMs?: number,
): { readonly round: number; readonly rounds: number } | null {
  const snap = currentStep(session, nowMs);
  return snap === null ? null : { round: snap.round, rounds: snap.rounds };
}

/** 后台排程用的循环训练提示（步骤切换与倒计时）。 */
export interface IntervalCue {
  readonly atMs: number;
  readonly kind: "accent" | "beat" | "countdown";
  readonly text: string;
}

/**
 * 生成 `[nowMs, 结束)` 内所有步骤切换与最后 3 秒倒计时提示的绝对时间；
 * 用于一次性交给 native 后台精确排程（不依赖 JS 定时器）。
 * 已触发过的当前步骤倒计时（countdownMask）不会重复生成。
 */
export function buildIntervalCues(
  session: IntervalSession,
  nowMs: number,
): IntervalCue[] {
  if (!isValidSession(session) || session.status !== "running") return [];
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return [];
  const cues: IntervalCue[] = [];
  const currentDurMs = stepDurationMs(session, session.stepIndex);
  const currentElapsed = Math.max(
    0,
    Math.min(
      currentDurMs,
      session.stepElapsedMs + Math.max(0, nowMs - session.anchorMs),
    ),
  );
  let cursor = nowMs;
  for (let i = session.stepIndex; i < session.steps.length; i += 1) {
    const step = session.steps[i];
    const durMs = step.durationSec * 1_000;
    const isCurrent = i === session.stepIndex;
    const startElapsed = isCurrent ? currentElapsed : 0;
    const remainingMs = Math.max(0, durMs - startElapsed);
    const endAt = cursor + remainingMs;
    if (!isCurrent) {
      const roundText = step.rounds > 1 ? ` · 第 ${step.round}/${step.rounds} 轮` : "";
      cues.push({
        atMs: cursor,
        kind: step.type === "rest" ? "beat" : "accent",
        text: `${step.label}${roundText}`,
      });
    }
    if (durMs > 3_000) {
      const mask = isCurrent ? session.countdownMask : 0;
      const thresholds: readonly (readonly [number, number])[] = [
        [3, 1],
        [2, 2],
        [1, 4],
      ];
      for (const [secondsLeft, bit] of thresholds) {
        if ((mask & bit) !== 0) continue;
        const at = endAt - secondsLeft * 1_000;
        if (at > nowMs + 50 && at >= cursor) {
          cues.push({ atMs: at, kind: "countdown", text: "" });
        }
      }
    }
    if (cues.length >= 500) break;
    cursor = endAt;
  }
  return cues;
}

/** 总进度（已运行/剩余/百分比）；非法会话返回 null。 */
export function totalProgress(
  session: IntervalSession,
  nowMs?: number,
): IntervalTotalProgress | null {
  if (!isValidSession(session)) return null;
  const index = Math.min(session.steps.length - 1, Math.max(0, session.stepIndex));
  let prefixMs = 0;
  let totalMs = 0;
  for (let i = 0; i < session.steps.length; i += 1) {
    const durMs = session.steps[i].durationSec * 1_000;
    totalMs += durMs;
    if (i < index) prefixMs += durMs;
  }
  const elapsedMs = Math.min(totalMs, Math.max(0, prefixMs + liveStepElapsedMs(session, nowMs)));
  const elapsedSec = Math.min(Math.floor(totalMs / 1_000), Math.floor((elapsedMs + 1e-6) / 1_000));
  const remainingIsZero = totalMs - elapsedMs <= 1e-6;
  const remainingSec = remainingIsZero
    ? 0
    : Math.max(0, Math.ceil((totalMs - elapsedMs - 1e-6) / 1_000));
  const percent = totalMs > 0 ? Math.round((elapsedMs / totalMs) * 1_000) / 10 : 0;
  return {
    elapsedSec,
    totalSec: Math.round(totalMs / 1_000),
    remainingSec,
    percent,
    status: session.status,
  };
}

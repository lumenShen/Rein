// 本机模式的番茄钟：文档、语义命令、快照与「安排专注」预览。
//
// 为什么壳里要有一份本机的番茄钟：
// - 没有任何服务器时，计时是用户点得最多的按钮，它不能只存在于演示状态里（刷新即丢）；
// - 连接服务器后这份文档会被丢弃、改以服务端锚点为准（跨设备一致性仍然只有服务端能给）；
//   在那之前，本机锚点就是唯一权威。
//
// **口径与领域层逐条对齐**（`crates/domain/src/timer.rs` 与 `focus.rs`）：
// - `skip` 四条分支：空闲 = 开始专注 / 正计时 = 收尾回空闲 / 有计划 = 按颗推进 / 无计划 = 单阶段循环；
// - 一段专注的标题用「实际 elapsed」换算分钟（`专注 25 分钟` / `专注 3 分钟（中止）`），
//   不拿配置值冒充用户做过的事；
// - 短于 1 秒的段不记账（误点两下不该在日程里留下「专注 1 分钟」）；
// - 跑满之后等待用户按键的时间不属于这段专注：段在锚点处结束。
//
// 边界：纯函数，不读系统时钟（`now` 一律由调用方传入），不碰 NSH 与存储。

import type {
  TimerConfigDto,
  TimerPlanDto,
  TimerPlanRoundDto,
  TimerSnapshot,
  TimerWriteResult,
} from "../http";

export type LocalTimerStatus = "idle" | "running" | "paused";
export type LocalTimerMode = "focus" | "short_break" | "long_break" | "count_up";

/** 一段刚结束的专注（调用方据此写一条 `rein.focus` 日程）。 */
export interface FinishedFocusSegment {
  readonly started_at_ms: number;
  readonly ended_at_ms: number;
  readonly planned_ms: number;
  /** 标题里的分钟数用实际 elapsed，不用 planned。 */
  readonly elapsed_ms: number;
  readonly complete: boolean;
}

export interface LocalTimerDoc {
  readonly revision: number;
  readonly status: LocalTimerStatus;
  readonly mode: LocalTimerMode;
  readonly config: TimerConfigDto;
  readonly cycle_index: number;
  /** 运行中的阶段起点（本地毫秒）；暂停/空闲为 `null`。 */
  readonly started_at_ms: number | null;
  /** 运行中的阶段终点；非倒计时阶段为 `null`。 */
  readonly ends_at_ms: number | null;
  /** 暂停时冻结的剩余（非正计时）。 */
  readonly remaining_ms_on_pause: number | null;
  /** 暂停时冻结的已累计（正计时）。 */
  readonly elapsed_ms_on_pause: number | null;
  readonly plan: { readonly rounds: readonly TimerPlanRoundDto[]; readonly index: number } | null;
  readonly updated_by: string | null;
}

export const MIN_RECORDED_FOCUS_MS = 1_000;
export const MIN_LAST_FOCUS_MS = 10 * 60_000;
export const MIN_BREAK_MS = 5 * 60_000;
const MAX_PLAN_ROUNDS = 24;
const FALLBACK_ROUNDS = 4;

export function defaultConfig(): TimerConfigDto {
  return {
    focus_ms: 25 * 60_000,
    short_break_ms: 5 * 60_000,
    long_break_ms: 15 * 60_000,
    cycles_before_long_break: 4,
  };
}

export function defaultTimerDoc(): LocalTimerDoc {
  return {
    revision: 0,
    status: "idle",
    mode: "focus",
    config: defaultConfig(),
    cycle_index: 0,
    started_at_ms: null,
    ends_at_ms: null,
    remaining_ms_on_pause: null,
    elapsed_ms_on_pause: null,
    plan: null,
    updated_by: null,
  };
}

function durationOf(config: TimerConfigDto, mode: LocalTimerMode): number {
  if (mode === "short_break") return Math.max(1, config.short_break_ms);
  if (mode === "long_break") return Math.max(1, config.long_break_ms);
  return Math.max(1, config.focus_ms);
}

/** 进入某个阶段（对应领域层的 `enter`）：running，锚点由 `now` 给出。 */
function enter(
  doc: LocalTimerDoc,
  mode: LocalTimerMode,
  cycleIndex: number,
  durationMs: number,
  now: number,
): LocalTimerDoc {
  return {
    ...doc,
    status: "running",
    mode,
    cycle_index: cycleIndex,
    started_at_ms: now,
    ends_at_ms: now + durationMs,
    remaining_ms_on_pause: null,
    elapsed_ms_on_pause: null,
  };
}

/** 收尾：回空闲，模式回专注，计划作废（对应领域层的 `finish_round`）。 */
function finishRound(doc: LocalTimerDoc, cycleIndex: number): LocalTimerDoc {
  return {
    ...doc,
    status: "idle",
    mode: "focus",
    cycle_index: cycleIndex,
    plan: null,
    started_at_ms: null,
    ends_at_ms: null,
    remaining_ms_on_pause: null,
    elapsed_ms_on_pause: null,
  };
}

/** 运行中（或暂停中）这一阶段的剩余毫秒；空闲与正计时返回 `null`。 */
export function remainingMs(doc: LocalTimerDoc, now: number): number | null {
  if (doc.mode === "count_up") return null;
  if (doc.status === "idle") return null;
  if (doc.status === "paused") return doc.remaining_ms_on_pause;
  return doc.ends_at_ms === null ? null : Math.max(0, doc.ends_at_ms - now);
}

/** 正计时已累计毫秒；其它模式返回 `null`。 */
export function elapsedMs(doc: LocalTimerDoc, now: number): number | null {
  if (doc.mode !== "count_up") return null;
  if (doc.status === "idle") return null;
  if (doc.status === "paused") return doc.elapsed_ms_on_pause;
  return doc.started_at_ms === null ? null : Math.max(0, now - doc.started_at_ms);
}

/**
 * 结束当前专注段时该记什么账（对应服务端 `ending_focus_segment`）。
 *
 * 只有 `skip` 会产生记录：`reset` / `start` 是用户主动作废，`pause` / `resume` 段还没结束，
 * `skip` 结束休息段时没有专注可记。
 */
export function endingFocusSegment(
  doc: LocalTimerDoc,
  command: string,
  now: number,
): FinishedFocusSegment | null {
  if (command !== "skip") return null;
  if (doc.status === "idle") return null;
  if (doc.mode === "short_break" || doc.mode === "long_break") return null;

  if (doc.mode === "count_up") {
    const started = doc.started_at_ms;
    const elapsed = elapsedMs(doc, now);
    if (started === null || elapsed === null) return null;
    if (elapsed < MIN_RECORDED_FOCUS_MS) return null;
    return {
      started_at_ms: started,
      ended_at_ms: started + elapsed,
      planned_ms: Math.max(elapsed, MIN_RECORDED_FOCUS_MS),
      elapsed_ms: elapsed,
      complete: true,
    };
  }

  const started = doc.started_at_ms;
  if (started === null) return null;
  const activeRoundFocusMs = doc.plan?.rounds[doc.plan.index]?.focus_ms;
  const planned =
    activeRoundFocusMs !== undefined && Number.isFinite(activeRoundFocusMs) && activeRoundFocusMs > 0
      ? activeRoundFocusMs
      : durationOf(doc.config, "focus");
  const elapsed =
    doc.status === "paused"
      ? planned - (doc.remaining_ms_on_pause ?? planned)
      : Math.min(doc.ends_at_ms ?? now, now) - started;
  if (elapsed < MIN_RECORDED_FOCUS_MS) return null;
  // 段在计划终点之后不再延长。
  const capped = Math.min(elapsed, Math.max(planned, MIN_RECORDED_FOCUS_MS));
  return {
    started_at_ms: started,
    ended_at_ms: started + capped,
    planned_ms: planned,
    elapsed_ms: elapsed,
    complete: elapsed >= planned,
  };
}

/** 专注条目标题：与服务端 `focus_title` 同一口径。 */
export function focusTitle(segment: FinishedFocusSegment): string {
  const minutes = Math.max(1, Math.round(segment.elapsed_ms / 60_000));
  return segment.complete ? `专注 ${minutes} 分钟` : `专注 ${minutes} 分钟（中止）`;
}

/** 专注条目的来源实体 id：与服务端 `source_entity_id` 同一形状，同步时按它幂等投影。 */
export function focusEntityId(startedAtMs: number): string {
  return `focus:timer:main:${startedAtMs}`;
}

export interface TimerCommandResult {
  readonly doc: LocalTimerDoc;
  /** 这一段结账要写进日程的专注记录（没有就为 `null`）。 */
  readonly segment: FinishedFocusSegment | null;
}

/**
 * 应用一条语义命令。
 *
 * 非法迁移（例如空闲时 `pause`）不抛错也不改文档：界面上的按钮状态由快照推导，
 * 一个多余的命令不该让计时页卡死。真正的保护在同步到服务器后由领域层给出。
 */
export function applyTimerCommand(
  doc: LocalTimerDoc,
  command: string,
  now: number,
  config?: Partial<TimerConfigDto>,
): TimerCommandResult {
  const bump = (next: LocalTimerDoc): LocalTimerDoc => ({
    ...next,
    revision: doc.revision + 1,
    updated_by: "local",
  });

  if (command === "start") {
    return {
      doc: bump(enter({ ...doc, plan: null }, "focus", 0, durationOf(doc.config, "focus"), now)),
      segment: null,
    };
  }

  if (command === "start_count_up") {
    return {
      doc: bump({
        ...doc,
        plan: null,
        status: "running",
        mode: "count_up",
        started_at_ms: now,
        ends_at_ms: null,
        remaining_ms_on_pause: null,
        elapsed_ms_on_pause: null,
      }),
      segment: null,
    };
  }

  if (command === "pause") {
    if (doc.status !== "running") return { doc, segment: null };
    if (doc.mode === "count_up") {
      return {
        doc: bump({
          ...doc,
          status: "paused",
          elapsed_ms_on_pause: elapsedMs(doc, now) ?? 0,
          started_at_ms: null,
          ends_at_ms: null,
        }),
        segment: null,
      };
    }
    return {
      doc: bump({
        ...doc,
        status: "paused",
        remaining_ms_on_pause: remainingMs(doc, now) ?? 0,
        ends_at_ms: null,
      }),
      segment: null,
    };
  }

  if (command === "resume") {
    if (doc.status !== "paused") return { doc, segment: null };
    if (doc.mode === "count_up") {
      // 续跑：把起点前移已累计的毫秒，读数因此连续（与领域层一致）。
      const elapsed = doc.elapsed_ms_on_pause ?? 0;
      return {
        doc: bump({
          ...doc,
          status: "running",
          elapsed_ms_on_pause: null,
          started_at_ms: now - elapsed,
          ends_at_ms: null,
        }),
        segment: null,
      };
    }
    return {
      doc: bump({
        ...doc,
        status: "running",
        ends_at_ms: now + (doc.remaining_ms_on_pause ?? 0),
        remaining_ms_on_pause: null,
      }),
      segment: null,
    };
  }

  if (command === "reset") {
    return { doc: bump(finishRound({ ...doc, plan: null }, 0)), segment: null };
  }

  if (command === "update_config") {
    const next = { ...doc.config };
    if (config) {
      if (Number.isFinite(config.focus_ms)) next.focus_ms = Math.max(1_000, Math.trunc(config.focus_ms as number));
      if (Number.isFinite(config.short_break_ms)) {
        next.short_break_ms = Math.max(1_000, Math.trunc(config.short_break_ms as number));
      }
      if (Number.isFinite(config.long_break_ms)) {
        next.long_break_ms = Math.max(1_000, Math.trunc(config.long_break_ms as number));
      }
      if (Number.isFinite(config.cycles_before_long_break)) {
        next.cycles_before_long_break = Math.max(1, Math.trunc(config.cycles_before_long_break as number));
      }
    }
    // 运行中改配置只在下一阶段生效：当前进度不能被悄悄重置。
    return { doc: bump({ ...doc, config: next }), segment: null };
  }

  if (command !== "skip") {
    return { doc, segment: null };
  }

  const segment = endingFocusSegment(doc, "skip", now);

  if (doc.status === "idle") {
    return {
      doc: bump(enter(doc, "focus", 0, durationOf(doc.config, "focus"), now)),
      segment: null,
    };
  }
  if (doc.mode === "count_up") {
    return { doc: bump(finishRound(doc, doc.cycle_index)), segment };
  }
  if (doc.plan !== null) {
    return { doc: bump(skipPlan(doc, now)), segment };
  }
  const { mode, cycle } = nextPhase(doc);
  return { doc: bump(enter(doc, mode, cycle, durationOf(doc.config, mode), now)), segment };
}

/** 计划内推进一颗（对应领域层 `skip_plan`）。 */
function skipPlan(doc: LocalTimerDoc, now: number): LocalTimerDoc {
  const plan = doc.plan;
  if (plan === null) return doc;
  if (doc.mode === "focus") {
    const completed = doc.cycle_index + 1;
    const round = plan.rounds[plan.index];
    if (round === undefined) return finishRound(doc, completed);
    if (round.break_after_ms === null || round.break_after_ms === undefined) {
      return finishRound(doc, completed);
    }
    return enter(
      doc,
      round.long_break ? "long_break" : "short_break",
      completed,
      Math.max(1, round.break_after_ms),
      now,
    );
  }
  const nextIndex = plan.index + 1;
  const round = plan.rounds[nextIndex];
  if (round === undefined) return finishRound(doc, doc.cycle_index);
  return enter(
    { ...doc, plan: { rounds: plan.rounds, index: nextIndex } },
    "focus",
    doc.cycle_index,
    Math.max(1, round.focus_ms),
    now,
  );
}

/** 无计划时的阶段循环（对应领域层 `next_phase`）。 */
function nextPhase(doc: LocalTimerDoc): { mode: LocalTimerMode; cycle: number } {
  if (doc.mode === "focus") {
    const completed = doc.cycle_index + 1;
    const cycles = Math.max(1, doc.config.cycles_before_long_break);
    return {
      mode: completed % cycles === 0 ? "long_break" : "short_break",
      cycle: completed,
    };
  }
  return { mode: "focus", cycle: doc.cycle_index };
}

/** 开始一份计划：颗列表原样接管，进入第一颗（对应 `start_plan`）。 */
export function startPlan(
  doc: LocalTimerDoc,
  rounds: readonly TimerPlanRoundDto[],
  now: number,
): TimerCommandResult {
  const first = rounds[0];
  if (first === undefined) {
    return { doc, segment: null };
  }
  const next = enter(
    { ...doc, plan: { rounds, index: 0 } },
    "focus",
    0,
    Math.max(1, first.focus_ms),
    now,
  );
  return { doc: { ...next, revision: doc.revision + 1, updated_by: "local" }, segment: null };
}

/** 本机文档 → 壳使用的快照（形状与 `GET /v1/timer` 一致）。 */
export function snapshotOf(doc: LocalTimerDoc, now: number): TimerSnapshot {
  const remaining = remainingMs(doc, now);
  const elapsed = elapsedMs(doc, now);
  return {
    revision: doc.revision,
    status: doc.status,
    mode: doc.mode,
    config: doc.config,
    cycle_index: doc.cycle_index,
    started_at_server_ms: doc.started_at_ms,
    ends_at_server_ms: doc.ends_at_ms,
    remaining_ms: doc.status === "idle" ? null : remaining,
    elapsed_ms: elapsed,
    plan:
      doc.plan === null
        ? null
        : { rounds: [...doc.plan.rounds], index: doc.plan.index },
    server_now_ms: now,
    updated_by: doc.updated_by,
    cursor: doc.revision,
  };
}

/** 写命令的返回形状（壳用它判断「命令生效了没有」）。 */
export function writeResultOf(doc: LocalTimerDoc, now: number): TimerWriteResult {
  return {
    revision: doc.revision,
    status: doc.status,
    ends_at_server_ms: doc.ends_at_ms,
    remaining_ms: remainingMs(doc, now),
    seq: doc.revision,
  };
}

/* ───────────────────── 安排专注（只读预览） ───────────────────── */

export interface BusyWindow {
  readonly item_id: string;
  readonly title: string;
  readonly start_at_ms: number;
  readonly end_at_ms: number;
}

export interface PlanQuery {
  readonly mode: "smart" | "until" | "count";
  readonly untilMs: number | null;
  readonly count: number | null;
  readonly bufferMs: number;
  readonly cutoffMs: number | null;
}

/** 解析 `mode=smart&buffer_ms=…&cutoff_ms=…` 这类查询串（与服务端同名参数）。 */
export function parsePlanQuery(query: string): PlanQuery {
  const params = new URLSearchParams(query);
  const rawMode = params.get("mode") ?? "smart";
  const mode = rawMode === "until" || rawMode === "count" ? rawMode : "smart";
  const num = (key: string): number | null => {
    const raw = params.get(key);
    if (raw === null) return null;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : null;
  };
  return {
    mode,
    untilMs: num("until"),
    count: num("count"),
    bufferMs: Math.min(2 * 60 * 60_000, Math.max(0, num("buffer_ms") ?? 20 * 60_000)),
    cutoffMs: num("cutoff_ms"),
  };
}

function effectiveBreakMs(config: TimerConfigDto): number {
  return Math.max(MIN_BREAK_MS, config.short_break_ms);
}

/** 在 `availableMs` 里排颗（对应领域层 `schedule_rounds`）。 */
export function scheduleRounds(
  availableMs: number,
  config: TimerConfigDto,
  cyclesDone: number,
): TimerPlanRoundDto[] {
  const focus = Math.max(1, config.focus_ms);
  const rest = effectiveBreakMs(config);
  const cycles = Math.max(1, config.cycles_before_long_break);
  const rounds: TimerPlanRoundDto[] = [];
  let left = availableMs;
  for (let index = 0; index < MAX_PLAN_ROUNDS; index += 1) {
    const completed = cyclesDone + index + 1;
    const long = completed % cycles === 0;
    const breakMs = long ? Math.max(MIN_BREAK_MS, config.long_break_ms) : rest;
    if (left >= focus + breakMs) {
      rounds.push({ focus_ms: focus, break_after_ms: breakMs, long_break: long });
      left -= focus + breakMs;
      continue;
    }
    // 末颗可以缩短，但不能短于 10 分钟：那不值得开始。
    if (left >= Math.min(focus, MIN_LAST_FOCUS_MS)) {
      rounds.push({
        focus_ms: Math.min(focus, left),
        break_after_ms: null,
        long_break: false,
      });
    }
    break;
  }
  return rounds;
}

/**
 * 生成一份「如果现在开始会怎么排」的预览。
 *
 * 与服务器同一套口径（缓冲、夜间终点、末颗缩短到 10 分钟以上），差别只在输入：
 * 本机模式读的是本机日程，服务器读的是它自己的投影。
 */
export function planPreview(input: {
  readonly now: number;
  readonly query: PlanQuery;
  readonly config: TimerConfigDto;
  readonly cyclesDone: number;
  /** `[now - 1d, now + 1d]` 内的日程条目（用于「正在做」与「下一个」）。 */
  readonly busy: readonly BusyWindow[];
}): TimerPlanDto {
  const { now, query, config } = input;
  const busy = input.busy
    .filter((window) => window.end_at_ms > now)
    .slice()
    .sort((left, right) => left.start_at_ms - right.start_at_ms);

  let kind: string | null = null;
  let availableMs = 0;
  let deadlineMs: number | null = null;
  let chosen: BusyWindow | null = null;
  let next: BusyWindow | null = null;
  let blocked: string | null = null;

  if (query.mode === "until") {
    deadlineMs = query.untilMs;
    availableMs = deadlineMs === null ? 0 : Math.max(0, deadlineMs - now - query.bufferMs);
  } else if (query.mode === "count") {
    availableMs = 0;
  } else {
    const ongoing = busy.filter((window) => window.start_at_ms <= now && window.end_at_ms > now);
    if (ongoing.length > 0) {
      // 并列时取最晚结束的那条：用户同时在做两件事时，专注该给最长的那个留位置。
      chosen = ongoing.reduce((left, right) =>
        right.end_at_ms > left.end_at_ms ? right : left,
      );
      kind = "ongoing";
      availableMs = Math.max(0, chosen.end_at_ms - now);
    } else {
      const upcoming = busy.find((window) => window.start_at_ms > now);
      if (upcoming !== undefined) {
        kind = "gap";
        next = upcoming;
        availableMs = Math.max(0, upcoming.start_at_ms - now - query.bufferMs);
      } else {
        kind = "fallback";
        availableMs = 0;
      }
    }
    if (query.cutoffMs !== null && query.cutoffMs > now) {
      availableMs = Math.min(availableMs, query.cutoffMs - now);
    } else if (query.cutoffMs !== null) {
      blocked = "past_night_cutoff";
    }
  }

  const rounds =
    query.mode === "count"
      ? countRounds(Math.min(MAX_PLAN_ROUNDS, Math.max(1, query.count ?? FALLBACK_ROUNDS)), config, input.cyclesDone)
      : kind === "fallback"
        ? countRounds(FALLBACK_ROUNDS, config, input.cyclesDone)
        : scheduleRounds(availableMs, config, input.cyclesDone);

  const totalFocus = rounds.reduce((sum, round) => sum + round.focus_ms, 0);
  const totalMs = rounds.reduce((sum, round) => sum + round.focus_ms + (round.break_after_ms ?? 0), 0);
  const lastFocus = rounds.length > 0 && rounds[rounds.length - 1].focus_ms < config.focus_ms
    ? rounds[rounds.length - 1].focus_ms
    : null;

  const plan = rounds.length === 0
    ? null
    : {
        source: query.mode === "smart" && kind === "fallback" ? "fallback" : query.mode,
        focus_ms: config.focus_ms,
        break_ms: effectiveBreakMs(config),
        total_focus_ms: totalFocus,
        total_ms: totalMs,
        start_at_ms: now,
        ends_at_ms: now + totalMs,
        deadline_ms: deadlineMs,
        linked_item_id: chosen === null ? null : chosen.item_id,
        last_focus_ms: lastFocus,
        fallback: kind === "fallback",
        rounds,
      };

  const window = (item: BusyWindow | null) =>
    item === null
      ? null
      : {
          item_id: item.item_id,
          title: item.title,
          start_at_ms: item.start_at_ms,
          end_at_ms: item.end_at_ms,
        };

  const effectiveAvailableMs =
    query.mode === "count" || (query.mode === "smart" && kind === "fallback" && blocked === null)
      ? totalMs
      : availableMs;

  return {
    now_ms: now,
    mode: query.mode,
    kind: query.mode === "smart" ? kind : null,
    available_ms: effectiveAvailableMs,
    buffer_ms: query.mode === "smart" ? query.bufferMs : null,
    deadline_ms: deadlineMs,
    cutoff_ms: query.cutoffMs,
    blocked,
    chosen: window(chosen),
    covered: busy
      .filter((item) => chosen !== null && item.start_at_ms < chosen.end_at_ms && item.end_at_ms > chosen.start_at_ms)
      .map((item) => window(item)!),
    next: window(next),
    cycles_done: input.cyclesDone,
    config,
    plan,
    source: "local",
  };
}

/** 按颗数排：只排整颗，不压缩（用户要的是完整的 N 颗）。 */
function countRounds(
  count: number,
  config: TimerConfigDto,
  cyclesDone: number,
): TimerPlanRoundDto[] {
  const focus = Math.max(1, config.focus_ms);
  const rounds: TimerPlanRoundDto[] = [];
  const cycles = Math.max(1, config.cycles_before_long_break);
  for (let index = 1; index <= count; index += 1) {
    const last = index === count;
    const completed = cyclesDone + index;
    const long = completed % cycles === 0;
    rounds.push({
      focus_ms: focus,
      break_after_ms: last
        ? null
        : long
          ? Math.max(MIN_BREAK_MS, config.long_break_ms)
          : effectiveBreakMs(config),
      long_break: !last && long,
    });
  }
  return rounds;
}

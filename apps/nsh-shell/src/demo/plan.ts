// 专注计划 → 计时页视图模型。
//
// 只做「服务端给的数据 → 一句能读的话、一条能看的条」的换算，不算任何排程：
// 几颗、末颗多长、几点结束都由 `GET /v1/timer/plan` 决定（规则在 `rein_domain::focus`）。
// 这里再算一遍就是第二份实现，两边一旦漂开，用户会看到「计划条 3 颗、跑起来 2 颗」。
//
// 时间一律按**本地**时钟显示：用户眼里的「预计 15:40 结束」是本机日历的 15:40，
// 不是 UTC 的（服务端按 UTC 毫秒传输是另一回事）。

import type { TimerPlanDto } from "../host/http";
import type { TimerPlanRound, TimerPlanSegment, TimerPlanView } from "../pages/TimerPage";

const MINUTE_MS = 60_000;

/** 毫秒 → 整分钟（四舍五入，最少 0）。 */
function minutes(ms: number): number {
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / MINUTE_MS)) : 0;
}

/** 本地 `HH:mm`。 */
function clock(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 到点选择器的取值：`day` 0 = 今天、1 = 明天。 */
export interface UntilValueShape {
  readonly day: 0 | 1;
  readonly hour: number;
  readonly minute: number;
}

/**
 * 今天/明天 + 时:分 → 绝对毫秒。
 *
 * 「明天」用 `setDate(+1)` 而不是加 86400000：夏令时切换那天两者差一小时，而用户选的是
 * 「明天的 09:00」，不是「24 小时之后」。
 */
export function untilToMs(value: UntilValueShape, nowMs: number = Date.now()): number {
  const at = new Date(nowMs);
  at.setDate(at.getDate() + value.day);
  at.setHours(value.hour, value.minute, 0, 0);
  return at.getTime();
}

/** 绝对毫秒 → 今天/明天 + 时:分（用于「+30 分钟」这类从当前时刻起算的快捷键）。 */
export function untilFromMs(ms: number, nowMs: number = Date.now()): UntilValueShape {
  const at = new Date(ms);
  const today = new Date(nowMs);
  const sameDay =
    at.getFullYear() === today.getFullYear() &&
    at.getMonth() === today.getMonth() &&
    at.getDate() === today.getDate();
  return { day: sameDay ? 0 : 1, hour: at.getHours(), minute: at.getMinutes() };
}

/**
 * 把时刻对到步进格子上（向上取整）。
 *
 * 分钟列是 5 分钟一格，默认值与「+30 分钟」这类快捷键也必须落在格子上——否则会出现
 * 「25 分 → 步进一次变 30」之外还有 24 分这种格外的值，滚轮每动一格都在跳。
 */
export function snapUntilToStep(value: UntilValueShape, step: number): UntilValueShape {
  const total = value.hour * 60 + value.minute;
  const snapped = Math.ceil(total / step) * step;
  return {
    day: value.day,
    hour: Math.floor(snapped / 60) % 24,
    minute: snapped % 60,
  };
}

/** 智能排程的情形说明。到点 / 按颗数没有「情形」（服务端返回 `null`）。 */
function kindLabel(kind: string | null): string | null {
  switch (kind) {
    case "ongoing":
      return "按正在做的事排";
    case "gap":
      return "按下一个安排之前的空档排";
    case "fallback":
      return "今天没有后续安排 · 4 颗兜底";
    default:
      return null;
  }
}

/**
 * 计划条抬头（旧版 `planHeadline`）：说清「这次专注是排在什么之上的」。
 *
 * 有正在做的事就直说它的名字——用户在番茄钟上最想知道的就是「我现在在为哪件事计时」。
 */
function headline(kind: string | null, dto: TimerPlanDto): string {
  const chosen = dto.chosen?.title ?? null;
  const next = dto.next?.title ?? null;
  if (kind === "ongoing" && chosen !== null) {
    return `正在做《${chosen}》`;
  }
  if (kind === "gap" && next !== null) {
    return `接下来《${next}》`;
  }
  if (kind === "fallback") {
    return "今天没有后续安排";
  }
  if (kind === null) {
    return dto.mode === "until" ? "专注到点" : "按颗数排";
  }
  return "可用时间不足 10 分钟";
}

/**
 * 把计划响应投成计时页要的东西。
 *
 * `rounds === 0` 表示**排不出来**（可用时间不足一颗末颗）。此时不能显示「共 0 颗」，
 * 而要告诉用户还差多少——`summary` 就是那句话，页面据此只显示提示、不画计划条。
 */
export function toFocusPlanView(dto: TimerPlanDto): TimerPlanView {
  const focusMin = minutes(dto.config.focus_ms);
  const breakMin = minutes(dto.config.short_break_ms);
  const plan = dto.plan;

  if (plan === null) {
    return {
      kind: dto.kind,
      kindLabel: kindLabel(dto.kind),
      headline: headline(dto.kind, dto),
      roundCount: 0,
      availableMin: minutes(dto.available_ms),
      focusMin,
      breakMin,
      lastFocusMin: null,
      endsAtLabel: null,
      deadlineLabel: null,
      // 排不出来分两种：被夜间终点规则挡住（让用户换「到点」），还是真的时间太短。
      blocked: dto.blocked === "past_night_cutoff" ? "past_night_cutoff" : null,
      nightCutoffLabel: dto.cutoff_ms === null ? null : clock(dto.cutoff_ms),
      nowLabel: clock(dto.now_ms),
      axisEndLabel: "",
      chosenTitle: null,
      nextTitle: null,
      breakdown: "",
      summary: "时间不足，至少留 10 分钟",
      segments: [],
      planRounds: [],
    };
  }

  const lastFocusMin = plan.last_focus_ms === null ? null : minutes(plan.last_focus_ms);
  // 逐颗明细只列前 10 颗：49 颗的计划会把这里铺成六行数字瀑布，而用户要的是
  // 「大概怎么排」，不是把整份计划抄一遍。
  const shown = plan.rounds.slice(0, 10);
  const breakdown = shown
    .map((round, index) =>
      index < shown.length - 1
        ? `${minutes(round.focus_ms)} + ${minutes(round.break_after_ms ?? 0)}`
        : `${minutes(round.focus_ms)}`,
    )
    .join(" · ")
    .concat(plan.rounds.length > shown.length ? ` · …（共 ${plan.rounds.length} 颗）` : "");

  // 计划条按**时长等比**铺开：专注段与休息段的宽度差必须与时间差一致，否则「最后一颗很短」
  // 这件事在条上看不出来。加起来正好是 `total_ms`（最后一颗不排收尾休息）。
  const totalMs = Math.max(1, plan.total_ms);
  const segments: TimerPlanSegment[] = plan.rounds.flatMap((round) => {
    const focus: TimerPlanSegment = {
      kind: "focus",
      long: false,
      widthPercent: (round.focus_ms / totalMs) * 100,
    };
    if (round.break_after_ms === null) {
      return [focus];
    }
    const rest: TimerPlanSegment = {
      kind: "break",
      long: round.long_break,
      widthPercent: (round.break_after_ms / totalMs) * 100,
    };
    return [focus, rest];
  });

  const summaryParts: string[] = [`共 ${plan.rounds.length} 颗`, `专注 ${focusMin}`, `休息 ${breakMin}`];
  if (lastFocusMin !== null) {
    summaryParts.push(`末颗 ${lastFocusMin}`);
  }

  const endsAtLabel = clock(plan.ends_at_ms);
  return {
    kind: dto.kind,
    kindLabel: kindLabel(dto.kind),
    headline: headline(dto.kind, dto),
    roundCount: plan.rounds.length,
    availableMin: minutes(dto.available_ms),
    focusMin,
    breakMin,
    lastFocusMin,
    endsAtLabel,
    deadlineLabel: dto.deadline_ms === null ? null : clock(dto.deadline_ms),
    blocked: dto.blocked === "past_night_cutoff" ? "past_night_cutoff" : null,
    nightCutoffLabel: dto.cutoff_ms === null ? null : clock(dto.cutoff_ms),
    nowLabel: clock(dto.now_ms),
    // 有截止时刻就说「收手」（那是别人的安排开始的时间）；没有就按计划自己的结束说。
    axisEndLabel:
      dto.deadline_ms === null ? `${endsAtLabel} 结束` : `${clock(dto.deadline_ms)} 收手`,
    chosenTitle: dto.chosen?.title ?? null,
    nextTitle: dto.next?.title ?? null,
    breakdown,
    summary: summaryParts.join(" · "),
    segments,
    planRounds: plan.rounds.map<TimerPlanRound>((round) => ({
      focusMs: round.focus_ms,
      breakAfterMs: round.break_after_ms,
      longBreak: round.long_break,
    })),
  };
}

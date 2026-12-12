// 专注计划 → 计时页视图模型。
//
// 只做「服务端给的数据 → 一句能读的话、一条能看的条」的换算，不算任何排程：
// 几颗、末颗多长、几点结束都由 `GET /v1/timer/plan` 决定（规则在 `rein_domain::focus`）。
// 这里再算一遍就是第二份实现，两边一旦漂开，用户会看到「计划条 3 颗、跑起来 2 颗」。
//
// 时间一律按**本地**时钟显示：用户眼里的「预计 15:40 结束」是本机日历的 15:40，
// 不是 UTC 的（服务端按 UTC 毫秒传输是另一回事）。

import type { TimerPlanDto } from "../host/http";
import type { TimerPlanSegment, TimerPlanView } from "../pages/TimerPage";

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
      rounds: 0,
      focusMin,
      breakMin,
      lastFocusMin: null,
      endsAtLabel: null,
      deadlineLabel: null,
      chosenTitle: null,
      nextTitle: null,
      breakdown: "",
      summary: "时间不足，至少留 10 分钟",
      segments: [],
    };
  }

  const lastFocusMin = plan.last_focus_ms === null ? null : minutes(plan.last_focus_ms);
  const breakdown = plan.rounds
    .map((round, index) =>
      index < plan.rounds.length - 1
        ? `${minutes(round.focus_ms)} + ${minutes(round.break_after_ms ?? 0)}`
        : `${minutes(round.focus_ms)}`,
    )
    .join(" · ");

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

  return {
    kind: dto.kind,
    kindLabel: kindLabel(dto.kind),
    rounds: plan.rounds.length,
    focusMin,
    breakMin,
    lastFocusMin,
    endsAtLabel: clock(plan.ends_at_ms),
    deadlineLabel: dto.deadline_ms === null ? null : clock(dto.deadline_ms),
    chosenTitle: dto.chosen?.title ?? null,
    nextTitle: dto.next?.title ?? null,
    breakdown,
    summary: summaryParts.join(" · "),
    segments,
  };
}

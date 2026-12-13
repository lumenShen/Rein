// 番茄钟页的 props 投影。
//
// 只做「状态 → 视图」换算，不发起请求：计时锚点在宿主上侧，壳只做单调显示
// 与命令上抛。「今日 N 轮」与记录来自真实的 `rein.focus` 日程条目，
// 不是演示种子——UI 审计发现过整段演示记录被当成真实历史。
//
// 环内那句说明（`caption`）与计划条探头（`plan.headline`）都在这里产出：两处文案必须
// 说的是同一件事（「第 2 颗 / 共 3 颗」与「正在做《写架构文档》」），分散到页面里就会
// 出现「环里说 3 颗、下面说 1 颗」这种自相矛盾。

import type { DemoFocusRecord, DemoState, DemoTimerState } from "./types";
import type {
  TimerPageProps,
  TimerPlanView,
  TimerRecordView,
  TimerTodayView,
} from "../pages/TimerPage";
import { MODE_LABEL } from "./fixtures";

const MINUTE_MS = 60_000;

export function demoTimerProps(
  state: DemoState,
  focusRecords: readonly DemoFocusRecord[] = [],
): TimerPageProps {
  // 调用方传的是整份 `DemoState`（它已经把服务端快照塞进 `state.timer`），
  // 所以这里只读 `state.timer`——别把参数类型收窄成 `DemoTimerState`，那会读空。
  const timer = state.timer;
  const executing = timer.plan ?? null;
  /** 执行中计划里当前这一颗（休息期间 `index` 仍指向刚结束的那一颗）。 */
  const executingRound = executing === null ? undefined : executing.rounds[executing.index];

  // 环的分母 = **这一阶段的真实长度**。
  //
  // 用配置值当分母有两个可见错误：计划里末颗只有 12 分钟时，环一开始就缺了一大半；
  // 长休 / 短休若与配置不同，环也会从半空开始。所以有计划时按计划里这一颗的长度算。
  const phaseTotalMs =
    executingRound !== undefined
      ? timer.mode === "focus"
        ? executingRound.focusMs
        : (executingRound.breakAfterMs ?? 0)
      : (timer.mode === "focus"
          ? timer.cfg.focus
          : timer.mode === "short_break"
            ? timer.cfg.short
            : timer.cfg.long) * MINUTE_MS;
  const remaining = Math.max(0, timer.remainingMs);
  const mm = String(Math.floor(remaining / MINUTE_MS)).padStart(2, "0");
  const ss = String(Math.floor(remaining / 1000) % 60).padStart(2, "0");
  return {
    modeLabel: MODE_LABEL[timer.mode],
    mode: timer.mode,
    status: timer.status,
    remainingLabel: `${mm}:${ss}`,
    remainingMs: remaining,
    phaseTotalMs,
    cycleIndex: timer.cycle,
    // 轮次点也必须说真的那份：跑 3 颗的计划配着 4 个点，第 3 颗走完会显示「还剩一轮」。
    cycles: executing === null ? timer.cfg.cycles : executing.rounds.length,
    countUp: timer.mode === "count_up",
    configLabel: `专注 ${timer.cfg.focus} 分钟 · 短休 ${timer.cfg.short} 分钟 · 长休 ${timer.cfg.long} 分钟`,
    today: timerToday(focusRecords),
    records: timerRecords(focusRecords),
    footnote:
      focusRecords.length > 0
        ? `今日已完成 ${focusRecords.length} 轮专注（来自日程里的真实记录）。计时锚点在宿主侧；壳只做单调显示与命令上抛。`
        : "计时锚点在宿主侧；壳只做单调显示与命令上抛。",
    onCommand: () => undefined,
  };
}

/**
 * 环内那句说明（旧版 `PomodoroCard` 的 `caption`，四态各不相同）。
 *
 * 未起跑给引导、暂停态如实说「停着」（读数冻在那里，不点明会被读成还在走）、
 * 专注中给第几颗、休息中给休息文案。返回 `undefined` 表示「没有更好的话可说」，
 * 由页面退回中性的「模式 · 第 N 轮」。
 */
export function timerCaption(
  state: DemoTimerState,
  plan: TimerPlanView | null,
): string | undefined {
  if (state.status === "paused") {
    return state.mode === "focus" ? "专注已暂停" : "休息已暂停";
  }
  if (state.status === "idle") {
    if (plan === null) {
      return undefined;
    }
    return plan.roundCount > 0 ? `智能安排 · 共 ${plan.roundCount} 颗` : "可用时间不足 10 分钟";
  }
  if (state.mode === "focus") {
    // 执行中的计划优先：它才是「现在跑的这份」。用预览去凑，跑 3 颗的计划会显示「共 4 颗」。
    const executing = state.plan ?? null;
    if (executing !== null) {
      return `第 ${executing.index + 1} 颗 / 共 ${executing.rounds.length} 颗`;
    }
    return plan !== null && plan.roundCount > 0
      ? `第 ${state.cycle + 1} 颗 / 共 ${plan.roundCount} 颗`
      : `第 ${state.cycle + 1} 颗番茄`;
  }
  // 休息时说明是长休还是短休：「休息一下」说不清还剩几分钟回来。
  return state.mode === "long_break" ? "长休息" : "休息一下";
}

/**
 * 相位提示：暂停态如实说「停着」，休息态给一句离开屏幕的引导（旧版就是这么写的）。
 *
 * `pauseElapsedMs` 是本次暂停已经过去的毫秒数。暂停是一个**会自己结束**的状态（累计超过
 * 9 分钟按结束本段处理），不把这件事说出来，用户会以为它可以停一整天。
 */
export function timerHint(
  state: DemoTimerState,
  pauseElapsedMs: number | null = null,
): string | null {
  if (state.status === "paused") {
    const elapsed = Math.min(pauseElapsedMs ?? 0, MAX_PAUSE_MS);
    const mm = Math.floor(elapsed / 60_000);
    const ss = String(Math.floor(elapsed / 1_000) % 60).padStart(2, "0");
    return `已暂停 ${mm}:${ss} · 累计超过 ${Math.round(MAX_PAUSE_MS / 60_000)} 分钟会自动结束本段`;
  }
  if (state.status === "running" && state.mode === "focus") {
    // 有计划时说清「这一颗多长」：否则用户看到读数只有 12 分钟会以为配置坏了。
    const executing = state.plan ?? null;
    if (executing === null) {
      return null;
    }
    const current = executing.rounds[executing.index];
    if (current === undefined) {
      return null;
    }
    const focusMin = Math.round(current.focusMs / 60_000);
    if (executing.index === executing.rounds.length - 1) {
      return `最后一颗 · ${focusMin} 分钟（结束后这份计划就完成了）`;
    }
    const breakMin = Math.round((current.breakAfterMs ?? 0) / 60_000);
    return `这一颗 ${focusMin} 分钟 · 之后${current.longBreak ? "长" : "短"}休 ${breakMin} 分钟`;
  }
  if (state.status === "running" && state.mode !== "focus") {
    return "离开一下屏幕：站起来，看看远处，接杯水。";
  }
  return null;
}

/**
 * 按锚点重算当前读数（不改变状态，只改 `remainingMs`）。
 *
 * 为什么必须这样做：快照里的 `remaining_ms` 是**取的那一刻**的值，之后一直不变。若页面直接
 * 显示它，连着宿主时读数会冻在 25:00 —— 看起来像「计时没开始」，而服务端其实在走。
 *
 * 三种情形：
 * - **暂停**：不调用（冻结在 `remainingMs`）；
 * - **正计时**：`remainingMs` 装的是已累计读数，随时间**增加**；
 * - **倒数**：优先用 `endsAt`（绝对锚点），缺锚点时按同步时刻回推（两者都不受本机时钟
 *   与服务端时钟偏差的影响：前者是同一条时间轴，后者只做本机内的差值）。
 */
export function liveTimerTick(state: DemoTimerState, nowMs: number): DemoTimerState {
  if (state.status !== "running") {
    return state;
  }
  const sinceSync = Math.max(0, nowMs - (state.syncedAtMs ?? nowMs));
  const next =
    state.mode === "count_up"
      ? Math.max(0, state.remainingMs + sinceSync)
      : state.endsAt !== null
        ? Math.max(0, state.endsAt - nowMs)
        : Math.max(0, state.remainingMs - sinceSync);
  if (next === state.remainingMs) {
    return state;
  }
  return { ...state, remainingMs: next };
}

/**
 * 暂停看门狗的上限。
 *
 * 与旧版默认值一致（9 分钟）。放在壳里而不是服务端：它约束的是「这一台设备前有没有人」，
 * 而这个量一旦进同步文档，两台设备的暂停计时会互相打架（见 docs/design/focus-port.md §2.7）。
 */
export const MAX_PAUSE_MS = 9 * 60_000;

/** 今日记录列表：倒序（最近的在前），最多 5 条。 */
export function timerRecords(
  focusRecords: readonly DemoFocusRecord[],
  limit = 5,
): TimerRecordView[] {
  return focusRecords
    .slice()
    // 服务端按开始时刻升序给（日程顺序），列表要最近的在最上面。
    .reverse()
    .slice(0, limit)
    .map((record) => ({
      id: record.id,
      at: record.at,
      title: record.title,
      aborted: record.aborted,
    }));
}

/**
 * 今日账：完整段与中途停下各自统计，分钟数**不混算**。
 *
 * 口径与旧版卡底一致：「完整 N 段 · X 分钟」说的是真正跑满的投入；
 * 「另有 M 段中途停下」是真实发生过的、只是没走满的时间。两者都在，但分开放。
 */
export function timerToday(focusRecords: readonly DemoFocusRecord[]): TimerTodayView {
  let completed = 0;
  let interrupted = 0;
  let completedMin = 0;
  let interruptedMin = 0;
  for (const record of focusRecords) {
    if (record.aborted) {
      interrupted += 1;
      interruptedMin += record.minutes;
    } else {
      completed += 1;
      completedMin += record.minutes;
    }
  }
  return { completed, interrupted, completedMin, interruptedMin };
}

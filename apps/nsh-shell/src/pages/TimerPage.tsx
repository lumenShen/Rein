// 番茄钟页（重设计落地）：
//
// 这一页只回答四个问题：现在是什么阶段？还剩多久？在做什么？下一步会发生什么？
//   - 计时主卡：环（已用比例）+ 读数 + 上下文 + 提示 + 唯一主操作 + 本次节律轨
//   - 今日：完整/中途停下分开记账；没有真实记录时只说「今天还没有专注记录」
//   - 专注中不再暴露修改计划的入口：计划面板由宿主切成只读摘要
//
// 页面不读系统时钟、不算排程、不发命令：状态来自宿主投影；按钮只把语义命令抛给 App。
// 环用 Canvas 画（NSH 没有 SVG 组件），布局按 props.narrow 切换桌面/手机。

import { Canvas, Text, View } from "nsh";
import type { ViewStyle } from "nsh";

import { Icon } from "../components/Icon";
import type { IconName } from "../icons";
import { RhythmRail, countUpReading } from "../components/RhythmRail";
import type { RhythmExecution } from "../components/RhythmRail";
import { cardOutline, focusRing, palette, timerTone } from "../theme";
import type { TimerToneKey } from "../theme";
import { pad2 } from "../ui/format";

export type TimerStatus = "idle" | "running" | "paused";
export type TimerCommand = "start" | "pause" | "resume" | "skip" | "reset";

/** 计划里的一颗（原样来自 `GET /v1/timer/plan`），用于 `start_plan` 原样送回服务端。 */
export interface TimerPlanRound {
  readonly focusMs: number;
  readonly breakAfterMs: number | null;
  readonly longBreak: boolean;
}

/** 计划条里的一段：专注或休息，宽度按**时长**等比（不是按颗数均分）。 */
export interface TimerPlanSegment {
  readonly kind: "focus" | "break";
  readonly long: boolean;
  readonly widthPercent: number;
}

/**
 * 「安排专注」的视图模型（由 `demo/plan.ts` 从计划接口投影）。
 *
 * 页面不自己算颗数、末颗时长或结束时刻：那套规则在服务端，页面只负责把数字排成
 * 一句话和一条条。
 */
export interface TimerPlanView {
  readonly kind: string | null;
  readonly kindLabel: string | null;
  readonly headline: string;
  readonly roundCount: number;
  readonly availableMin: number;
  readonly focusMin: number;
  readonly breakMin: number;
  readonly lastFocusMin: number | null;
  readonly endsAtLabel: string | null;
  readonly deadlineLabel: string | null;
  readonly blocked: "past_night_cutoff" | null;
  readonly nightCutoffLabel: string | null;
  readonly nowLabel: string | null;
  readonly axisEndLabel: string;
  readonly chosenTitle: string | null;
  readonly nextTitle: string | null;
  readonly breakdown: string;
  readonly summary: string;
  readonly segments: readonly TimerPlanSegment[];
  readonly planRounds: readonly TimerPlanRound[];
}

/** 今日的一条专注记录（列表行）。 */
export interface TimerRecordView {
  readonly id: string;
  readonly at: string;
  readonly title: string;
  readonly aborted: boolean;
}

/** 今日专注账：完整与中途停下分开，不合成虚高总数。 */
export interface TimerTodayView {
  readonly completed: number;
  readonly interrupted: number;
  readonly completedMin: number;
  readonly interruptedMin: number;
}

/** 安排模式（与 FocusPlanSheet 的 `FocusPlanMode` 同构）。 */
export type TimerPlanMode = "smart" | "until" | "count" | "count_up";

/** 空闲时计划排不出来的原因：不同原因给不同的恢复路径。 */
export type TimerEmptyReason = "loading" | "offline" | "insufficient" | "until-past" | "blocked";

/** 执行中的计划快照：开始后看到的计划必须与正在跑的是同一份。 */
export interface TimerExecution {
  readonly index: number;
  readonly rounds: readonly TimerPlanRound[];
}

/** 计划结束回流提示（本次计划完成 / 本次计划结束 / 正计时已结束）。 */
export interface TimerCompletion {
  readonly title: string;
  readonly text: string;
}

/** 视图键：执行状态 × 阶段 / 空闲可用性。 */
export type TimerViewKey =
  | "idle-ready"
  | "idle-countup"
  | "idle-insufficient"
  | "idle-until-past"
  | "idle-blocked"
  | "idle-offline"
  | "focus-running"
  | "focus-paused"
  | "short-running"
  | "short-paused"
  | "long-running"
  | "long-paused"
  | "countup-running"
  | "countup-paused";

const EMPTY_PLAN: TimerPlanView = {
  kind: null,
  kindLabel: null,
  headline: "",
  roundCount: 0,
  availableMin: 0,
  focusMin: 0,
  breakMin: 0,
  lastFocusMin: null,
  endsAtLabel: null,
  deadlineLabel: null,
  blocked: null,
  nightCutoffLabel: null,
  nowLabel: null,
  axisEndLabel: "",
  chosenTitle: null,
  nextTitle: null,
  breakdown: "",
  summary: "",
  segments: [],
  planRounds: [],
};

const EMPTY_RECORDS: readonly TimerRecordView[] = [];

const EMPTY_TODAY: TimerTodayView = {
  completed: 0,
  interrupted: 0,
  completedMin: 0,
  interruptedMin: 0,
};

export interface TimerPageProps {
  readonly modeLabel: string;
  readonly status: TimerStatus;
  /** 剩余时间文案（mm:ss）。 */
  readonly remainingLabel: string;
  readonly remainingMs: number;
  readonly phaseTotalMs: number;
  /** 正计时：读数往上走，环按「本周期已走多少」填。 */
  readonly countUp?: boolean;
  /** 当前阶段：决定按钮语义与阶段色。 */
  readonly mode?: "focus" | "short_break" | "long_break" | "count_up";
  readonly cycleIndex: number;
  readonly cycles: number;
  readonly configLabel: string;
  readonly footnote?: string;
  /** 环内那句说明（旧版兼容；新布局使用自己的阶段文案）。 */
  readonly caption?: string;
  readonly today?: TimerTodayView | null;
  readonly records?: readonly TimerRecordView[] | null;
  readonly hint?: string | null;
  /** 「安排专注」预览；`null` / 缺省表示还没拿到计划（不显示假数字）。 */
  readonly plan?: TimerPlanView | null;
  readonly onOpenPlan?: () => void;
  readonly onImmersive?: () => void;
  /** 桌面端把「安排」放在左二栏，主内容不重复渲染。 */
  readonly planInSidebar?: boolean;
  readonly onCommand: (command: TimerCommand) => void;

  /** 当前排法（用于空闲时区分正计时与计划）。 */
  readonly planMode?: TimerPlanMode;
  /** 计划为空时的原因；`null` 明确表示「已就绪」。 */
  readonly planEmptyReason?: TimerEmptyReason | null;
  /** 到点时刻已过（与页面空态文案一致）。 */
  readonly untilPast?: boolean;
  /** 执行中的计划快照（开始后给节律轨用）。 */
  readonly execution?: TimerExecution | null;
  /** 正在发开始请求：主按钮禁用，避免连点。 */
  readonly busy?: boolean;
  readonly offline?: boolean;
  readonly completion?: TimerCompletion | null;
  readonly onDismissCompletion?: () => void;
  /** 不可用时的恢复动作。 */
  readonly onUseCountUp?: () => void;
  readonly onUseUntil?: () => void;
  readonly onRetryPlan?: () => void;
  readonly onStartCountUp?: () => void;
  readonly onOpenAgenda?: () => void;
  /** 运行/暂停时「收起」到后台（跨页浮窗继续）。 */
  readonly onCollapse?: () => void;
  /** 阶段结束提示音（默认开启；关闭只影响本机声音反馈）。 */
  readonly soundOn?: boolean;
  readonly onToggleSound?: () => void;
  /** 窄窗口（< 820pt）：切到手机布局。 */
  readonly narrow?: boolean;
}

// ── 纯函数：视图解析与文案 ────────────────────────────────────────────────

/** 空闲时计划为空的原因：先用宿主给的明确原因，再回退到计划本身。 */
export function resolveEmptyReason(props: TimerPageProps): TimerEmptyReason | null {
  if (props.planEmptyReason !== undefined) return props.planEmptyReason;
  const plan = props.plan ?? null;
  if (plan === null) return "offline";
  if (plan.blocked === "past_night_cutoff") return "blocked";
  if (plan.roundCount === 0) return props.untilPast === true ? "until-past" : "insufficient";
  return null;
}

/** 当前应展示哪一个状态视图。 */
export function resolveTimerViewKey(props: TimerPageProps): TimerViewKey {
  const mode = props.mode ?? (props.countUp === true ? "count_up" : "focus");
  if (props.status === "running" || props.status === "paused") {
    const tail = props.status === "paused" ? "paused" : "running";
    if (mode === "count_up") return `countup-${tail}`;
    if (mode === "short_break") return `short-${tail}`;
    if (mode === "long_break") return `long-${tail}`;
    return `focus-${tail}`;
  }
  if (props.planMode === "count_up") return "idle-countup";
  const reason = resolveEmptyReason(props);
  switch (reason) {
    case "loading":
    case "offline":
      return "idle-offline";
    case "blocked":
      return "idle-blocked";
    case "until-past":
      return "idle-until-past";
    case "insufficient":
      return "idle-insufficient";
    default:
      return "idle-ready";
  }
}

function isIdleView(view: TimerViewKey): boolean {
  return view.startsWith("idle-");
}

function isPausedView(view: TimerViewKey): boolean {
  return view.endsWith("-paused");
}

function viewToneKey(view: TimerViewKey): TimerToneKey {
  if (isPausedView(view)) return "pause";
  if (view === "short-running") return "short";
  if (view === "long-running") return "long";
  if (view === "focus-running" || view === "countup-running") return "focus";
  if (view === "idle-ready" || view === "idle-countup") return "focus";
  return "idle";
}

function phaseOrDefault(props: TimerPageProps): "focus" | "short_break" | "long_break" | "count_up" {
  return props.mode ?? (props.countUp === true ? "count_up" : "focus");
}

/** 计划里第一颗的真实时长（末颗缩短时第一颗也可能变短）。 */
function firstFocusMin(plan: TimerPlanView | null, fallback = 25): number {
  if (plan === null) return fallback;
  const first = plan.planRounds[0];
  if (first !== undefined) return Math.max(1, Math.round(first.focusMs / 60_000));
  return plan.focusMin > 0 ? plan.focusMin : fallback;
}

function focusClockLabel(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  return `${pad2(safe)}:00`;
}

function dateLabel(): string {
  const now = new Date();
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;
  return `${now.getMonth() + 1}月${now.getDate()}日 ${weekdays[now.getDay()]}`;
}

function progressOf(props: TimerPageProps): number {
  const total = props.phaseTotalMs;
  if (total <= 0 || props.status === "idle") return 0;
  if (props.countUp === true || props.mode === "count_up") {
    return Math.max(0, Math.min(1, (Math.max(0, props.remainingMs) % total) / total));
  }
  const used = total - Math.max(0, props.remainingMs);
  return Math.max(0, Math.min(1, used / total));
}

/** 环中心读数：正计时 HH:MM:SS；空闲计划取第一颗真实时长；不可用不显示假数字。 */
function dialReading(props: TimerPageProps, view: TimerViewKey): string {
  if (view === "idle-offline" || view === "idle-blocked" || view === "idle-until-past" || view === "idle-insufficient") {
    return "--:--";
  }
  if (view === "idle-countup") return "00:00:00";
  if (view === "countup-running" || view === "countup-paused") {
    return countUpReading(props.remainingMs);
  }
  if (view === "idle-ready") {
    return focusClockLabel(firstFocusMin(props.plan ?? null, Math.max(1, Math.round(props.phaseTotalMs / 60_000))));
  }
  return props.remainingLabel;
}

function emptyReasonText(
  view: TimerViewKey,
  props: TimerPageProps,
): { readonly eyebrow: string; readonly title: string; readonly meta: string; readonly short: string } {
  const plan = props.plan ?? null;
  if (view === "idle-blocked") {
    const cutoff = plan?.nightCutoffLabel ?? "22:00";
    return {
      eyebrow: "安排不可用",
      title: "智能安排今天不排了",
      meta: `智能排程不会排到 ${cutoff} 之后。用「到点」自己选结束时刻，或改用正计时。`,
      short: "今日已停止",
    };
  }
  if (view === "idle-until-past") {
    return {
      eyebrow: "时间已过",
      title: "这个截止时刻已经过去了",
      meta: "往后调一点，或切到明天；也可以改用正计时。",
      short: "时刻已过",
    };
  }
  if (view === "idle-insufficient") {
    const kind = plan?.kindLabel ?? null;
    return {
      eyebrow: "安排不可用",
      title: "可用时间不足 10 分钟",
      meta: `${kind !== null ? `${kind}，` : ""}现在排不出一颗完整番茄。改用正计时，或调整安排。`,
      short: "时间不足",
    };
  }
  if (resolveEmptyReason(props) === "loading") {
    return {
      eyebrow: "正在读取",
      title: "正在读取专注计划",
      meta: "稍等一下，正在从服务端取这份安排。",
      short: "读取中",
    };
  }
  return {
    eyebrow: "安排不可用",
    title: "读不到专注计划",
    meta: "未连接到服务；恢复连接后会按当前安排重新预排，正计时仍可用。",
    short: "离线",
  };
}

function statusLabel(props: TimerPageProps, view: TimerViewKey): string {
  if (view === "focus-running") return "专注中";
  if (view === "short-running") return "短休息";
  if (view === "long-running") return "长休息";
  if (view === "countup-running") return "正计时";
  if (isPausedView(view)) return "已暂停";
  if (view === "idle-ready") return "准备开始";
  if (view === "idle-countup") return "准备正计时";
  if (view === "idle-offline") return resolveEmptyReason(props) === "loading" ? "读取中" : "离线";
  if (view === "idle-blocked") return "今日已停止";
  if (view === "idle-until-past") return "时刻已过";
  if (view === "idle-insufficient") return "时间不足";
  return "准备开始";
}

function subtitleLabel(props: TimerPageProps, view: TimerViewKey): string {
  const date = dateLabel();
  if (view === "focus-running") return `${date} · 计时进行中`;
  if (view === "short-running" || view === "long-running") return `${date} · 休息结束后进入下一颗`;
  if (view === "countup-running") return `${date} · 正计时进行中，不自动休息`;
  if (isPausedView(view)) return `${date} · 计时已冻结`;
  if (view === "idle-countup") return `${date} · 自由专注 · 不限时`;
  if (view === "idle-ready") return `${date} · 计划已同步`;
  if (view === "idle-offline") {
    return resolveEmptyReason(props) === "loading"
      ? `${date} · 正在读取计划`
      : `${date} · 离线，计划暂不可用`;
  }
  if (view === "idle-blocked") return `${date} · 今日智能已停止`;
  if (view === "idle-until-past") return `${date} · 截止时刻已过去`;
  if (view === "idle-insufficient") return `${date} · 可用时间不足`;
  return date;
}

interface ContextInfo {
  readonly icon: IconName;
  readonly eyebrow: string;
  readonly title: string;
  readonly meta: string;
}

function contextInfo(props: TimerPageProps, view: TimerViewKey): ContextInfo {
  const plan = props.plan ?? null;
  const exec = props.execution ?? null;
  if (isIdleView(view)) {
    if (view === "idle-countup") {
      return {
        icon: "timer",
        eyebrow: "正计时",
        title: "自由专注",
        meta: "不限时 · 由你结束 · 不会自动进入休息",
      };
    }
    if (view !== "idle-ready") {
      const empty = emptyReasonText(view, props);
      return {
        icon:
          resolveEmptyReason(props) === "offline" && resolveEmptyReason(props) !== "loading"
            ? "sync"
            : "timer",
        eyebrow: empty.eyebrow,
        title: empty.title,
        meta: empty.meta,
      };
    }
    const smart = props.planMode === undefined || props.planMode === "smart";
    const task = plan?.chosenTitle ?? plan?.nextTitle ?? null;
    const title =
      task !== null
        ? task
        : plan?.kind === "fallback"
          ? "自由专注"
          : plan?.headline || "专注这一刻";
    let meta = "";
    if (plan !== null) {
      if (plan.kind === "fallback") {
        meta = `${smart ? "智能安排 · " : ""}${plan.kindLabel ?? "今天没有后续安排 · 4 颗兜底"}`;
      } else {
        const label =
          plan.kindLabel ??
          (smart ? "智能安排" : props.planMode === "count" ? "按颗数排" : "到点");
        meta = `${smart ? "智能安排 · " : ""}${label}${plan.axisEndLabel ? ` · ${plan.axisEndLabel}` : ""}`;
      }
    }
    return { icon: "calendar", eyebrow: "即将专注", title, meta };
  }

  const paused = isPausedView(view);
  const phase = phaseOrDefault(props);
  if (phase === "short_break" || phase === "long_break") {
    const rounds = exec?.rounds ?? plan?.planRounds ?? [];
    const index = exec?.index ?? props.cycleIndex;
    const count = rounds.length > 0 ? rounds.length : props.cycles;
    const nextRound = exec?.rounds[index + 1];
    const nextLabel = nextRound
      ? `下一颗 ${Math.max(1, Math.round(nextRound.focusMs / 60_000))} 分钟`
      : "休息后这份计划结束";
    return {
      icon: "timer",
      eyebrow: paused ? "休息已暂停" : "正在休息",
      title: paused ? "先缓一缓，再继续休息" : phase === "long_break" ? "好好休息一会儿" : "离开一下屏幕",
      meta: paused
        ? `休息读数已冻结在 ${props.remainingLabel}`
        : `第 ${Math.min(count, index + 1)} 颗完成 · 共 ${count} 颗 · ${nextLabel}`,
    };
  }

  if (phase === "count_up") {
    return {
      icon: "timer",
      eyebrow: paused ? "已暂停" : "正在正计时",
      title: plan?.chosenTitle ?? "自由专注",
      meta: paused
        ? `读数冻结在 ${countUpReading(props.remainingMs)} · 继续后接着走`
        : "不限时 · 不会自动进入休息 · 结束后记为中途停下",
    };
  }

  const rounds = exec?.rounds ?? plan?.planRounds ?? [];
  const count = rounds.length > 0 ? rounds.length : props.cycles;
  const title = plan?.chosenTitle ?? plan?.nextTitle ?? "专注这一刻";
  const smart = props.planMode === undefined || props.planMode === "smart";
  const meta = paused
    ? `读数冻结在 ${props.remainingLabel} · 继续后接着走`
    : plan !== null && plan.kind !== "fallback"
      ? `${smart ? "智能安排 · " : ""}${plan.kindLabel ?? "专注计划"} · 共 ${count} 颗 · ${plan.axisEndLabel}`
      : `${smart ? "智能安排 · " : ""}共 ${count} 颗${plan?.axisEndLabel ? ` · ${plan.axisEndLabel}` : ""}`;
  return {
    icon: "timer",
    eyebrow: paused ? "已暂停" : "正在专注",
    title,
    meta,
  };
}

function centerEyebrow(props: TimerPageProps, view: TimerViewKey): string {
  if (view === "focus-running") return "专注中";
  if (view === "focus-paused") return "已暂停";
  if (view === "short-running") return "短休息";
  if (view === "long-running") return "长休息";
  if (view === "short-paused" || view === "long-paused") return "已暂停";
  if (view === "countup-running") return "正计时";
  if (view === "countup-paused") return "已暂停";
  if (view === "idle-ready") return "准备开始";
  if (view === "idle-countup") return "自由专注";
  if (view === "idle-offline") return resolveEmptyReason(props) === "loading" ? "正在读取" : "计划不可用";
  if (view === "idle-blocked") return "今日已停止";
  if (view === "idle-until-past") return "时刻已过";
  if (view === "idle-insufficient") return "时间不足";
  return "准备开始";
}

function centerCaption(props: TimerPageProps, view: TimerViewKey): string {
  const plan = props.plan ?? null;
  const exec = props.execution ?? null;
  if (view === "focus-running") {
    const count = exec?.rounds?.length ?? plan?.planRounds?.length ?? props.cycles;
    return `第 ${(exec?.index ?? props.cycleIndex) + 1} 颗 / 共 ${count} 颗`;
  }
  if (view === "focus-paused" || view === "countup-paused" || view === "short-paused" || view === "long-paused") {
    return "读数已冻结";
  }
  if (view === "short-running" || view === "long-running") return "休息一下";
  if (view === "countup-running") {
    const total = Math.max(1, props.phaseTotalMs);
    const cycle = Math.floor(Math.max(0, props.remainingMs) / total) + 1;
    return `第 ${cycle} 圈 · 每圈 ${Math.max(1, Math.round(total / 60_000))} 分钟`;
  }
  if (view === "idle-ready") {
    const min = firstFocusMin(plan, Math.max(1, Math.round(props.phaseTotalMs / 60_000)));
    return plan !== null ? `共 ${plan.roundCount} 颗 · 第 1 颗 ${min} 分钟` : `第 1 颗 ${min} 分钟`;
  }
  if (view === "idle-countup") return "不限时 · 由你结束";
  if (view === "idle-offline" || view === "idle-blocked" || view === "idle-until-past" || view === "idle-insufficient") {
    return "暂不可用";
  }
  return props.caption ?? "";
}

function hintText(props: TimerPageProps, view: TimerViewKey): string {
  const plan = props.plan ?? null;
  if (isPausedView(view)) return props.hint ?? "";
  if (view === "focus-running" || view === "short-running" || view === "long-running") {
    return props.hint ?? "";
  }
  if (view === "countup-running") {
    return "不会自动进入休息；结束时按「中途停下」记账，由你收尾。";
  }
  if (view === "idle-countup") {
    const total = Math.max(1, Math.round(props.phaseTotalMs / 60_000));
    return `每圈 ${total} 分钟；不自动进入休息，结束时按「中途停下」记账。`;
  }
  if (view === "idle-ready") {
    if (plan === null) return "";
    const min = firstFocusMin(plan);
    if (plan.lastFocusMin !== null && plan.deadlineLabel !== null) {
      return `这一颗 ${min} 分钟；末颗缩到 ${plan.lastFocusMin} 分钟，到 ${plan.deadlineLabel} 收手。`;
    }
    if (plan.lastFocusMin !== null) {
      return `这一颗 ${min} 分钟；末颗缩到 ${plan.lastFocusMin} 分钟。`;
    }
    return `共 ${plan.roundCount} 颗；这一颗 ${min} 分钟，休息 ${plan.breakMin} 分钟。`;
  }
  if (view === "idle-blocked") return "先别开始；用「到点」自己选结束时刻，或改用正计时。";
  if (view === "idle-until-past") return "把时间往后调一点，或者切到明天。";
  if (view === "idle-insufficient") return "把下一项往后挪，或改用不受日程限制的正计时。";
  if (view === "idle-offline") {
    return resolveEmptyReason(props) === "loading" ? "" : "离线时仍可查看读数；恢复连接后按当前安排重新预排。";
  }
  return "";
}

interface ActionView {
  readonly label: string;
  readonly onPress?: () => void;
  readonly disabled?: boolean;
}

function primaryAction(props: TimerPageProps, view: TimerViewKey): ActionView {
  if (view === "idle-ready") {
    return {
      label: props.busy === true ? "正在开始…" : "开始专注",
      disabled: props.busy === true,
      onPress: () => props.onCommand("start"),
    };
  }
  if (view === "idle-countup") {
    return {
      label: props.busy === true ? "正在开始…" : "开始正计时",
      disabled: props.busy === true,
      onPress: () => (props.onStartCountUp ? props.onStartCountUp() : props.onCommand("start")),
    };
  }
  if (view === "idle-offline") {
    return {
      label: resolveEmptyReason(props) === "loading" ? "正在读取…" : "计划不可用",
      disabled: true,
    };
  }
  if (view === "idle-blocked") return { label: "今日智能已停止", disabled: true };
  if (view === "idle-until-past") return { label: "暂无可执行计划", disabled: true };
  if (view === "idle-insufficient") return { label: "暂无可执行计划", disabled: true };
  if (view === "focus-running") {
    return { label: "暂停", onPress: () => props.onCommand("pause") };
  }
  if (view === "focus-paused") {
    return { label: "继续专注", onPress: () => props.onCommand("resume") };
  }
  if (view === "short-running" || view === "long-running") {
    return { label: "暂停休息", onPress: () => props.onCommand("pause") };
  }
  if (view === "short-paused" || view === "long-paused") {
    return { label: "继续休息", onPress: () => props.onCommand("resume") };
  }
  if (view === "countup-running") {
    return { label: "暂停", onPress: () => props.onCommand("pause") };
  }
  if (view === "countup-paused") {
    return { label: "继续专注", onPress: () => props.onCommand("resume") };
  }
  return { label: "开始专注", disabled: true };
}

function secondaryAction(props: TimerPageProps, view: TimerViewKey): ActionView | null {
  if (view === "focus-running") {
    return { label: "提前结束", onPress: () => props.onCommand("skip") };
  }
  if (view === "focus-paused") {
    return { label: "结束并记录", onPress: () => props.onCommand("skip") };
  }
  if (view === "countup-running" || view === "countup-paused") {
    return { label: "结束并记录", onPress: () => props.onCommand("skip") };
  }
  if (view === "short-running" || view === "long-running" || view === "short-paused" || view === "long-paused") {
    return { label: "跳过休息", onPress: () => props.onCommand("skip") };
  }
  if (view === "idle-offline") {
    if (resolveEmptyReason(props) === "loading") return null;
    return props.onRetryPlan
      ? { label: "重新连接", onPress: props.onRetryPlan }
      : null;
  }
  if (view === "idle-blocked") {
    return props.onUseUntil ? { label: "改用到点", onPress: props.onUseUntil } : null;
  }
  if (view === "idle-until-past" || view === "idle-insufficient") {
    return props.onUseCountUp ? { label: "改用正计时", onPress: props.onUseCountUp } : null;
  }
  return null;
}

function tertiaryAction(props: TimerPageProps, view: TimerViewKey): ActionView | null {
  if (view === "focus-paused" || view === "countup-paused") {
    return { label: "放弃本段", onPress: () => props.onCommand("reset") };
  }
  return null;
}

function actionNote(props: TimerPageProps, view: TimerViewKey): string {
  const plan = props.plan ?? null;
  if (view === "idle-ready") {
    if (plan === null) return "";
    return `共 ${plan.roundCount} 颗${plan.axisEndLabel ? ` · ${plan.axisEndLabel}` : ""}`;
  }
  if (view === "idle-countup") return "不限时 · 由你结束";
  if (view === "idle-offline") {
    return resolveEmptyReason(props) === "loading"
      ? "读完这份安排就可以开始。"
      : "计时读数不受影响；恢复连接后即可继续。";
  }
  if (view === "idle-blocked") return "智能不排到夜里，你可以自己选结束时刻。";
  if (view === "idle-until-past") return "把时间往后调一点，或改用正计时。";
  if (view === "idle-insufficient") return "先调整安排，或改用不受日程限制的正计时。";
  return "";
}

function hasPlanRounds(props: TimerPageProps): boolean {
  const exec = props.execution ?? null;
  if (exec !== null && (exec.rounds?.length ?? 0) > 0) return true;
  const plan = props.plan ?? null;
  return plan !== null && (plan.planRounds?.length ?? 0) > 0;
}

function hasRhythm(props: TimerPageProps, view: TimerViewKey): boolean {
  if (view === "idle-countup" || view === "countup-running" || view === "countup-paused") return true;
  if (view === "idle-ready") {
    const plan = props.plan ?? null;
    return plan !== null && plan.roundCount > 0;
  }
  if (view.startsWith("focus") || view.startsWith("short") || view.startsWith("long")) {
    return hasPlanRounds(props);
  }
  return false;
}

function countUpMeta(props: TimerPageProps, view: TimerViewKey): string {
  if (view === "idle-countup") return "不会自动进入休息 · 由你结束";
  const total = Math.max(1, props.phaseTotalMs);
  const cycle = Math.floor(Math.max(0, props.remainingMs) / total) + 1;
  return `第 ${cycle} 圈 · 每圈 ${Math.max(1, Math.round(total / 60_000))} 分钟`;
}


// ── 页面 ────────────────────────────────────────────────────────────────

const RING_VIEWBOX = 120;
const RING_CENTER = 60;
const RING_RADIUS = 54;
const RING_STROKE = 7;

function dialSize(narrow: boolean): number {
  return narrow ? 220 : 236;
}

function cardSurface(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    backgroundColor: c.panelBg,
    borderWidth: 0.5,
    borderColor: c.separator,
    borderRadius: narrow ? 18 : 20,
    boxShadow: cardOutline(),
  };
}

export function TimerPage(props: TimerPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  const plan = (): TimerPlanView => props.plan ?? EMPTY_PLAN;
  const today = (): TimerTodayView => props.today ?? EMPTY_TODAY;
  const records = (): readonly TimerRecordView[] => props.records ?? EMPTY_RECORDS;
  const view = () => resolveTimerViewKey(props);
  const phase = () => phaseOrDefault(props);
  const tone = () => timerTone(viewToneKey(view()));
  const paused = () => isPausedView(view());
  const idle = () => isIdleView(view());
  const hasToday = () => today().completed + today().interrupted > 0 || records().length > 0;
  const size = () => dialSize(narrow());
  const scale = () => size() / RING_VIEWBOX;
  const countUp = () => phase() === "count_up";
  const reading = () => dialReading(props, view());
  const execution = (): RhythmExecution | null => {
    if (props.execution !== undefined) return props.execution;
    if (props.status === "idle" || props.plan === null || props.plan === undefined) return null;
    return (props.plan.planRounds?.length ?? 0) > 0
      ? { index: props.cycleIndex, rounds: props.plan.planRounds ?? [] }
      : null;
  };
  const ctx = () => contextInfo(props, view());
  const primary = () => primaryAction(props, view());
  const secondary = () => secondaryAction(props, view());
  const tertiary = () => tertiaryAction(props, view());
  const note = () => actionNote(props, view());
  const hint = () => hintText(props, view());
  const config = () => props.configLabel;
  const active = () => props.status !== "idle";
  const immersiveEnabled = () => active() && props.onImmersive !== undefined;
  const dialAria = () => {
    const v = view();
    if (v === "idle-ready" || v === "idle-countup") return `番茄钟，${centerEyebrow(props, v)}，${reading()}`;
    if (isIdleView(v)) return `番茄钟，${centerEyebrow(props, v)}，暂不可用`;
    return `番茄钟，${centerEyebrow(props, v)}，${reading()}`;
  };
  const readingFont = () => {
    const text = reading();
    if (text.length >= 8) return narrow() ? 34 : 38;
    if (text.length >= 7) return narrow() ? 38 : 42;
    return narrow() ? 48 : 52;
  };
  const completedMinutes = () => today().completedMin;
  const completedPct = () => {
    const total = today().completedMin + today().interruptedMin;
    if (total <= 0) return 0;
    return Math.max(0, Math.min(100, (today().completedMin / total) * 100));
  };

  return (
    <View
      class="flex-col"
      accessibilityLabel="番茄钟"
      style={{
        width: "100%",
        maxWidth: 940,
        alignSelf: "center",
        gap: narrow() ? 12 : 14,
      }}
    >
      {/* ── 页头：标题 + 状态胶囊 + 副标题 + 操作 ─────────────────────── */}
      <View class="flex-col" style={{ gap: 3 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <View class="flex-row items-center" style={{ gap: 8, flexShrink: 1, minWidth: 0 }}>
            <Text
              style={{
                color: c().label1,
                fontSize: narrow() ? 24 : 23,
                fontWeight: "700",
                letterSpacing: -0.2,
                flexShrink: 1,
              }}
            >
              番茄钟
            </Text>
            <View
              class="flex-row items-center"
              style={{
                gap: 5,
                height: 24,
                paddingLeft: 9,
                paddingRight: 9,
                borderRadius: 12,
                backgroundColor: active() ? tone().soft : c().fill2,
                flexShrink: 0,
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: active() ? tone().line : c().label3,
                }}
              />
              <Text
                style={{
                  color: active() ? tone().ink : c().label2,
                  fontSize: 11,
                  fontWeight: "600",
                }}
              >
                {statusLabel(props, view())}
              </Text>
            </View>
          </View>

          <View class="flex-row items-center" style={{ gap: 6, flexShrink: 0 }}>
            <If when={props.onToggleSound !== undefined}>
              <View
                role="button"
                accessibilityLabel={props.soundOn === false ? "开启提示音" : "关闭提示音"}
                accessibilityState={{ selected: props.soundOn !== false }}
                focusVisibleStyle={focusRing()}
                onPress={() => props.onToggleSound?.()}
                hoverStyle={{ opacity: 0.84 }}
                activeStyle={{ opacity: 0.68 }}
                class="flex-row items-center justify-center"
                style={{
                  height: 44,
                  width: narrow() ? 44 : undefined,
                  paddingLeft: narrow() ? 0 : 11,
                  paddingRight: narrow() ? 0 : 11,
                  paddingTop: 12, paddingBottom: 12,
                  gap: 5,
                  borderRadius: 22,
                  backgroundColor: props.soundOn === false ? c().fill2 : tone().soft,
                  opacity: props.soundOn === false ? 0.78 : 1,
                }}
              >
                <Icon
                  name={props.soundOn === false ? "mute" : "volume"}
                  size={14}
                  color={props.soundOn === false ? c().label2 : tone().ink}
                />
                <If when={!narrow()}>
                  <Text
                    style={{
                      color: props.soundOn === false ? c().label2 : tone().ink,
                      fontSize: 12,
                      fontWeight: "500",
                    }}
                  >
                    提示音
                  </Text>
                </If>
              </View>
            </If>
            <If when={active() && props.onCollapse !== undefined}>
              <View
                role="button"
                accessibilityLabel="收起"
                focusVisibleStyle={focusRing()}
                onPress={() => props.onCollapse?.()}
                hoverStyle={{ opacity: 0.86 }}
                activeStyle={{ opacity: 0.7 }}
                class="flex-row items-center justify-center"
                style={{
                  height: 44,
                  paddingLeft: narrow() ? 0 : 11,
                  paddingRight: narrow() ? 0 : 11,
                  paddingTop: 12, paddingBottom: 12,
                  width: narrow() ? 44 : undefined,
                  gap: 5,
                  borderRadius: 22,
                  backgroundColor: c().fill3,
                }}
              >
                <Icon name="chevD" size={14} color={c().label1} />
                <If when={!narrow()}>
                  <Text style={{ color: c().label1, fontSize: 12, fontWeight: "500" }}>收起</Text>
                </If>
              </View>
            </If>
            <View
              role="button"
              accessibilityLabel="进入专注模式"
              accessibilityState={{ disabled: !immersiveEnabled() }}
              focusVisibleStyle={focusRing()}
              onPress={() => {
                if (immersiveEnabled()) props.onImmersive?.();
              }}
              hoverStyle={immersiveEnabled() ? { opacity: 0.86 } : undefined}
              activeStyle={immersiveEnabled() ? { opacity: 0.7 } : undefined}
              class="flex-row items-center justify-center"
              style={{
                height: 44,
                paddingLeft: narrow() ? 0 : 11,
                paddingRight: narrow() ? 0 : 11,
                paddingTop: 12, paddingBottom: 12,
                width: narrow() ? 44 : undefined,
                gap: 5,
                borderRadius: 22,
                backgroundColor: immersiveEnabled() ? tone().soft : c().fill2,
                opacity: immersiveEnabled() ? 1 : 0.62,
              }}
            >
              <Icon name="grid" size={14} color={immersiveEnabled() ? tone().ink : c().label2} />
              <If when={!narrow()}>
                <Text
                  style={{
                    color: immersiveEnabled() ? tone().ink : c().label2,
                    fontSize: 12,
                    fontWeight: "500",
                  }}
                >
                  专注模式
                </Text>
              </If>
            </View>
          </View>
        </View>
        <Text
          style={{
            color: c().label2,
            fontSize: 11.5,
            lineHeight: 16,
            paddingLeft: 1,
            paddingRight: 1,
          }}
        >
          {subtitleLabel(props, view())}
        </Text>
      </View>

      {/* ── 完成回流条（结束回流）：整份计划自然完成 / 有颗被提前结束 / 正计时结束 ── */}
      <If when={props.completion !== undefined && props.completion !== null}>
        <View
          class="flex-row items-start"
          style={{
            gap: 10,
            paddingLeft: 11,
            paddingRight: 11,
            paddingTop: 10,
            paddingBottom: 10,
            borderRadius: 15,
            backgroundColor: timerTone("focus").soft,
            borderWidth: 0.5,
            borderColor: timerTone("focus").ring,
          }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: timerTone("focus").solid,
              flexShrink: 0,
            }}
          >
            <Icon name="check" size={14} color={timerTone("focus").onSolid} strokeWidth={2} />
          </View>
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>
              {props.completion?.title ?? ""}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 16 }}>
              {props.completion?.text ?? ""}
            </Text>
          </View>
          <If when={props.onDismissCompletion !== undefined}>
            <View
              role="button"
              accessibilityLabel="关闭完成提示"
              focusVisibleStyle={focusRing()}
              hitSlop={8}
              onPress={() => props.onDismissCompletion?.()}
              class="items-center justify-center"
              style={{ width: 26, height: 26, borderRadius: 13, flexShrink: 0 }}
            >
              <Icon name="x" size={14} color={c().label2} />
            </View>
          </If>
        </View>
      </If>

      {/* ── 计时主卡 ──────────────────────────────────────────────────── */}
      <View
        class="flex-col"
        style={{
          padding: narrow() ? 16 : 20,
          borderRadius: narrow() ? 20 : 22,
          borderWidth: 0.5,
          borderColor: tone().ring,
          backgroundColor: tone().softer,
          boxShadow: cardOutline(),
          gap: narrow() ? 14 : 16,
        }}
      >
        <View
          style={{
            flexDirection: narrow() ? "column" : "row",
            alignItems: narrow() ? "stretch" : "center",
            gap: narrow() ? 12 : 20,
          }}
        >
          {/* 环 + 读数 */}
          <View
            class="items-center justify-center"
            style={{ flexShrink: 0, alignSelf: "center" }}
          >
            <View
              style={{
                position: "relative",
                width: size(),
                height: size(),
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Canvas
                role="image"
                accessibilityLabel={dialAria()}
                style={{ width: size(), height: size() }}
                draw={(cx) => {
                  const colors = palette();
                  const factor = dialSize(props.narrow === true) / RING_VIEWBOX;
                  cx.scale(factor, factor);
                  cx.lineWidth = RING_STROKE;
                  cx.lineCap = "round";
                  cx.beginPath();
                  cx.arc(RING_CENTER, RING_CENTER, RING_RADIUS, 0, Math.PI * 2);
                  cx.strokeStyle = colors.fill3;
                  cx.stroke();
                  const fraction = progressOf(props);
                  if (fraction > 0.0001) {
                    cx.beginPath();
                    cx.arc(
                      RING_CENTER,
                      RING_CENTER,
                      RING_RADIUS,
                      -Math.PI / 2,
                      -Math.PI / 2 + fraction * Math.PI * 2,
                    );
                    cx.strokeStyle = timerTone(viewToneKey(resolveTimerViewKey(props))).line;
                    cx.stroke();
                  }
                }}
              />
              <View
                class="items-center justify-center"
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  top: 0,
                  bottom: 0,
                  gap: 2,
                  paddingLeft: 14,
                  paddingRight: 14,
                }}
              >
                <Text
                  style={{
                    color: tone().ink,
                    fontSize: 11.5,
                    fontWeight: "600",
                    textAlign: "center",
                  }}
                >
                  {centerEyebrow(props, view())}
                </Text>
                <Text
                  style={{
                    numberOfLines: 1,
                    color: c().label1,
                    fontSize: readingFont(),
                    lineHeight: readingFont() * 1.18,
                    fontWeight: "600",
                    fontVariant: ["tabular-nums"],
                    textAlign: "center",
                  }}
                >
                  {reading()}
                </Text>
                <Text
                  style={{
                    color: c().label2,
                    fontSize: 10.5,
                    lineHeight: 15,
                    textAlign: "center",
                    fontWeight: "500",
                  }}
                >
                  {centerCaption(props, view())}
                </Text>
              </View>
            </View>
          </View>

          {/* 上下文 + 提示 + 操作 */}
          <View style={{ flex: 1, minWidth: 0, gap: narrow() ? 9 : 10 }}>
            <View
              class="flex-row items-center"
              style={{
                gap: 10,
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 9,
                paddingBottom: 9,
                borderRadius: 14,
                backgroundColor: c().panelBg,
                borderWidth: 0.5,
                borderColor: c().separator,
              }}
            >
              <View
                class="items-center justify-center"
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  backgroundColor: tone().soft,
                  flexShrink: 0,
                }}
              >
                <Icon name={ctx().icon} size={17} color={tone().ink} />
              </View>
              <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text
                  style={{
                    color: tone().ink,
                    fontSize: 10.5,
                    fontWeight: "600",
                  }}
                >
                  {ctx().eyebrow}
                </Text>
                <Text
                  style={{
                    numberOfLines: 2,
                    color: c().label1,
                    fontSize: narrow() ? 14.5 : 15,
                    fontWeight: "700",
                    lineHeight: 20,
                  }}
                >
                  {ctx().title}
                </Text>
                <If when={(ctx().meta ?? "").length > 0}>
                  <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
                    {ctx().meta}
                  </Text>
                </If>
              </View>
            </View>

            <If when={(hint() ?? "").length > 0}>
              <View class="flex-row items-start" style={{ gap: 6, paddingLeft: 2, paddingRight: 2 }}>
                <View style={{ marginTop: 1, flexShrink: 0 }}>
                  <Icon name="spark" size={13} color={tone().ink} />
                </View>
                <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 17, flex: 1, minWidth: 0 }}>
                  {hint()}
                </Text>
              </View>
            </If>

            {/* 唯一主操作 + 次操作；破坏性的「放弃本段」降级为文字动作。 */}
            <View
              class="flex-row items-center"
              style={{
                gap: 8,
                flexWrap: "wrap",
                marginTop: 1,
              }}
            >
              <View
                role="button"
                accessibilityLabel={primary().label}
                accessibilityState={{ disabled: primary().disabled === true }}
                focusVisibleStyle={focusRing()}
                disabled={primary().disabled === true}
                onPress={primary().disabled === true ? undefined : primary().onPress}
                hoverStyle={primary().disabled === true ? undefined : { opacity: 0.88 }}
                activeStyle={primary().disabled === true ? undefined : { opacity: 0.74 }}
                class="flex-row items-center justify-center"
                style={{
                  flexGrow: narrow() ? 1 : 0,
                  flexBasis: narrow() ? 0 : undefined,
                  minWidth: narrow() ? 0 : 142,
                  height: narrow() ? 50 : 44,
                  paddingLeft: 20,
                  paddingRight: 20,
                  borderRadius: narrow() ? 25 : 22,
                  backgroundColor: primary().disabled === true ? c().fill4 : tone().solid,
                  boxShadow: primary().disabled === true ? undefined : `0 4px 14px ${tone().ring}`,
                  flexShrink: 0,
                }}
              >
                <If when={!primary().disabled}>
                  <View style={{ marginRight: 6 }}>
                    <Icon
                      name={
                        paused() || view() === "idle-ready" || view() === "idle-countup"
                          ? "play"
                          : "pause"
                      }
                      size={14}
                      color={tone().onSolid}
                      strokeWidth={2}
                    />
                  </View>
                </If>
                <Text
                  style={{
                    color: primary().disabled === true ? c().label2 : tone().onSolid,
                    fontSize: narrow() ? 15 : 13.5,
                    fontWeight: "700",
                  }}
                >
                  {primary().label}
                </Text>
              </View>

              <If when={secondary() !== null}>
                <View
                  role="button"
                  accessibilityLabel={secondary()?.label ?? ""}
                  focusVisibleStyle={focusRing()}
                  onPress={secondary()?.onPress}
                  hoverStyle={{ opacity: 0.86 }}
                  activeStyle={{ opacity: 0.72 }}
                  class="flex-row items-center justify-center"
                  style={{
                    flexGrow: narrow() ? 1 : 0,
                    flexBasis: narrow() ? 0 : undefined,
                    minWidth: narrow() ? 0 : 112,
                    height: narrow() ? 50 : 44,
                    paddingLeft: 16,
                    paddingRight: 16,
                    borderRadius: narrow() ? 25 : 22,
                    backgroundColor: c().fill3,
                    flexShrink: 0,
                  }}
                >
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: narrow() ? 14.5 : 13,
                      fontWeight: "600",
                    }}
                  >
                    {secondary()?.label ?? ""}
                  </Text>
                </View>
              </If>

              <If when={tertiary() !== null}>
                <View
                  role="button"
                  accessibilityLabel={tertiary()?.label ?? ""}
                  focusVisibleStyle={focusRing()}
                  onPress={tertiary()?.onPress}
                  hoverStyle={{ opacity: 0.86 }}
                  activeStyle={{ opacity: 0.7 }}
                  hitSlop={8}
                  class="items-center justify-center"
                  style={{ minHeight: 40, paddingLeft: 8, paddingRight: 8 }}
                >
                  <Text style={{ color: c().dangerText, fontSize: 12.5, fontWeight: "600" }}>
                    {tertiary()?.label ?? ""}
                  </Text>
                </View>
              </If>
            </View>

            <If when={note().length > 0}>
              <Text
                style={{
                  color: c().label2,
                  fontSize: 11,
                  lineHeight: 16,
                  paddingLeft: 2,
                  paddingRight: 2,
                }}
              >
                {note()}
              </Text>
            </If>

            <Text
              style={{
                color: c().label2,
                fontSize: 10.5,
                lineHeight: 15,
                paddingLeft: 2,
                paddingRight: 2,
              }}
            >
              {config()}
            </Text>

            {/* 某种空态在手机上仍要能打开安排抽屉：桌面左二栏本来就是安排面板。 */}
            <If
              when={
                narrow() &&
                idle() &&
                view() !== "idle-ready" &&
                view() !== "idle-countup" &&
                resolveEmptyReason(props) !== "loading" &&
                props.onOpenPlan !== undefined
              }
            >
              <View class="flex-row items-center justify-center">
                <View
                  testID="timer-open-plan-empty"
                  role="button"
                  accessibilityLabel="打开安排"
                  focusVisibleStyle={focusRing()}
                  onPress={props.onOpenPlan}
                  hoverStyle={{ opacity: 0.86 }}
                  activeStyle={{ opacity: 0.72 }}
                  class="flex-row items-center"
                  style={{
                    gap: 5,
                    height: 34,
                    paddingLeft: 12,
                    paddingRight: 12,
                    borderRadius: 17,
                    backgroundColor: c().fill3,
                    alignSelf: "center",
                  }}
                >
                  <Icon name="grid" size={13} color={c().label1} />
                  <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
                    调整安排
                  </Text>
                </View>
              </View>
            </If>
          </View>
        </View>

        <If when={hasRhythm(props, view())}>
          <View style={{ height: 0.5, backgroundColor: c().separator, width: "100%" }} />
          <RhythmRail
            plan={props.plan ?? null}
            execution={execution()}
            mode={view() === "idle-countup" || view() === "idle-ready" ? "preview" : countUp() ? "countup" : "execution"}
            phase={phase()}
            status={props.status}
            remainingMs={props.remainingMs}
            phaseTotalMs={props.phaseTotalMs}
            countUp={countUp()}
            narrow={narrow()}
            tone={tone()}
            countUpMeta={countUp() ? countUpMeta(props, view()) : undefined}
            onAdjust={
              idle() && props.planInSidebar !== true && props.onOpenPlan !== undefined
                ? props.onOpenPlan
                : undefined
            }
          />
        </If>
      </View>

      {/* ── 今日：没有真实记录时只留一张空态卡，不显示 0 分钟的账卡 ───────── */}
      <If when={!hasToday()}>
        <View
          class="items-center"
          accessibilityLabel="今日记录"
          style={{
            ...cardSurface(narrow()),
            paddingTop: 18,
            paddingBottom: 18,
            paddingLeft: 16,
            paddingRight: 16,
            gap: 7,
          }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              backgroundColor: c().fill3,
            }}
          >
            <Icon name="history" size={16} color={c().label2} />
          </View>
          <Text style={{ color: c().label1, fontSize: 13.5, fontWeight: "600" }}>
            今天还没有专注记录
          </Text>
          <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 17, textAlign: "center" }}>
            走完一颗番茄，或提前结束，都会记在这里；不会补演示数据。
          </Text>
        </View>
      </If>

      <If when={hasToday()}>
        <View
          style={{
            flexDirection: narrow() ? "column" : "row",
            alignItems: "stretch",
            gap: 12,
            width: "100%",
          }}
        >
          <If when={today().completed + today().interrupted > 0}>
            <View
              accessibilityLabel="今日专注"
              style={{
                ...cardSurface(narrow()),
                flex: 1,
                minWidth: 0,
                padding: 15,
                gap: 8,
              }}
            >
              <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <Icon name="chart" size={15} color={timerTone("focus").ink} />
                  <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>今日专注</Text>
                </View>
                <Text style={{ color: c().label2, fontSize: 10.5 }}>{dateLabel()}</Text>
              </View>

              <View class="flex-row items-end justify-between" style={{ gap: 10 }}>
                <View class="flex-row items-baseline" style={{ gap: 5 }}>
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: narrow() ? 32 : 36,
                      lineHeight: narrow() ? 36 : 40,
                      fontWeight: "700",
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {completedMinutes()}
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 12 }}>分钟</Text>
                </View>
                <Text style={{ color: c().label2, fontSize: 11, marginBottom: 4 }}>完整专注</Text>
              </View>

              <View
                class="flex-row"
                accessibilityElementsHidden
                style={{
                  height: 8,
                  borderRadius: 4,
                  overflow: "hidden",
                  backgroundColor: c().fill4,
                  width: "100%",
                }}
              >
                <If when={today().completedMin > 0}>
                  <View
                    style={{
                      width: `${today().interruptedMin > 0 ? completedPct() : 100}%`,
                      height: "100%",
                      backgroundColor: timerTone("focus").line,
                    }}
                  />
                </If>
              </View>

              <If when={today().completed > 0}>
                <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                  <View class="flex-row items-center" style={{ gap: 6, flexShrink: 1, minWidth: 0 }}>
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: timerTone("focus").line,
                        flexShrink: 0,
                      }}
                    />
                    <Text style={{ color: c().label2, fontSize: 11 }}>
                      {`${today().completed} 段 · 完整走完`}
                    </Text>
                  </View>
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: 11,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {`${today().completedMin} 分钟`}
                  </Text>
                </View>
              </If>
              <If when={today().interrupted > 0}>
                <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
                  <View class="flex-row items-center" style={{ gap: 6, flexShrink: 1, minWidth: 0 }}>
                    <View
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 3,
                        backgroundColor: c().label3,
                        flexShrink: 0,
                      }}
                    />
                    <Text style={{ color: c().label2, fontSize: 11 }}>
                      {`${today().interrupted} 段 · 中途停下`}
                    </Text>
                  </View>
                  <Text
                    style={{
                      color: c().label2,
                      fontSize: 11,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {`${today().interruptedMin} 分钟`}
                  </Text>
                </View>
              </If>
            </View>
          </If>

          <If when={records().length > 0}>
            <View
              accessibilityLabel="今日记录"
              style={{
                ...cardSurface(narrow()),
                flex: 1,
                minWidth: 0,
                padding: 15,
                gap: 2,
              }}
            >
              <View class="flex-row items-center justify-between" style={{ gap: 8, marginBottom: 4 }}>
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <Icon name="history" size={15} color={timerTone("focus").ink} />
                  <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>今日记录</Text>
                </View>
                <If when={props.onOpenAgenda !== undefined}>
                  <View
                    role="button"
                    accessibilityLabel="在日程中查看"
                    focusVisibleStyle={focusRing()}
                    onPress={() => props.onOpenAgenda?.()}
                    hoverStyle={{ opacity: 0.84 }}
                    activeStyle={{ opacity: 0.7 }}
                    hitSlop={8}
                    class="flex-row items-center"
                    style={{ gap: 3, minHeight: 28 }}
                  >
                    <Text style={{ color: timerTone("focus").ink, fontSize: 11, fontWeight: "600" }}>
                      在日程中查看
                    </Text>
                    <Icon name="chevR" size={12} color={timerTone("focus").ink} />
                  </View>
                </If>
              </View>

              <Each of={records()}>
                {(record) => (
                  <View
                    class="flex-row items-center"
                    style={{
                      gap: 8,
                      paddingTop: 8,
                      paddingBottom: 8,
                      borderTopWidth: 0.5,
                      borderTopColor: c().separator,
                    }}
                  >
                    <Text
                      style={{
                        color: c().label2,
                        fontSize: 11.5,
                        width: 38,
                        fontVariant: ["tabular-nums"],
                        flexShrink: 0,
                      }}
                    >
                      {record().at}
                    </Text>
                    <View
                      class="items-center justify-center"
                      style={{
                        width: 21,
                        height: 21,
                        borderRadius: 11,
                        backgroundColor: record().aborted
                          ? c().fill3
                          : timerTone("focus").soft,
                        flexShrink: 0,
                      }}
                    >
                      <Icon
                        name={record().aborted ? "pause" : "check"}
                        size={11}
                        color={record().aborted ? c().label2 : timerTone("focus").ink}
                        strokeWidth={2}
                      />
                    </View>
                    <Text
                      style={{
                        numberOfLines: 1,
                        color: record().aborted ? c().label2 : c().label1,
                        fontSize: 12,
                        fontWeight: record().aborted ? "500" : "600",
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {record().title}
                    </Text>
                    <View
                      style={{
                        paddingLeft: 7,
                        paddingRight: 7,
                        paddingTop: 2,
                        paddingBottom: 2,
                        borderRadius: 8,
                        backgroundColor: record().aborted
                          ? c().fill3
                          : timerTone("focus").soft,
                        flexShrink: 0,
                      }}
                    >
                      <Text
                        style={{
                          color: record().aborted ? c().label2 : timerTone("focus").ink,
                          fontSize: 10,
                          fontWeight: "600",
                        }}
                      >
                        {record().aborted ? "中途停下" : "完整"}
                      </Text>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>

      <Text
        style={{
          color: c().label2,
          fontSize: 10.5,
          lineHeight: 16,
          paddingLeft: 3,
          paddingRight: 3,
          textAlign: "center",
        }}
      >
        {props.offline === true
          ? "离线：读数继续按本机时钟走，恢复连接后继续同步。"
          : "计时以服务端时间锚点为准，本机只负责显示与换算。"}
      </Text>
    </View>
  );
}

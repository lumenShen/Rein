// 本次节律：把「当前这一颗、刚完成的颗、下一段休息」放在同一条按分钟等比的轨上。
//
// 视觉与计时环同源：当前段里的填充宽度 = 本阶段已用比例（不是另一个独立倒计时），
// 主卡片里的环负责「这一阶段」，这条轨负责「整份计划走到哪」。预览与执行都从这里出，
// 避免一处按颗数均分、一处按时长。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";

import { Icon } from "./Icon";
import type { TimerPlanRound, TimerPlanView, TimerStatus } from "../pages/TimerPage";
import { focusRing, palette } from "../theme";
import type { TimerTone } from "../theme";

export type RhythmPhase = "focus" | "short_break" | "long_break" | "count_up";

export interface RhythmExecution {
  readonly index: number;
  readonly rounds: readonly TimerPlanRound[];
}

export interface RhythmRailProps {
  readonly plan: TimerPlanView | null;
  /** 执行中的计划快照；空闲预览时为 `null`。 */
  readonly execution?: RhythmExecution | null;
  readonly mode: "preview" | "execution" | "countup";
  readonly phase?: RhythmPhase;
  readonly status: TimerStatus;
  readonly remainingMs?: number;
  readonly phaseTotalMs?: number;
  readonly countUp?: boolean;
  readonly narrow?: boolean;
  readonly tone: TimerTone;
  /** 仅手机/窄布局的空闲态提供：打开安排抽屉。桌面常驻栏不重复此入口。 */
  readonly onAdjust?: () => void;
  readonly compact?: boolean;
  /** 计数模式的标题/副题（由页面决定「第几圈」）。 */
  readonly countUpMeta?: string;
}

interface RailSegment {
  readonly key: string;
  readonly kind: "focus" | "break";
  readonly label: string;
  readonly sub: string;
  readonly state: "done" | "current" | "next" | "upcoming";
  readonly grow: number;
  readonly minWidth: number;
  readonly progressPct: number;
  readonly long: boolean;
  readonly dense: boolean;
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

function focusProgressPct(
  kind: "focus" | "break",
  phase: RhythmPhase,
  status: TimerStatus,
  remainingMs: number,
  phaseTotalMs: number,
): number {
  if (status === "idle" || phaseTotalMs <= 0) return 0;
  if ((phase === "focus" && kind === "focus") || (phase !== "focus" && kind === "break")) {
    return clamp01((phaseTotalMs - remainingMs) / phaseTotalMs) * 100;
  }
  return 0;
}

function buildPreviewSegments(plan: TimerPlanView, narrow: boolean, compact: boolean): RailSegment[] {
  const rounds = plan.planRounds ?? [];
  const count = rounds.length;
  const dense = count > 6;
  const focusMinWidth = compact ? (dense ? 18 : 26) : narrow ? (dense ? 24 : 42) : dense ? 28 : 48;
  const breakMinWidth = compact ? (dense ? 13 : 20) : narrow ? (dense ? 18 : 36) : dense ? 22 : 42;
  const out: RailSegment[] = [];
  rounds.forEach((round, index) => {
    const focusMin = Math.max(1, Math.round(round.focusMs / 60_000));
    const isLastShort =
      index === count - 1 && plan.lastFocusMin !== null && plan.lastFocusMin < plan.focusMin;
    out.push({
      key: `f${index}`,
      kind: "focus",
      label: index === 0 && !compact ? `第${index + 1}颗` : dense ? `${index + 1}` : `第${index + 1}颗`,
      sub: `${focusMin}′${isLastShort && !compact ? " · 末颗" : ""}`,
      state: index === 0 ? "next" : "upcoming",
      grow: focusMin,
      minWidth: focusMinWidth,
      progressPct: 0,
      long: false,
      dense,
    });
    if (round.breakAfterMs !== null && round.breakAfterMs > 0) {
      const breakMin = Math.max(1, Math.round(round.breakAfterMs / 60_000));
      out.push({
        key: `b${index}`,
        kind: "break",
        label: round.longBreak ? (compact ? "长" : "长休") : compact ? "休" : "短休",
        sub: `${breakMin}′`,
        state: "upcoming",
        grow: breakMin,
        minWidth: breakMinWidth,
        progressPct: 0,
        long: round.longBreak,
        dense,
      });
    }
  });
  return out;
}

function buildExecutionSegments(
  execution: RhythmExecution,
  plan: TimerPlanView | null,
  phase: RhythmPhase,
  status: TimerStatus,
  remainingMs: number,
  phaseTotalMs: number,
  narrow: boolean,
  compact: boolean,
): RailSegment[] {
  const rounds = execution.rounds ?? [];
  const count = rounds.length;
  const index = Math.max(0, Math.min(count - 1, execution.index));
  const dense = count > 6;
  const focusMinWidth = compact ? (dense ? 18 : 26) : narrow ? (dense ? 24 : 42) : dense ? 28 : 48;
  const breakMinWidth = compact ? (dense ? 13 : 20) : narrow ? (dense ? 18 : 36) : dense ? 22 : 42;
  const inBreak = phase === "short_break" || phase === "long_break";
  const paused = status === "paused";
  const out: RailSegment[] = [];
  rounds.forEach((round, i) => {
    const focusMin = Math.max(1, Math.round(round.focusMs / 60_000));
    const focusState: RailSegment["state"] =
      phase === "focus"
        ? i < index
          ? "done"
          : i === index
            ? status === "idle"
              ? "next"
              : "current"
            : "upcoming"
        : i <= index
          ? "done"
          : "upcoming";
    const lastShort =
      i === count - 1 &&
      plan !== null &&
      plan.lastFocusMin !== null &&
      plan.lastFocusMin < plan.focusMin;
    out.push({
      key: `f${i}`,
      kind: "focus",
      label:
        focusState === "done" && !dense
          ? `✓ 第${i + 1}颗`
          : dense
            ? `${i + 1}`
            : `第${i + 1}颗`,
      sub: `${focusMin}′${lastShort && !dense ? " · 末颗" : ""}`,
      state: focusState,
      grow: focusMin,
      minWidth: focusMinWidth,
      progressPct:
        focusState === "current"
          ? focusProgressPct("focus", phase, status, remainingMs, phaseTotalMs)
          : 0,
      long: false,
      dense,
    });
    if (round.breakAfterMs !== null && round.breakAfterMs > 0) {
      const breakMin = Math.max(1, Math.round(round.breakAfterMs / 60_000));
      const breakState: RailSegment["state"] = inBreak
        ? i < index
          ? "done"
          : i === index
            ? "current"
            : "upcoming"
        : phase === "focus"
          ? i < index
            ? "done"
            : "upcoming"
          : "upcoming";
      out.push({
        key: `b${i}`,
        kind: "break",
        label: round.longBreak ? (dense ? "长" : "长休") : dense ? "休" : "短休",
        sub: `${breakMin}′`,
        state: breakState,
        grow: breakMin,
        minWidth: breakMinWidth,
        progressPct:
          breakState === "current"
            ? focusProgressPct("break", phase, status, remainingMs, phaseTotalMs)
            : 0,
        long: round.longBreak,
        dense,
      });
    }
  });
  // paused 不是新的段类型：时间冻住、颜色换暂停色；这里只保留状态语义。
  void paused;
  return out;
}

function segmentStyle(segment: RailSegment, tone: TimerTone, c: ReturnType<typeof palette>): ViewStyle {
  const base: ViewStyle = {
    flexGrow: segment.grow,
    flexBasis: 0,
    minWidth: segment.minWidth,
    position: "relative",
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: segment.dense ? 6 : 8,
    paddingBottom: segment.dense ? 5 : 7,
    paddingLeft: 2,
    paddingRight: 2,
    borderRadius: segment.kind === "break" ? 9 : 11,
    borderWidth: 1,
    borderColor: c.separator,
    backgroundColor: c.fill3,
  };
  if (segment.state === "done") {
    return {
      ...base,
      borderColor: tone.ring,
      backgroundColor: tone.soft,
    };
  }
  if (segment.state === "current") {
    return {
      ...base,
      borderWidth: 1.5,
      borderColor: tone.line,
      backgroundColor: tone.soft,
    };
  }
  if (segment.state === "next") {
    return {
      ...base,
      borderColor: tone.ring,
      backgroundColor: tone.soft,
    };
  }
  return base;
}

export function RhythmRail(props: RhythmRailProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  const compact = () => props.compact === true;
  const phase = (): RhythmPhase => props.phase ?? "focus";
  const tone = () => props.tone;
  const status = () => props.status;
  const countUp = () => props.mode === "countup";

  const segments = (): RailSegment[] => {
    if (countUp()) return [];
    if (props.mode === "execution") {
      const exec = props.execution ?? null;
      if (exec !== null && (exec.rounds?.length ?? 0) > 0) {
        return buildExecutionSegments(
          exec,
          props.plan,
          phase(),
          status(),
          props.remainingMs ?? 0,
          props.phaseTotalMs ?? 0,
          narrow(),
          compact(),
        );
      }
    }
    const plan = props.plan;
    if (plan === null || plan.planRounds.length === 0) return [];
    return buildPreviewSegments(plan, narrow(), compact());
  };

  const hasSegments = (): boolean => segments().length > 0;
  const title = (): string => {
    if (countUp()) return "不限时专注";
    return "本次节律";
  };
  const metaText = (): string => {
    if (countUp()) return props.countUpMeta ?? "不会自动进入休息";
    if (props.mode === "preview") {
      const plan = props.plan;
      if (plan === null) return "";
      return `共 ${plan.roundCount} 颗 · ${plan.axisEndLabel}`;
    }
    const exec = props.execution ?? null;
    const count = exec?.rounds?.length ?? props.plan?.roundCount ?? 0;
    if (count === 0) return "";
    const index = exec?.index ?? 0;
    const pausedLabel = status() === "paused" ? " · 已暂停" : "";
    if (phase() === "short_break" || phase() === "long_break") {
      return `第 ${Math.min(count, index + 1)} 颗完成 · ${phase() === "long_break" ? "长休" : "短休"}中${pausedLabel}`;
    }
    return `第 ${Math.min(count, index + 1)} / ${count} 颗${pausedLabel} · ${props.plan?.axisEndLabel ?? ""}`;
  };
  const leftAxis = (): string => {
    if (countUp()) {
      const reading = props.remainingMs ?? 0;
      return `已专注 ${countUpReading(reading)}`;
    }
    if (props.mode === "preview") {
      return props.plan?.nowLabel ? `现在 ${props.plan.nowLabel}` : "现在";
    }
    return props.plan?.nowLabel ? `${props.plan.nowLabel} 开始` : "已开始";
  };
  const rightAxis = (): string => {
    if (countUp()) return "由你结束";
    return props.plan?.axisEndLabel ?? "";
  };
  const countPct = (): number => {
    const total = props.phaseTotalMs ?? 0;
    if (total <= 0) return 0;
    return clamp01(((props.remainingMs ?? 0) % total) / total) * 100;
  };

  return (
    <View class="flex-col" style={{ width: "100%", gap: compact() ? 0 : 10 }}>
      <If when={!compact()}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, minHeight: 28 }}>
          <View class="flex-row items-center" style={{ gap: 6, flexShrink: 1, minWidth: 0 }}>
            <Icon name="activity" size={14} color={c().label2} />
            <Text
              style={{
                color: c().label1,
                fontSize: narrow() ? 12.5 : 13,
                fontWeight: "600",
              }}
            >
              {title()}
            </Text>
          </View>
          <View class="flex-row items-center" style={{ gap: 8, flexShrink: 1, minWidth: 0 }}>
            <Text
              style={{
                numberOfLines: 1,
                color: c().label2,
                fontSize: narrow() ? 10.5 : 11,
                flexShrink: 1,
                fontVariant: ["tabular-nums"],
              }}
            >
              {metaText()}
            </Text>
            <If when={props.onAdjust !== undefined}>
              <View
                testID="timer-open-plan"
                role="button"
                accessibilityLabel="打开安排"
                focusVisibleStyle={focusRing()}
                onPress={props.onAdjust}
                hoverStyle={{ opacity: 0.86 }}
                activeStyle={{ opacity: 0.72 }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  height: 30,
                  paddingLeft: 10,
                  paddingRight: 10,
                  borderRadius: 15,
                  backgroundColor: tone().soft,
                  flexShrink: 0,
                }}
              >
                <Icon name="grid" size={13} color={tone().ink} />
                <Text style={{ color: tone().ink, fontSize: 11, fontWeight: "600" }}>
                  调整安排
                </Text>
              </View>
            </If>
          </View>
        </View>
      </If>

      {/* 正计时：没有计划段，只画「本圈走到哪」。 */}
      <If when={countUp()}>
        <View class="flex-col" style={{ gap: compact() ? 0 : 8 }}>
          <View
            style={{
              height: compact() ? 10 : 12,
              borderRadius: 6,
              backgroundColor: c().fill4,
              overflow: "hidden",
              width: "100%",
            }}
          >
            <View
              style={{
                width: `${countPct()}%`,
                height: "100%",
                borderRadius: 6,
                backgroundColor: tone().line,
              }}
            />
          </View>
          <If when={!compact()}>
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text
                style={{
                  color: c().label2,
                  fontSize: 11,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {leftAxis()}
              </Text>
              <Text style={{ color: c().label2, fontSize: 11 }}>{rightAxis()}</Text>
            </View>
          </If>
        </View>
      </If>

      {/* 计划轨：专注段与休息段都按时长 grow，最小宽度只保可点/可读。 */}
      <If when={!countUp() && hasSegments()}>
        <View class="flex-col" style={{ gap: compact() ? 0 : 8 }}>
          <View
            class="flex-row items-stretch"
            accessibilityElementsHidden={compact()}
            style={{ gap: compact() ? 3 : narrow() ? 4 : 5, width: "100%" }}
          >
            <Each of={segments()}>
              {(segment) => (
                <View
                  style={segmentStyle(segment(), tone(), c())}
                >
                  <If when={segment().progressPct > 0}>
                    <View
                      style={{
                        position: "absolute",
                        left: 0,
                        top: 0,
                        bottom: 0,
                        width: `${segment().progressPct}%`,
                        backgroundColor: tone().line,
                        opacity: 0.2,
                      }}
                    />
                  </If>
                  <Text
                    style={{
                      numberOfLines: 1,
                      color:
                        segment().state === "done" || segment().state === "current" || segment().state === "next"
                          ? tone().ink
                          : c().label1,
                      fontSize: segment().dense ? 9.5 : compact() ? 10 : narrow() ? 10.5 : 11,
                      fontWeight:
                        segment().state === "current" || segment().state === "next" || segment().state === "done"
                          ? "600"
                          : "500",
                      textAlign: "center",
                    }}
                  >
                    {segment().label}
                  </Text>
                  <Text
                    style={{
                      numberOfLines: 1,
                      color:
                        segment().state === "done" || segment().state === "current" || segment().state === "next"
                          ? tone().ink
                          : c().label2,
                      fontSize: segment().dense ? 8.5 : compact() ? 8.5 : 9.5,
                      marginTop: 1,
                      fontVariant: ["tabular-nums"],
                      opacity: 0.9,
                      textAlign: "center",
                    }}
                  >
                    {segment().sub}
                  </Text>
                </View>
              )}
            </Each>
          </View>
          <If when={!compact()}>
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text
                style={{
                  color: c().label2,
                  fontSize: 11,
                  fontVariant: ["tabular-nums"],
                  flexShrink: 1,
                }}
              >
                {leftAxis()}
              </Text>
              <Text
                style={{
                  numberOfLines: 1,
                  color: c().label2,
                  fontSize: 11,
                  fontVariant: ["tabular-nums"],
                  textAlign: "right",
                  flexShrink: 1,
                }}
              >
                {rightAxis()}
              </Text>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}

/** 正计时读数：HH:MM:SS（小时也保留两位，便于和倒计时的 mm:ss 区分）。 */
export function countUpReading(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

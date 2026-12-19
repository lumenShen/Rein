// 「安排专注」面板：桌面左二栏的常驻 inspector 与手机底部抽屉共用这一份渲染。
//
// 结构（重设计）：
//   标题 / 副题（抽屉有抓杆与关闭）
//   四种排法 tabs ── 当前一句说明
//   预览卡：任务 / 排法标签 / 时长节律小轨 / 两端时间
//   参数卡：智能缓冲、按颗数颗数、到点时间轮
//   时长卡：专注 / 休息（正计时时休息不进入）
//   说明行
//   底栏：摘要 + 预计结束 + 开始（只有抽屉里有主按钮；桌面主按钮在计时主卡）
//
// 纪律：
//   1. 壳不排计划：颗数、末颗、预计结束全来自 `GET /v1/timer/plan`。
//   2. 「开始」把服务端排出的颗列表原样送回（`start_plan`），不重排。
//   3. 运行 / 暂停时整个编辑器切成只读锁定摘要：不允许边跑边改出「看到的计划」与
//      「正在跑的计划」不一致。

import { Scroll, Text, View } from "nsh";
import type { ViewStyle } from "nsh";

import { createPresence } from "../lib/motionRuntime";
import type { TimerPlanRound, TimerPlanView, TimerStatus } from "../pages/TimerPage";
import { TimeWheel } from "./TimeWheel";
import type { UntilValue } from "./TimeWheel";
import { Icon } from "./Icon";
import { GlassSurface } from "./GlassSurface";
import { RhythmRail } from "./RhythmRail";
import type { RhythmExecution } from "./RhythmRail";
import { METRICS, focusRing, palette, timerTone } from "../theme";
import { pad2 } from "../ui/format";

/** 四种排法。`count_up` 不是「排」，是「不排，一直记」。 */
export type FocusPlanMode = "smart" | "until" | "count" | "count_up";

/** 窄屏抽屉的圆角（与详情浮层一致）。 */
const METRICS_SHEET = METRICS.sheetRadius;

/** 专注时长的可调范围（旧版同为 5..120，步进 5）。 */
export const FOCUS_MIN_RANGE = { min: 5, max: 120, step: 5 } as const;
/** 休息时长的可调范围（旧版同为 5..30，步进 1）。 */
export const BREAK_MIN_RANGE = { min: 5, max: 30, step: 1 } as const;
/** 空档缓冲的范围（旧版同为 0..60，步进 5）。 */
export const BUFFER_MIN_RANGE = { min: 0, max: 60, step: 5 } as const;

export interface FocusPlanSheetProps {
  readonly open: boolean;
  /**
   * 形态：
   * - `sheet`：手机上的底部抽屉（绝对定位 + 背景模糊，有「关闭」）；
   * - `column`：桌面左二栏的常驻面板（跟随布局、不遮内容、没有「关闭」）。
   */
  readonly variant?: "sheet" | "column";
  readonly narrow: boolean;
  readonly mode: FocusPlanMode;
  /** 当前模式下服务端排出来的计划；`null` = 还没读到（不显示假数字）。 */
  readonly plan: TimerPlanView | null;
  /** 按颗数模式下的颗数（1..24）。 */
  readonly count: number;
  /** 智能模式的空档缓冲（分钟）。 */
  readonly bufferMin: number;
  /** 缓冲是否已经记住（记住了就写「下次自动沿用」）。 */
  readonly bufferRemembered: boolean;
  /** 到点模式选中的截止时刻（今天/明天 + 时:分）。 */
  readonly until: UntilValue;
  /** 选中的时刻已经过去了：不给计划，也不发请求。 */
  readonly untilPast: boolean;
  /** 正在输入哪一列（`null` = 都是滚轮形态）。 */
  readonly untilEditing: "hour" | "minute" | null;
  readonly untilDraft: string;
  readonly onUntil: (next: UntilValue) => void;
  readonly onUntilEdit: (column: "hour" | "minute" | null) => void;
  /** 点数字键（0..9），由壳拼进草稿。 */
  readonly onUntilDigit: (digit: string) => void;
  /** 退格。 */
  readonly onUntilBackspace: () => void;
  readonly onUntilCommit: () => void;
  /** 今天已完成的整轮（长休按它偏移）。 */
  readonly cyclesDone: number;
  /** 请求在飞：按钮置灰，避免连点排出两份计划。 */
  readonly busy: boolean;
  readonly status: TimerStatus;
  /** 当前配置的专注 / 休息分钟数（`TimerConfig`，不是本地草稿）。 */
  readonly focusMin: number;
  readonly breakMin: number;
  readonly onMode: (mode: FocusPlanMode) => void;
  readonly onCount: (count: number) => void;
  readonly onBuffer: (minutes: number) => void;
  /** 相对现在的偏移分钟数（+30 / +45 / +1 小时），由壳换算成绝对时刻去问服务端。 */
  readonly onUntilOffset: (minutes: number) => void;
  readonly onFocusMin: (minutes: number) => void;
  readonly onBreakMin: (minutes: number) => void;
  readonly onStart: () => void;
  readonly onStartCountUp: () => void;
  readonly onClose: () => void;
  /** 执行中的计划快照与当前阶段：用于锁定摘要与节律轨。 */
  readonly execution?: { readonly index: number; readonly rounds: readonly TimerPlanRound[] } | null;
  readonly phase?: "focus" | "short_break" | "long_break" | "count_up";
  /** 当前读数文案（mm:ss），锁定摘要里说明「冻结在哪」。 */
  readonly reading?: string;
}

const MODE_LABEL: Record<FocusPlanMode, string> = {
  smart: "智能",
  until: "到点",
  count: "按颗数",
  count_up: "正计时",
};

const MODE_HINT: Record<FocusPlanMode, string> = {
  smart: "当前没有进行中的待办：排到下一个待办之前，并留一段缓冲。",
  until: "给一个截止时刻，能塞几颗排几颗；末颗可以缩短。",
  count: "给一个颗数，排整颗、不压缩末颗，结束时间跟着算。",
  count_up: "做多久算多久，不自动进入休息；结束后记为中途停下。",
};

const MODES: readonly FocusPlanMode[] = ["smart", "until", "count", "count_up"];

interface StepperProps {
  readonly label: string;
  readonly value: number;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onValue: (value: number) => void;
  readonly disabled?: boolean;
}

/** `− 值 +` 步进器：视觉 32px，命中区 44px；值仍按「20 分钟 / 4 颗」整串读出。 */
function Stepper(props: StepperProps) {
  const c = () => palette();
  const clamp = (value: number) => Math.max(props.min, Math.min(props.max, value));
  const btn = (): ViewStyle => ({
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: props.disabled === true ? c().fill3 : c().fill4,
    opacity: props.disabled === true ? 0.5 : 1,
  });
  return (
    <View class="flex-row items-center" style={{ gap: 6 }}>
      <View
        role="button"
        accessibilityLabel={`减少${props.label}`}
        accessibilityState={{ disabled: props.disabled === true }}
        focusVisibleStyle={focusRing()}
        hitSlop={7}
        onPress={() => {
          if (props.disabled !== true) props.onValue(clamp(props.value - props.step));
        }}
        hoverStyle={props.disabled === true ? undefined : { opacity: 0.84 }}
        activeStyle={props.disabled === true ? undefined : { opacity: 0.68 }}
        style={btn()}
      >
        <Text style={{ color: c().label1, fontSize: 17, lineHeight: 20, fontWeight: "500" }}>−</Text>
      </View>
      <Text
        style={{
          color: c().label1,
          fontSize: 13,
          minWidth: 45,
          textAlign: "center",
          fontVariant: ["tabular-nums"],
          fontWeight: "600",
        }}
      >
        {`${props.value} ${props.unit}`}
      </Text>
      <View
        role="button"
        accessibilityLabel={`增加${props.label}`}
        accessibilityState={{ disabled: props.disabled === true }}
        focusVisibleStyle={focusRing()}
        hitSlop={7}
        onPress={() => {
          if (props.disabled !== true) props.onValue(clamp(props.value + props.step));
        }}
        hoverStyle={props.disabled === true ? undefined : { opacity: 0.84 }}
        activeStyle={props.disabled === true ? undefined : { opacity: 0.68 }}
        style={btn()}
      >
        <Text style={{ color: c().label1, fontSize: 17, lineHeight: 20, fontWeight: "500" }}>+</Text>
      </View>
    </View>
  );
}

export function FocusPlanSheet(props: FocusPlanSheetProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const plan = () => props.plan;
  const running = () => props.status !== "idle";
  const isColumn = () => props.variant === "column";
  const focusTone = () => timerTone("focus");
  const isCountUp = () => props.mode === "count_up";

  /* ── 底栏文案 ─────────────────────────────────────────────────────────── */

  const footTitle = (): string => {
    if (isCountUp()) return "正计时";
    const current = plan();
    if (current === null || current.roundCount === 0) return "时间不足";
    return `共 ${current.roundCount} 颗`;
  };

  const footSub = (): string => {
    if (isCountUp()) return "不限时 · 由你结束";
    const current = plan();
    if (current === null || current.roundCount === 0) return "至少留 10 分钟";
    const base = `专注 ${current.focusMin} · 休息 ${current.breakMin}`;
    return current.lastFocusMin === null ? base : `${base} · 末颗 ${current.lastFocusMin}`;
  };

  const footEnd = (): string => {
    if (isCountUp()) return "—";
    return plan()?.endsAtLabel ?? "—";
  };

  const canStart = (): boolean =>
    !props.busy &&
    !running() &&
    (isCountUp() || (plan()?.roundCount ?? 0) > 0);

  const noteText = (): string => {
    if (isCountUp()) {
      return "适合「做多久算多久」的深工作；结束后按中途停下记账，不进入休息。";
    }
    const current = plan();
    if (current === null) {
      return props.untilPast
        ? "这个时刻已经过去了：往后调一点，或者切到明天。"
        : props.busy
          ? "正在读取计划…"
          : "读不到计划：宿主未连接。";
    }
    if (current.roundCount === 0) {
      return "可用时间不足 10 分钟，换一个更晚的到点或正计时吧。";
    }
    const head = `${current.availableMin} 分钟排 ${current.roundCount} 颗`;
    return current.lastFocusMin === null ? `${head}。` : `${head}，末颗缩到 ${current.lastFocusMin} 分钟。`;
  };

  const planReady = (): boolean => !isCountUp() && plan() !== null && plan()!.roundCount > 0;
  const planEmptyTitle = (): string => {
    if (props.untilPast) return "这个截止时刻已经过去了";
    if (plan() === null) return props.busy ? "正在读取计划" : "读不到专注计划";
    return "排不出一颗完整番茄";
  };

  const presence = createPresence({
    open: () => props.open && !isColumn(),
    kind: "sheet",
    anchor: "bottom",
  });

  const panelStyle = () => {
    if (isColumn()) {
      return {
        width: METRICS.planPaneW,
        flexShrink: 0,
        boxSizing: "border-box" as const,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 14,
        paddingBottom: 14,
        backgroundColor: c().winBg,
      };
    }
    if (narrow()) {
      return {
        position: "absolute" as const,
        left: 8,
        right: 8,
        bottom: 8,
        zIndex: 6,
        maxHeight: "84%" as const,
        overflow: "hidden" as const,
        borderRadius: METRICS_SHEET,
      };
    }
    return {
      position: "absolute" as const,
      right: 16,
      bottom: 16,
      zIndex: 6,
      width: METRICS.sheetWidth,
      maxHeight: "84%" as const,
      overflow: "hidden" as const,
      borderRadius: 18,
      backgroundColor: c().winBg,
      boxShadow: c().inspectorShadow,
    };
  };

  const cardStyle = () => ({
    marginTop: 10,
    padding: 12,
    borderRadius: 14,
    backgroundColor: c().panelBg,
    borderWidth: 0.5,
    borderColor: c().separator,
  });

  const sheetTopPad = () => (isColumn() ? 0 : 8);
  const sheetSidePad = () => (isColumn() ? 0 : 18);

  /* ── 预览小轨：按时长 grow，专注/休息都能一眼看出比例 ───────────────── */
  const previewSegments = (): readonly {
    readonly key: string;
    readonly kind: "focus" | "break";
    readonly grow: number;
    readonly label: string;
  }[] => {
    const current = plan();
    if (current === null) return [];
    const out: { key: string; kind: "focus" | "break"; grow: number; label: string }[] = [];
    current.planRounds.forEach((round, index) => {
      const focusMin = Math.max(1, Math.round(round.focusMs / 60_000));
      const lastShort =
        index === current.roundCount - 1 &&
        current.lastFocusMin !== null &&
        current.lastFocusMin < current.focusMin;
      out.push({
        key: `pf${index}`,
        kind: "focus",
        grow: focusMin,
        label: `${focusMin}′${lastShort ? "末" : ""}`,
      });
      if (round.breakAfterMs !== null && round.breakAfterMs > 0) {
        const breakMin = Math.max(1, Math.round(round.breakAfterMs / 60_000));
        out.push({
          key: `pb${index}`,
          kind: "break",
          grow: breakMin,
          label: `${breakMin}′`,
        });
      }
    });
    return out;
  };

  const PreviewTrack = () => (
    <View class="flex-row items-stretch" accessibilityElementsHidden style={{ gap: 3, width: "100%" }}>
      <Each of={previewSegments()}>
        {(segment) => (
          <View
            class="items-center justify-center"
            style={{
              flexGrow: segment().grow,
              flexBasis: 0,
              height: 34,
              borderRadius: segment().kind === "focus" ? 10 : 9,
              backgroundColor: segment().kind === "focus" ? focusTone().soft : c().fill3,
              borderWidth: 0.5,
              borderColor: segment().kind === "focus" ? focusTone().ring : c().separator,
              paddingLeft: 1,
              paddingRight: 1,
            }}
          >
            <Text
              style={{
                color: segment().kind === "focus" ? focusTone().ink : c().label2,
                fontSize: segment().kind === "focus" ? 9.5 : 8.5,
                fontWeight: segment().kind === "focus" ? "600" : "500",
                fontVariant: ["tabular-nums"],
                textAlign: "center",
              }}
            >
              {segment().label}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );

  /* ── 锁定摘要（运行 / 暂停） ─────────────────────────────────────────── */
  const LockedPanel = () => {
    const exec = (): RhythmExecution | null => {
      if (props.execution !== undefined) return props.execution;
      return null;
    };
    const rounds = () => exec()?.rounds ?? plan()?.planRounds ?? [];
    const count = () => rounds().length;
    const index = () => exec()?.index ?? 0;
    const phase = () => props.phase ?? (isCountUp() ? "count_up" : "focus");
    const paused = () => props.status === "paused";
    const isBreak = () => phase() === "short_break" || phase() === "long_break";
    const tone = () => timerTone(paused() ? "pause" : isCountUp() ? "focus" : phase() === "short_break" ? "short" : phase() === "long_break" ? "long" : "focus");
    return (
      <View class="flex-col" style={{ gap: 10 }}>
        <View
          class="flex-row items-start"
          style={{
            ...cardStyle(),
            marginTop: 0,
            gap: 9,
            backgroundColor: tone().soft,
            borderColor: tone().ring,
          }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              backgroundColor: c().panelBg,
              flexShrink: 0,
            }}
          >
            <Icon name="lock" size={14} color={tone().ink} />
          </View>
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "700" }}>计划已锁定</Text>
            <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
              {isCountUp()
                ? "正计时进行中。不限时、不进入休息；结束后按中途停下记账。"
                : isBreak()
                  ? "休息中。结束本次计划后可重新安排；跳过休息会直接进入下一颗。"
                  : paused()
                    ? "计时已暂停。结束本次计划后可重新安排；现在不开放改参数。"
                    : "专注进行中。结束本次计划后可重新安排；现在改参数会造成「看到的计划」与「正在跑的计划」不一致。"}
            </Text>
          </View>
        </View>

        <View class="flex-col" style={{ ...cardStyle(), gap: 6 }}>
          <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>
              {isCountUp()
                ? "自由专注"
                : isBreak()
                  ? `${phase() === "long_break" ? "长休" : "短休"}中`
                  : `第 ${Math.min(count() || 1, index() + 1)} 颗`}
            </Text>
            <Text style={{ color: tone().ink, fontSize: 11.5, fontWeight: "600" }}>
              {paused() ? "已暂停" : isCountUp() ? "不限时" : `${Math.min(count() || 1, index() + 1)} / ${Math.max(1, count())}`}
            </Text>
          </View>
          <If when={!isCountUp() && count() > 0}>
            <RhythmRail
              plan={plan()}
              execution={exec()}
              mode="execution"
              phase={phase()}
              status={props.status}
              remainingMs={0}
              phaseTotalMs={1}
              narrow
              tone={tone()}
              compact
            />
          </If>
          <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
            {isCountUp()
              ? `已专注 ${props.reading ?? "00:00:00"} · 不会自动进入休息`
              : isBreak()
                ? `休息读数${paused() ? "冻结" : "进行"}在 ${props.reading ?? "--:--"}；休息结束后自动进入下一颗`
                : `读数${paused() ? "冻结" : "剩余"} ${props.reading ?? "--:--"}；结束本段后按「中途停下」记账`}
          </Text>
        </View>

        <View class="flex-row items-start" style={{ gap: 6, paddingLeft: 2, paddingRight: 2 }}>
          <View style={{ marginTop: 1, flexShrink: 0 }}>
            <Icon name="timer" size={13} color={c().label2} />
          </View>
          <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16, flex: 1, minWidth: 0 }}>
            计划保持只读；想改节奏，先把本次计划结束或放弃。
          </Text>
        </View>
      </View>
    );
  };

  /* ── 抽屉底栏 + 列底栏 ───────────────────────────────────────────────── */
  const Footer = () => (
    <View
      style={{
        paddingTop: 10,
        borderTopWidth: 0.5,
        borderTopColor: c().separator,
        gap: 8,
      }}
    >
      <View class="flex-row items-end justify-between" style={{ gap: 10 }}>
        <View class="flex-col" style={{ flexShrink: 1, minWidth: 0 }}>
          <Text style={{ color: c().label1, fontSize: 14.5, fontWeight: "700" }}>
            {footTitle()}
          </Text>
          <Text
            style={{
              color: c().label2,
              fontSize: 10.5,
              marginTop: 2,
              fontVariant: ["tabular-nums"],
            }}
          >
            {footSub()}
          </Text>
        </View>
        <View class="flex-col items-end" style={{ flexShrink: 0 }}>
          <Text style={{ color: c().label2, fontSize: 10.5 }}>预计结束</Text>
          <Text style={{ color: c().label1, fontSize: 14.5, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
            {footEnd()}
          </Text>
        </View>
      </View>

      <If when={!isColumn()}>
        <View
          role="button"
          accessibilityLabel={isCountUp() ? "开始正计时" : "按这份计划开始"}
          accessibilityState={{ disabled: !canStart() }}
          focusVisibleStyle={focusRing()}
          disabled={!canStart()}
          onPress={canStart() ? (isCountUp() ? props.onStartCountUp : props.onStart) : undefined}
          hoverStyle={canStart() ? { opacity: 0.88 } : undefined}
          activeStyle={canStart() ? { opacity: 0.74 } : undefined}
          class="flex-row items-center justify-center"
          style={{
            height: 48,
            borderRadius: 24,
            backgroundColor: canStart() ? focusTone().solid : c().fill4,
            gap: 6,
          }}
        >
          <If when={canStart()}>
            <Icon name="play" size={14} color={focusTone().onSolid} strokeWidth={2} />
          </If>
          <Text
            style={{
              color: canStart() ? focusTone().onSolid : c().label2,
              fontSize: 14.5,
              fontWeight: "700",
            }}
          >
            {props.busy ? "正在排…" : isCountUp() ? "开始正计时" : "开始专注"}
          </Text>
        </View>
      </If>

      <If when={isColumn()}>
        <Text style={{ color: c().label2, fontSize: 10.5, lineHeight: 15 }}>
          主卡上点「开始专注」后，这份预览会原样执行并锁定。
        </Text>
      </If>
    </View>
  );

  /* ── 编辑器主体 ──────────────────────────────────────────────────────── */
  const Editor = () => (
    <View class="flex-col" style={{ width: "100%" }}>
      {/* 四种排法：一排切换，不是二级菜单 */}
      <View
        class="flex-row items-center"
        style={{
          gap: 2,
          padding: 3,
          borderRadius: 13,
          backgroundColor: c().fill3,
        }}
      >
        <Each of={MODES}>
          {(mode) => {
            const activeTab = () => props.mode === mode();
            return (
              <View
                role="button"
                accessibilityLabel={`排法：${MODE_LABEL[mode()]}`}
                accessibilityState={{ selected: activeTab() }}
                focusVisibleStyle={focusRing()}
                onPress={() => props.onMode(mode())}
                hoverStyle={activeTab() ? undefined : { opacity: 0.8 }}
                activeStyle={{ opacity: 0.68 }}
                class="items-center justify-center"
                style={{
                  flexGrow: 1,
                  flexBasis: 0,
                  height: 34,
                  borderRadius: 10,
                  backgroundColor: activeTab() ? c().panelBg : "transparent",
                  borderWidth: activeTab() ? 0.5 : 0,
                  borderColor: c().separator,
                }}
              >
                <Text
                  style={{
                    color: activeTab() ? focusTone().ink : c().label1,
                    fontSize: 11.5,
                    fontWeight: activeTab() ? "700" : "500",
                  }}
                >
                  {MODE_LABEL[mode()]}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>

      <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16, marginTop: 9, paddingLeft: 1, paddingRight: 1 }}>
        {MODE_HINT[props.mode]}
      </Text>

      {/* 预览卡：抬头 + 节律小轨 + 两端时间 */}
      <If when={planReady()}>
        <View style={cardStyle()}>
          <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600", flexShrink: 1, minWidth: 0 }}>
              {plan()?.headline ?? ""}
            </Text>
            <View
              style={{
                paddingLeft: 7,
                paddingRight: 7,
                paddingTop: 3,
                paddingBottom: 3,
                borderRadius: 8,
                backgroundColor: c().fill3,
                flexShrink: 0,
              }}
            >
              <Text style={{ color: c().label2, fontSize: 9.5, fontWeight: "600" }}>
                {plan()?.kindLabel ?? ""}
              </Text>
            </View>
          </View>

          <View style={{ marginTop: 9 }}>
            <PreviewTrack />
          </View>

          <View class="flex-row items-center justify-between" style={{ marginTop: 6 }}>
            <Text style={{ color: c().label2, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>
              {plan()?.nowLabel === null || plan()?.nowLabel === undefined ? "现在" : `现在 ${plan()?.nowLabel}`}
            </Text>
            <Text style={{ color: c().label2, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>
              {plan()?.axisEndLabel ?? ""}
            </Text>
          </View>

          <Text
            style={{
              color: c().label2,
              fontSize: 10.5,
              marginTop: 5,
              fontVariant: ["tabular-nums"],
            }}
          >
            {plan()?.summary ?? ""}
          </Text>
        </View>
      </If>

      {/* 预览为空时给原因，不画一条空轨 */}
      <If when={!isCountUp() && !planReady()}>
        <View
          class="flex-row items-start"
          style={{
            ...cardStyle(),
            gap: 9,
            backgroundColor: c().fill2,
          }}
        >
          <View style={{ marginTop: 1, flexShrink: 0 }}>
            <Icon name="timer" size={15} color={c().label2} />
          </View>
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600" }}>
              {planEmptyTitle()}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>{noteText()}</Text>
          </View>
        </View>
      </If>

      {/* 正计时说明卡 */}
      <If when={isCountUp()}>
        <View
          class="flex-row items-start"
          style={{ ...cardStyle(), gap: 9, backgroundColor: c().fill2 }}
        >
          <View
            class="items-center justify-center"
            style={{
              width: 30,
              height: 30,
              borderRadius: 10,
              backgroundColor: focusTone().soft,
              flexShrink: 0,
            }}
          >
            <Icon name="timer" size={15} color={focusTone().ink} />
          </View>
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>自由专注</Text>
            <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
              不限时 · 不会自动进入休息；结束时记为「中途停下」，不伪装成完整番茄。
            </Text>
          </View>
        </View>
      </If>

      {/* 提前收手：只对「智能排到下一个安排之前」有意义 */}
      <If when={props.mode === "smart"}>
        <View style={cardStyle()}>
          <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
            <View class="flex-col" style={{ flexShrink: 1, minWidth: 0, gap: 1 }}>
              <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>提前收手</Text>
              <Text style={{ color: c().label2, fontSize: 10.5 }}>给下一项留缓冲</Text>
            </View>
            <Stepper
              label="缓冲"
              value={props.bufferMin}
              unit="分钟"
              min={BUFFER_MIN_RANGE.min}
              max={BUFFER_MIN_RANGE.max}
              step={BUFFER_MIN_RANGE.step}
              onValue={props.onBuffer}
            />
          </View>
          <Text style={{ color: c().label2, fontSize: 10.5, lineHeight: 15, marginTop: 8 }}>
            {props.bufferRemembered
              ? `✓ 已记住，下次自动沿用 ${props.bufferMin} 分钟`
              : `改一次就会记住（当前 ${props.bufferMin} 分钟）`}
          </Text>
        </View>
      </If>

      {/* 按颗数 */}
      <If when={props.mode === "count"}>
        <View style={cardStyle()}>
          <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
            <View class="flex-col" style={{ flexShrink: 1, minWidth: 0, gap: 1 }}>
              <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>颗数</Text>
              <Text style={{ color: c().label2, fontSize: 10.5 }}>排整颗 · 不压缩末颗</Text>
            </View>
            <Stepper
              label="颗数"
              value={props.count}
              unit="颗"
              min={1}
              max={24}
              step={1}
              onValue={props.onCount}
            />
          </View>
        </View>
      </If>

      {/* 到点：滚轮 / 输入 */}
      <If when={props.mode === "until"}>
        <View style={cardStyle()}>
          <View class="flex-row items-baseline justify-between" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>截止时刻</Text>
            <Text
              style={{
                color: props.untilPast ? c().dangerText : c().label1,
                fontSize: 13,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {`${props.until.day === 0 ? "今天" : "明天"} ${pad2(props.until.hour)}:${pad2(props.until.minute)}`}
            </Text>
          </View>

          <View style={{ marginTop: 8 }}>
            <TimeWheel
              value={props.until}
              minuteStep={5}
              editing={props.untilEditing}
              draft={props.untilDraft}
              onChange={props.onUntil}
              onEdit={props.onUntilEdit}
              onDigit={props.onUntilDigit}
              onBackspace={props.onUntilBackspace}
              onCommit={props.onUntilCommit}
            />
          </View>

          <View class="flex-row" style={{ gap: 6, marginTop: 10 }}>
            <Each of={[30, 45, 60] as const}>
              {(minutes) => (
                <View
                  role="button"
                  accessibilityLabel={`${minutes()} 分钟后`}
                  focusVisibleStyle={focusRing()}
                  onPress={() => props.onUntilOffset(minutes())}
                  hoverStyle={{ opacity: 0.84 }}
                  activeStyle={{ opacity: 0.7 }}
                  class="items-center justify-center"
                  style={{
                    flexGrow: 1,
                    flexBasis: 0,
                    height: 44,
                    borderRadius: 22,
                    paddingTop: 11,
                    paddingBottom: 11,
                    backgroundColor: c().fill3,
                  }}
                >
                  <Text style={{ color: c().label1, fontSize: 11.5, fontWeight: "600" }}>
                    {`+${minutes()} 分`}
                  </Text>
                </View>
              )}
            </Each>
          </View>

          <If when={props.untilPast}>
            <Text style={{ color: c().dangerText, fontSize: 11, lineHeight: 16, marginTop: 8 }}>
              这个时刻已经过去了：往后调一点，或者切到明天。
            </Text>
          </If>
        </View>
      </If>

      {/* 时长：直接改服务端 config，改完重排 */}
      <View style={cardStyle()}>
        <View class="flex-row items-start" style={{ gap: 8 }}>
          <View class="flex-col" style={{ flexGrow: 1, flexBasis: 0, minWidth: 0 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>专注时长</Text>
            <View style={{ marginTop: 7 }}>
              <Stepper
                label="专注时长"
                value={props.focusMin}
                unit="分钟"
                min={FOCUS_MIN_RANGE.min}
                max={FOCUS_MIN_RANGE.max}
                step={FOCUS_MIN_RANGE.step}
                onValue={props.onFocusMin}
              />
            </View>
            <Text style={{ color: c().label2, fontSize: 10, marginTop: 6, lineHeight: 14 }}>
              整颗不变 · 末颗可缩短
            </Text>
          </View>

          <View style={{ width: 0.5, alignSelf: "stretch", backgroundColor: c().separator }} />

          <View class="flex-col" style={{ flexGrow: 1, flexBasis: 0, minWidth: 0 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "600" }}>休息时长</Text>
            <View style={{ marginTop: 7 }}>
              <If when={props.mode === "count_up"}>
                <Text
                  style={{
                    color: c().label2,
                    fontSize: 13,
                    lineHeight: 30,
                    minWidth: 45,
                    textAlign: "center",
                  }}
                >
                  不进入
                </Text>
              </If>
              <If when={props.mode !== "count_up"}>
                <Stepper
                  label="休息时长"
                  value={props.breakMin}
                  unit="分钟"
                  min={BREAK_MIN_RANGE.min}
                  max={BREAK_MIN_RANGE.max}
                  step={BREAK_MIN_RANGE.step}
                  onValue={props.onBreakMin}
                />
              </If>
            </View>
            <Text style={{ color: c().label2, fontSize: 10, marginTop: 6, lineHeight: 14 }}>
              {props.mode === "count_up" ? "结束后记为中途停下" : "最少 5 分钟"}
            </Text>
          </View>
        </View>
      </View>

      {/* 信息行：保留「N 分钟排 N 颗」的计算来源说明 */}
      <View
        class="flex-row items-start"
        style={{
          gap: 6,
          marginTop: 10,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 8,
          paddingBottom: 8,
          borderRadius: 11,
          backgroundColor: c().fill2,
        }}
      >
        <View style={{ marginTop: 1, flexShrink: 0 }}>
          <Icon name="timer" size={13} color={c().label2} />
        </View>
        <Text style={{ color: c().label2, fontSize: 10.5, lineHeight: 15, flexShrink: 1 }}>{noteText()}</Text>
      </View>

      <If when={isColumn()}>
        <View style={{ marginTop: 12 }}>
          <Footer />
        </View>
      </If>
    </View>
  );

  return (
    <If when={presence.mounted() || isColumn()}>
      <GlassSurface
        kind="sheet"
        enabled={!isColumn() && narrow()}
        class="flex-col"
        accessibilityLabel="安排专注"
        style={{ ...panelStyle() }}
      >
        <View
          class="flex-col"
          style={{
            paddingLeft: sheetSidePad(),
            paddingRight: sheetSidePad(),
            paddingTop: sheetTopPad(),
            gap: isColumn() ? 3 : 2,
          }}
        >
          <If when={!isColumn()}>
            <View class="items-center" style={{ height: 14, justifyContent: "center" }}>
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: c().fill4,
                }}
              />
            </View>
          </If>
          <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
            <View class="flex-col" style={{ flexShrink: 1, minWidth: 0 }}>
              <Text style={{ color: c().label1, fontSize: 18, fontWeight: "700", lineHeight: 24 }}>
                安排专注
              </Text>
              <Text style={{ color: c().label2, fontSize: 11, lineHeight: 16 }}>
                {running()
                  ? "只读执行摘要"
                  : isColumn()
                    ? "先定节奏，再开始。改动会实时更新计划预览。"
                    : "改动会实时更新计划预览。"}
              </Text>
            </View>
            <If when={!isColumn()}>
              <View
                role="button"
                accessibilityLabel="关闭安排专注"
                focusVisibleStyle={focusRing()}
                hitSlop={8}
                onPress={() => presence.dismiss(() => props.onClose())}
                hoverStyle={{ opacity: 0.84 }}
                activeStyle={{ opacity: 0.68 }}
                class="items-center justify-center"
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  paddingTop: 12,
                  paddingBottom: 12,
                  backgroundColor: c().fill3,
                  flexShrink: 0,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon name="x" size={15} color={c().label1} />
              </View>
            </If>
          </View>
        </View>

        <If when={running()}>
          <View
            style={{
              paddingLeft: sheetSidePad(),
              paddingRight: sheetSidePad(),
              paddingTop: 12,
              paddingBottom: isColumn() ? 0 : 14,
              flexShrink: 1,
              minHeight: 0,
            }}
          >
            <LockedPanel />
          </View>
        </If>

        <If when={!running()}>
          <Scroll scrollbar={false} style={{ flexShrink: 1, minHeight: 0 }}>
            <View
              style={{
                paddingLeft: sheetSidePad(),
                paddingRight: sheetSidePad(),
                paddingTop: 12,
                paddingBottom: isColumn() ? 4 : 12,
              }}
            >
              <Editor />
            </View>
          </Scroll>

          <If when={!isColumn()}>
            <View
              style={{
                paddingLeft: 18,
                paddingRight: 18,
                paddingTop: 10,
                paddingBottom: 14,
                borderTopWidth: 0.5,
                borderTopColor: c().separator,
                backgroundColor: c().panelBg,
              }}
            >
              <Footer />
            </View>
          </If>
        </If>
      </GlassSurface>
    </If>
  );
}

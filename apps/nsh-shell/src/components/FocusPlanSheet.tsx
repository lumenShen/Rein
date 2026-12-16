// 「安排专注」抽屉。
//
// 对应旧版 `src/components/pomodoro/FocusPlanSheet.vue`，结构对齐到卡片级：
//
//   标题 + 关闭 │ 四种排法 │ 当前排法的说明 │ 预览卡（接下来 / 比例条 / 收手时刻）
//   │ 提前收手（可记住）│ 专注时长 · 休息时长 │ 信息行 │ 常驻底部摘要 + 开始
//
// 几条纪律：
//
// 1. **不在这里算计划**。颗数、末颗时长、预计结束都由 `GET /v1/timer/plan` 给出（规则在
//    `rein_domain::focus`）。壳改一个参数就重新问一次服务端；本地算一份必然与执行时不一致。
// 2. **时长就是配置**。旧版把「专注时长 / 休息时长」放在抽屉里直接调，v3 也只能这么改：
//    值是服务端 `TimerConfig`，改完再排一次。壳里改一份本地 cfg 会被下一次 `get_timer()`
//    的权威快照覆盖，用户看到的是「改了没反应」。
// 3. **「开始」把服务端排出来的颗列表原样送回去**（`start_plan`）。所以「看到的计划」与
//    「跑的计划」是同一份，不存在抽屉写 3 颗、执行跑 2 颗。
// 4. 排不出计划时**不给一个假的「开始」**：底栏写「时间不足 / 至少留 10 分钟」。

import { Scroll, Text, View } from "nsh";
import { createPresence } from "../lib/motionRuntime";

import type { TimerPlanView, TimerStatus } from "../pages/TimerPage";
import { TimeWheel } from "./TimeWheel";
import type { UntilValue } from "./TimeWheel";
import { GlassSurface } from "./GlassSurface";
import { METRICS, palette } from "../theme";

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
   * - `sheet`：手机上的浮层抽屉（绝对定位 + 背景模糊，有「关闭」）；
   * - `column`：桌面左二栏的常驻面板（跟随布局、不遮内容、没有「关闭」——它一直在）。
   *
   * 两者内容完全一致：同一份排法、同一份参数、同一条底栏。分成两个组件会让「抽屉里能调、
   * 栏里不能调」这种差异悄悄长出来。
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
  /** 改专注时长（写服务端 `update_config` 后再排）。 */
  readonly onFocusMin: (minutes: number) => void;
  /** 改休息时长（同上）。 */
  readonly onBreakMin: (minutes: number) => void;
  readonly onStart: () => void;
  readonly onStartCountUp: () => void;
  readonly onClose: () => void;
}

const MODE_LABEL: Record<FocusPlanMode, string> = {
  smart: "智能",
  until: "到点",
  count: "按颗数",
  count_up: "正计时",
};

const MODE_HINT: Record<FocusPlanMode, string> = {
  smart: "当前没有进行中的待办：排到下一个待办之前，并留一段缓冲。",
  until: "给一个截止时刻，能塞几颗排几颗。",
  count: "给一个颗数，结束时间跟着算。",
  count_up: "做多久算多久，不自动跳休息。",
};

const MODES: readonly FocusPlanMode[] = ["smart", "until", "count", "count_up"];

/** 两位补零（时分显示）。 */
function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

interface StepperProps {
  readonly label: string;
  readonly value: number;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly onValue: (value: number) => void;
}

/** 一个 `− 值 +` 步进器（旧版的 `.fps-stepper`）。 */
function Stepper(props: StepperProps) {
  const c = () => palette();
  const clamp = (value: number) => Math.max(props.min, Math.min(props.max, value));
  const buttonStyle = () => ({
    color: c().label1,
    fontSize: 16,
    width: 44,
    height: 44,
    textAlign: "center" as const,
    borderRadius: 22,
    backgroundColor: c().fill5,
  });
  return (
    <View class="flex-row items-center" style={{ gap: 8 }}>
      <Text
        role="button"
        accessibilityLabel={`减少${props.label}`}
        onPress={() => props.onValue(clamp(props.value - props.step))}
        style={buttonStyle()}
      >
        −
      </Text>
      <Text
        style={{
          color: c().label1,
          fontSize: 15,
          minWidth: 46,
          textAlign: "center",
          fontVariant: ["tabular-nums"],
        }}
      >
        {`${props.value} ${props.unit}`}
      </Text>
      <Text
        role="button"
        accessibilityLabel={`增加${props.label}`}
        onPress={() => props.onValue(clamp(props.value + props.step))}
        style={buttonStyle()}
      >
        +
      </Text>
    </View>
  );
}

export function FocusPlanSheet(props: FocusPlanSheetProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const plan = () => props.plan;
  const running = () => props.status !== "idle";

  /* ── 底栏（旧版的 footTitle / footSub / footEnd） ─────────────────────── */

  const footTitle = (): string => {
    if (props.mode === "count_up") {
      return "正计时";
    }
    const current = plan();
    if (current === null || current.roundCount === 0) {
      return "时间不足";
    }
    return `共 ${current.roundCount} 颗`;
  };

  const footSub = (): string => {
    if (props.mode === "count_up") {
      return "不限时 · 由你结束";
    }
    const current = plan();
    if (current === null || current.roundCount === 0) {
      return "至少留 10 分钟";
    }
    const base = `专注 ${current.focusMin} · 休息 ${current.breakMin}`;
    return current.lastFocusMin === null ? base : `${base} · 末颗 ${current.lastFocusMin}`;
  };

  const footEnd = (): string => plan()?.endsAtLabel ?? "—";

  const canStart = (): boolean =>
    !props.busy &&
    !running() &&
    (props.mode === "count_up" || ((plan()?.roundCount ?? 0) > 0));

  /* ── 信息行（旧版的 `.fps-note`） ───────────────────────────────────────── */

  const noteText = (): string => {
    if (props.mode === "count_up") {
      return "适合「做多久算多久」的深工作；结束后最后一段零头按中断段记账。";
    }
    const current = plan();
    if (current === null) {
      return "读不到计划：宿主未连接。";
    }
    if (current.roundCount === 0) {
      return "可用时间不足 10 分钟，换一个更晚的到点或正计时吧。";
    }
    const head = `${current.availableMin} 分钟排 ${current.roundCount} 颗`;
    return current.lastFocusMin === null
      ? `${head}。`
      : `${head}，末颗缩到 ${current.lastFocusMin} 分钟。`;
  };

  const isColumn = () => props.variant === "column";

  // 只有「弹出来的那一版」有进出场：贴在左二栏里的常驻面板（column）一直在那儿，
  // 没有开合可言，进度停在 0 会被它自己隐藏掉。
  const presence = createPresence({
    open: () => props.open && !isColumn(),
    kind: "sheet",
    anchor: "bottom",
  });

  const panelStyle = () =>
    isColumn()
      ? {
          // 常驻面板：跟随左二栏布局，不绝对定位（绝对定位会盖住内容区）。
          // 宽度取安排面板的登记宽：不写宽度时会被内容最小宽撑开，主内容列随之越出窗口右缘。
          width: METRICS.planPaneW,
          flexShrink: 0,
          boxSizing: "border-box" as const,
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 14,
          paddingBottom: 16,
          backgroundColor: c().winBg,
        }
      : narrow()
      ? {
          position: "absolute" as const,
          left: 8,
          right: 8,
          bottom: 8,
          zIndex: 6,
          maxHeight: "84%" as const,
          overflow: "hidden" as const,
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 8,
          paddingBottom: 16,
          borderRadius: METRICS_SHEET,
        }
      : {
          position: "absolute" as const,
          right: 16,
          bottom: 16,
          zIndex: 6,
          width: METRICS.sheetWidth,
          maxHeight: "84%" as const,
          overflow: "hidden" as const,
          padding: 16,
          borderRadius: 12,
          backgroundColor: c().winBg,
          boxShadow: c().inspectorShadow,
        };

  const cardStyle = () => ({
    marginTop: 10,
    padding: 12,
    borderRadius: 10,
    backgroundColor: c().fill4,
  });

  return (
    <If when={presence.mounted() || isColumn()}>
      <GlassSurface
        kind="sheet"
        enabled={!isColumn() && narrow()}
        class="flex-col"
        accessibilityLabel="安排专注"
        style={{ ...panelStyle(), ...(isColumn() ? {} : presence.panelStyle()) }}
      >
        {/* 标题行 */}
        <View class="flex-row items-center justify-between" style={{ marginBottom: 10 }}>
          <Text style={{ color: c().label1, fontSize: 16, fontWeight: "600" }}>安排专注</Text>
          {/* 常驻栏里没有「关闭」：它一直在那儿，给一个点了会消失的按钮只会让人以为坏了。 */}
          <Text
            role="button"
            accessibilityLabel="关闭安排专注"
            onPress={() => presence.dismiss(() => props.onClose())}
            style={{
              color: c().label2,
              fontSize: 13,
              opacity: isColumn() ? 0 : 1,
              paddingTop: 12,
              paddingBottom: 12,
              paddingLeft: 8,
            }}
          >
            关闭
          </Text>
        </View>

        {/* 内容可滚：矮屏 / 展开「到点」时间轮时不被顶出视口（HIG Sheet 内容可达）。 */}
        <Scroll scrollbar={false} style={{ flexShrink: 1, minHeight: 0 }}>
        {/* 四种排法 —— 一排切换，不做二级菜单。 */}
        <View class="flex-row" style={{ gap: 6 }}>
          <Each of={MODES}>
            {(mode) => (
              <Text
                role="button"
                accessibilityLabel={`排法：${MODE_LABEL[mode()]}`}
                onPress={() => props.onMode(mode())}
                style={{
                  flexGrow: 1,
                  flexBasis: 0,
                  paddingTop: 11,
                  paddingBottom: 11,
                  borderRadius: 999,
                  textAlign: "center",
                  fontSize: 12,
                  color: props.mode === mode() ? c().accentContrast : c().label1,
                  backgroundColor: props.mode === mode() ? c().accent : c().fill4,
                }}
              >
                {MODE_LABEL[mode()]}
              </Text>
            )}
          </Each>
        </View>

        <Text style={{ color: c().label2, fontSize: 11, marginTop: 10 }}>
          {MODE_HINT[props.mode]}
        </Text>

        {/* ── 预览卡：抬头 + 摘要 + 比例条 + 两端时间 ─────────────────────── */}
        <If when={props.mode !== "count_up" && plan() !== null && plan()!.roundCount > 0}>
          <View style={cardStyle()}>
            <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
              <Text style={{ color: c().label1, fontSize: 12, fontWeight: "600", flexShrink: 1 }}>
                {plan()?.headline ?? ""}
              </Text>
              <Text style={{ color: c().label2, fontSize: 11 }}>{plan()?.kindLabel ?? ""}</Text>
            </View>
            <Text
              style={{
                color: c().label2,
                fontSize: 11,
                marginTop: 6,
                fontVariant: ["tabular-nums"],
              }}
            >
              {plan()?.summary ?? ""}
            </Text>
            <View
              class="flex-row items-center"
              accessibilityElementsHidden
              style={{ height: 8, marginTop: 10, borderRadius: 4, overflow: "hidden", gap: 2 }}
            >
              <Each of={plan()?.segments ?? []}>
                {(segment) => (
                  <View
                    style={{
                      width: `${segment().widthPercent}%`,
                      height: 8,
                      backgroundColor: segment().kind === "focus" ? c().accent : c().fill5,
                      opacity: segment().long ? 0.55 : 1,
                    }}
                  />
                )}
              </Each>
            </View>
            <View class="flex-row items-center justify-between" style={{ marginTop: 6 }}>
              <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                {plan()?.nowLabel === null ? "" : `现在 ${plan()?.nowLabel ?? ""}`}
              </Text>
              <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                {plan()?.axisEndLabel ?? ""}
              </Text>
            </View>
          </View>
        </If>

        {/* ── 提前收手：只在智能排法里出现（它只对「排到下一个安排之前」有意义） ── */}
        <If when={props.mode === "smart"}>
          <View style={cardStyle()}>
            <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
              <View class="flex-col" style={{ flexShrink: 1 }}>
                <Text style={{ color: c().label1, fontSize: 12 }}>提前收手</Text>
                <Text style={{ color: c().label2, fontSize: 11, marginTop: 2 }}>
                  给下一个待办留一段缓冲
                </Text>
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
            <Text style={{ color: c().label2, fontSize: 11, marginTop: 8 }}>
              {props.bufferRemembered
                ? `✓ 已记住，下次自动沿用 ${props.bufferMin} 分钟`
                : `改一次就会记住（当前 ${props.bufferMin} 分钟）`}
            </Text>
          </View>
        </If>

        {/* ── 按颗数：颗数 ─────────────────────────────────────────────────── */}
        <If when={props.mode === "count"}>
          <View style={cardStyle()}>
            <View class="flex-row items-center justify-between" style={{ gap: 10 }}>
              <View class="flex-col" style={{ flexShrink: 1 }}>
                <Text style={{ color: c().label1, fontSize: 12 }}>颗数</Text>
                <Text style={{ color: c().label2, fontSize: 11, marginTop: 2 }}>
                  排整颗 · 不压缩末颗
                </Text>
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

        {/* ── 到点：截止时刻（今天/明天 + 时:分，可拖动、可点数字输入） ──────── */}
        <If when={props.mode === "until"}>
          <View style={cardStyle()}>
            <View class="flex-row items-baseline justify-between">
              <Text style={{ color: c().label1, fontSize: 12 }}>截止时刻</Text>
              {/* 把选中的绝对时刻写出来：滚轮只显示 16:21，用户还要自己确认是哪一天。 */}
              <Text
                style={{ color: c().label1, fontSize: 13, fontVariant: ["tabular-nums"] }}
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

            {/* 快捷键：从「现在」起算，省得为了 30 分钟后拖两次。 */}
            <View class="flex-row" style={{ gap: 6, marginTop: 10 }}>
              <Each of={[30, 45, 60] as const}>
                {(minutes) => (
                  <Text
                    role="button"
                    accessibilityLabel={`${minutes()} 分钟后`}
                    onPress={() => props.onUntilOffset(minutes())}
                    style={{
                      flexGrow: 1,
                      flexBasis: 0,
                      paddingTop: 12,
                      paddingBottom: 12,
                      borderRadius: 999,
                      textAlign: "center",
                      fontSize: 12,
                      color: c().label1,
                      backgroundColor: c().fill5,
                    }}
                  >
                    {`+${minutes()} 分`}
                  </Text>
                )}
              </Each>
            </View>

            <If when={props.untilPast}>
              <Text style={{ color: c().label2, fontSize: 11, marginTop: 8 }}>
                这个时刻已经过去了：往后调一点，或者切到明天。
              </Text>
            </If>
          </View>
        </If>

        {/* ── 两个时长：与旧版一致，直接改配置 ─────────────────────────────── */}
        <View style={cardStyle()}>
          <View class="flex-row items-start" style={{ gap: 12 }}>
            <View class="flex-col" style={{ flexGrow: 1, flexBasis: 0 }}>
              <Text style={{ color: c().label1, fontSize: 12 }}>专注时长</Text>
              <View style={{ marginTop: 6 }}>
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
              <Text style={{ color: c().label2, fontSize: 11, marginTop: 6 }}>
                整颗不变 · 末颗可缩短
              </Text>
            </View>

            <View class="flex-col" style={{ flexGrow: 1, flexBasis: 0 }}>
              <Text style={{ color: c().label1, fontSize: 12 }}>休息时长</Text>
              <View style={{ marginTop: 6 }}>
                <If when={props.mode === "count_up"}>
                  <Text style={{ color: c().label2, fontSize: 15 }}>不进入</Text>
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
              <Text style={{ color: c().label2, fontSize: 11, marginTop: 6 }}>
                {props.mode === "count_up" ? "结束后零头记为中断段" : "最少 5 分钟"}
              </Text>
            </View>
          </View>
        </View>

        {/* ── 信息行 ──────────────────────────────────────────────────────── */}
        <View class="flex-row items-start" style={{ gap: 6, marginTop: 10 }}>
          <Text style={{ color: c().label2, fontSize: 11 }}>ⓘ</Text>
          <Text style={{ color: c().label2, fontSize: 11, flexShrink: 1 }}>{noteText()}</Text>
        </View>

        {/* ── 常驻底栏：摘要 + 主按钮 ─────────────────────────────────────── */}
        <View
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTopWidth: 1,
            borderTopColor: c().fill5,
          }}
        >
          <View class="flex-row items-end justify-between">
            <View class="flex-col" style={{ flexShrink: 1 }}>
              <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
                {footTitle()}
              </Text>
              <Text
                style={{
                  color: c().label2,
                  fontSize: 11,
                  marginTop: 2,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {footSub()}
              </Text>
            </View>
            <View class="flex-col items-end">
              <Text style={{ color: c().label2, fontSize: 11 }}>预计结束</Text>
              <Text style={{ color: c().label1, fontSize: 15, fontVariant: ["tabular-nums"] }}>
                {footEnd()}
              </Text>
            </View>
          </View>

          <Text
            role="button"
            accessibilityLabel={props.mode === "count_up" ? "开始正计时" : "按这份计划开始"}
            onPress={props.mode === "count_up" ? props.onStartCountUp : props.onStart}
            style={{
              marginTop: 10,
              paddingTop: 13,
              paddingBottom: 13,
              borderRadius: 12,
              textAlign: "center",
              fontSize: 15,
              fontWeight: "600",
              color: canStart() ? c().accentContrast : c().label2,
              backgroundColor: canStart() ? c().accent : c().fill4,
            }}
          >
            {running()
              ? "先结束当前这一段"
              : props.busy
                ? "正在排…"
                : props.mode === "count_up"
                  ? "开始正计时"
                  : "开始专注"}
          </Text>
        </View>
        </Scroll>
      </GlassSurface>
    </If>
  );
}

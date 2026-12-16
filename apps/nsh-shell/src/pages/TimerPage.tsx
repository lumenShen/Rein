// 番茄钟页：环形进度 + 轮次点 + 语义命令按钮。
// 只渲染宿主提供的视图模型：不读系统时钟、不计算剩余时间、不发任何语义命令；
// 剩余时间与轮次由宿主按 endsAt 锚点换算后传入。
// 样式逐条翻译自 src/theme.css 的 .rein-ring / .rein-dots / .rein-card / .rein-btn 规则
// （含 @container shell (max-width:820px) 的窄容器覆盖）；环用 Canvas 画，NSH 没有 SVG 组件。

import { Canvas, Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { glass } from "../lib/glassRuntime";
import { cardOutline, focusRing, METRICS, palette } from "../theme";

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
  /** 长休（`kind === "break"` 时才有意义），只用不同色阶区分。 */
  readonly long: boolean;
  /** 占计划条总宽度的百分比。 */
  readonly widthPercent: number;
}

/**
 * 「安排专注」的视图模型（由 `demo/plan.ts` 从 `GET /v1/timer/plan` 投影）。
 *
 * 页面不自己算颗数、末颗时长或结束时刻：那套规则在 `rein_domain::focus`，服务端算完
 * 再传下来。页面只负责把数字排成一句话和一条条。
 *
 * 结构对齐旧版 `PomodoroCard.vue` 的计划条：一句**情形说明**（正在做《X》/ 接下来《Y》/
 * 今天没有后续安排）+ 一行数字摘要 + 一条按分钟等比的比例条 + 两端的时间轴。
 */
export interface TimerPlanView {
  /** 智能排程的情形：`ongoing` / `gap` / `fallback`；到点与按颗数为 `null`。 */
  readonly kind: string | null;
  /** 情形的中文说明；没有情形时为 `null`。 */
  readonly kindLabel: string | null;
  /** 计划条抬头：`正在做《写架构文档》`、`接下来《产品评审》`、`今天没有后续安排`。 */
  readonly headline: string;
  /** 颗数；`0` = 排不出来（可用时间不足一颗末颗）。 */
  readonly roundCount: number;
  /**
   * 到截止时刻为止可用的分钟数。
   *
   * 抽屉的信息行要写「270 分钟排 9 颗」：这个数是**服务端算的**，壳自己拿 `ends_at` 减
   * 现在得到的值会因为两次取样的毫秒差而与实际排出来的颗数对不上。
   */
  readonly availableMin: number;
  readonly focusMin: number;
  readonly breakMin: number;
  /** 末颗被缩短后的分钟数；没有缩短为 `null`。 */
  readonly lastFocusMin: number | null;
  /** 预计结束（本地 `HH:mm`）；排不出来时为 `null`。 */
  readonly endsAtLabel: string | null;
  /** 目标截止时刻（本地 `HH:mm`）；兜底为 `null`。 */
  readonly deadlineLabel: string | null;
  /**
   * 规则性拒绝：智能排程不排到夜里。
   *
   * 与 `roundCount === 0`（时间太短）分开：那种情况换个数就有计划，这种情况只能让用户
   * 自己用「到点」选时间。两句话完全不同，所以不能共用一个空态。
   */
  readonly blocked: "past_night_cutoff" | null;
  /** 夜间终点（本地 `HH:mm`），用于「不会排到 22:00 之后」这句话。 */
  readonly nightCutoffLabel: string | null;
  /** 比例条左端的「现在」时刻（本地 `HH:mm`）。 */
  readonly nowLabel: string | null;
  /** 比例条右端：`15:40 收手`（有空档）或 `15:40 结束`（没有截止时刻）。 */
  readonly axisEndLabel: string;
  /** 进行中的条目（`ongoing` 才有）。 */
  readonly chosenTitle: string | null;
  /** 下一个条目（`gap` 才有）。 */
  readonly nextTitle: string | null;
  /** 逐颗明细，例如 `25 + 5 · 25 + 5 · 15`。 */
  readonly breakdown: string;
  /** 一句话摘要，例如 `共 3 颗 · 专注 25 · 休息 5 · 末颗 15`。 */
  readonly summary: string;
  readonly segments: readonly TimerPlanSegment[];
  /**
   * 颗列表原样（毫秒）：`开始` 时送回服务端执行。
   *
   * 「看到的计划」与「跑的计划」必须是同一份——若开始前再排一次，途中日程变了就会跑出
   * 一份与预览不同的计划，而用户已经按下去了。
   *
   * 注意与上面 `rounds`（颗数）区分：一个是数字，一个是列表。曾经同名叫 `rounds`，
   * 结果 `rounds > 0` 拿数组去比数字，计划永远「不存在」。
   */
  readonly planRounds: readonly TimerPlanRound[];
}

/** 今日的一条专注记录（列表行）。 */
export interface TimerRecordView {
  readonly id: string;
  /** 本地起始时刻 `HH:mm`。 */
  readonly at: string;
  /** 服务端写的标题（`专注 25 分钟` / `专注 3 分钟（中止）`）。 */
  readonly title: string;
  readonly aborted: boolean;
}

/**
 * 今日专注账（旧版卡底「完整 N 段 / 另有 M 段中途停下」）。
 *
 * 口径与旧版一致：完整段与中止段的**分钟数各自独立**，不按两者之和报一个虚高的总数；
 * 中止也是真实投入，不能不算，但也不能混进「完整」里。
 */
export interface TimerTodayView {
  /** 完整走完的段数。 */
  readonly completed: number;
  /** 中途停下的段数。 */
  readonly interrupted: number;
  readonly completedMin: number;
  readonly interruptedMin: number;
}

/** 没有计划时的占位：让渲染路径不必处理 `null`，也不会显示任何假数字。 */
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

/** 没有记录时的占位。 */
const EMPTY_RECORDS: readonly TimerRecordView[] = [];

/** 没有今日账时的占位（不显示任何假数字）。 */
const EMPTY_TODAY: TimerTodayView = {
  completed: 0,
  interrupted: 0,
  completedMin: 0,
  interruptedMin: 0,
};

export interface TimerPageProps {
  readonly modeLabel: string;
  readonly status: TimerStatus;
  /** 剩余时间文案（mm:ss） */
  readonly remainingLabel: string;
  readonly remainingMs: number;
  readonly phaseTotalMs: number;
  /** 当前轮次（0 起）与总轮数，用于轮次指示点 */
  /** 正计时：读数往上走，环按「本周期已走多少」填。 */
  readonly countUp?: boolean;
  /**
   * 当前阶段。按钮语义要看它（专注中 `skip` = 提前结束并记账，休息中 = 跳过休息不记账）。
   *
   * 不从 `modeLabel` 反推：那是给人看的文案，改一个字就会悄悄改掉行为。
   */
  readonly mode?: "focus" | "short_break" | "long_break" | "count_up";
  readonly cycleIndex: number;
  readonly cycles: number;
  readonly configLabel: string;
  readonly footnote?: string;
  /**
   * 环内那句说明（旧版 `caption`）：空闲时是「智能安排 · 共 3 颗」/「可用时间不足 10 分钟」，
   * 进行中是「第 2 颗 / 共 3 颗」、「休息一下」、「专注已暂停」。缺省时退回「模式 · 第 N 轮」。
   */
  readonly caption?: string;
  /** 今日账（完整 / 中途停下各多少段、各多少分钟）。 */
  readonly today?: TimerTodayView | null;
  /**
   * 今日记录（最近的几条），与列表屏同源。
   *
   * 手机端点「番茄钟」直接落在计时页，列表屏只能靠再点一次标签回去——所以这几行必须
   * 在页面里能看到，否则「今天专注了什么」在手机上等于不存在。
   */
  readonly records?: readonly TimerRecordView[] | null;
  /** 相位提示：休息时「离开一下屏幕」、暂停时「已暂停 m:ss · 超时会自动结束」。 */
  readonly hint?: string | null;
  /** 「安排专注」预览；`null` / 缺省表示还没拿到计划（不显示假数字）。 */
  readonly plan?: TimerPlanView | null;
  /** 打开「安排专注」抽屉（四模式）。 */
  readonly onOpenPlan?: () => void;
  /** 进入沉浸层（L1）。 */
  readonly onImmersive?: () => void;
  /**
   * 桌面端把「安排」放在左二栏，主内容只留状态与操控。
   *
   * 这里不渲染计划卡，而不是渲染了再隐藏：两份布局都留在树上，读屏软件会读到两遍。
   */
  readonly planInSidebar?: boolean;
  readonly onCommand: (command: TimerCommand) => void;
  /** 窄窗口（< 820pt）：切到 theme.css 里 @container shell 的手机悬浮式度量 */
  readonly narrow?: boolean;
}

interface TimerCommandView {
  readonly command: TimerCommand;
  readonly label: string;
  readonly primary?: boolean;
}

/** 原型 `.rein-ring` 的 SVG viewBox 是 120×120，半径与描边都按这个坐标系给。 */
const RING_VIEWBOX = 120;
const RING_CENTER = 60;
const RING_RADIUS = 54;
const RING_STROKE = 7;
const RING_SIZE = 200;
const RING_SIZE_NARROW = 210;
/** `.rein-ring text` 的字号（viewBox 单位）：主读数 26、副标题 10。 */
const RING_MAIN_FONT = 26;
const RING_SUB_FONT = 10;

function ringSize(narrow: boolean): number {
  return narrow ? RING_SIZE_NARROW : RING_SIZE;
}

/** 正文卡片统一规格：16 内边距、16 / 10 圆角、发丝描边 + 不透明纸面（窄屏标准材质）。 */
function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

/** 番茄钟页：环形进度 + 轮次点 + 语义命令按钮。 */
export function TimerPage(props: TimerPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  /** 计划视图：缺省用空占位，渲染路径不必每一步都判空（空占位不会显示任何假数字）。 */
  const plan = (): TimerPlanView => props.plan ?? EMPTY_PLAN;
  /** 今日账：同上。 */
  const today = (): TimerTodayView => props.today ?? EMPTY_TODAY;
  /** 今日记录：同上（空数组而不是 `null`，渲染路径不必判两次）。 */
  const records = (): readonly TimerRecordView[] => props.records ?? EMPTY_RECORDS;
  const size = () => ringSize(narrow());
  const scale = () => size() / RING_VIEWBOX;

  const ratio = () => {
    const total = props.phaseTotalMs;
    if (total <= 0) {
      return 0;
    }
    // 正计时：读数就是已走时长，环按「本周期进度」填，满一圈换下一颗（旧版同款）。
    if (props.countUp === true) {
      return (props.remainingMs % total) / total;
    }
    return Math.max(0, Math.min(1, props.remainingMs / total));
  };

  /** 当前是不是专注阶段（按钮文案取决于它）。 */
  const isFocus = (): boolean => (props.mode ?? "focus") === "focus";

  const statusLabel = () => {
    if (props.status === "running") return "进行中";
    if (props.status === "paused") return "已暂停";
    return "准备开始";
  };

  const commands = (): readonly TimerCommandView[] => {
    if (props.status === "idle") return [{ command: "start", label: "开始专注", primary: true }];
    if (props.status === "running") {
      // 同一个 `skip` 命令，在两种阶段里是两件事：专注中它是「提前结束本段」（会记一段
      // 中止记录），休息中它是「跳过休息」（不记账）。写「跳过阶段」等于让用户去猜。
      return [
        { command: "pause", label: "暂停", primary: true },
        {
          command: "skip",
          label: props.countUp === true || isFocus() ? "提前结束" : "跳过休息",
        },
      ];
    }
    return [
      { command: "resume", label: "继续", primary: true },
      { command: "reset", label: "重置" },
    ];
  };

  const dotIndexes = () => Array.from({ length: Math.max(0, props.cycles) }, (_, index) => index);
  const dotsOn = () => props.cycleIndex % Math.max(1, props.cycles);

  return (
    <View
      class="flex-col"
      accessibilityLabel="番茄钟"
      style={{
        gap: narrow() ? METRICS.cardGapNarrow : METRICS.cardGap,
        width: "100%",
        maxWidth: 760,
        alignSelf: "center",
      }}
    >
      {/* 页头：标题 + 当前状态，不再把同步协议说明塞进界面。 */}
      <View class="flex-row items-center justify-between" style={{ gap: 12, paddingLeft: 4, paddingRight: 4 }}>
        <Text
          style={{
            color: c().label1,
            fontSize: narrow() ? 24 : 22,
            fontWeight: 700,
            letterSpacing: -0.2,
            flexShrink: 1,
          }}
        >
          番茄钟
        </Text>
        <View
          class="flex-row items-center"
          style={{
            gap: 6,
            height: 26,
            paddingLeft: 10,
            paddingRight: 10,
            borderRadius: 13,
            backgroundColor: c().fill2,
            flexShrink: 0,
          }}
        >
          <View
            style={{
              width: 6,
              height: 6,
              borderRadius: 3,
              backgroundColor:
                props.status === "running"
                  ? c().accent
                  : props.status === "paused"
                    ? c().warning
                    : c().label3,
            }}
          />
          <Text style={{ color: c().label2, fontSize: 12 }}>{statusLabel()}</Text>
        </View>
      </View>

      {/* 计时主卡片 */}
      <View style={[cardStyle(narrow()), { alignItems: "center", gap: narrow() ? 14 : 16 }]}>
        <Text style={{ color: c().label2, fontSize: 12, textAlign: "center" }}>
          {props.modeLabel}
        </Text>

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
            accessibilityLabel={`剩余 ${props.remainingLabel}`}
            style={{ width: size(), height: size() }}
            draw={(cx) => {
              const colors = palette();
              const factor = ringSize(props.narrow === true) / RING_VIEWBOX;
              cx.scale(factor, factor);
              cx.lineWidth = RING_STROKE;
              cx.lineCap = "round";
              cx.beginPath();
              cx.arc(RING_CENTER, RING_CENTER, RING_RADIUS, 0, Math.PI * 2);
              cx.strokeStyle = colors.fill3;
              cx.stroke();

              // 原型是 rotate(-90deg) + dashoffset：进度从 12 点方向顺时针画剩余比例。
              const progress = ratio();
              if (progress > 0) {
                cx.beginPath();
                cx.arc(
                  RING_CENTER,
                  RING_CENTER,
                  RING_RADIUS,
                  -Math.PI / 2,
                  -Math.PI / 2 + progress * Math.PI * 2,
                );
                cx.strokeStyle = props.status === "paused" ? colors.warning : colors.accent;
                cx.stroke();
              }
            }}
          />

          <View
            class="flex-col items-center justify-center"
            style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, gap: 4 }}
          >
            <Text
              style={{
                color: c().label1,
                fontSize: RING_MAIN_FONT * scale() * 1.2,
                lineHeight: RING_MAIN_FONT * scale() * 1.25,
                fontWeight: 600,
                fontVariant: ["tabular-nums"],
              }}
            >
              {props.remainingLabel}
            </Text>
            <Text
              style={{
                color: c().label2,
                fontSize: Math.max(12, RING_SUB_FONT * scale() * 1.1),
                lineHeight: Math.max(16, RING_SUB_FONT * scale() * 1.4),
                fontWeight: 500,
                textAlign: "center",
                paddingLeft: 16,
                paddingRight: 16,
              }}
            >
              {props.caption ?? `${props.modeLabel} · 第 ${props.cycleIndex + 1} 轮`}
            </Text>
          </View>
        </View>

        <View
          class="flex-row items-center justify-center"
          accessibilityElementsHidden
          style={{ gap: 6 }}
        >
          <Each of={dotIndexes()}>
            {(dot) => (
              <View
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  backgroundColor: dot() < dotsOn() ? c().accent : c().fill4,
                }}
              />
            )}
          </Each>
        </View>

        <View
          class="flex-row flex-wrap items-center justify-center"
          style={{ gap: 10, alignSelf: "stretch" }}
        >
          <Each of={commands()} key={(entry) => entry.command}>
            {(entry) => (
              <View
                focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={entry().label}
                onPress={() => props.onCommand(entry().command)}
                class="flex-row items-center justify-center"
                style={{
                  minWidth: narrow() ? 132 : 124,
                  height: narrow() ? 48 : 38,
                  paddingLeft: 20,
                  paddingRight: 20,
                  borderRadius: narrow() ? 24 : METRICS.radiusCtl,
                  backgroundColor: entry().primary ? c().accent : c().ctlBg,
                  boxShadow: entry().primary ? undefined : c().ctlShadow,
                }}
                hoverStyle={{ opacity: 0.86 }}
              >
                <Text
                  style={{
                    color: entry().primary ? c().accentContrast : c().label1,
                    fontSize: narrow() ? 15 : 13,
                    fontWeight: entry().primary ? 600 : 500,
                  }}
                >
                  {entry().label}
                </Text>
              </View>
            )}
          </Each>
        </View>

        <Text style={{ color: c().label2, fontSize: 12, textAlign: "center" }}>
          {props.configLabel}
        </Text>

        <If when={props.hint != null && props.hint.length > 0}>
          <View
            style={{
              alignSelf: "stretch",
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 10,
              paddingBottom: 10,
              borderRadius: 10,
              backgroundColor: c().fill1,
            }}
          >
            <Text style={{ color: c().label2, fontSize: 12, textAlign: "center", lineHeight: 18 }}>
              {props.hint ?? ""}
            </Text>
          </View>
        </If>

        {/* 两个入口：安排（四模式排程）与沉浸层。旧版是「调整」按钮 + 双击读数，
            v3 里两个动作都显式给出来——双击是个藏起来的手势，没人会去试。 */}
        <View
          class="flex-row items-center justify-center"
          style={{
            alignSelf: "stretch",
            gap: 24,
            borderTopWidth: 0.5,
            borderTopColor: c().separator,
            paddingTop: 2,
          }}
        >
          {/* 桌面端安排就在左二栏，这个入口既多余、点开还会在常驻面板上再叠一层抽屉。 */}
          <If when={props.planInSidebar !== true}>
            <Text
              role="button"
              accessibilityLabel="打开安排"
              onPress={props.onOpenPlan}
              style={{
                color: c().accentText,
                fontSize: 13,
                fontWeight: 500,
                paddingTop: 12, paddingBottom: 12,
                paddingLeft: 8,
                paddingRight: 8,
              }}
            >
              安排
            </Text>
          </If>
          <Text
            role="button"
            accessibilityLabel="进入专注模式"
            onPress={props.onImmersive}
            style={{
              color: c().label1,
              fontSize: 13,
              fontWeight: 500,
              paddingTop: 12, paddingBottom: 12,
              paddingLeft: 8,
              paddingRight: 8,
            }}
          >
            专注模式
          </Text>
        </View>
      </View>

      {/*
        安排专注：旧版 `PomodoroCard` 的空闲态计划条。

        一行情形说明（正在做《X》/ 接下来《Y》/ 今天没有后续安排）+ 一行数字摘要 +
        一条按**时长等比**的比例条 + 两端时间轴。只在空闲时出现——计时中用户看的是倒计时，
        把「如果现在开始」排在下面只会分心。

        数据来自 `GET /v1/timer/plan`，页面不自己算：算一份在这里就会与服务端排出来的
        颗数不一致（规则在 `rein_domain::focus`）。
      */}
      <If when={props.status === "idle" && plan().roundCount > 0 && props.planInSidebar !== true}>
        {/* 整张卡就是「修改专注安排」的入口：手机上不必先找到「安排」两个字，
            计划本身就在标题里——点它就是改它。 */}
        <View
          focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="修改专注安排"
          onPress={props.onOpenPlan}
          hoverStyle={{ opacity: 0.9 }}
          style={[cardStyle(narrow()), { gap: 10 }]}
        >
          <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600, flex: 1, minWidth: 0 }}>
              {plan().headline}
            </Text>
            <View
              style={{
                paddingLeft: 9,
                paddingRight: 9,
                paddingTop: 3,
                paddingBottom: 3,
                borderRadius: 999,
                backgroundColor: c().fill2,
                flexShrink: 0,
              }}
            >
              <Text style={{ color: c().label2, fontSize: 11 }}>
                {plan().kindLabel ?? "安排专注"}
              </Text>
            </View>
          </View>

          <Text
            style={{ color: c().label2, fontSize: 12, fontVariant: ["tabular-nums"], lineHeight: 18 }}
          >
            {plan().summary}
          </Text>

          {/* 比例条：宽度按时长，专注与休息才看得出「这一颗比那颗长多少」。 */}
          <View
            class="flex-row items-center"
            accessibilityElementsHidden
            style={{ height: 10, marginTop: 2, borderRadius: 5, overflow: "hidden", gap: 2 }}
          >
            <Each of={plan().segments}>
              {(segment) => (
                <View
                  style={{
                    width: `${segment().widthPercent}%`,
                    height: 10,
                    backgroundColor: segment().kind === "focus" ? c().accent : c().fill4,
                    opacity: segment().long ? 0.55 : 1,
                  }}
                />
              )}
            </Each>
          </View>

          <View class="flex-row items-center justify-between">
            <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
              {plan().nowLabel === null ? "" : `现在 ${plan().nowLabel}`}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
              {plan().axisEndLabel}
            </Text>
          </View>

          <Text
            style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"], lineHeight: 18 }}
          >
            {plan().breakdown}
          </Text>
        </View>
      </If>

      {/* 夜间终点规则挡住：不是「时间不够」，而是「智能不排到夜里」——用户要自己选时间。 */}
      <If when={props.status === "idle" && plan().blocked === "past_night_cutoff" && props.planInSidebar !== true}>
        <View
          focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="修改专注安排"
          onPress={props.onOpenPlan}
          hoverStyle={{ opacity: 0.9 }}
          style={cardStyle(narrow())}
        >
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            智能安排今天不排了
          </Text>
          <Text style={{ color: c().label2, fontSize: 12, marginTop: 6, lineHeight: 20 }}>
            {plan().nightCutoffLabel === null
              ? "会排到夜里，而智能排程不安排作息之外的时段。"
              : `不会排到 ${plan().nightCutoffLabel} 之后，现在已经来不及了。`}
            {` 点这里用「到点」自己选时间。`}
          </Text>
        </View>
      </If>

      {/* 排不出来时只说一句：不画空条、也不显示「共 0 颗」。 */}
      <If
        when={
          props.status === "idle" &&
          plan().roundCount === 0 &&
          plan().blocked === null &&
          plan().summary.length > 0 &&
          props.planInSidebar !== true
        }
      >
        <Text style={{ color: c().label2, fontSize: 12, paddingLeft: 4, paddingRight: 4 }}>
          {plan().summary}
        </Text>
      </If>

      {/*
        今日账：旧版卡底的口径——完整段与中途停下**各自说清**，不合成一个虚高的总数。
        中止也是真实投入，不能不算；但混进「完整」会让「今天专注了多久」失去意义。
      */}
      <If when={today().completed + today().interrupted > 0}>
        <View style={[cardStyle(narrow()), { gap: 10 }]} accessibilityLabel="今日专注">
          <View class="flex-row items-center justify-between">
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>今日专注</Text>
            <View
              style={{
                paddingLeft: 9,
                paddingRight: 9,
                paddingTop: 3,
                paddingBottom: 3,
                borderRadius: 999,
                backgroundColor: c().fill2,
              }}
            >
              <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                {`${today().completed + today().interrupted} 段`}
              </Text>
            </View>
          </View>

          <If when={today().completed > 0}>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c().accent }} />
              <Text
                style={{ color: c().label1, fontSize: 13, fontVariant: ["tabular-nums"], flex: 1 }}
              >
                {`完整 ${today().completed} 段 · ${today().completedMin} 分钟`}
              </Text>
            </View>
          </If>

          <If when={today().interrupted > 0}>
            <View class="flex-row items-center" style={{ gap: 8 }}>
              <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c().label3 }} />
              <Text
                style={{ color: c().label2, fontSize: 12, fontVariant: ["tabular-nums"], flex: 1 }}
              >
                {`另有 ${today().interrupted} 段中途停下，共 ${today().interruptedMin} 分钟`}
              </Text>
            </View>
          </If>
        </View>
      </If>

      <If when={today().completed + today().interrupted === 0}>
        <Text style={{ color: c().label2, fontSize: 12, paddingLeft: 4, paddingRight: 4 }}>
          今天还没有专注记录
        </Text>
      </If>

      {/* 今日记录：与列表屏同源，最多几条——它的作用是「刚才那段记上了吗」，
          不是完整历史（完整历史在列表屏里）。 */}
      <If when={records().length > 0}>
        <View style={cardStyle(narrow())} accessibilityLabel="今日记录">
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600, marginBottom: 2 }}>
            今日记录
          </Text>
          {records().map((record, index) => (
            <View
              class="flex-row items-center"
              style={{
                gap: 10,
                paddingTop: 10,
                paddingBottom: 10,
                ...(index > 0
                  ? { borderTopWidth: 0.5, borderTopColor: c().separator }
                  : {}),
              }}
            >
              <View
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 3,
                  backgroundColor: record.aborted ? c().label3 : c().accent,
                  flexShrink: 0,
                }}
              />
              <Text
                style={{
                  color: c().label2,
                  fontSize: 12,
                  width: 44,
                  fontVariant: ["tabular-nums"],
                  flexShrink: 0,
                }}
              >
                {record.at}
              </Text>
              <Text
                style={{
                  color: record.aborted ? c().label2 : c().label1,
                  fontSize: 13,
                  flex: 1,
                  minWidth: 0,
                }}
              >
                {record.title}
              </Text>
            </View>
          ))}
        </View>
      </If>

      <If when={props.footnote}>
        <Text style={{ color: c().label2, fontSize: 11, paddingLeft: 4, paddingRight: 4, lineHeight: 18 }}>
          {props.footnote}
        </Text>
      </If>
    </View>
  );
}

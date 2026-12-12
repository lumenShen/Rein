// 番茄钟页：环形进度 + 轮次点 + 语义命令按钮。
// 只渲染宿主提供的视图模型：不读系统时钟、不计算剩余时间、不发任何语义命令；
// 剩余时间与轮次由宿主按 endsAt 锚点换算后传入。
// 样式逐条翻译自 src/theme.css 的 .rein-ring / .rein-dots / .rein-card / .rein-btn 规则
// （含 @container shell (max-width:820px) 的窄容器覆盖）；环用 Canvas 画，NSH 没有 SVG 组件。

import { Canvas, Text, View } from "nsh";
import { METRICS, palette } from "../theme";

export type TimerStatus = "idle" | "running" | "paused";
export type TimerCommand = "start" | "pause" | "resume" | "skip" | "reset";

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
 */
export interface TimerPlanView {
  /** 智能排程的情形：`ongoing` / `gap` / `fallback`；到点与按颗数为 `null`。 */
  readonly kind: string | null;
  /** 情形的中文说明；没有情形时为 `null`。 */
  readonly kindLabel: string | null;
  /** 颗数；`0` = 排不出来（可用时间不足一颗末颗）。 */
  readonly rounds: number;
  readonly focusMin: number;
  readonly breakMin: number;
  /** 末颗被缩短后的分钟数；没有缩短为 `null`。 */
  readonly lastFocusMin: number | null;
  /** 预计结束（本地 `HH:mm`）；排不出来时为 `null`。 */
  readonly endsAtLabel: string | null;
  /** 目标截止时刻（本地 `HH:mm`）；兜底为 `null`。 */
  readonly deadlineLabel: string | null;
  /** 进行中的条目（`ongoing` 才有）。 */
  readonly chosenTitle: string | null;
  /** 下一个条目（`gap` 才有）。 */
  readonly nextTitle: string | null;
  /** 逐颗明细，例如 `25 + 5 · 25 + 5 · 15`。 */
  readonly breakdown: string;
  /** 一句话摘要，例如 `共 3 颗 · 专注 25 · 休息 5 · 末颗 15`。 */
  readonly summary: string;
  readonly segments: readonly TimerPlanSegment[];
}

/** 没有计划时的占位：让渲染路径不必处理 `null`，也不会显示任何假数字。 */
const EMPTY_PLAN: TimerPlanView = {
  kind: null,
  kindLabel: null,
  rounds: 0,
  focusMin: 0,
  breakMin: 0,
  lastFocusMin: null,
  endsAtLabel: null,
  deadlineLabel: null,
  chosenTitle: null,
  nextTitle: null,
  breakdown: "",
  summary: "",
  segments: [],
};

export interface TimerPageProps {
  readonly modeLabel: string;
  readonly status: TimerStatus;
  /** 剩余时间文案（mm:ss） */
  readonly remainingLabel: string;
  readonly remainingMs: number;
  readonly phaseTotalMs: number;
  /** 当前轮次（0 起）与总轮数，用于轮次指示点 */
  readonly cycleIndex: number;
  readonly cycles: number;
  readonly configLabel: string;
  readonly footnote?: string;
  /** 「安排专注」预览；`null` / 缺省表示还没拿到计划（不显示假数字）。 */
  readonly plan?: TimerPlanView | null;
  readonly onCommand: (command: TimerCommand) => void;
  /** 窄窗口（< 820pt）：切到 theme.css 里 @container shell 的手机悬浮式度量 */
  readonly narrow?: boolean;
}

interface TimerCommandView {
  readonly command: TimerCommand;
  readonly label: string;
  readonly primary?: boolean;
}

const GLASS_BLUR = "saturate(180%) blur(24px)";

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

/** `.rein-card`：桌面是填充底 + 0.5px 描边，窄容器是玻璃材质。 */
function cardStyle(narrow: boolean) {
  const c = palette();
  return narrow
    ? {
        padding: 14,
        borderRadius: 16,
        backgroundColor: c.glassBg,
        boxShadow: c.hairlineShadow,
        backdropFilter: GLASS_BLUR,
      }
    : {
        padding: 12,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/** 番茄钟页：环形进度 + 轮次点 + 语义命令按钮。 */
export function TimerPage(props: TimerPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  /** 计划视图：缺省用空占位，渲染路径不必每一步都判空（空占位不会显示任何假数字）。 */
  const plan = (): TimerPlanView => props.plan ?? EMPTY_PLAN;
  const size = () => ringSize(narrow());
  const scale = () => size() / RING_VIEWBOX;

  const ratio = () => {
    const total = props.phaseTotalMs;
    return total > 0 ? Math.max(0, Math.min(1, props.remainingMs / total)) : 0;
  };

  const commands = (): readonly TimerCommandView[] => {
    if (props.status === "idle") return [{ command: "start", label: "开始专注", primary: true }];
    if (props.status === "running") {
      return [
        { command: "pause", label: "暂停", primary: true },
        { command: "skip", label: "跳过阶段" },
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
        gap: narrow() ? 12 : 14,
        width: "100%",
        maxWidth: 880,
        marginLeft: "auto",
        marginRight: "auto",
      }}
    >
      <View
        class={narrow() ? "flex-col items-start" : "flex-row items-baseline justify-between flex-wrap"}
        style={{ gap: narrow() ? 2 : 8 }}
      >
        <Text
          style={{
            color: c().label1,
            fontSize: narrow() ? 22 : 20,
            fontWeight: narrow() ? 700 : 600,
            letterSpacing: 0.2,
          }}
        >
          番茄钟
        </Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          同步时间锚点与语义命令，不同步每一帧剩余时间
        </Text>
      </View>

      <View style={cardStyle(narrow())}>
        <View
          style={{
            position: "relative",
            width: size(),
            height: size(),
            alignSelf: "center",
            marginTop: 6,
            marginBottom: 6,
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
              cx.strokeStyle = colors.fill4;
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
                cx.strokeStyle = colors.accent;
                cx.stroke();
              }
            }}
          />

          <View
            class="flex-col items-center justify-center"
            style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0 }}
          >
            <Text
              style={{
                color: c().label1,
                fontSize: RING_MAIN_FONT * scale(),
                lineHeight: RING_MAIN_FONT * scale(),
                fontWeight: 600,
                fontVariant: ["tabular-nums"],
              }}
            >
              {props.remainingLabel}
            </Text>
            <Text
              style={{
                color: c().label2,
                fontSize: RING_SUB_FONT * scale(),
                lineHeight: RING_SUB_FONT * scale(),
                fontWeight: 500,
              }}
            >
              {`${props.modeLabel} · 第 ${props.cycleIndex + 1} 轮`}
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
                  width: narrow() ? 8 : 7,
                  height: narrow() ? 8 : 7,
                  borderRadius: 4,
                  backgroundColor: dot() < dotsOn() ? c().accent : c().fill5,
                }}
              />
            )}
          </Each>
        </View>

        <View
          class="flex-row flex-wrap items-center justify-center"
          style={{ gap: 8, marginTop: 12 }}
        >
          <Each of={commands()} key={(entry) => entry.command}>
            {(entry) => (
              <View
                role="button"
                accessibilityLabel={entry().label}
                onPress={() => props.onCommand(entry().command)}
                class="flex-row items-center justify-center"
                style={{
                  height: narrow() ? 44 : 28,
                  paddingLeft: narrow() ? 16 : 12,
                  paddingRight: narrow() ? 16 : 12,
                  borderRadius: narrow() ? 22 : METRICS.radiusCtl,
                  backgroundColor: entry().primary ? c().accent : c().ctlBg,
                  ...(entry().primary ? {} : { boxShadow: c().ctlShadow }),
                }}
                hoverStyle={{ backgroundColor: c().fill2 }}
              >
                <Text
                  style={{
                    color: entry().primary ? c().accentContrast : c().label1,
                    fontSize: narrow() ? 15 : 12,
                    fontWeight: entry().primary ? 500 : 400,
                  }}
                >
                  {entry().label}
                </Text>
              </View>
            )}
          </Each>
        </View>

        <Text
          style={{ color: c().label2, fontSize: 11, textAlign: "center", marginTop: 10 }}
        >
          {props.configLabel}
        </Text>
      </View>

      {/*
        安排专注：排几颗、末颗多长、几点结束。

        只在**空闲**时显示 —— 计时中用户看的是倒计时，把「如果现在开始」排在下面只会分心。
        数据来自 `GET /v1/timer/plan`，页面不自己算：算一份在这里，就会与服务端排出来的
        颗数不一致（规则在 `rein_domain::focus`）。
      */}
      <If when={props.status === "idle" && plan().rounds > 0}>
        <View style={cardStyle(narrow())} accessibilityLabel="安排专注">
          <View class="flex-row items-baseline justify-between">
            <Text style={{ color: c().label1, fontSize: 13, fontWeight: "600" }}>安排专注</Text>
            <Text style={{ color: c().label2, fontSize: 11 }}>{plan().summary}</Text>
          </View>

          {/* 计划条：宽度按时长等比，专注与休息才看得出「这一颗比那颗长多少」。 */}
          <View
            class="flex-row items-center"
            accessibilityElementsHidden
            style={{ height: 8, marginTop: 10, borderRadius: 4, overflow: "hidden", gap: 2 }}
          >
            <Each of={plan().segments}>
              {(segment) => (
                <View
                  style={{
                    width: `${segment().widthPercent}%`,
                    height: 8,
                    backgroundColor: segment().kind === "focus" ? c().accent : c().fill4,
                    opacity: segment().long ? 0.55 : 1,
                  }}
                />
              )}
            </Each>
          </View>

          <View class="flex-row items-center justify-between" style={{ marginTop: 8 }}>
            <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
              {plan().breakdown}
            </Text>
            <Text style={{ color: c().label2, fontSize: 11, fontVariant: ["tabular-nums"] }}>
              {plan().endsAtLabel === null ? "" : `预计 ${plan().endsAtLabel} 结束`}
            </Text>
          </View>

          <If when={plan().chosenTitle !== null}>
            <Text style={{ color: c().label1, fontSize: 11, marginTop: 6 }}>
              {`在做：${plan().chosenTitle ?? ""}`}
            </Text>
          </If>

          <If when={plan().nextTitle !== null}>
            <Text style={{ color: c().label1, fontSize: 11, marginTop: 6 }}>
              {`接下来：${plan().nextTitle ?? ""}`}
              {plan().deadlineLabel === null ? "" : `（${plan().deadlineLabel} 收手）`}
            </Text>
          </If>

          <If when={plan().kindLabel !== null}>
            <Text style={{ color: c().label2, fontSize: 11, marginTop: 6 }}>
              {plan().kindLabel ?? ""}
            </Text>
          </If>
        </View>
      </If>

      {/* 排不出来时只说一句：不画空条、也不显示「共 0 颗」。 */}
      <If when={props.status === "idle" && plan().rounds === 0 && plan().summary.length > 0}>
        <Text style={{ color: c().label2, fontSize: 11 }}>{plan().summary}</Text>
      </If>

      <If when={props.footnote}>
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.footnote}</Text>
      </If>
    </View>
  );
}

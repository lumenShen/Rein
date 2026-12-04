// 番茄钟页：环形进度 + 轮次点 + 语义命令按钮。
// 只渲染宿主提供的视图模型：不读系统时钟、不计算剩余时间、不发任何语义命令；
// 剩余时间与轮次由宿主按 endsAt 锚点换算后传入。
// 样式逐条翻译自 src/theme.css 的 .rein-ring / .rein-dots / .rein-card / .rein-btn 规则
// （含 @container shell (max-width:820px) 的窄容器覆盖）；环用 Canvas 画，NSH 没有 SVG 组件。

import { Canvas, Text, View } from "nsh";
import { METRICS, palette } from "../theme";

export type TimerStatus = "idle" | "running" | "paused";
export type TimerCommand = "start" | "pause" | "resume" | "skip" | "reset";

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

      <If when={props.footnote}>
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.footnote}</Text>
      </If>
    </View>
  );
}

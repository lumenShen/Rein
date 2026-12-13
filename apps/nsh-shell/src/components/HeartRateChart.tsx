// 心率折线图：Canvas 2D 绘制（NSH 没有 SVG 组件）。
//
// 只画几何，不做统计：桶、断档、y 轴范围都在 `src/lib/heartRate.ts` 里算好，
// 那里有单测；这里只负责把点变成路径。这样同一份数据在卡片小图和抽屉大图里
// 用的是同一套口径，不会出现「卡片 78、点开 82」。
//
// 三个刻意的选择：
// - **跨断档不连线**：把休息时的空白用直线连起来，会让一段 30 分钟的休息看起
//   像连续有氧；宁可断开。
// - **每个桶画最小–最大竖条**：只画平均值会把冲刺尖峰平均掉，摘要里的
//   `max_bpm` 在图上找不到。
// - **颜色按区间**：线本身用 accent，背景五档淡色带表示强度；不把曲线按区间
//   分段染色——那会让同一条曲线出现五种颜色，读起来比看区间带更费劲。

import { Canvas, Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import {
  DEFAULT_MAX_HR_BPM,
  ZONES,
  chartGeometry,
  type HeartRateSample,
} from "../lib/heartRate";
import { palette } from "../theme";
import type { Palette } from "../theme";

export interface HeartRateChartProps {
  readonly samples: readonly HeartRateSample[];
  /** 计算区间用的最大心率。 */
  readonly maxHrBpm?: number;
  /** 画布高度（pt）。 */
  readonly height?: number;
  /** 是否在最后一个点上画「正在跳动」的实心点。 */
  readonly live?: boolean;
  /**
   * 紧凑模式：卡片里的小图。不画刻度与区间带，只保留曲线，避免 14pt 高的
   * 卡片出现一堆读不清的小字。
   */
  readonly compact?: boolean;
  /** 没有样本时显示的文案。 */
  readonly emptyLabel?: string;
  readonly accessibilityLabel?: string;
  readonly style?: ViewStyle;
}

/** 五档区间的颜色，与 `HeartRateView` 的区间条一致。 */
export function zoneColor(index: number, colors: Palette): string {
  const ordered = [
    colors.accent,
    colors.success,
    colors.warning,
    colors.danger,
    colors.hrPeak,
  ];
  return ordered[index] ?? colors.accent;
}

const COMPACT_PADDING = { top: 4, right: 4, bottom: 4, left: 4 };

export function HeartRateChart(props: HeartRateChartProps) {
  const c = () => palette();
  const height = () => props.height ?? 140;
  const maxHr = () => props.maxHrBpm ?? DEFAULT_MAX_HR_BPM;
  const hasSamples = () => props.samples.length > 0;

  return (
    <View
      role="image"
      accessibilityLabel={
        props.accessibilityLabel ??
        (hasSamples()
          ? `心率曲线，${props.samples.length} 个样本`
          : (props.emptyLabel ?? "还没有心率读数"))
      }
      style={[{ height: height(), width: "100%", minWidth: 0 }, props.style ?? {}]}
    >
      <If when={hasSamples()}>
        <Canvas
          style={{ flex: 1, width: "100%" }}
          draw={(cx, size) => {
            const colors = c();
            const compact = props.compact === true;
            const geometry = chartGeometry(props.samples, size, maxHr(), {
              padding: compact ? COMPACT_PADDING : undefined,
              maxPoints: compact ? 48 : undefined,
              gapMs: 5_000,
            });
            if (geometry.points.length === 0) {
              return;
            }
            const plot = geometry.plot;

            if (!compact) {
              // 五档区间底：淡到不影响读线，只提示「这一段大概在什么强度」。
              for (const band of geometry.zoneBands) {
                cx.globalAlpha = 0.07;
                cx.fillStyle = zoneColor(band.zone, colors);
                cx.fillRect(plot.left, band.y0, plot.width, band.y1 - band.y0);
              }
              cx.globalAlpha = 1;

              // 横向网格 + bpm 刻度。
              cx.font = "10px system-ui";
              cx.textBaseline = "middle";
              cx.textAlign = "end";
              for (const tick of geometry.yTicks) {
                cx.strokeStyle = colors.gridLine;
                cx.lineWidth = 1;
                cx.beginPath();
                cx.moveTo(plot.left, tick.y);
                cx.lineTo(plot.left + plot.width, tick.y);
                cx.stroke();
                cx.fillStyle = colors.label3;
                cx.fillText(`${tick.bpm}`, plot.left - 6, tick.y);
              }

              // 时间刻度。
              cx.textAlign = "center";
              cx.textBaseline = "top";
              for (const tick of geometry.xTicks) {
                cx.fillStyle = colors.label3;
                cx.fillText(tick.label, tick.x, plot.top + plot.height + 5);
              }
            }

            // 面积：每条连续折线各自闭合，断档处不会连成一片。
            for (const run of geometry.runs) {
              const first = geometry.points[run[0] ?? 0];
              const last = geometry.points[run[run.length - 1] ?? 0];
              if (first === undefined || last === undefined) {
                continue;
              }
              cx.beginPath();
              cx.moveTo(first.x, plot.top + plot.height);
              for (const index of run) {
                const point = geometry.points[index];
                if (point !== undefined) {
                  cx.lineTo(point.x, point.y);
                }
              }
              cx.lineTo(last.x, plot.top + plot.height);
              cx.closePath();
              cx.globalAlpha = compact ? 0.12 : 0.1;
              cx.fillStyle = colors.accent;
              cx.fill();
              cx.globalAlpha = 1;
            }

            // 最小–最大竖条：保留尖峰。
            if (!compact) {
              cx.globalAlpha = 0.35;
              cx.strokeStyle = colors.accent;
              cx.lineWidth = 1;
              for (const point of geometry.points) {
                if (point.maxY - point.minY < 1) {
                  continue;
                }
                cx.beginPath();
                cx.moveTo(point.x, point.minY);
                cx.lineTo(point.x, point.maxY);
                cx.stroke();
              }
              cx.globalAlpha = 1;
            }

            // 折线本体。
            cx.strokeStyle = colors.accent;
            cx.lineWidth = compact ? 1.5 : 2;
            cx.lineCap = "round";
            cx.lineJoin = "round";
            for (const run of geometry.runs) {
              cx.beginPath();
              let started = false;
              for (const index of run) {
                const point = geometry.points[index];
                if (point === undefined) {
                  continue;
                }
                if (!started) {
                  cx.moveTo(point.x, point.y);
                  started = true;
                } else {
                  cx.lineTo(point.x, point.y);
                }
              }
              cx.stroke();
            }

            // 实时点：最后一条折线的最后一点。
            const lastRun = geometry.runs[geometry.runs.length - 1];
            const latest =
              lastRun === undefined
                ? undefined
                : geometry.points[lastRun[lastRun.length - 1] ?? 0];
            if (props.live === true && latest !== undefined) {
              cx.globalAlpha = 0.25;
              cx.fillStyle = colors.accent;
              cx.beginPath();
              cx.arc(latest.x, latest.y, 6, 0, Math.PI * 2);
              cx.fill();
              cx.globalAlpha = 1;
              cx.fillStyle = colors.accent;
              cx.beginPath();
              cx.arc(latest.x, latest.y, 3, 0, Math.PI * 2);
              cx.fill();
            }
          }}
        />
      </If>

      <If when={!hasSamples()}>
        <View
          class="flex-1 items-center justify-center"
          style={{ borderWidth: 1, borderColor: c().separator, borderRadius: 10 }}
        >
          <Text style={{ color: c().label3, fontSize: 12 }}>
            {props.emptyLabel ?? "还没有心率读数"}
          </Text>
        </View>
      </If>
    </View>
  );
}

/** 卡片里的一行小图：固定高度、无刻度、无区间带。 */
export function HeartRateSparkline(props: Omit<HeartRateChartProps, "compact" | "height">) {
  return <HeartRateChart {...props} compact height={34} emptyLabel="等待读数" />;
}

/** 区间图例：五档名称 + 百分比范围。 */
export function HeartRateZoneLegend(props: { readonly compact?: boolean }) {
  const c = () => palette();
  return (
    <View class="flex-row" style={{ gap: 10, flexWrap: "wrap" }}>
      <Each of={ZONES}>
        {(zone, index) => (
          <View class="flex-row items-center" style={{ gap: 5 }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: zoneColor(index(), c()),
              }}
            />
            <Text style={{ color: c().label3, fontSize: props.compact === true ? 10 : 11 }}>
              {zone().label} {zone().range}
            </Text>
          </View>
        )}
      </Each>
    </View>
  );
}

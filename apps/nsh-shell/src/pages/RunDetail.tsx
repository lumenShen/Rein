// 跑步详情（只读）：从日程里点开一条跑步记录，按需拉轨迹并显示。
//
// 这是跨设备的入口：摘要随日程同步，点进详情才 `GET /v1/run-tracks/{id}`；
// 拉不到就显示「轨迹未同步」，不伪造空图。版式与跑步结算页同一套卡片。

import { Text, View } from "nsh";

import { RunMapLibre } from "../components/run/RunMapLibre";
import { formatKm, formatPace, formatRunTime, intensityOf, type RunSummary } from "../lib/run";
import type { RunPoint } from "../lib/run";
import { focusRing, METRICS, palette } from "../theme";
import { homeBarSlot, sideInsets, workoutTopInset } from "../lib/systemBars";

export interface RunDetailProps {
  readonly run: RunSummary;
  readonly points: readonly RunPoint[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly narrow: boolean;
  readonly onClose: () => void;
  /** 轨迹拉取失败时重试。 */
  readonly onRetry?: () => void;
  /** 托举容器过渡期间由壳注入的入场不透明度（0..1）；平时不传或为 1。 */
  readonly opacity?: () => number;
  /** 托举容器过渡期间由壳注入的裁切遮罩（`inset(... round ...)`）；平时不传或为 `"none"`。 */
  readonly clipPath?: () => string | undefined;
}

export function RunDetail(props: RunDetailProps) {
  const c = () => palette();
  const run = () => props.run;
  const intensity = () => {
    switch (intensityOf(run().avgPaceSPerKm)) {
      case "high":
        return "高强度";
      case "low":
        return "轻松";
      default:
        return "中等";
    }
  };

  return (
    <View
      testID="run-detail-page"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        zIndex: 26,
        backgroundColor: c().winBg,
        // 根级全屏浮层：自己让出状态栏 / 标题栏、手势条与横屏安全区（与沉浸页一致）。
        paddingTop: Math.max(workoutTopInset(), METRICS.statusBarH),
        paddingBottom: homeBarSlot(),
        paddingLeft: sideInsets().left,
        paddingRight: sideInsets().right,
        boxSizing: "border-box",
        opacity: props.opacity?.() ?? 1,
        clipPath: props.clipPath?.() ?? "none",
      }}
    >
      <View
        class="flex-row items-center"
        style={{ height: 52, paddingLeft: 16, paddingRight: 12, gap: 8 }}
      >
        <View hitSlop={6} focusVisibleStyle={focusRing()}
          role="button"
          testID="run-detail-close"
          accessibilityLabel="关闭跑步详情"
          onPress={props.onClose}
          class="items-center justify-center"
          style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: c().fill3 }}
        >
          <Text style={{ color: c().label1, fontSize: 16 }}>‹</Text>
        </View>
        <View class="flex-col" style={{ flex: 1 }}>
          <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600" }}>
            {`跑步 · ${formatKm(run().distanceM)} km`}
          </Text>
          <Text style={{ color: c().label3, fontSize: 10 }}>
            {`${intensity()} · ${formatRunTime(run().movingS * 1_000)} 运动`}
          </Text>
        </View>
        <Text style={{ color: c().label3, fontSize: 10 }}>轨迹按需拉取</Text>
      </View>

      <View style={{ paddingLeft: 16, paddingRight: 16, gap: 10 }}>
        <View
          style={{
            borderRadius: 12,
            overflow: "hidden",
            backgroundColor: c().fill1,
            height: props.narrow ? 210 : 280,
          }}
        >
          <RunMapLibre
            points={props.points}
            height={props.narrow ? 210 : 280}
            mode="summary"
            hideControls
          />
        </View>

        <View
          class="flex-row"
          style={{
            padding: 12,
            borderRadius: 12,
            backgroundColor: c().fill2,
          }}
        >
          <Cell label="距离" value={formatKm(run().distanceM)} unit="km" strong />
          <Cell label="平均配速" value={formatPace(run().avgPaceSPerKm)} unit="/km" />
          <Cell label="运动时长" value={formatRunTime(run().movingS * 1_000)} unit="" />
          <Cell
            label="消耗"
            value={run().kcal === null ? "—" : String(run().kcal ?? "—")}
            unit="kcal"
          />
        </View>

        <View
          class="flex-row"
          style={{
            padding: 12,
            borderRadius: 12,
            backgroundColor: c().fill2,
            gap: 8,
          }}
        >
          <Cell label="总时长" value={formatRunTime(run().durationS * 1_000)} unit="" />
          <Cell
            label="最快分段"
            value={formatPace(run().bestPaceSPerKm)}
            unit="/km"
          />
          <Cell
            label="爬升"
            value={run().elevationGainM === null ? "—" : String(run().elevationGainM ?? "—")}
            unit="m"
          />
          <Cell
            label="断档"
            value={run().gaps.count === 0 ? "无" : String(run().gaps.count)}
            unit=""
          />
        </View>

        <If when={props.loading}>
          <Text style={{ color: c().label2, fontSize: 11 }}>正在拉取轨迹…</Text>
        </If>
        <If when={props.error !== null}>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <Text style={{ flex: 1, color: c().warningText, fontSize: 11 }}>{props.error}</Text>
            <If when={props.onRetry !== undefined}>
              <View hitSlop={9} focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel="重试拉取轨迹"
                onPress={() => props.onRetry?.()}
                style={{ paddingLeft: 10, paddingRight: 10, height: 26, borderRadius: 6, backgroundColor: c().fill4 }}
              >
                <Text style={{ color: c().label1, fontSize: 10 }}>重试</Text>
              </View>
            </If>
          </View>
        </If>
        <If when={!props.loading && props.error === null && props.points.length === 0}>
          <Text style={{ color: c().label3, fontSize: 11 }}>
            {run().track.points === 0 ? "这场没有轨迹（手动距离）" : "轨迹未同步"}
          </Text>
        </If>

        <If when={run().splits.length > 0}>
          <View class="flex-col" style={{ gap: 4 }}>
            <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>
              逐公里分段
            </Text>
            <Each of={run().splits}>
              {(split) => (
                <View
                  class="flex-row items-center"
                  style={{ paddingTop: 4, paddingBottom: 4, gap: 8 }}
                >
                  <Text style={{ width: 40, color: c().label3, fontSize: 10 }}>
                    {`${split().index} km`}
                  </Text>
                  <Text
                    style={{
                      flex: 1,
                      color: split().suspect ? c().warningText : c().label1,
                      fontSize: 12,
                    }}
                  >
                    {formatPace(split().paceSPerKm)}
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 10 }}>
                    {formatRunTime(split().durationS * 1_000)}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}

function Cell(props: {
  readonly label: string;
  readonly value: string;
  readonly unit: string;
  readonly strong?: boolean;
}) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: c().label3, fontSize: 9 }}>{props.label}</Text>
      <Text
        style={{
          color: c().label1,
          fontSize: props.strong === true ? 20 : 14,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.value}
      </Text>
      <Text style={{ color: c().label3, fontSize: 9 }}>{props.unit}</Text>
    </View>
  );
}

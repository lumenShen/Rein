// 心率区间条（手表式：等高五段色阶 + 当前区间名 + 底沿上指三角）。
//
// 照 v2 的 `HeartRateZoneBar` 搬过来：五段彩条**等高**连成一条，只有首尾两块
// 外端带圆角，中间衔接是直边；当前所在区间段里写着区间名（深墨字，vivid 底上过 AA）；条的底沿
// 按进一枚上指小三角，指着此刻心率的位置（三角周围挖出缺口，像嵌进条里）。
// 没有实时读数时整条淡成图例，不写区间名、不画三角。
//
// 位置按 50%–100% HRmax 连续映射（五个区间各占 20%）：边界正好落在 20% /
// 40% / 60% / 80%，三角读的是真实百分比位置，而不是只跳到某个区。区间名走
// `zoneIndexFor`（与 Rust 同口径的边界判定）。
//
// NSH 没有 SVG 也没有 CSS 遮罩，整条（五段 + 缺口 + 三角）用一块 Canvas 画，
// 区间名是叠在条上的真实 `<Text>`（读屏与测试都能读到，不画进画布）。

import { Canvas, Path2D, Text, View } from "nsh";
import {
  DEFAULT_MAX_HR_BPM,
  MAX_MAX_HR_BPM,
  MIN_MAX_HR_BPM,
  ZONES,
  zoneIndexFor,
} from "../lib/heartRate";
import { palette } from "../theme";
import { readableOn } from "../lib/contrast";
import { zoneColor } from "./HeartRateChart";

const BAR_HEIGHT = 22;
const SEG_GAP = 2;

/** v2 的圆角上指三角（12×6 视图）：三条边收圆，尖顶朝上。 */
const MARKER_PATH = new Path2D(
  "M4.383 1.018Q6 -1.018 7.617 1.018L9.783 3.746Q11.4 5.782 8.8 5.782L3.2 5.782Q0.6 5.782 2.217 3.746Z",
);

export interface HeartRateZoneBarProps {
  /** 当前心率；没有读数时传 `null`。 */
  readonly bpm?: number | null;
  /** 计算区间与位置用的最大心率。 */
  readonly maxHrBpm?: number;
  /** 有实时读数才写区间名、画三角；否则整条淡成图例。 */
  readonly live?: boolean;
}

function clampMaxHr(maxHrBpm: number | undefined): number {
  const raw = maxHrBpm ?? DEFAULT_MAX_HR_BPM;
  if (!Number.isFinite(raw)) {
    return DEFAULT_MAX_HR_BPM;
  }
  return Math.min(MAX_MAX_HR_BPM, Math.max(MIN_MAX_HR_BPM, Math.round(raw)));
}

/** 0..1：50% HRmax → 0，100% HRmax → 1；静息钉在最左端。 */
function progressOf(bpm: number, maxHr: number): number {
  const ratio = bpm / maxHr;
  return Math.min(1, Math.max(0, (ratio - 0.5) / 0.5));
}

export function HeartRateZoneBar(props: HeartRateZoneBarProps) {
  const c = () => palette();
  const bpm = () => props.bpm ?? null;
  const maxHr = () => clampMaxHr(props.maxHrBpm);
  const showMarker = () => props.live === true && bpm() !== null;
  const zone = () => {
    const value = bpm();
    return value === null ? -1 : zoneIndexFor(value, maxHr());
  };
  const progress = () => {
    const value = bpm();
    return value === null ? 0 : progressOf(value, maxHr());
  };
  const zoneLabel = () => {
    const index = zone();
    return showMarker() && index >= 0 ? (ZONES[index]?.label ?? null) : null;
  };

  return (
    <View style={{ position: "relative", width: "100%", height: BAR_HEIGHT }}>
      <Canvas
        style={{ position: "absolute", left: 0, top: 0, width: "100%", height: BAR_HEIGHT }}
        draw={(cx, size) => {
          const colors = c();
          const width = size.width;
          const height = size.height;
          const live = showMarker();
          const p = progress();
          cx.clearRect(0, 0, width, height);
          if (width <= 0) {
            return;
          }

          // 五段等高：只有首尾外端是圆角，中间衔接保持直边。
          const segW = Math.max(0, (width - SEG_GAP * (ZONES.length - 1)) / ZONES.length);
          const radius = height / 2;
          cx.globalAlpha = live ? 1 : 0.35;
          for (let index = 0; index < ZONES.length; index += 1) {
            const x = index * (segW + SEG_GAP);
            const first = index === 0;
            const last = index === ZONES.length - 1;
            cx.fillStyle = zoneColor(index, colors);
            cx.beginPath();
            // 半径顺序同 Canvas：左上、右上、右下、左下。
            cx.roundRect(x, 0, segW, height, [
              first ? radius : 0,
              last ? radius : 0,
              last ? radius : 0,
              first ? radius : 0,
            ]);
            cx.fill();
          }
          cx.globalAlpha = 1;

          const markerX = Math.min(width, Math.max(0, p * width));
          if (live) {
            // 缺口：用 destination-out 擦出「三角轮廓外扩 2px」的形状（描边外扩，
            // 洞缘与三角严格等距），底部自然开口。
            cx.save();
            cx.globalCompositeOperation = "destination-out";
            cx.translate(markerX - 6, height - 6);
            cx.fillStyle = "#000000";
            cx.strokeStyle = "#000000";
            cx.lineWidth = 4;
            cx.lineJoin = "round";
            cx.fill(MARKER_PATH);
            cx.stroke(MARKER_PATH);
            cx.restore();

            // 上指三角：底边坐在条的下沿，尖顶探进缺口；跟文本色（深浅主题都看得见）。
            cx.save();
            cx.translate(markerX - 6, height - 6);
            cx.fillStyle = colors.label1;
            cx.shadowColor = "rgba(0,0,0,0.22)";
            cx.shadowBlur = 2;
            cx.shadowOffsetY = 1;
            cx.fill(MARKER_PATH);
            cx.restore();
          }
        }}
      />

      {/* 区间名只写在当前段里（手表式）：叠一层与 Canvas 五段同宽同缝的透明行，
          每段各自居中文字；两字标签在半行宽卡片上会自动缩字号，不会被裁掉。 */}
      <View
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          flexDirection: "row",
          gap: SEG_GAP,
          alignItems: "center",
          pointerEvents: "none",
        }}
      >
        <Each of={ZONES}>
          {(item, index) => (
            <View
              style={{
                flex: 1,
                minWidth: 0,
                height: BAR_HEIGHT,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              <If when={zoneLabel() !== null && zone() === index()}>
                <Text
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  style={{
                    // 五段填充色相 / 亮度各不相同：按当前段实底取对比度更高的那个
                    // （压深后的 accent 蓝用白字，余下亮色段继续用深墨 INK_ON_FILL）。
                    color: readableOn(zoneColor(index(), c())),
                    fontSize: 11,
                    fontWeight: "700",
                    lineHeight: 11,
                    numberOfLines: 1,
                  }}
                >
                  {item().label}
                </Text>
              </If>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}

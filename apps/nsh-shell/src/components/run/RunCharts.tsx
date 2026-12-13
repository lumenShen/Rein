// 跑步专业趋势图：配速曲线与海拔剖面（Canvas 绘制）。
//
// 严格不做假数据：点数不足（< 2）时明确显示等待状态，不画伪造曲线。

import { Canvas, Text, View } from "nsh";
import { formatPace } from "../../lib/run";
import { palette, withAlpha } from "../../theme";

export interface PaceTrendChartProps {
  readonly paces: readonly number[];
  readonly height?: number;
}

/** 配速曲线：越快（秒/公里越小）越靠上，符合跑者直觉。 */
export function PaceTrendChart(props: PaceTrendChartProps) {
  const c = () => palette();
  const height = () => props.height ?? 92;
  const paces = () => props.paces;
  const best = () => (paces().length > 0 ? Math.min(...paces()) : null);
  const slowest = () => (paces().length > 0 ? Math.max(...paces()) : null);

  return (
    <View class="flex-col" style={{ gap: 6 }}>
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>配速趋势</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
          {best() !== null ? `最快 ${formatPace(best())} · 最慢 ${formatPace(slowest())}` : "等待样本"}
        </Text>
      </View>
      <View
        style={{
          width: "100%",
          height: height(),
          borderRadius: 10,
          overflow: "hidden",
          backgroundColor: c().fill2,
        }}
      >
        <Canvas
          style={{ flex: 1 }}
          draw={(cx, size) => {
            const colors = c();
            const list = paces();
            cx.clearRect(0, 0, size.width, size.height);

            // 三条水平参考线
            cx.strokeStyle = colors.gridLine;
            cx.lineWidth = 1;
            for (const ratio of [0.22, 0.5, 0.78]) {
              const y = Math.round(size.height * ratio) + 0.5;
              cx.beginPath();
              cx.moveTo(8, y);
              cx.lineTo(size.width - 8, y);
              cx.stroke();
            }

            if (list.length < 2) {
              cx.fillStyle = colors.label3;
              cx.font = "11px system-ui";
              cx.textAlign = "center";
              cx.textBaseline = "middle";
              cx.fillText("跑出一段距离后生成配速曲线", size.width / 2, size.height / 2);
              return;
            }

            const minP = Math.min(...list);
            const maxP = Math.max(...list);
            const span = Math.max(30, maxP - minP);
            const padX = 10;
            const padY = 12;
            const usableW = Math.max(1, size.width - padX * 2);
            const usableH = Math.max(1, size.height - padY * 2);

            const coords = list.map((p, i) => {
              const x = padX + (i / (list.length - 1)) * usableW;
              // 配速越小越快 → y 越小（靠上）
              const norm = (p - minP) / span;
              const y = padY + norm * usableH;
              return { x, y };
            });

            // 面积浅填充
            cx.beginPath();
            cx.moveTo(coords[0].x, size.height - 4);
            for (const pt of coords) cx.lineTo(pt.x, pt.y);
            cx.lineTo(coords[coords.length - 1].x, size.height - 4);
            cx.closePath();
            cx.fillStyle = withAlpha(colors.accent, 0.14);
            cx.fill();

            // 折线
            cx.beginPath();
            cx.moveTo(coords[0].x, coords[0].y);
            for (let i = 1; i < coords.length; i += 1) {
              cx.lineTo(coords[i].x, coords[i].y);
            }
            cx.strokeStyle = colors.accent;
            cx.lineWidth = 2;
            cx.lineCap = "round";
            cx.lineJoin = "round";
            cx.stroke();

            // 末点高光
            const last = coords[coords.length - 1];
            cx.fillStyle = colors.accent;
            cx.beginPath();
            cx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
            cx.fill();
          }}
        />
      </View>
    </View>
  );
}

export interface ElevationChartProps {
  readonly altitudes: readonly number[];
  readonly gainM: number | null;
  readonly lossM: number | null;
  readonly height?: number;
}

/** 海拔剖面图：展示地形起伏与累计爬升/下降。 */
export function ElevationChart(props: ElevationChartProps) {
  const c = () => palette();
  const height = () => props.height ?? 84;
  const altitudes = () => props.altitudes;
  const summaryLabel = () => {
    const parts: string[] = [];
    if (props.gainM !== null) parts.push(`+${props.gainM}m`);
    if (props.lossM !== null) parts.push(`-${props.lossM}m`);
    return parts.length > 0 ? parts.join(" / ") : "无有效海拔";
  };

  return (
    <View class="flex-col" style={{ gap: 6 }}>
      <View class="flex-row items-center" style={{ gap: 6 }}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>海拔剖面</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
          {summaryLabel()}
        </Text>
      </View>
      <View
        style={{
          width: "100%",
          height: height(),
          borderRadius: 10,
          overflow: "hidden",
          backgroundColor: c().fill2,
        }}
      >
        <Canvas
          style={{ flex: 1 }}
          draw={(cx, size) => {
            const colors = c();
            const list = altitudes();
            cx.clearRect(0, 0, size.width, size.height);

            cx.strokeStyle = colors.gridLine;
            cx.lineWidth = 1;
            for (const ratio of [0.25, 0.55, 0.85]) {
              const y = Math.round(size.height * ratio) + 0.5;
              cx.beginPath();
              cx.moveTo(8, y);
              cx.lineTo(size.width - 8, y);
              cx.stroke();
            }

            if (list.length < 2) {
              cx.fillStyle = colors.label3;
              cx.font = "11px system-ui";
              cx.textAlign = "center";
              cx.textBaseline = "middle";
              cx.fillText("等待 GPS 海拔数据", size.width / 2, size.height / 2);
              return;
            }

            const minA = Math.min(...list);
            const maxA = Math.max(...list);
            const span = Math.max(8, maxA - minA);
            const padX = 10;
            const padY = 12;
            const usableW = Math.max(1, size.width - padX * 2);
            const usableH = Math.max(1, size.height - padY * 2);

            const coords = list.map((a, i) => {
              const x = padX + (i / (list.length - 1)) * usableW;
              const norm = (a - minA) / span;
              const y = size.height - padY - norm * usableH;
              return { x, y };
            });

            cx.beginPath();
            cx.moveTo(coords[0].x, size.height - 4);
            for (const pt of coords) cx.lineTo(pt.x, pt.y);
            cx.lineTo(coords[coords.length - 1].x, size.height - 4);
            cx.closePath();
            cx.fillStyle = withAlpha(colors.success, 0.16);
            cx.fill();

            cx.beginPath();
            cx.moveTo(coords[0].x, coords[0].y);
            for (let i = 1; i < coords.length; i += 1) {
              cx.lineTo(coords[i].x, coords[i].y);
            }
            cx.strokeStyle = colors.success;
            cx.lineWidth = 2;
            cx.lineCap = "round";
            cx.lineJoin = "round";
            cx.stroke();

            // 最高/最低海拔标注
            cx.fillStyle = colors.label3;
            cx.font = "9px system-ui";
            cx.textAlign = "left";
            cx.textBaseline = "top";
            cx.fillText(`${Math.round(maxA)} m`, 10, 4);
            cx.textBaseline = "bottom";
            cx.fillText(`${Math.round(minA)} m`, 10, size.height - 3);
          }}
        />
      </View>
    </View>
  );
}

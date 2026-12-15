// 跑步地图：Canvas 兜底实现（网格 + 轨迹 + 起终点 + 比例尺）。
//
// 为什么不在这里画在线瓦片：OpenStreetMap 官方瓦片不允许应用级使用，而
// 自建瓦片/代理对 2C2G 的服务器是负担。MapLibre + OpenFreeMap 的 WebView
// 地图是主路径（见 `RunMapLibre`，P2b）；这个组件保证「底图不可用/离线」
// 时跑步页仍然能看轨迹、比例尺与方向，不白屏。
//
// 绘制策略：相机/投影只在点集或尺寸变化时重算，1 Hz 更新一次；不做动画循环。
// 手势地图留给 MapLibre 版本，兜底只做跟随显示。

import { Canvas, Text, View } from "nsh";
import {
  endpoints,
  projectTrack,
  scaleBar,
  type RunPoint,
} from "../../lib/run";
import { palette } from "../../theme";

export interface RunMapProps {
  readonly points: readonly RunPoint[];
  readonly height?: number;
  /** 沉浸背景模式：铺满父容器、无圆角，比例尺与轨迹居中自动避开底部抽屉。 */
  readonly immersive?: boolean;
  /** 底部遮挡高度（pt），用于沉浸模式下把轨迹和比例尺放到抽屉上方可见区。 */
  readonly bottomInset?: number;
  /** 结算页：画完整轨迹并显示起终点；运行中：跟随最后一段。 */
  readonly mode?: "live" | "summary";
  readonly accessibilityLabel?: string;
}

const PADDING = 14;

export function RunMap(props: RunMapProps) {
  const c = () => palette();
  const height = () => props.height ?? 180;
  const immersive = () => props.immersive === true;
  const bottomInset = () => (immersive() ? Math.max(0, props.bottomInset ?? 0) : 0);
  const hasPoints = () => props.points.length > 0;

  return (
    <View
      role="image"
      accessibilityLabel={
        props.accessibilityLabel ??
        (hasPoints() ? `跑步轨迹，共 ${props.points.length} 个点` : "等待轨迹")
      }
      style={
        immersive()
          ? { flex: 1, width: "100%", height: "100%", overflow: "hidden" }
          : { width: "100%", height: height(), borderRadius: 10, overflow: "hidden" }
      }
    >
      <Canvas
        style={{ flex: 1 }}
        draw={(cx, size) => {
          const colors = c();
          cx.fillStyle = immersive() ? colors.winBg : colors.fill1;
          cx.fillRect(0, 0, size.width, size.height);

          // 细网格：让空态不像“坏了”，也给无底图时的距离感。
          cx.strokeStyle = colors.gridLine;
          cx.lineWidth = 1;
          for (let x = 0; x < size.width; x += 40) {
            cx.beginPath();
            cx.moveTo(x, 0);
            cx.lineTo(x, size.height);
            cx.stroke();
          }
          for (let y = 0; y < size.height; y += 40) {
            cx.beginPath();
            cx.moveTo(0, y);
            cx.lineTo(size.width, y);
            cx.stroke();
          }

          const topSafe = immersive() ? 68 : 0;
          const visibleH = Math.max(120, size.height - bottomInset() - topSafe);

          if (!hasPoints()) {
            cx.fillStyle = colors.label3;
            cx.font = "12px system-ui";
            cx.textAlign = "center";
            cx.textBaseline = "middle";
            cx.fillText("等待轨迹…", size.width / 2, topSafe + visibleH / 2);
            return;
          }

          const track = projectTrack(props.points, {
            width: size.width,
            height: visibleH,
            padding: immersive() ? 28 : PADDING,
            maxPoints: 600,
          });
          if (track.points.length === 0) {
            return;
          }

          // 轨迹发光外描边 + 主线：断档处不连线，避免把休息画成“瞬移”。
          cx.lineCap = "round";
          cx.lineJoin = "round";
          for (const pass of [
            { width: 7, alpha: 0.18 },
            { width: 3.5, alpha: 0.96 },
          ]) {
            cx.strokeStyle = colors.accent;
            cx.lineWidth = pass.width;
            cx.globalAlpha = pass.alpha;
            for (const run of track.runs) {
              if (run.length < 2) continue;
              cx.beginPath();
              let started = false;
              for (const index of run) {
                const point = track.points[index];
                if (point === undefined) continue;
                const py = point.y + topSafe;
                if (!started) {
                  cx.moveTo(point.x, py);
                  started = true;
                } else {
                  cx.lineTo(point.x, py);
                }
              }
              cx.stroke();
            }
          }
          cx.globalAlpha = 1;

          const { start, end } = endpoints(track);
          if (start !== null) {
            cx.fillStyle = colors.winBg;
            cx.beginPath();
            cx.arc(start.x, start.y + topSafe, 6, 0, Math.PI * 2);
            cx.fill();
            cx.strokeStyle = colors.success;
            cx.lineWidth = 2.5;
            cx.stroke();
          }
          if (end !== null) {
            const ey = end.y + topSafe;
            if (props.mode !== "summary") {
              cx.globalAlpha = 0.22;
              cx.fillStyle = colors.accent;
              cx.beginPath();
              cx.arc(end.x, ey, 11, 0, Math.PI * 2);
              cx.fill();
              cx.globalAlpha = 1;
            }
            cx.fillStyle = colors.accent;
            cx.beginPath();
            cx.arc(end.x, ey, 5, 0, Math.PI * 2);
            cx.fill();
            cx.strokeStyle = "#ffffff";
            cx.lineWidth = 2;
            cx.stroke();

            // 行进方向：沿最后一段同段轨迹在最新位置画白色箭头。
            if (props.mode !== "summary") {
              const lastRun = track.runs[track.runs.length - 1];
              if (lastRun !== undefined && lastRun.length >= 2) {
                const prev = track.points[lastRun[lastRun.length - 2]];
                const last = track.points[lastRun[lastRun.length - 1]];
                if (prev !== undefined && last !== undefined) {
                  const dx = last.x - prev.x;
                  const dy = last.y - prev.y;
                  if (dx * dx + dy * dy > 0.01) {
                    const angle = Math.atan2(dy, dx);
                    cx.save();
                    cx.translate(end.x, ey);
                    cx.rotate(angle);
                    cx.beginPath();
                    cx.moveTo(9, 0);
                    cx.lineTo(-4, 5);
                    cx.lineTo(-2, 0);
                    cx.lineTo(-4, -5);
                    cx.closePath();
                    cx.fillStyle = "#ffffff";
                    cx.fill();
                    cx.restore();
                  }
                }
              }
            }
          }

          const bar = scaleBar(track.scale);
          if (bar !== null) {
            const y = topSafe + visibleH - 12;
            const x = 14;
            cx.strokeStyle = colors.label3;
            cx.lineWidth = 1.5;
            cx.beginPath();
            cx.moveTo(x, y);
            cx.lineTo(x + bar.width, y);
            cx.stroke();
            cx.fillStyle = colors.label3;
            cx.font = "10px system-ui";
            cx.textAlign = "left";
            cx.textBaseline = "bottom";
            const label = bar.meters >= 1_000 ? `${bar.meters / 1_000} km` : `${bar.meters} m`;
            cx.fillText(label, x, y - 3);
          }
        }}
      />
      <If when={!immersive()}>
        <View
          class="flex-row items-center"
          style={{ position: "absolute", right: 8, bottom: 6, gap: 4 }}
        >
          <Text style={{ color: c().label3, fontSize: 9 }}>轨迹</Text>
        </View>
      </If>
    </View>
  );
}

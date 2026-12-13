// 运动主页的试验入口，给 `fitness-home-ui.test.tsx` 用。
//
// 为什么不走 App.tsx：热力图数据来自本机宿主（`/v1/training/advice`），无宿主的
// 演示态是 `heatmap: null`，整块不渲染——那样测不到「热力图在主页里」这件事。
// 这里直接喂服务端形状的样本，窗口里只有运动主页这一页。

import { View, mount, windowSize } from "nsh";
import { Window } from "nsh/desktop";
import { FitnessHome } from "../src/pages/FitnessHome";
import type { HeatGroupView } from "../src/components/BodyHeatmap";

/** 与服务端 `heatmap.groups` 同形：10 个评估组，含满分 / 不足 / 未练三种极端。 */
const GROUPS: readonly HeatGroupView[] = [
  { key: "Chest", label: "胸", score: 100, level: 4, band: "运动充分", sets: 20, mev: 10, mav: 16, mrv: 20 },
  { key: "Back", label: "背", score: 84, level: 3, band: "足够", sets: 16, mev: 12, mav: 18, mrv: 24 },
  { key: "Shoulder", label: "肩", score: 62, level: 2, band: "基本够", sets: 6, mev: 6, mav: 9, mrv: 12 },
  { key: "Biceps", label: "二头", score: 40, level: 1, band: "不够", sets: 4, mev: 4, mav: 8, mrv: 10 },
  { key: "Triceps", label: "三头", score: 78, level: 3, band: "足够", sets: 8, mev: 4, mav: 8, mrv: 10 },
  { key: "Glutes", label: "臀", score: 90, level: 4, band: "高度充分", sets: 10, mev: 4, mav: 10, mrv: 14 },
  { key: "Quads", label: "腿前", score: 100, level: 4, band: "运动充分", sets: 18, mev: 8, mav: 14, mrv: 18 },
  { key: "Hamstrings", label: "腿后", score: 55, level: 1, band: "不够", sets: 6, mev: 6, mav: 10, mrv: 14 },
  { key: "Calves", label: "小腿", score: 30, level: 1, band: "明显不足", sets: 4, mev: 6, mav: 10, mrv: 14 },
  { key: "Core", label: "核心", score: 0, level: 0, band: "明显不足", sets: 0, mev: 8, mav: 12, mrv: 16 },
];

function Probe() {
  // 跟着窗口宽度走，和壳的 `narrow` 判定同一个方向。
  const narrow = windowSize().width <= 600;
  return (
    // 不给 `defaultSize`：窗口尺寸由测试的 `open(..., { width, height })` 定。
    <Window id="main" title="运动">
      <View style={{ width: "100%" }}>
        <FitnessHome
          narrow={narrow}
          weekSummary="128 分钟 · 29 组 · 9598kg"
          weekBars={[
            { label: "一", ratio: 0.4, today: false },
            { label: "二", ratio: 0.9, today: false },
            { label: "三", ratio: 0.2, today: false },
            { label: "四", ratio: 0.6, today: false },
            { label: "五", ratio: 1, today: false },
            { label: "六", ratio: 0.3, today: false },
            { label: "日", ratio: 0.5, today: true },
          ]}
          quickActions={[
            { id: "pick", label: "开始训练", hint: "＋" },
            { id: "records", label: "全部记录", hint: "☰" },
            { id: "library", label: "动作库", hint: "◱" },
          ]}
          courses={[
            { id: "c1", name: "推日", muscles: "胸 · 肩 · 三头", exerciseCount: 9, minutes: 68, sessions: 6 },
            { id: "c2", name: "腿日", muscles: "腿前 · 腿后 · 臀", exerciseCount: 7, minutes: 55, sessions: 4 },
          ]}
          heatmap={{ average: 64, summary: "4 个肌群还没练够", groups: GROUPS }}
          emptyHint="还没有带动作明细的训练记录。"
          footnote="本周数字只统计带组级明细的训练。"
        />
      </View>
    </Window>
  );
}

mount(Probe);

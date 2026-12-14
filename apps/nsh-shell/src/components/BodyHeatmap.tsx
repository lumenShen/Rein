// 肌肉热力图：用 v2 的人体矢量图，正面 + 背面，按 10 个评估组着色。
//
// ## 素材来自 v2，不是我自己画的
//
// `C:\Users\Administrator\Documents\Rein\src\assets\muscles\rein\{front,back}.svg`
// 是 660×1500 的矢量人体，肌肉按 `data-m` 分成 40 个部件。v2 在 Vue 里内联这份
// SVG 再按肌群上色；v3 没有内联 SVG 的能力，所以 `scripts/build-body-layers.mjs`
// 把它拆成图层：
//
//   base-front.svg     灰色轮廓（一层）
//   front-Chest.svg    只含胸部的白色蒙版
//   …
//
// 运行时把 10 个蒙版叠在轮廓上，用 `tintColor` 换成 5 档热力色。
// 这样只需要 22 个文件，而不是「10 组 × 5 档」100 个成品图。
//
// ## 5 档与 v2 图例一致
//
// 未练 / 不足 / 基本够 / 足够 / 充分。未练**不画蒙版**（露出灰色轮廓），
// 因为蒙版是纯色不透明，画一层灰会盖掉人形本身的层次。
//
// ## 人体旁边（窄屏是下面）：两块状态板，每个肌群一条进度条
//
//   上板「大机群」：胸 / 背 / 腿      下板「小肌群」：其余评估组
//
// 桌面端人体在左、两块板在右（这一块现在长在健身主页里，卡片是整页宽，堆成一列
// 会让人体两侧各空出三百像素）；窄屏仍是从上到下。
//
// 为什么把「一排小圆点 + 分数」换成进度条：圆点只回答「哪一档」，回答不了
// 「离够还差多远」——20 分和 55 分都是同一个红点。进度条按练够分取长度
// （0..100，满分即满），短红条和长红条一眼就分得开。
//
// 颜色不是「按分数插值」，而是**按状态档位取色**（见 HEAT_COLORS）：同一档永远
// 同一个色相，于是颜色能被图例解释，也和身上那块肌肉的颜色对得上。
// 合成规则（「腿」怎么来、为什么是组数加权而不是相加）写在 `src/data/muscleBoards.ts`。

import { Image, Text, View } from "nsh";
import { palette, withAlpha } from "../theme";
import { HEAT_STATUS_LABELS, buildMuscleBoards } from "../data/muscleBoards";
import type { MuscleBoardRow } from "../data/muscleBoards";

import baseFront from "../../assets/muscles/base-front.svg";
import baseBack from "../../assets/muscles/base-back.svg";
import frontChest from "../../assets/muscles/front-Chest.svg";
import frontBackGroup from "../../assets/muscles/front-Back.svg";
import frontShoulder from "../../assets/muscles/front-Shoulder.svg";
import frontBiceps from "../../assets/muscles/front-Biceps.svg";
import frontTriceps from "../../assets/muscles/front-Triceps.svg";
import frontGlutes from "../../assets/muscles/front-Glutes.svg";
import frontQuads from "../../assets/muscles/front-Quads.svg";
import frontHamstrings from "../../assets/muscles/front-Hamstrings.svg";
import frontCalves from "../../assets/muscles/front-Calves.svg";
import frontCore from "../../assets/muscles/front-Core.svg";
import backChest from "../../assets/muscles/back-Chest.svg";
import backBackGroup from "../../assets/muscles/back-Back.svg";
import backShoulder from "../../assets/muscles/back-Shoulder.svg";
import backBiceps from "../../assets/muscles/back-Biceps.svg";
import backTriceps from "../../assets/muscles/back-Triceps.svg";
import backGlutes from "../../assets/muscles/back-Glutes.svg";
import backQuads from "../../assets/muscles/back-Quads.svg";
import backHamstrings from "../../assets/muscles/back-Hamstrings.svg";
import backCalves from "../../assets/muscles/back-Calves.svg";
import backCore from "../../assets/muscles/back-Core.svg";

export interface HeatGroupView {
  readonly key: string;
  readonly label: string;
  readonly score: number;
  /** 0..4 */
  readonly level: number;
  readonly band: string;
  readonly sets: number;
  readonly mev?: number | null;
  readonly mav?: number | null;
  readonly mrv?: number | null;
}

export interface BodyHeatmapProps {
  readonly groups: readonly HeatGroupView[];
  readonly average: number;
  readonly summary: string;
  readonly narrow?: boolean;
}

/**
 * 状态语义 → 色彩情绪。
 *
 * 索引就是热力档位（与 `crates/training-score` 的 `heat_level_of` 同一套口径），
 * 颜色本身是给「情绪」挑的，不是给数值插值挑的：
 *
 *   0 未练   灰   —— 没有数据，不评价（也从不画在条子上，长度本来就是 0）
 *   1 不足   红   —— 缺，要报警
 *   2 基本够 橙   —— 就差一口气，催一下
 *   3 足够   绿   —— 达成，可以安心
 *   4 充分   墨绿 —— 满，饱和到底
 *
 * 红 → 橙 → 绿 → 墨绿同时是「暖 → 冷、飘 → 沉」的一条线：练得越多，颜色越沉、
 * 越不需要看。人身上那块肌肉和条子用的是同一个下标，所以两处永远同色。
 */
const HEAT_COLORS: readonly string[] = [
  "#C7C7CC",
  "#E5484D",
  "#E0883B",
  "#3F9142",
  "#1F6B33",
];

const GROUP_ORDER: readonly string[] = [
  "Chest",
  "Back",
  "Shoulder",
  "Biceps",
  "Triceps",
  "Glutes",
  "Quads",
  "Hamstrings",
  "Calves",
  "Core",
];

type Asset = typeof baseFront;

const LAYERS: Readonly<Record<string, Readonly<Record<string, Asset>>>> = {
  front: {
    Chest: frontChest,
    Back: frontBackGroup,
    Shoulder: frontShoulder,
    Biceps: frontBiceps,
    Triceps: frontTriceps,
    Glutes: frontGlutes,
    Quads: frontQuads,
    Hamstrings: frontHamstrings,
    Calves: frontCalves,
    Core: frontCore,
  },
  back: {
    Chest: backChest,
    Back: backBackGroup,
    Shoulder: backShoulder,
    Biceps: backBiceps,
    Triceps: backTriceps,
    Glutes: backGlutes,
    Quads: backQuads,
    Hamstrings: backHamstrings,
    Calves: backCalves,
    Core: backCore,
  },
};

function levelOf(groups: readonly HeatGroupView[], key: string): number {
  const level = groups.find((item) => item.key === key)?.level ?? 0;
  return Math.min(4, Math.max(0, level));
}

function Figure(props: {
  readonly groups: readonly HeatGroupView[];
  readonly side: "front" | "back";
  readonly width: number;
}) {
  const c = palette();
  // 660×1500 的 viewBox：高度按比例跟着宽度走。
  const height = Math.round((props.width * 1500) / 660);
  const layers = LAYERS[props.side] ?? {};

  return (
    <View class="flex-col items-center" style={{ gap: 6 }}>
      <View style={{ width: props.width, height, position: "relative" }}>
        <Image
          src={props.side === "front" ? baseFront : baseBack}
          style={{ position: "absolute", left: 0, top: 0, width: props.width, height }}
        />
        {GROUP_ORDER.map((key) => {
          const level = levelOf(props.groups, key);
          // 未练不着色：露出下面的灰色轮廓，人形本身才有层次。
          if (level === 0) {
            return null;
          }
          return (
            <Image
              src={layers[key]}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: props.width,
                height,
                // `tintColor` 是 ImageStyle 的字段，不是 prop。
                tintColor: HEAT_COLORS[level],
              }}
            />
          );
        })}
      </View>
      <Text style={{ color: c.label3, fontSize: 10 }}>
        {props.side === "front" ? "正面" : "背面"}
      </Text>
    </View>
  );
}

/** NSH 的长度只接受数字或百分比字面量，百分比只能这样拼。 */
function percent(value: number): `${number}%` {
  return `${value}%` as `${number}%`;
}

function heatColor(level: number): string {
  return HEAT_COLORS[Math.min(4, Math.max(0, level))] ?? HEAT_COLORS[0] ?? "#C7C7CC";
}

/**
 * 条子长度：比例就是练够分（满分即满）。
 *
 * 有分就至少留 2%：1 分的条按比例只有 0.6px，会被圆角吃掉、看着像「没数据」。
 * 未练仍是 0（空的轨道本身就是「这一周没动它」的准确画法）。
 */
function barRatio(row: MuscleBoardRow): number {
  if (row.ratio <= 0) {
    return 0;
  }
  return Math.max(0.02, Math.min(1, row.ratio));
}

/**
 * 进度条的填充：同色相由浅到深。
 *
 * 6px 高的条子铺一块平色会显扁；渐变让满格的那一头颜色最重，
 * 「练够了」在视觉上有个落点，而不是整条平均的一色。
 */
function barFill(tone: string): string {
  return `linear-gradient(90deg, ${withAlpha(tone, 0.55)} 0%, ${tone} 100%)`;
}

/** 一个肌群：名称 + 状态词 + 分 / 进度条 / 组数。 */
function Cell(props: { readonly row: MuscleBoardRow }) {
  const c = palette();
  const row = props.row;
  return (
    <View class="flex-col" style={{ gap: 4, minWidth: 0 }}>
      <View class="flex-row items-baseline" style={{ gap: 5, minWidth: 0 }}>
        <Text style={{ color: c.label1, fontSize: 12.5, fontWeight: "600" }}>{row.label}</Text>
        {/* 状态词用中性色：橙 / 绿当正文在浅底上过不了对比度，颜色交给条子。 */}
        <Text style={{ color: c.label3, fontSize: 10 }}>{row.status}</Text>
        <View style={{ flex: 1 }} />
        <Text
          style={{
            color: c.label1,
            fontSize: 12.5,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
          }}
        >
          {String(row.score)}
        </Text>
      </View>
      <View
        style={{
          height: 6,
          borderRadius: 3,
          backgroundColor: c.fill4,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            width: percent(barRatio(row) * 100),
            height: 6,
            borderRadius: 3,
            backgroundImage: barFill(heatColor(row.level)),
          }}
        />
      </View>
      <Text class="truncate" style={{ color: c.label3, fontSize: 10 }}>
        {row.caption}
      </Text>
    </View>
  );
}

/**
 * 一块状态板：标题行 + 网格。
 *
 * 用 CSS grid 而不是 flex-wrap：网格让同一行的条子等宽、左端对齐，长短可以直接
 * 横着比；flex-wrap 的格子宽度由内容撑，条子起点参差，比长度就没意义了。
 */
function Board(props: {
  readonly title: string;
  readonly hint: string;
  readonly rows: readonly MuscleBoardRow[];
  readonly narrow: boolean;
  readonly columns: string;
}) {
  const c = palette();
  return (
    <View
      class="flex-col"
      style={{
        gap: 9,
        padding: props.narrow ? 12 : 12,
        borderRadius: props.narrow ? 12 : 10,
        backgroundColor: c.fill2,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      }}
    >
      <View class="flex-row items-baseline" style={{ gap: 6 }}>
        <Text style={{ color: c.label1, fontSize: 12.5, fontWeight: 600 }}>{props.title}</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c.label3, fontSize: 10.5 }}>{props.hint}</Text>
      </View>
      <View
        style={{
          display: "grid",
          gridTemplateColumns: props.columns,
          columnGap: 12,
          rowGap: 10,
        }}
      >
        {props.rows.map((row) => (
          <Cell row={row} />
        ))}
      </View>
    </View>
  );
}

export function BodyHeatmap(props: BodyHeatmapProps) {
  const c = palette();
  const narrow = props.narrow === true;
  // 桌面端人体放大了：它现在占的是整页宽卡片的一半，还是 84 宽就成了一枚邮票。
  const width = narrow ? 92 : 114;
  // 两块板的数据在纯函数里拼（可被 node:test 直接测），这里只负责画。
  const rows = buildMuscleBoards(props.groups);

  /** 人体 + 图例：颜色给方向，图例解释颜色。 */
  const body = (
    <View class="flex-col items-center" style={{ gap: 10 }}>
      <View class="flex-row" style={{ gap: narrow ? 20 : 18, justifyContent: "center" }}>
        <Figure groups={props.groups} side="front" width={width} />
        <Figure groups={props.groups} side="back" width={width} />
      </View>
      <View class="flex-row" style={{ gap: 10, flexWrap: "wrap", justifyContent: "center" }}>
        {HEAT_STATUS_LABELS.map((label, index) => (
          <View class="flex-row items-center" style={{ gap: 4 }}>
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: HEAT_COLORS[index],
              }}
            />
            <Text style={{ color: c.label3, fontSize: 10.5 }}>{label}</Text>
          </View>
        ))}
      </View>
    </View>
  );

  /**
   * 两块状态板：上「大机群」，下「小肌群」。刻意做成两块独立的面，而不是一条长清单
   * ——「胸 / 背 / 腿」和「其余肌群」是两种粒度，混在同一行里会被当成同一层。
   */
  const boards = (
    <View class="flex-col" style={{ gap: 10, flex: 1, minWidth: 0 }}>
      <Board
        title="大机群"
        hint="腿 = 臀 · 腿前 · 腿后 · 小腿"
        rows={rows.big}
        narrow={narrow}
        columns={narrow ? "1fr" : "repeat(3, 1fr)"}
      />
      <Board
        title="小肌群"
        hint="组数 / 目标上限"
        rows={rows.small}
        narrow={narrow}
        columns="1fr 1fr"
      />
    </View>
  );

  return (
    <View class="flex-col" style={{ gap: 12 }}>
      <View class="flex-col" style={{ gap: 3 }}>
        <View class="flex-row items-center justify-between" style={{ gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: c.label1, fontSize: narrow ? 16 : 15, fontWeight: 600 }}>
            肌肉热力图
          </Text>
          <View
            class="flex-row items-baseline"
            style={{
              gap: 3,
              paddingLeft: 9,
              paddingRight: 9,
              paddingTop: 3,
              paddingBottom: 3,
              borderRadius: 999,
              backgroundColor: c.fill2,
            }}
          >
            <Text
              style={{
                color: c.label1,
                fontSize: 14,
                fontWeight: 700,
                fontVariant: ["tabular-nums"],
              }}
            >
              {props.average}
            </Text>
            <Text style={{ color: c.label3, fontSize: 11 }}>分 · 10 群平均</Text>
          </View>
        </View>
        <Text style={{ color: c.label2, fontSize: 12 }}>{props.summary}</Text>
      </View>

      {narrow ? (
        // 窄屏：人体在上、状态板在下，各占整行。
        <View class="flex-col" style={{ gap: 12 }}>
          {body}
          {boards}
        </View>
      ) : (
        // 桌面：人体在左当锚点，状态板撑满右边。堆成一列的话，870 宽的卡片里
        // 人体两侧会空出各三百像素的留白，一整屏只看得到两具小人。
        <View class="flex-row" style={{ gap: 18, alignItems: "flex-start" }}>
          {body}
          {boards}
        </View>
      )}
    </View>
  );
}

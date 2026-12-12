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

import { Image, Text, View } from "nsh";
import { palette } from "../theme";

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
}

export interface BodyHeatmapProps {
  readonly groups: readonly HeatGroupView[];
  readonly average: number;
  readonly summary: string;
  readonly narrow?: boolean;
}

/** 与 `crates/training-score` 的 `heat_level_of` 同一套口径。 */
const HEAT_COLORS: readonly string[] = [
  "#C7C7CC",
  "#E5484D",
  "#E0883B",
  "#3F9142",
  "#1F6B33",
];

const HEAT_LABELS: readonly string[] = ["未练", "不足", "基本够", "足够", "充分"];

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

export function BodyHeatmap(props: BodyHeatmapProps) {
  const c = palette();
  const narrow = props.narrow === true;
  const width = narrow ? 84 : 108;

  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-baseline" style={{ gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: c.label1, fontSize: 14, fontWeight: "600" }}>肌肉热力图</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c.label1, fontSize: 16, fontWeight: "600" }}>{props.average}</Text>
        <Text style={{ color: c.label3, fontSize: 11 }}>分 · 10 群平均</Text>
      </View>
      <Text style={{ color: c.label2, fontSize: 12 }}>{props.summary}</Text>

      <View class="flex-row" style={{ gap: narrow ? 14 : 22, justifyContent: "center" }}>
        <Figure groups={props.groups} side="front" width={width} />
        <Figure groups={props.groups} side="back" width={width} />
      </View>

      <View class="flex-row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
        {HEAT_LABELS.map((label, index) => (
          <View class="flex-row items-center" style={{ gap: 3 }}>
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: HEAT_COLORS[index],
              }}
            />
            <Text style={{ color: c.label3, fontSize: 10 }}>{label}</Text>
          </View>
        ))}
      </View>

      {/* 颜色给方向，数字给依据：只给颜色看不出「差多少」。 */}
      <View class="flex-row" style={{ gap: 6, flexWrap: "wrap" }}>
        {props.groups.map((group) => (
          <View
            class="flex-row items-center"
            style={{
              gap: 4,
              paddingLeft: 6,
              paddingRight: 6,
              paddingTop: 2,
              paddingBottom: 2,
              borderRadius: 8,
              backgroundColor: c.fill2,
            }}
          >
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: HEAT_COLORS[Math.min(4, Math.max(0, group.level))],
              }}
            />
            <Text style={{ color: c.label2, fontSize: 10 }}>
              {group.label} {group.score}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

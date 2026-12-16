// 健身页：最近训练 + 概览，而不是一条条流水账。
//
// 设计依据（用户反馈 + 训记的做法）：
//   1. **首屏要能直接开始**。所以「最近训练」是卡片，每张右边有播放按钮，
//      点一下进全屏沉浸模式，中间不再跳别的页面。
//   2. **不要摆一大堆记录**。全部历史折进「全部训练」，默认只给最近 4 条。
//   3. **数字要能一眼比较**。顶部有 14 天训练频率的柱状图，而不是又一行文字。
//
// 动作数/组数/容量仍然来自标题（迁移时写入），壳不解析。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { glass } from "../lib/glassRuntime";
import { cardOutline, focusRing, METRICS, palette, sourceColor } from "../theme";
import { measureOrigin } from "./session/origin";
import type { SessionOrigin } from "./session/origin";
import type { ViewRef } from "nsh";

export interface FitnessStatView {
  readonly label: string;
  readonly value: string;
}

/** 14 天频率图的一根柱子。 */
export interface FitnessBarView {
  /** 星期/日标记，只在部分柱上显示 */
  readonly label: string;
  /** 0–1 */
  readonly ratio: number;
  readonly today: boolean;
}

export interface FitnessNumberView {
  readonly label: string;
  readonly value: string;
}

export interface FitnessEntryView {
  readonly id: string;
  /** `10月15日` */
  readonly dateLabel: string;
  /** `16:13–18:20` */
  readonly timeLabel: string;
  /** 课程名，例如 `推日`。数字不再塞进这行。 */
  readonly title: string;
  /**
   * 2×2 数字格：动作 / 组 / 容量 / 时长。
   *
   * 训记把关键量做成格子而不是「9 个动作 29 组 9597.5kg」这样的一行文字——
   * 一行里三个数字没法一眼比较，格子可以。没有明细时为空数组。
   */
  readonly numbers: readonly FitnessNumberView[];
  /** 三重得分：总分 + 短板。没有明细时为 null。 */
  readonly score: { readonly total: number; readonly weakest: string | null } | null;
  readonly selected: boolean;
  /** 有动作明细才可播放；没有时按钮置灰并说明原因。 */
  readonly playable: boolean;
}

export interface FitnessDetailView {
  /** 这条记录的条目 id：详情卡上的动作（如「存为课程」）要拿它回查。 */
  readonly id?: string;
  readonly title: string;
  readonly meta: string;
  readonly lines: readonly { readonly label: string; readonly value: string }[];
  /** 有动作明细才存得成课程 */
  readonly savable?: boolean;
}

export interface FitnessPageProps {
  readonly heading: string;
  readonly subtitle: string;
  readonly stats: readonly FitnessStatView[];
  readonly weekly: readonly FitnessBarView[];
  /** 最近几条（卡片 + 播放按钮） */
  readonly entries: readonly FitnessEntryView[];
  /** 其余记录（紧凑列表） */
  readonly rest: readonly FitnessEntryView[];
  readonly emptyHint: string;
  readonly footnote: string;
  readonly accentSource?: string;
  readonly detail?: FitnessDetailView | null;
  readonly narrow?: boolean;
  /** 是否显示播放键。餐次为 false（餐次不能「照着再吃一遍」）。 */
  readonly showPlay?: boolean;
  /** 「最近训练 / 最近记录」；健身与营养共用这个页面，标题不能写死。 */
  readonly recentLabel?: string;
  /** 「全部训练（N）/ 全部记录（N）」 */
  readonly allLabel?: string;
  readonly onStartSession?: () => void;
  /** 点播放：用这条记录的动作明细开一场训练，并带上这张卡片的矩形作为放大起点。 */
  readonly onPlay?: (id: string, origin: SessionOrigin | null) => void;
  /**
   * 把这条记录的动作与组存成课程模板。
   *
   * 与「照着再练一遍」不同：那是原样复制这一次；存成课程之后可以改名、加减动作、
   * 改处方，下次从「训练课程」直接开练。营养页不传这个回调，那颗按钮就不画。
   */
  readonly onSaveAsCourse?: (id: string) => void;
  /**
   * 进行中的训练。收起沉浸模式后这里出现一条胶囊，点一下回到场上。
   *
   * 训记把训练做成常驻浮层并做崩溃恢复；v3 的状态机活在壳里不会卸载，
   * 所以补一个入口就够了，不需要那种浮层。
   */
  readonly resume?: { readonly name: string; readonly progress: string } | null;
  readonly onResume?: () => void;
}

function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

export function FitnessPage(props: FitnessPageProps) {
  const c = palette();
  const narrow = props.narrow === true;
  const accent = sourceColor(props.accentSource ?? "rein.fitness", c);
  const detail = props.detail ?? null;
  /** 每条记录的卡片引用：点播放键时量它的矩形。 */
  const rowRefs = new Map<string, ViewRef>();
  const play = async (id: string) => {
    props.onPlay?.(id, await measureOrigin(rowRefs.get(id)));
  };

  return (
    <View class="flex-col" style={{ gap: 14, padding: 16, width: "100%" }}>
      <View class="flex-row items-baseline" style={{ gap: 10, flexWrap: "wrap" }}>
        <Text style={{ color: c.label1, fontSize: 18, fontWeight: "600" }}>{props.heading}</Text>
        <Text style={{ color: c.label3, fontSize: 12 }}>{props.subtitle}</Text>
        {props.onStartSession === undefined ? null : (
          <View hitSlop={8} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="开始训练"
            onPress={() => props.onStartSession?.()}
            class="items-center justify-center"
            style={{
              height: 28,
              paddingLeft: 14,
              paddingRight: 14,
              borderRadius: METRICS.radiusCtl,
              backgroundColor: accent,
              marginLeft: "auto",
            }}
          >
            <Text style={{ color: "#FFFFFF", fontSize: 12, fontWeight: "600" }}>自选动作</Text>
          </View>
        )}
      </View>

      {props.resume === null || props.resume === undefined ? null : (
        <View hitSlop={9} focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={`继续训练 ${props.resume.name}`}
          onPress={() => props.onResume?.()}
          class="flex-row items-center"
          style={[
            cardStyle(narrow),
            { gap: 10, backgroundColor: c.fill2, borderTopWidth: 2, borderTopColor: accent },
          ]}
        >
          <View style={{ width: 3, height: 26, borderRadius: 2, backgroundColor: accent }} />
          <View class="flex-col" style={{ flex: 1, gap: 1 }}>
            <Text style={{ color: c.label1, fontSize: 13, fontWeight: "600" }}>
              继续训练 · {props.resume.name}
            </Text>
            <Text style={{ color: c.label3, fontSize: 11 }}>{props.resume.progress}</Text>
          </View>
          <Text style={{ color: accent, fontSize: 13, fontWeight: "600" }}>继续 ▶</Text>
        </View>
      )}

      {/* 概览：数字 + 14 天频率柱状图。柱状图是「趋势」，数字是「总量」，两件事。 */}
      <View class="flex-row" style={{ gap: 10, flexWrap: "wrap" }}>
        {props.stats.map((stat) => (
          <View class="flex-col" style={[cardStyle(narrow), { gap: 2, minWidth: 118 }]}>
            <Text style={{ color: c.label3, fontSize: 11 }}>{stat.label}</Text>
            <Text
              style={{
                color: c.label1,
                fontSize: 20,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {stat.value}
            </Text>
          </View>
        ))}
        <View class="flex-col" style={[cardStyle(narrow), { gap: 6, flex: 1, minWidth: 220 }]}>
          <Text style={{ color: c.label3, fontSize: 11 }}>最近 14 天</Text>
          <View class="flex-row items-end" style={{ gap: 3, height: 44 }}>
            {props.weekly.map((bar) => (
              <View class="flex-col items-center" style={{ gap: 3, flex: 1 }}>
                <View
                  style={{
                    width: "100%",
                    height: 30 * Math.max(0.06, bar.ratio),
                    borderRadius: 3,
                    backgroundColor: bar.today ? accent : c.fill3,
                  }}
                />
              </View>
            ))}
          </View>
        </View>
      </View>

      {detail === null ? null : (
        <View class="flex-col" style={[cardStyle(narrow), { gap: 6 }]}>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <View style={{ width: 3, height: 16, borderRadius: 2, backgroundColor: accent }} />
            <Text style={{ color: c.label1, fontSize: 14, fontWeight: "600" }}>{detail.title}</Text>
          </View>
          <Text style={{ color: c.label3, fontSize: 11 }}>{detail.meta}</Text>
          {detail.lines.map((line) => (
            <View class="flex-row" style={{ gap: 10 }}>
              <Text style={{ color: c.label3, fontSize: 12, width: 48 }}>{line.label}</Text>
              <Text style={{ color: c.label1, fontSize: 12, flex: 1 }}>{line.value}</Text>
            </View>
          ))}
          {/*
            存为课程：这条记录的动作与组直接变成一门课的初始处方。
            只在有明细时出现——没有组就没东西可存，画一颗点不动的按钮更糟。
          */}
          {props.onSaveAsCourse === undefined ||
          detail.id === undefined ||
          detail.savable !== true ? null : (
            <View hitSlop={4} focusVisibleStyle={focusRing()}
              role="button"
              testID={`save-as-course-${detail.id}`}
              accessibilityLabel={`把 ${detail.title} 存为课程`}
              onPress={() => props.onSaveAsCourse?.(detail.id ?? "")}
              class="items-center justify-center"
              style={{
                marginTop: 4,
                height: 36,
                borderRadius: 12,
                backgroundColor: c.fill3,
              }}
            >
              <Text style={{ color: c.label1, fontSize: 12.5, fontWeight: "600" }}>
                存为课程
              </Text>
            </View>
          )}
        </View>
      )}

      <Text style={{ color: c.label3, fontSize: 11, fontWeight: "600" }}>
        {props.recentLabel ?? "最近训练"}
      </Text>

      {props.entries.length === 0 ? (
        <View style={cardStyle(narrow)}>
          <Text style={{ color: c.label2, fontSize: 13 }}>{props.emptyHint}</Text>
        </View>
      ) : (
        <View class="flex-col" style={{ gap: 8 }}>
          {props.entries.map((entry) => (
            <View
              ref={(node: ViewRef | null) => {
                if (node === null) {
                  rowRefs.delete(entry.id);
                } else {
                  rowRefs.set(entry.id, node);
                }
              }}
              class="flex-row items-center"
              style={[
                cardStyle(narrow),
                {
                  gap: 12,
                  backgroundColor: entry.selected ? c.fill2 : c.fill1,
                },
              ]}
            >
              <View style={{ width: 3, height: 34, borderRadius: 2, backgroundColor: accent }} />
              <View class="flex-col" style={{ gap: 1, width: narrow ? 76 : 92 }}>
                <Text style={{ color: c.label1, fontSize: 12, fontWeight: "600" }}>
                  {entry.dateLabel}
                </Text>
                <Text style={{ color: c.label3, fontSize: 11, fontVariant: ["tabular-nums"] }}>
                  {entry.timeLabel}
                </Text>
              </View>
              <View class="flex-col" style={{ flex: 1, gap: 4 }}>
                <Text style={{ color: c.label1, fontSize: 14, fontWeight: "600" }}>
                  {entry.title}
                </Text>
                {entry.score === null ? null : (
                  <View
                    class="flex-row items-center"
                    style={{ gap: 6 }}
                    accessibilityLabel={`评分 ${entry.score.total} 分${
                      entry.score.weakest === null ? "" : `，短板 ${entry.score.weakest}`
                    }`}
                  >
                    <View
                      style={{
                        paddingLeft: 8,
                        paddingRight: 8,
                        paddingTop: 2,
                        paddingBottom: 2,
                        borderRadius: 10,
                        backgroundColor: c.fill3,
                      }}
                    >
                      <Text style={{ color: c.label1, fontSize: 11, fontWeight: "600" }}>
                        {entry.score.total} 分
                      </Text>
                    </View>
                    {entry.score.weakest === null ? null : (
                      <Text style={{ color: c.label3, fontSize: 10 }}>
                        短板 {entry.score.weakest}
                      </Text>
                    )}
                  </View>
                )}
                {entry.numbers.length === 0 ? null : (
                  <View class="flex-row" style={{ gap: narrow ? 10 : 18 }}>
                    {entry.numbers.map((number) => (
                      <View class="flex-col" style={{ gap: 0 }}>
                        <Text
                          style={{
                            color: c.label1,
                            fontSize: narrow ? 14 : 15,
                            fontWeight: "600",
                            fontVariant: ["tabular-nums"],
                          }}
                        >
                          {number.value}
                        </Text>
                        <Text style={{ color: c.label3, fontSize: narrow ? 9 : 10 }}>
                          {number.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
              {/* 播放按钮：这一下直接进全屏沉浸，不跳页、不弹菜单。 */}
              {props.showPlay === false ? null : (
              <View hitSlop={7} focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={
                  entry.playable
                    ? `开始 ${entry.title}`
                    : `${entry.title} 没有动作明细，无法播放`
                }
                onPress={() => {
                  if (entry.playable) {
                    void play(entry.id);
                  }
                }}
                style={{
                  width: 30,
                  height: 30,
                  borderRadius: 15,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: entry.playable ? accent : c.fill3,
                }}
              >
                <Text
                  style={{
                    color: entry.playable ? "#FFFFFF" : c.label3,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  ▶
                </Text>
              </View>
              )}
            </View>
          ))}
        </View>
      )}

      {props.rest.length === 0 ? null : (
        <View class="flex-col" style={{ gap: 4 }}>
          <Text style={{ color: c.label3, fontSize: 11, fontWeight: "600" }}>
            {props.allLabel ?? "全部训练"}（{props.rest.length}）
          </Text>
          {props.rest.map((entry) => (
            <View
              class="flex-row items-center"
              style={{ gap: 10, paddingVertical: 3 }}
            >
              <Text style={{ color: c.label3, fontSize: 11, width: 88 }}>{entry.dateLabel}</Text>
              <Text style={{ color: c.label2, fontSize: 12, flex: 1 }}>{entry.title}</Text>
            </View>
          ))}
        </View>
      )}

      <Text style={{ color: c.label3, fontSize: 11 }}>{props.footnote}</Text>
    </View>
  );
}

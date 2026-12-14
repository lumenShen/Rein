// 健身主页：本周运动 + 快捷入口 + 训练课程 + 肌肉热力图。
//
// ## 结构照 v2 的「运动」页
//
// v2 那一页的顺序是：本周运动（分钟/大卡 + 一周柱状图）→ 三个快捷入口 →
// 训练课程（课程名 + 肌群 + 动作数/时长 + 大圆播放键）→ 肌肉热力图 → 重量曲线。
//
// 这里照搬的是**结构**，视觉用 v3 的 token 重做（用户定的规矩：v3 UI 是唯一可信）。
//
// ## 两处刻意不同
//
// 1. **不显示「大卡」**：v2 有体重数据才能折算，v3 没有体重字段。显示一个
//    编出来的热量数字比不显示更糟。改成本周 `分钟 · 组数 · 容量`，三个都能算准。
// 2. **记录不在这一页**：记录搬到二级页（用户明确要求），首屏只留课程与状态。

import { Text, View } from "nsh";
import type { ViewStyle } from "nsh";
import { glass } from "../lib/glassRuntime";
import { METRICS, palette, sourceColor } from "../theme";
import { BodyHeatmap } from "../components/BodyHeatmap";
import { measureOrigin } from "./session/origin";
import type { SessionOrigin } from "./session/origin";
import type { ViewRef } from "nsh";
import type { HeatGroupView } from "../components/BodyHeatmap";

export interface WeekBarView {
  /** 一二三四五六日 */
  readonly label: string;
  /** 0..1 */
  readonly ratio: number;
  readonly today: boolean;
}

export interface CourseRowView {
  /** 代表该课程最近一次训练的条目 id（点播放用它开练） */
  readonly id: string;
  /** 推日 / 拉日 / 腿日 */
  readonly name: string;
  /** 胸 · 肩 · 三头 */
  readonly muscles: string;
  readonly exerciseCount: number;
  readonly minutes: number;
  /** 这门课练过几次 */
  readonly sessions: number;
  /** 用户自己存的课程（可以编辑 / 删除）；从历史派生的那条只读 */
  readonly editable?: boolean;
  /** `今天练过` / `3 天前` / `还没练过` */
  readonly recent?: string;
}

export interface QuickActionView {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
}

export interface FitnessHomeProps {
  readonly narrow?: boolean;
  /** `128 分钟 · 29 组 · 9598kg` */
  readonly weekSummary: string;
  readonly weekBars: readonly WeekBarView[];
  readonly quickActions: readonly QuickActionView[];
  readonly courses: readonly CourseRowView[];
  readonly heatmap: {
    readonly average: number;
    readonly summary: string;
    readonly groups: readonly HeatGroupView[];
  } | null;
  readonly emptyHint: string;
  readonly footnote: string;
  readonly onQuickAction?: (id: string) => void;
  /** 收起后的进行中训练：点一下回到场上。 */
  readonly resume?: { readonly name: string; readonly progress: string } | null;
  readonly onResume?: () => void;
  /**
   * 点播放键：带上被点的那张课程卡片的矩形，沉浸浮层从它长到全屏。
   */
  readonly onPlay?: (id: string, origin: SessionOrigin | null) => void;
  readonly onAllCourses?: () => void;
  /** 新建课程：打开复用训练编辑页的课程编辑页。 */
  readonly onNewCourse?: () => void;
  /** 编辑某一门自己存的课程。 */
  readonly onEditCourse?: (id: string) => void;
  /** 二级页 2：健身历史统计（日 / 周 / 月 / 年 / 总）。 */
  readonly onStats?: () => void;
}

function card(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: 18,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/** 大圆播放键：v2 的做法，一眼就知道「点这里开练」。 */
function PlayButton(props: {
  readonly label: string;
  readonly color: string;
  readonly onPress?: () => void;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      onPress={() => props.onPress?.()}
      class="items-center justify-center"
      style={{
        width: 52,
        height: 52,
        borderRadius: 26,
        backgroundColor: props.color,
      }}
    >
      <Text style={{ color: "#FFFFFF", fontSize: 20 }}>▶</Text>
    </View>
  );
}

export function FitnessHome(props: FitnessHomeProps) {
  const c = palette();
  /** 每张课程卡片的引用：点播放键时量它的矩形。 */
  const rowRefs = new Map<string, ViewRef>();
  const play = async (id: string) => {
    props.onPlay?.(id, await measureOrigin(rowRefs.get(id)));
  };
  const accent = sourceColor("rein.fitness", c);
  const narrow = props.narrow === true;

  return (
    // 顶部让位由壳统一负责（窄屏悬停工具栏那一行），页面自己再加一条就会空出一截。
    // 左右边距同理：对齐线在壳的内容列里（METRICS.gutterNarrow / gutter）。
    // 这里再写一份 `padding: 16`，卡片就会比工具栏与底栏各窄 16px —— 整页看起来是歪的。
    <View testID="fitness-home" class="flex-col" style={{ gap: 14, width: "100%" }}>
      {/* 收起后的恢复入口：沉浸浮层藏起来了，但训练还在走。 */}
      {props.resume === null || props.resume === undefined ? null : (
        <View
          role="button"
          accessibilityLabel={`继续训练 ${props.resume.name}`}
          onPress={() => props.onResume?.()}
          class="flex-row items-center"
          style={[card(narrow), { gap: 10, backgroundColor: c.fill2, borderTopWidth: 2, borderTopColor: accent }]}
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

      {/* ① 本周运动 */}
      <View class="flex-col" style={[card(narrow), { gap: 10 }]}>
        <View class="flex-row items-baseline" style={{ gap: 8 }}>
          <Text style={{ color: c.label1, fontSize: 15, fontWeight: "600" }}>本周运动</Text>
          {/* 历史统计的入口放在「本周运动」上：这一块讲的正是「多少」，往深处看就是统计。 */}
          <View role="button" accessibilityLabel="历史统计" onPress={() => props.onStats?.()}>
            <Text style={{ color: accent, fontSize: 12 }}>统计 ›</Text>
          </View>
          <View style={{ flex: 1 }} />
          <Text style={{ color: c.label2, fontSize: 12 }}>{props.weekSummary}</Text>
        </View>
        <View class="flex-row items-end" style={{ gap: 6, height: 56 }}>
          {props.weekBars.map((bar) => (
            <View class="flex-col items-center" style={{ gap: 4, flex: 1 }}>
              <View
                style={{
                  width: "100%",
                  maxWidth: 22,
                  height: 40 * Math.max(0.05, bar.ratio),
                  borderRadius: 6,
                  backgroundColor: bar.today ? accent : c.fill3,
                }}
              />
              <Text style={{ color: bar.today ? accent : c.label3, fontSize: 10 }}>
                {bar.label}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* ② 快捷入口 */}
      <View class="flex-row" style={{ gap: 10 }}>
        {props.quickActions.map((action) => (
          <View
            role="button"
            accessibilityLabel={action.label}
            onPress={() => props.onQuickAction?.(action.id)}
            class="flex-col items-center justify-center"
            style={[card(narrow), { gap: 6, flex: 1, paddingTop: 14, paddingBottom: 14 }]}
          >
            <View
              class="items-center justify-center"
              style={{
                width: 34,
                height: 34,
                borderRadius: 17,
                backgroundColor: c.fill2,
              }}
            >
              <Text style={{ color: c.label1, fontSize: 15 }}>{action.hint}</Text>
            </View>
            <Text style={{ color: c.label1, fontSize: 12 }}>{action.label}</Text>
          </View>
        ))}
      </View>

      {/* ③ 训练课程 */}
      <View class="flex-col" style={[card(narrow), { gap: 10 }]}>
        <View class="flex-row items-baseline" style={{ gap: 8 }}>
          <Text style={{ color: c.label1, fontSize: 15, fontWeight: "600" }}>训练课程</Text>
          {/* 新建与「全部课程」都放在标题行：课程是可数的几门，不该占掉一整行按钮。 */}
          <View role="button" accessibilityLabel="新建课程" onPress={() => props.onNewCourse?.()}>
            <Text style={{ color: accent, fontSize: 12 }}>＋ 新建</Text>
          </View>
          <View style={{ flex: 1 }} />
          <View role="button" accessibilityLabel="全部课程" onPress={() => props.onAllCourses?.()}>
            <Text style={{ color: c.label2, fontSize: 12 }}>全部课程 ›</Text>
          </View>
        </View>
        {/* 首页只放最近练的三门（App 按「最近使用」排好再切）；多的在「全部课程」里。 */}

        {props.courses.length === 0 ? (
          <Text style={{ color: c.label2, fontSize: 13 }}>{props.emptyHint}</Text>
        ) : (
          props.courses.map((course) => (
            <View
              ref={(node: ViewRef | null) => {
                if (node === null) {
                  rowRefs.delete(course.id);
                } else {
                  rowRefs.set(course.id, node);
                }
              }}
              class="flex-row items-center"
              style={{ gap: 12 }}
            >
              <View class="flex-col" style={{ gap: 3, flex: 1 }}>
                <Text style={{ color: c.label1, fontSize: 16, fontWeight: "600" }}>
                  {course.name}
                </Text>
                <Text style={{ color: c.label3, fontSize: 12 }}>
                  {course.muscles}
                  {course.recent === undefined ? "" : ` · ${course.recent}`}
                </Text>
                <View class="flex-row" style={{ gap: 6 }}>
                  <View
                    style={{
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 2,
                      paddingBottom: 2,
                      borderRadius: 9,
                      backgroundColor: c.fill2,
                    }}
                  >
                    <Text style={{ color: c.label2, fontSize: 11 }}>
                      {course.exerciseCount} 个动作
                    </Text>
                  </View>
                  <View
                    style={{
                      paddingLeft: 8,
                      paddingRight: 8,
                      paddingTop: 2,
                      paddingBottom: 2,
                      borderRadius: 9,
                      backgroundColor: c.fill2,
                    }}
                  >
                    <Text style={{ color: c.label2, fontSize: 11 }}>约 {course.minutes} 分钟</Text>
                  </View>
                </View>
              </View>
              {course.editable === true ? (
                <View
                  role="button"
                  accessibilityLabel={`编辑课程 ${course.name}`}
                  onPress={() => props.onEditCourse?.(course.id)}
                  style={{ paddingLeft: 6, paddingRight: 2 }}
                >
                  <Text style={{ color: accent, fontSize: 12 }}>编辑</Text>
                </View>
              ) : null}
              <PlayButton
                label={`开始 ${course.name}`}
                color={c.label1}
                onPress={() => void play(course.id)}
              />
            </View>
          ))
        )}
      </View>

      {/* ④ 肌肉热力图：就在主页里（用户要求），桌面与窄屏同一份。
          放最后是因为它读的是「这一周的账」，先看本周运动与课程，再看哪里没练够。 */}
      {props.heatmap === null ? null : (
        <View style={[card(narrow), { gap: 10 }]}>
          <BodyHeatmap
            groups={props.heatmap.groups}
            average={props.heatmap.average}
            summary={props.heatmap.summary}
            narrow={narrow}
          />
        </View>
      )}

      <Text style={{ color: c.label3, fontSize: 11 }}>{props.footnote}</Text>
    </View>
  );
}

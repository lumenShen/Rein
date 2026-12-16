// 运动主页：本周运动 + 快捷入口 + 训练课程 + 肌肉热力图。
//
// 视觉与排版与 Rein v3 课表/日程体系完全对齐：
// - 卡片统一使用不透明纸面 `panelBg` + 发丝描边（不再使用灰糊的 `fill1` 或粗黑大圆按钮）；
// - 交互控件与链接走品牌强调色 `accent`，训练数据与活跃律动走运动语义色 `srcFitness`；
// - 移动端着重打磨单手握持与拇指热区：KPI 三列一目了然、快捷入口 2×2 卡片网格、
//   课程行 44px 圆润播放键与清晰层级；桌面端在三栏结构下保持紧凑、首屏信息密度均衡。

import { Text, View, colorScheme } from "nsh";
import type { ViewRef, ViewStyle } from "nsh";
import { Icon } from "../components/Icon";
import type { IconName } from "../icons";
import { cardOutline, focusRing, METRICS, palette, sourceColor, withAlpha } from "../theme";
import { glass } from "../lib/glassRuntime";
import { readableOn } from "../lib/contrast";
import { BodyHeatmap } from "../components/BodyHeatmap";
import type { HeatGroupView } from "../components/BodyHeatmap";
import { CalculatorBoard } from "../components/fitness/CalculatorBoard";
import { measureOrigin } from "./session/origin";
import type { SessionOrigin } from "./session/origin";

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

interface ParsedMetric {
  readonly value: string;
  readonly unit: string;
  readonly label: string;
}

/** 从 `128 分钟 · 29 组 · 9598kg` 解析结构化 KPI，便于大字等宽展示。 */
function parseWeekMetrics(summary: string): readonly ParsedMetric[] {
  const out: ParsedMetric[] = [];
  const minMatch = /(\d+)\s*分钟/.exec(summary);
  if (minMatch) {
    out.push({ value: minMatch[1], unit: "分钟", label: "本周时长" });
  }
  const setMatch = /(\d+)\s*组/.exec(summary);
  if (setMatch) {
    out.push({ value: setMatch[1], unit: "组", label: "正式组数" });
  }
  const volMatch = /(\d+(?:\.\d+)?)\s*kg/i.exec(summary);
  if (volMatch) {
    out.push({ value: volMatch[1], unit: "kg", label: "训练容量" });
  }
  const runMatch = /跑步\s*(\d+(?:\.\d+)?)\s*km/i.exec(summary);
  if (runMatch) {
    out.push({ value: runMatch[1], unit: "km", label: "户外跑步" });
  }
  return out;
}

interface ActionVisual {
  readonly icon: IconName;
  readonly sub: string;
  readonly color: (c: ReturnType<typeof palette>) => string;
  readonly soft: (c: ReturnType<typeof palette>) => string;
}

function actionVisual(id: string): ActionVisual {
  switch (id) {
    case "pick":
      return {
        icon: "dumbbell",
        sub: "自选力量训练",
        color: (c) => c.accent,
        soft: (c) => c.accentSoft,
      };
    case "run":
      return {
        icon: "activity",
        sub: "户外 GPS 轨迹",
        color: (c) => c.srcFitness,
        soft: (c) => c.successSoft,
      };
    case "records":
      return {
        icon: "list",
        sub: "历史训练日志",
        color: (c) => c.srcAgenda,
        soft: (c) => withAlpha(c.srcAgenda, colorScheme() === "dark" ? 0.22 : 0.12),
      };
    case "library":
      return {
        icon: "book",
        sub: "动作与肌群库",
        color: (c) => c.warning,
        soft: (c) => c.warningSoft,
      };
    default:
      return {
        icon: "spark",
        sub: "快捷入口",
        color: (c) => c.accent,
        soft: (c) => c.accentSoft,
      };
  }
}

function panelCard(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    padding: narrow ? METRICS.cardPadNarrow : METRICS.cardPad,
    borderRadius: narrow ? METRICS.cardRadiusNarrow : METRICS.radiusCard,
    ...(narrow ? glass("panel") : { backgroundColor: c.panelBg }),
    boxShadow: narrow ? c.hairlineShadow : cardOutline(),
  };
}

/** 柔和语义圆键：统一使用矢量 play 图标与品牌强调色，告别粗黑圆块。 */
function PlayButton(props: {
  readonly label: string;
  readonly narrow: boolean;
  readonly onPress?: () => void;
}) {
  const c = palette();
  const size = props.narrow ? 44 : 38;
  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={props.label}
      onPress={() => props.onPress?.()}
      class="items-center justify-center"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: c.accentSoft,
        boxShadow: `inset 0 0 0 0.5px ${withAlpha(c.accent, 0.22)}`,
        flexShrink: 0,
      }}
      hoverStyle={{ backgroundColor: withAlpha(c.accent, 0.22) }}
    >
      <View style={{ marginLeft: 2 }}>
        <Icon name="play" size={props.narrow ? 17 : 15} color={c.accent} strokeWidth={2} />
      </View>
    </View>
  );
}

export function FitnessHome(props: FitnessHomeProps) {
  const c = palette();
  const fitnessTone = sourceColor("rein.fitness", c);
  const narrow = props.narrow === true;
  const dark = colorScheme() === "dark";
  const metrics = parseWeekMetrics(props.weekSummary);
  const activeDays = props.weekBars.filter((b) => b.ratio > 0).length;

  /** 每张课程卡片的引用：点播放键时量它的矩形。 */
  const rowRefs = new Map<string, ViewRef>();
  const play = async (id: string) => {
    props.onPlay?.(id, await measureOrigin(rowRefs.get(id)));
  };

  const kpiBlock =
    metrics.length > 0 ? (
      <View
        style={{
          display: "grid",
          gridTemplateColumns:
            narrow && metrics.length === 4
              ? "1fr 1fr"
              : `repeat(${metrics.length}, minmax(0, 1fr))`,
          gap: narrow ? 8 : 8,
          flex: narrow ? undefined : 1,
          minWidth: 0,
        }}
      >
        {metrics.map((metric) => (
          <View
            class="flex-col"
            style={{
              gap: 3,
              paddingLeft: narrow ? 10 : 11,
              paddingRight: narrow ? 10 : 11,
              paddingTop: narrow ? 9 : 10,
              paddingBottom: narrow ? 9 : 10,
              borderRadius: 10,
              backgroundColor: c.fill2,
              minWidth: 0,
            }}
          >
            <View class="flex-row items-baseline" style={{ gap: 2, flexWrap: "nowrap" }}>
              <Text
                class="truncate"
                style={{
                  color: c.label1,
                  fontSize: narrow ? 19 : 20,
                  fontWeight: 700,
                  fontVariant: ["tabular-nums"],
                  lineHeight: 22,
                }}
              >
                {metric.value}
              </Text>
              <Text style={{ color: c.label3, fontSize: 10.5, fontWeight: 500 }}>
                {metric.unit}
              </Text>
            </View>
            <Text class="truncate" style={{ color: c.label2, fontSize: 11 }}>
              {metric.label}
            </Text>
          </View>
        ))}
      </View>
    ) : (
      <Text style={{ color: c.label2, fontSize: 13 }}>{props.weekSummary}</Text>
    );

  const barChart = (
    <View
      class="flex-row items-end"
      style={{
        gap: narrow ? 8 : 7,
        width: narrow ? "100%" : 236,
        flexShrink: 0,
        paddingTop: narrow ? 4 : 0,
      }}
    >
      {props.weekBars.map((bar) => {
        const hasActivity = bar.ratio > 0;
        const barH = hasActivity ? Math.max(6, Math.round(46 * Math.min(1, bar.ratio))) : 0;
        return (
          <View class="flex-col items-center" style={{ gap: 5, flex: 1 }}>
            <View
              class="flex-col justify-end"
              style={{
                width: "100%",
                maxWidth: narrow ? 28 : 22,
                height: narrow ? 50 : 48,
                borderRadius: 6,
                backgroundColor: c.fill2,
                overflow: "hidden",
              }}
            >
              {barH > 0 ? (
                <View
                  style={{
                    width: "100%",
                    height: barH,
                    borderRadius: 6,
                    backgroundColor: bar.today
                      ? fitnessTone
                      : withAlpha(fitnessTone, dark ? 0.55 : 0.45),
                  }}
                />
              ) : bar.today ? (
                <View
                  style={{
                    width: "100%",
                    height: 3,
                    borderRadius: 2,
                    backgroundColor: withAlpha(fitnessTone, 0.45),
                  }}
                />
              ) : null}
            </View>
            <View
              class="items-center justify-center"
              style={{
                minWidth: 18,
                height: 16,
                paddingLeft: 4,
                paddingRight: 4,
                borderRadius: 8,
                backgroundColor: bar.today ? withAlpha(fitnessTone, dark ? 0.22 : 0.14) : "transparent",
              }}
            >
              <Text
                style={{
                  color: bar.today ? fitnessTone : c.label3,
                  fontSize: 10.5,
                  fontWeight: bar.today ? 600 : 400,
                }}
              >
                {bar.label}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );

  return (
    <View
      testID="fitness-home"
      class="flex-col"
      style={{
        gap: narrow ? 12 : 14,
        width: "100%",
        maxWidth: narrow ? undefined : 1080,
        alignSelf: narrow ? undefined : "center",
        paddingBottom: narrow ? 0 : 76,
      }}
    >
      {/* 进行中的训练恢复条 */}
      {props.resume === null || props.resume === undefined ? null : (
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={`继续训练 ${props.resume.name}`}
          onPress={() => props.onResume?.()}
          class="flex-row items-center"
          style={[
            panelCard(narrow),
            {
              gap: 12,
              paddingTop: narrow ? 12 : 11,
              paddingBottom: narrow ? 12 : 11,
              backgroundColor: withAlpha(fitnessTone, dark ? 0.16 : 0.09),
              boxShadow: `0 0 0 0.5px ${withAlpha(fitnessTone, 0.35)}`,
            },
          ]}
        >
          <View
            style={{
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: fitnessTone,
              flexShrink: 0,
            }}
          />
          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text class="truncate" style={{ color: c.label1, fontSize: 14, fontWeight: 600 }}>
              {`继续训练 · ${props.resume.name}`}
            </Text>
            <Text class="truncate" style={{ color: c.label2, fontSize: 11.5 }}>
              {props.resume.progress}
            </Text>
          </View>
          <View
            class="flex-row items-center"
            style={{
              gap: 4,
              height: narrow ? 32 : 28,
              paddingLeft: 12,
              paddingRight: 12,
              borderRadius: 999,
              backgroundColor: fitnessTone,
              flexShrink: 0,
            }}
          >
            <Icon name="play" size={11} color={readableOn(fitnessTone)} strokeWidth={2.2} />
            <Text style={{ color: readableOn(fitnessTone), fontSize: 12, fontWeight: 600 }}>继续</Text>
          </View>
        </View>
      )}

      {/* ① 本周运动概览 */}
      <View class="flex-col" style={[panelCard(narrow), { gap: narrow ? 12 : 12 }]}>
        <View class="flex-row items-center justify-between" style={{ gap: 8 }}>
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <Text style={{ color: c.label1, fontSize: narrow ? 16 : 15, fontWeight: 600 }}>
              本周运动
            </Text>
            {activeDays > 0 ? (
              <View
                style={{
                  paddingLeft: 7,
                  paddingRight: 7,
                  paddingTop: 2,
                  paddingBottom: 2,
                  borderRadius: 999,
                  backgroundColor: c.successSoft,
                }}
              >
                <Text style={{ color: fitnessTone, fontSize: 10.5, fontWeight: 600 }}>
                  {`已练 ${activeDays} 天`}
                </Text>
              </View>
            ) : null}
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="历史统计"
            onPress={() => props.onStats?.()}
            class="flex-row items-center"
            style={{
              gap: 2,
              height: narrow ? 28 : 26,
              paddingLeft: 10,
              paddingRight: 8,
              borderRadius: 999,
              backgroundColor: c.accentSoft,
            }}
            hoverStyle={{ backgroundColor: withAlpha(c.accent, 0.20) }}
          >
            <Text style={{ color: c.accent, fontSize: 12, fontWeight: 600 }}>统计</Text>
            <Icon name="chevR" size={12} color={c.accent} strokeWidth={2} />
          </View>
        </View>

        {narrow ? (
          <View class="flex-col" style={{ gap: 12 }}>
            {kpiBlock}
            {barChart}
          </View>
        ) : (
          <View class="flex-row items-center" style={{ gap: 16 }}>
            {kpiBlock}
            {barChart}
          </View>
        )}
      </View>

      {/* ② 快捷入口：手机端 2×2 大热区网格，桌面端 4 列横排 */}
      {props.quickActions.length > 0 ? (
        <View
          style={{
            display: "grid",
            gridTemplateColumns: narrow
              ? "1fr 1fr"
              : `repeat(${Math.min(4, props.quickActions.length)}, minmax(0, 1fr))`,
            gap: 10,
          }}
        >
          {props.quickActions.map((action, index) => {
            const visual = actionVisual(action.id);
            const iconColor = visual.color(c);
            const iconBg = visual.soft(c);
            const spanFull = narrow && props.quickActions.length === 3 && index === 0;
            return (
              <View focusVisibleStyle={focusRing()}
                role="button"
                accessibilityLabel={action.label}
                onPress={() => props.onQuickAction?.(action.id)}
                class="flex-row items-center"
                style={[
                  panelCard(narrow),
                  {
                    gap: narrow ? 10 : 10,
                    paddingLeft: narrow ? 12 : 12,
                    paddingRight: narrow ? 12 : 12,
                    paddingTop: narrow ? 12 : 10,
                    paddingBottom: narrow ? 12 : 10,
                    borderRadius: narrow ? 14 : METRICS.radiusCard,
                    minHeight: narrow ? 60 : 52,
                    ...(spanFull ? { gridColumn: "1 / -1" } : {}),
                  },
                ]}
                hoverStyle={{ backgroundColor: c.fill2 }}
              >
                <View
                  class="items-center justify-center"
                  style={{
                    width: narrow ? 38 : 34,
                    height: narrow ? 38 : 34,
                    borderRadius: narrow ? 11 : 9,
                    backgroundColor: iconBg,
                    flexShrink: 0,
                  }}
                >
                  <Icon name={visual.icon} size={narrow ? 19 : 17} color={iconColor} />
                </View>
                <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text
                    class="truncate"
                    style={{
                      color: c.label1,
                      fontSize: narrow ? 14 : 13,
                      fontWeight: 600,
                    }}
                  >
                    {action.label}
                  </Text>
                  <Text class="truncate" style={{ color: c.label3, fontSize: 11 }}>
                    {visual.sub}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* ③ 训练课程 */}
      <View class="flex-col" style={[panelCard(narrow), { gap: 4 }]}>
        <View
          class="flex-row items-center justify-between"
          style={{ gap: 8, paddingBottom: 8 }}
        >
          <View class="flex-row items-center" style={{ gap: 8 }}>
            <Text style={{ color: c.label1, fontSize: narrow ? 16 : 15, fontWeight: 600 }}>
              训练课程
            </Text>
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel="新建课程"
              onPress={() => props.onNewCourse?.()}
              class="flex-row items-center"
              style={{
                gap: 3,
                height: narrow ? 28 : 24,
                paddingLeft: 9,
                paddingRight: 10,
                borderRadius: 999,
                backgroundColor: c.accentSoft,
              }}
              hoverStyle={{ backgroundColor: withAlpha(c.accent, 0.20) }}
            >
              <Icon name="plus" size={11} color={c.accent} strokeWidth={2.2} />
              <Text style={{ color: c.accent, fontSize: 11.5, fontWeight: 600 }}>新建</Text>
            </View>
          </View>
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="全部课程"
            onPress={() => props.onAllCourses?.()}
            class="flex-row items-center"
            style={{ gap: 2, height: narrow ? 28 : 24, paddingLeft: 6 }}
          >
            <Text style={{ color: c.label2, fontSize: 12, fontWeight: 500 }}>全部课程</Text>
            <Icon name="chevR" size={12} color={c.label3} strokeWidth={2} />
          </View>
        </View>

        {props.courses.length === 0 ? (
          <View
            class="flex-col"
            style={{
              gap: 6,
              paddingTop: 12,
              paddingBottom: 6,
              borderTopWidth: 0.5,
              borderTopColor: c.separator,
            }}
          >
            <Text style={{ color: c.label2, fontSize: 13 }}>{props.emptyHint}</Text>
          </View>
        ) : (
          <View class="flex-col">
            {props.courses.map((course, index) => (
              <View
                ref={(node: ViewRef | null) => {
                  if (node === null) {
                    rowRefs.delete(course.id);
                  } else {
                    rowRefs.set(course.id, node);
                  }
                }}
                class="flex-row items-center"
                style={{
                  gap: 12,
                  paddingTop: narrow ? 12 : 11,
                  paddingBottom: index === props.courses.length - 1 ? 2 : narrow ? 12 : 11,
                  borderTopWidth: 0.5,
                  borderTopColor: c.separator,
                }}
              >
                <View class="flex-col" style={{ gap: 4, flex: 1, minWidth: 0 }}>
                  <Text
                    class="truncate"
                    style={{
                      color: c.label1,
                      fontSize: narrow ? 15.5 : 15,
                      fontWeight: 600,
                    }}
                  >
                    {course.name}
                  </Text>
                  <Text class="truncate" style={{ color: c.label2, fontSize: 12 }}>
                    {course.muscles}
                    {course.recent === undefined ? "" : ` · ${course.recent}`}
                  </Text>
                  <View class="flex-row items-center" style={{ gap: 6, flexWrap: "wrap" }}>
                    <View
                      style={{
                        paddingLeft: 7,
                        paddingRight: 7,
                        paddingTop: 2,
                        paddingBottom: 2,
                        borderRadius: 6,
                        backgroundColor: c.fill2,
                      }}
                    >
                      <Text
                        style={{
                          color: c.label2,
                          fontSize: 11,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        {course.exerciseCount} 个动作
                      </Text>
                    </View>
                    <View
                      style={{
                        paddingLeft: 7,
                        paddingRight: 7,
                        paddingTop: 2,
                        paddingBottom: 2,
                        borderRadius: 6,
                        backgroundColor: c.fill2,
                      }}
                    >
                      <Text
                        style={{
                          color: c.label2,
                          fontSize: 11,
                          fontVariant: ["tabular-nums"],
                        }}
                      >
                        约 {course.minutes} 分钟
                      </Text>
                    </View>
                  </View>
                </View>
                {course.editable === true ? (
                  <View focusVisibleStyle={focusRing()}
                    role="button"
                    accessibilityLabel={`编辑课程 ${course.name}`}
                    onPress={() => props.onEditCourse?.(course.id)}
                    class="items-center justify-center"
                    style={{
                      height: narrow ? 32 : 28,
                      paddingLeft: 10,
                      paddingRight: 10,
                      borderRadius: 999,
                      backgroundColor: c.fill3,
                      flexShrink: 0,
                    }}
                    hoverStyle={{ backgroundColor: c.fill4 }}
                  >
                    <Text style={{ color: c.label1, fontSize: 12, fontWeight: 500 }}>编辑</Text>
                  </View>
                ) : null}
                <PlayButton
                  label={`开始 ${course.name}`}
                  narrow={narrow}
                  onPress={() => void play(course.id)}
                />
              </View>
            ))}
          </View>
        )}
      </View>

      {/* ④ 肌肉热力图 */}
      {props.heatmap === null ? null : (
        <View style={panelCard(narrow)}>
          <BodyHeatmap
            groups={props.heatmap.groups}
            average={props.heatmap.average}
            summary={props.heatmap.summary}
            narrow={narrow}
          />
        </View>
      )}

      {/* ⑤ 纯计算小工具看板 */}
      <View style={panelCard(narrow)}>
        <CalculatorBoard narrow={narrow} />
      </View>

      <Text style={{ color: c.label3, fontSize: 11, paddingLeft: 2, paddingRight: 2 }}>
        {props.footnote}
      </Text>
    </View>
  );
}

export interface FitnessSidebarSummaryProps {
  readonly weekSummary: string;
  readonly courseCount: number;
  readonly onStartWorkout: () => void;
  readonly onStartRun: () => void;
  readonly onAllCourses: () => void;
  readonly onNewCourse: () => void;
}

/**
 * 桌面端左二栏顶部摘要卡片（对齐 `TimetableListPane` 材质与密度）：
 * 让左二栏不再只有两条孤零零的文字行，提供本周状态与一键开练入口。
 */
export function FitnessSidebarSummary(props: FitnessSidebarSummaryProps) {
  const c = palette();
  const fitnessTone = sourceColor("rein.fitness", c);

  return (
    <View class="flex-col" style={{ gap: 10, paddingLeft: 4, paddingRight: 4, paddingBottom: 6 }}>
      {/* 1. 快捷开练卡（与主内容区「本周运动」互补，不重复堆叠 KPI 数字） */}
      <View
        class="flex-col"
        style={{
          gap: 9,
          padding: 11,
          borderRadius: METRICS.radiusCard,
          backgroundColor: c.panelBg,
          boxShadow: `0 0 0 0.5px ${c.separator}`,
        }}
      >
        <View class="flex-row items-center justify-between" style={{ gap: 6 }}>
          <View class="flex-row items-center" style={{ gap: 6 }}>
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: fitnessTone,
              }}
            />
            <Text style={{ color: c.label1, fontSize: 12.5, fontWeight: 600 }}>快捷开始</Text>
          </View>
          <Text style={{ color: c.label3, fontSize: 10.5 }}>随时开练</Text>
        </View>

        <Text class="truncate" style={{ color: c.label2, fontSize: 11 }}>
          {`近 7 天：${props.weekSummary}`}
        </Text>

        <View class="flex-row" style={{ gap: 6 }}>
          <View hitSlop={7} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="从侧栏开始力量训练"
            onPress={props.onStartWorkout}
            class="flex-row items-center justify-center"
            style={{
              flex: 1,
              height: 30,
              gap: 5,
              borderRadius: 7,
              backgroundColor: c.accent,
            }}
          >
            <Icon name="dumbbell" size={13} color={c.accentContrast} />
            <Text style={{ color: c.accentContrast, fontSize: 12, fontWeight: 600 }}>力量训练</Text>
          </View>
          <View hitSlop={7} focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel="从侧栏开始户外跑步"
            onPress={props.onStartRun}
            class="flex-row items-center justify-center"
            style={{
              flex: 1,
              height: 30,
              gap: 5,
              borderRadius: 7,
              backgroundColor: c.successSoft,
            }}
          >
            <Icon name="activity" size={13} color={fitnessTone} />
            <Text style={{ color: fitnessTone, fontSize: 12, fontWeight: 600 }}>户外跑步</Text>
          </View>
        </View>
      </View>

      {/* 2. 课程模板快捷卡 */}
      <View
        class="flex-row items-center justify-between"
        style={{
          gap: 8,
          paddingLeft: 11,
          paddingRight: 10,
          paddingTop: 9,
          paddingBottom: 9,
          borderRadius: METRICS.radiusCard,
          backgroundColor: c.panelBg,
          boxShadow: `0 0 0 0.5px ${c.separator}`,
        }}
      >
        <View hitSlop={10} focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="从侧栏管理全部课程"
          onPress={props.onAllCourses}
          class="flex-col"
          style={{ flex: 1, minWidth: 0, gap: 1 }}
        >
          <Text style={{ color: c.label1, fontSize: 12.5, fontWeight: 600 }}>课程模板</Text>
          <Text style={{ color: c.label2, fontSize: 11 }}>
            {`${props.courseCount} 门可用 · 查看全部 ↗`}
          </Text>
        </View>
        <View hitSlop={10} focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel="从侧栏新建课程"
          onPress={props.onNewCourse}
          class="flex-row items-center"
          style={{
            gap: 3,
            height: 24,
            paddingLeft: 8,
            paddingRight: 8,
            borderRadius: 6,
            backgroundColor: c.accentSoft,
            flexShrink: 0,
          }}
        >
          <Icon name="plus" size={11} color={c.accent} strokeWidth={2.2} />
          <Text style={{ color: c.accent, fontSize: 11, fontWeight: 600 }}>新建</Text>
        </View>
      </View>
    </View>
  );
}

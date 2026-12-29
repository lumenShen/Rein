// 健身历史统计：日 / 周 / 月 / 年 / 总五个视角。
//
// ## 复用的是日程页那套「周期」骨架，不是另起一套
//
//   - `PeriodSwitch`：同一颗切换条（视角清单由调用方给），桌面内联、窄屏由壳放进底部悬浮行；
//   - `AgendaPager`：同一个横向翻页器，日 / 周 / 月 / 年都能左右翻；
//   - `cardStyle` / `EmptyHint` / `percent` 等共享样式；
//   - 日期标题与月历网格直接走 `agenda/model`（`scopeTitle` / `monthGridDates`），不重写日期换算。
//
// ## 数字一律在 `demo/fitnessStats.ts` 里算好
//
// 组件只画 `FitnessStatsPeriod`：不解析标题、不重算容量，避免和健身主页给出两份
// 互相矛盾的统计。口径（只算正式组、容量 = 重量 × 次数）在那一层写一次。

import { Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { focusRing, palette, sourceColor, withAlpha } from "../theme";
import { AgendaPager } from "./agenda/Pager";
import { PeriodSwitch } from "./agenda/PeriodSwitch";
import { EmptyHint, cardStyle, percent } from "./agenda/shared";
import type { FitnessStatsRunning } from "../demo/runStats";
import { measureMotionRect } from "../lib/containerMotionRuntime";
import type { MotionRect } from "../ui/containerMotionTokens";

export type FitnessStatsScale = "day" | "week" | "month" | "year" | "total";

/** 视角清单：与日程的 `日周月四象限浏览` 同一个切换条，只是换五个名字。 */
export const FITNESS_STATS_SCALES: readonly {
  readonly id: FitnessStatsScale;
  readonly label: string;
}[] = [
  { id: "day", label: "日" },
  { id: "week", label: "周" },
  { id: "month", label: "月" },
  { id: "year", label: "年" },
  { id: "total", label: "总" },
];

/**
 * 与上一段相比。
 *
 * 四种状态照 `docs/trainnote-ux-audit.md` §4.5：涨 / 持平 / 上期无记录 / 无可比段。
 * 掉量用 `label3` 而不是 `danger`——练得少不是错误。
 */
export interface FitnessStatsDelta {
  readonly label: string;
  readonly tone: "up" | "muted";
}

export interface FitnessStatsMetric {
  readonly label: string;
  readonly value: string;
  /** 总视图没有「上一段」，为 null（不画那一行）。 */
  readonly delta: FitnessStatsDelta | null;
}

/** 柱状分布的一根柱。`active` 用于今天 / 当前段的高亮。 */
export interface FitnessStatsBar {
  readonly label: string;
  readonly value: number;
  readonly active: boolean;
}

/** 分布下面的一行数字（每月 / 每周 / 每年）。`scale` 非空时点击可下钻。 */
export interface FitnessStatsRow {
  readonly label: string;
  readonly caption: string;
  readonly value: string;
  /** 0–1，相对本段最大值。 */
  readonly ratio: number;
  readonly active: boolean;
  readonly dateKey: string | null;
  readonly scale: FitnessStatsScale | null;
}

export interface FitnessStatsWeekDay {
  readonly dateKey: string;
  readonly dowLabel: string;
  readonly dayLabel: string;
  readonly today: boolean;
  readonly selected: boolean;
  readonly sessions: number;
  readonly minutes: number;
  /** 0–1 */
  readonly ratio: number;
}

export interface FitnessStatsMonthCell {
  readonly dateKey: string;
  readonly day: number;
  readonly inMonth: boolean;
  readonly today: boolean;
  readonly selected: boolean;
  readonly sessions: number;
  readonly minutes: number;
  /** 0–1，本月的相对时长（热力深浅）。 */
  readonly ratio: number;
}

export interface FitnessStatsSession {
  readonly id: string;
  readonly dateKey: string;
  readonly dateLabel: string;
  readonly timeLabel: string;
  readonly title: string;
  readonly minutes: number;
  readonly sets: number;
  readonly volumeLabel: string;
  readonly exerciseCount: number;
  /** 三重得分总分；没有明细时为 null。 */
  readonly score: number | null;
}

export interface FitnessStatsRecord {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

export interface FitnessStatsBreakdown {
  readonly label: string;
  readonly caption: string;
  readonly value: string;
  /** 0–1 */
  readonly ratio: number;
}

export interface FitnessStatsPeriod {
  readonly scale: FitnessStatsScale;
  readonly dateKey: string;
  readonly title: string;
  readonly caption: string;
  readonly metrics: readonly FitnessStatsMetric[];
  /** 主分布图：日=时段、周=每天、月=每周、年=每月、总=每年。 */
  readonly chartTitle: string;
  readonly chartNote: string;
  readonly bars: readonly FitnessStatsBar[];
  /** 只有周视图有：7 天的日列。 */
  readonly week: readonly FitnessStatsWeekDay[] | null;
  /** 只有月视图有：6×7 月历格。 */
  readonly month: readonly (readonly FitnessStatsMonthCell[])[] | null;
  readonly monthNote: string | null;
  readonly rowsTitle: string;
  readonly rows: readonly FitnessStatsRow[];
  readonly breakdownTitle: string;
  readonly breakdown: readonly FitnessStatsBreakdown[];
  readonly records: readonly FitnessStatsRecord[];
  readonly sessions: readonly FitnessStatsSession[];
  readonly sessionsNote: string;
  readonly emptyHint: string;
  /** 跑步统计（独立分流，不污染力量训练组数/容量）。 */
  readonly running?: FitnessStatsRunning | null;
}

export interface FitnessStatsPeriodSet {
  readonly prev: FitnessStatsPeriod;
  readonly current: FitnessStatsPeriod;
  readonly next: FitnessStatsPeriod;
}

/** 页面只读这一份；所有数字与文案都在投影层生成。 */
export interface FitnessStatsContent {
  readonly view: FitnessStatsScale;
  readonly periods: FitnessStatsPeriodSet;
  readonly narrow: boolean;
  readonly footnote: string;
}

export interface FitnessStatsPageProps extends FitnessStatsContent {
  readonly onViewChange: (view: FitnessStatsScale) => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onToday: () => void;
  /** 点某天 / 某周 / 某月 / 某年：切到对应视角并定位到那一天。 */
  readonly onOpenPeriod: (dateKey: string, scale: FitnessStatsScale) => void;
  /** 点跑步记录：打开跑步详情（拉取轨迹与地图）；origin = 被点条目的矩形。 */
  readonly onOpenRun?: (itemId: string, origin?: MotionRect | null) => void;
}

/* ───────── 小部件 ───────── */

/** 周期标题：与日程页同一种层级，窄屏小一号。 */
function PeriodHead(props: { readonly period: FitnessStatsPeriod; readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 2 }}>
      <Text
        style={{
          color: c().label1,
          fontSize: props.narrow ? 20 : 18,
          fontWeight: props.narrow ? 700 : 600,
          letterSpacing: 0.2,
        }}
      >
        {props.period.title}
      </Text>
      <Text style={{ color: c().label2, fontSize: 11.5 }}>{props.period.caption}</Text>
    </View>
  );
}

/** 四张 KPI 卡：数字 + 「较上期」。 */
function Metrics(props: { readonly metrics: readonly FitnessStatsMetric[]; readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View class="flex-row" style={{ gap: 8, flexWrap: "wrap" }}>
      {props.metrics.map((metric) => (
        <View
          class="flex-col"
          style={[
            cardStyle(props.narrow),
            { gap: 2, flexGrow: 1, flexBasis: props.narrow ? 140 : 96, minWidth: 92, paddingTop: 10, paddingBottom: 10 },
          ]}
        >
          <Text style={{ color: c().label3, fontSize: 11 }}>{metric.label}</Text>
          <Text
            style={{
              color: c().label1,
              fontSize: 20,
              fontWeight: 600,
              fontVariant: ["tabular-nums"],
            }}
          >
            {metric.value}
          </Text>
          {metric.delta === null ? null : (
            <Text
              style={{
                color: metric.delta.tone === "up" ? c().successText : c().label3,
                fontSize: 10.5,
              }}
            >
              {metric.delta.label}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

/** 柱状分布：柱高按本段最大值归一，空柱留 2px 短桩（没有数据也要看得出来是「0」）。 */
function Chart(props: {
  readonly period: FitnessStatsPeriod;
  readonly narrow: boolean;
  readonly accent: string;
}) {
  const c = () => palette();
  const max = Math.max(1, ...props.period.bars.map((bar) => bar.value));
  const area = props.narrow ? 44 : 54;
  const labelBlock = 16;
  const summary = props.period.bars
    .filter((bar) => bar.value > 0)
    .map((bar) => `${bar.label} ${bar.value} 分钟`)
    .join("，");
  return (
    <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8 }]}>
      <View class="flex-row items-baseline" style={{ gap: 8, flexWrap: "wrap" }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>
          {props.period.chartTitle}
        </Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10.5 }}>{props.period.chartNote}</Text>
      </View>
      <View
        class="flex-row items-end"
        role="group"
        accessibilityLabel={
          summary.length > 0 ? `${props.period.chartTitle}：${summary}` : `${props.period.chartTitle}：没有数据`
        }
        style={{ gap: 3, height: area + labelBlock }}
      >
        {props.period.bars.map((bar) => (
          <View class="flex-col items-center" style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 4, minWidth: 0 }}>
            <View
              style={{
                width: "100%",
                maxWidth: 26,
                height: Math.max(2, (bar.value / max) * area),
                borderRadius: 4,
                backgroundColor: bar.active ? props.accent : withAlpha(props.accent, 0.28),
              }}
            />
            <Text
              style={{
                color: bar.active ? props.accent : c().label3,
                fontSize: props.narrow ? 9 : 9.5,
                numberOfLines: 1,
              }}
            >
              {bar.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** 周视图的 7 个日列：日期 + 柱 + 分钟 + 场次，点一天进日视图。 */
function WeekGrid(props: {
  readonly days: readonly FitnessStatsWeekDay[];
  readonly narrow: boolean;
  readonly accent: string;
  readonly onOpenPeriod: (dateKey: string, scale: FitnessStatsScale) => void;
}) {
  const c = () => palette();
  const height = props.narrow ? 46 : 56;
  return (
    <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8 }]}>
      <View class="flex-row items-baseline" style={{ gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>每日训练</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10.5 }}>点一天看当天明细</Text>
      </View>
      <View class="flex-row" style={{ gap: 3 }}>
        {props.days.map((day) => (
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={`${day.dowLabel} ${day.dayLabel}，${day.sessions} 场，${day.minutes} 分钟`}
            accessibilityState={{ selected: day.selected }}
            onPress={() => props.onOpenPeriod(day.dateKey, "day")}
            class="flex-col items-center"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 0,
              minWidth: 0,
              gap: 3,
              paddingTop: 7,
              paddingBottom: 6,
              borderRadius: 10,
              backgroundColor: day.selected ? c().fill2 : "transparent",
            }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Text style={{ color: day.today ? props.accent : c().label2, fontSize: 9.5 }}>
              {day.today ? "今天" : day.dowLabel}
            </Text>
            <Text
              style={{
                color: day.today ? props.accent : c().label1,
                fontSize: 12,
                fontWeight: 600,
                fontVariant: ["tabular-nums"],
              }}
            >
              {day.dayLabel}
            </Text>
            <View class="items-center justify-end" style={{ width: "100%", height }}>
              <View
                style={{
                  width: "100%",
                  maxWidth: 18,
                  height: Math.max(3, day.ratio * height),
                  borderRadius: 4,
                  backgroundColor: day.sessions > 0 ? withAlpha(props.accent, 0.55) : c().fill4,
                }}
              />
            </View>
            <Text
              style={{
                color: day.minutes > 0 ? c().label2 : c().label3,
                fontSize: 9,
                fontVariant: ["tabular-nums"],
              }}
            >
              {day.minutes > 0 ? `${day.minutes}分` : "—"}
            </Text>
            <Text style={{ color: c().label3, fontSize: 8.5 }}>
              {day.sessions > 0 ? `${day.sessions} 场` : ""}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** 月视图的 6×7 月历热力：格子底色深浅 = 当天训练时长占本月最大值的比例。 */
function MonthHeat(props: {
  readonly weeks: readonly (readonly FitnessStatsMonthCell[])[];
  readonly note: string;
  readonly narrow: boolean;
  readonly accent: string;
  readonly onOpenPeriod: (dateKey: string, scale: FitnessStatsScale) => void;
}) {
  const c = () => palette();
  const rowHeight = props.narrow ? 42 : 50;
  return (
    <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8, paddingLeft: 10, paddingRight: 10 }]}>
      <View class="flex-row items-baseline" style={{ gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>月历</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10.5 }}>{props.note}</Text>
      </View>
      <View class="flex-row">
        {["一", "二", "三", "四", "五", "六", "日"].map((label) => (
          <View class="items-center" style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0 }}>
            <Text style={{ color: c().label3, fontSize: 9.5 }}>{label}</Text>
          </View>
        ))}
      </View>
      {props.weeks.map((week) => (
        <View class="flex-row" style={{ gap: 2 }}>
          {week.map((cell) => (
            <View focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={`${cell.dateKey}，${cell.sessions} 场，${cell.minutes} 分钟`}
              accessibilityState={{ selected: cell.selected }}
              onPress={() => props.onOpenPeriod(cell.dateKey, "day")}
              class="flex-col"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                height: rowHeight,
                paddingLeft: 4,
                paddingTop: 3,
                paddingRight: 2,
                gap: 1,
                borderRadius: 6,
                opacity: cell.inMonth ? 1 : 0.38,
                backgroundColor:
                  cell.inMonth && cell.sessions > 0
                    ? withAlpha(props.accent, 0.1 + 0.42 * cell.ratio)
                    : c().fill1,
                boxShadow: cell.selected ? `inset 0 0 0 1.5px ${props.accent}` : undefined,
              }}
              hoverStyle={{ backgroundColor: cell.inMonth ? c().fill3 : c().fill1 }}
            >
              <Text
                style={{
                  color: cell.today ? props.accent : c().label1,
                  fontSize: props.narrow ? 10 : 11,
                  fontWeight: cell.today ? 700 : 500,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {cell.day}
              </Text>
              {cell.minutes > 0 ? (
                <Text style={{ color: c().label2, fontSize: props.narrow ? 8 : 8.5 }}>
                  {`${cell.minutes}分`}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** 分布下面的明细行（每周 / 每月 / 每年）；有下钻目标时可以点。 */
function Rows(props: {
  readonly title: string;
  readonly rows: readonly FitnessStatsRow[];
  readonly narrow: boolean;
  readonly accent: string;
  readonly onOpenPeriod: (dateKey: string, scale: FitnessStatsScale) => void;
}) {
  const c = () => palette();
  return (
    <View class="flex-col" style={[cardStyle(props.narrow), { gap: 9 }]}>
      <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>{props.title}</Text>
      {props.rows.map((row) => {
        const target = row.dateKey === null || row.scale === null ? undefined : row.scale;
        const press = () => {
          if (row.dateKey !== null && target !== undefined) props.onOpenPeriod(row.dateKey, target);
        };
        return (
          <View
            role={target === undefined ? undefined : "button"}
            accessibilityLabel={`${row.label}，${row.caption}，${row.value}`}
            onPress={target === undefined ? undefined : press}
            class="flex-col"
            style={{ gap: 4, minWidth: 0 }}
            hoverStyle={target === undefined ? undefined : { opacity: 0.75 }}
          >
            <View class="flex-row items-baseline" style={{ gap: 8, minWidth: 0 }}>
              <Text
                style={{
                  color: row.active ? props.accent : c().label1,
                  fontSize: 12.5,
                  fontWeight: row.active ? 600 : 500,
                  minWidth: 46,
                }}
              >
                {row.label}
              </Text>
              <Text class="truncate" style={{ color: c().label3, fontSize: 10.5, flexGrow: 1, minWidth: 0 }}>
                {row.caption}
              </Text>
              <Text
                style={{
                  color: c().label2,
                  fontSize: 11.5,
                  fontVariant: ["tabular-nums"],
                }}
              >
                {row.value}
              </Text>
            </View>
            <View
              style={{
                height: 4,
                borderRadius: 2,
                backgroundColor: c().fill4,
                overflow: "hidden",
              }}
            >
              <View
                style={{
                  width: percent(Math.max(0, Math.min(1, row.ratio)) * 100),
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: row.active ? props.accent : withAlpha(props.accent, 0.5),
                }}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** 按课程分组：同一门课练了几次、多少组、多少分钟。 */
function Breakdown(props: {
  readonly title: string;
  readonly rows: readonly FitnessStatsBreakdown[];
  readonly narrow: boolean;
  readonly accent: string;
}) {
  const c = () => palette();
  return (
    <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8 }]}>
      <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>{props.title}</Text>
      {props.rows.map((row) => (
        <View class="flex-col" style={{ gap: 3 }}>
          <View class="flex-row items-baseline" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, flexGrow: 1, minWidth: 0 }}>{row.label}</Text>
            <Text style={{ color: c().label3, fontSize: 10.5 }}>{row.caption}</Text>
            <Text
              style={{
                color: c().label2,
                fontSize: 11.5,
                minWidth: 52,
                textAlign: "right",
                fontVariant: ["tabular-nums"],
              }}
            >
              {row.value}
            </Text>
          </View>
          <View style={{ height: 3, borderRadius: 2, backgroundColor: c().fill4, overflow: "hidden" }}>
            <View
              style={{
                width: percent(Math.max(0, Math.min(1, row.ratio)) * 100),
                height: 3,
                borderRadius: 2,
                backgroundColor: withAlpha(props.accent, 0.55),
              }}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

/** 记录：单次最大容量 / 最长一次 / 连续天数 / 首练。 */
function Records(props: { readonly rows: readonly FitnessStatsRecord[]; readonly narrow: boolean }) {
  const c = () => palette();
  return (
    <View class="flex-col" style={[cardStyle(props.narrow), { gap: 7 }]}>
      <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>记录</Text>
      {props.rows.map((row) => (
        <View class="flex-row items-baseline" style={{ gap: 10 }}>
          <Text style={{ color: c().label3, fontSize: 11, width: props.narrow ? 68 : 78, flexShrink: 0 }}>
            {row.label}
          </Text>
          <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: 500 }}>{row.value}</Text>
            <Text class="truncate" style={{ color: c().label3, fontSize: 10 }}>
              {row.hint}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}

/** 训练记录列表：时 / 日期、标题、组数容量动作数、时长。 */
function Sessions(props: {
  readonly period: FitnessStatsPeriod;
  readonly narrow: boolean;
  readonly accent: string;
  readonly onOpenPeriod: (dateKey: string, scale: FitnessStatsScale) => void;
}) {
  const c = () => palette();
  const showDate = props.period.scale !== "day";
  return (
    <View class="flex-col" style={{ gap: 7 }}>
      <View class="flex-row items-baseline" style={{ gap: 8 }}>
        <Text style={{ color: c().label3, fontSize: 11, fontWeight: 600 }}>训练记录</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10 }}>{props.period.sessionsNote}</Text>
      </View>

      {props.period.sessions.length === 0 ? (
        <View style={cardStyle(props.narrow)}>
          <EmptyHint text={props.period.emptyHint} narrow={props.narrow} />
        </View>
      ) : (
        <View class="flex-col" style={{ gap: 6 }}>
          {props.period.sessions.map((session) => (
            <View
              // 日视图里已经在这一天：再点一次没有地方可去，别给它一个按钮语义。
              role={showDate ? "button" : undefined}
              accessibilityLabel={`${session.dateLabel} ${session.timeLabel} ${session.title}，${session.minutes} 分钟，${session.sets} 组`}
              onPress={showDate ? () => props.onOpenPeriod(session.dateKey, "day") : undefined}
              class="flex-row items-center"
              style={[cardStyle(props.narrow), { gap: 10, paddingTop: 10, paddingBottom: 10 }]}
              hoverStyle={showDate ? { backgroundColor: c().fill3 } : undefined}
            >
              <View style={{ width: showDate ? 74 : 62, flexShrink: 0 }}>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 11.5,
                    fontWeight: 600,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {showDate ? session.dateLabel : session.timeLabel}
                </Text>
                <Text style={{ color: c().label3, fontSize: 10, fontVariant: ["tabular-nums"] }}>
                  {showDate ? session.timeLabel : `${session.minutes} 分`}
                </Text>
              </View>
              <View style={{ width: 3, height: 30, borderRadius: 2, backgroundColor: props.accent }} />
              <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, gap: 2 }}>
                <Text class="truncate" style={{ color: c().label1, fontSize: 13.5, fontWeight: 600 }}>
                  {session.title}
                </Text>
                <Text style={{ color: c().label3, fontSize: 10.5 }}>
                  {session.sets === 0 && session.exerciseCount === 0
                    ? "无组级明细 · 只有汇总"
                    : `${session.sets} 组 · ${session.volumeLabel} · ${session.exerciseCount} 个动作`}
                </Text>
              </View>
              <View class="flex-col items-end" style={{ gap: 2, flexShrink: 0 }}>
                <Text
                  style={{
                    color: c().label1,
                    fontSize: 12.5,
                    fontWeight: 600,
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {`${session.minutes} 分`}
                </Text>
                {session.score === null ? null : (
                  <Text style={{ color: c().label3, fontSize: 9.5 }}>{`${session.score} 分`}</Text>
                )}
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** 跑步统计区：KPI + 距离分布柱状图 + 配速趋势图 + 跑步历史明细。 */
function RunningSection(props: {
  readonly running: FitnessStatsRunning;
  readonly narrow: boolean;
  readonly accent: string;
  readonly onOpenRun?: (itemId: string, origin?: MotionRect | null) => void;
}) {
  const c = () => palette();
  const maxKm = Math.max(0.5, ...props.running.distanceBars.map((bar) => bar.km));
  const barArea = props.narrow ? 44 : 54;
  const itemRefs = new Map<string, ViewRef>();
  const openRun = (key: string, id: string): void => {
    const handler = props.onOpenRun;
    if (handler === undefined) return;
    void measureMotionRect(itemRefs.get(key)).then(
      (origin) => handler(id, origin),
      () => handler(id, null),
    );
  };
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-baseline" style={{ gap: 8 }}>
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600 }}>跑步统计</Text>
        <View style={{ flex: 1 }} />
        <Text style={{ color: c().label3, fontSize: 10.5 }}>
          {props.running.count > 0 ? `本段 ${props.running.count} 次` : "本段无跑步记录"}
        </Text>
      </View>

      <Metrics metrics={props.running.metrics} narrow={props.narrow} />

      {props.running.distanceBars.length === 0 ? null : (
        <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8 }]}>
          <View class="flex-row items-baseline" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
              {props.running.chartTitle}
            </Text>
            <View style={{ flex: 1 }} />
            <Text style={{ color: c().label3, fontSize: 10.5 }}>{props.running.chartNote}</Text>
          </View>
          <View class="flex-row items-end" style={{ gap: 6, height: barArea + 20 }}>
            {props.running.distanceBars.map((bar) => {
              const height = bar.km > 0 ? Math.max(6, Math.round((bar.km / maxKm) * barArea)) : 2;
              return (
                <View class="flex-col items-center" style={{ flex: 1, gap: 4 }}>
                  <View style={{ flex: 1 }} />
                  <View
                    style={{
                      width: "70%",
                      maxWidth: 26,
                      height,
                      borderRadius: 4,
                      backgroundColor:
                        bar.km > 0
                          ? bar.active
                            ? props.accent
                            : withAlpha(props.accent, 0.52)
                          : c().fill4,
                    }}
                  />
                  <Text style={{ color: bar.active ? c().label1 : c().label3, fontSize: 9.5 }}>
                    {bar.label}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      )}

      {props.running.paceTrend.length < 2 ? null : (
        <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8 }]}>
          <View class="flex-row items-baseline" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>配速趋势</Text>
            <View style={{ flex: 1 }} />
            <Text style={{ color: c().label3, fontSize: 10.5 }}>柱越高配速越快</Text>
          </View>
          <View class="flex-row items-end" style={{ gap: 6, height: barArea + 28 }}>
            {props.running.paceTrend.map((pt) => {
              const height = Math.max(8, Math.round(pt.ratio * barArea));
              return (
                <View
                  ref={(node: ViewRef | null) => {
                    if (node === null) itemRefs.delete(`pace:${pt.id}`);
                    else itemRefs.set(`pace:${pt.id}`, node);
                  }}
                  role={props.onOpenRun ? "button" : undefined}
                  onPress={() => openRun(`pace:${pt.id}`, pt.id)}
                  class="flex-col items-center"
                  style={{ flex: 1, gap: 2 }}
                >
                  <View style={{ flex: 1 }} />
                  <Text style={{ color: c().label2, fontSize: 8.5, fontVariant: ["tabular-nums"] }}>
                    {pt.paceLabel}
                  </Text>
                  <View
                    style={{
                      width: "70%",
                      maxWidth: 24,
                      height,
                      borderRadius: 4,
                      backgroundColor: withAlpha(c().success, 0.78),
                    }}
                  />
                  <Text style={{ color: c().label3, fontSize: 9 }}>{pt.dateLabel}</Text>
                </View>
              );
            })}
          </View>
        </View>
      )}

      {props.running.runs.length === 0 ? null : (
        <View class="flex-col" style={[cardStyle(props.narrow), { gap: 8 }]}>
          <View class="flex-row items-baseline" style={{ gap: 8 }}>
            <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>跑步记录</Text>
            <View style={{ flex: 1 }} />
            <Text style={{ color: c().label3, fontSize: 10.5 }}>点一条查看轨迹详情</Text>
          </View>
          <View class="flex-col" style={{ gap: 6 }}>
            {props.running.runs.map((row) => (
              <View focusVisibleStyle={focusRing()}
                ref={(node: ViewRef | null) => {
                  if (node === null) itemRefs.delete(`run:${row.id}`);
                  else itemRefs.set(`run:${row.id}`, node);
                }}
                role="button"
                accessibilityLabel={`打开跑步详情 ${row.title}`}
                onPress={() => openRun(`run:${row.id}`, row.id)}
                class="flex-row items-center"
                style={{
                  gap: 10,
                  paddingTop: 8,
                  paddingBottom: 8,
                  paddingLeft: 10,
                  paddingRight: 10,
                  borderRadius: 10,
                  backgroundColor: c().fill2,
                }}
              >
                <View class="flex-col" style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600 }}>
                    {row.title}
                  </Text>
                  <Text style={{ color: c().label3, fontSize: 10.5 }}>
                    {`${row.dateLabel} ${row.timeLabel} · ${row.durationLabel}${row.elevationLabel ? ` · 爬升 ${row.elevationLabel}` : ""}`}
                  </Text>
                </View>
                <View class="flex-col items-end" style={{ gap: 1 }}>
                  <Text
                    style={{
                      color: props.accent,
                      fontSize: 13.5,
                      fontWeight: 600,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {row.distanceLabel}
                  </Text>
                  <Text style={{ color: c().label2, fontSize: 10.5, fontVariant: ["tabular-nums"] }}>
                    {row.paceLabel}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

/* ───────── 页面 ───────── */

export function FitnessStatsPage(props: FitnessStatsPageProps) {
  const c = () => palette();
  const accent = () => sourceColor("rein.fitness", c());
  const narrow = () => props.narrow;
  const current = () => props.periods.current;

  const body = (period: FitnessStatsPeriod) => (
    <View class="flex-col" style={{ gap: 12 }}>
      <PeriodHead period={period} narrow={narrow()} />
      <Metrics metrics={period.metrics} narrow={narrow()} />
      {period.bars.length === 0 ? null : (
        <Chart period={period} narrow={narrow()} accent={accent()} />
      )}
      {period.week === null ? null : (
        <WeekGrid
          days={period.week}
          narrow={narrow()}
          accent={accent()}
          onOpenPeriod={props.onOpenPeriod}
        />
      )}
      {period.month === null || period.monthNote === null ? null : (
        <MonthHeat
          weeks={period.month}
          note={period.monthNote}
          narrow={narrow()}
          accent={accent()}
          onOpenPeriod={props.onOpenPeriod}
        />
      )}
      {period.rows.length === 0 ? null : (
        <Rows
          title={period.rowsTitle}
          rows={period.rows}
          narrow={narrow()}
          accent={accent()}
          onOpenPeriod={props.onOpenPeriod}
        />
      )}
      {period.breakdown.length === 0 ? null : (
        <Breakdown
          title={period.breakdownTitle}
          rows={period.breakdown}
          narrow={narrow()}
          accent={accent()}
        />
      )}
      {period.records.length === 0 ? null : <Records rows={period.records} narrow={narrow()} />}
      {period.running ? (
        <RunningSection
          running={period.running}
          narrow={narrow()}
          accent={accent()}
          onOpenRun={props.onOpenRun}
        />
      ) : null}
      <Sessions
        period={period}
        narrow={narrow()}
        accent={accent()}
        onOpenPeriod={props.onOpenPeriod}
      />
      <Text style={{ color: c().label3, fontSize: 10.5 }}>{props.footnote}</Text>
    </View>
  );

  return (
    <View
      class="flex-col"
      accessibilityLabel="健身历史统计"
      style={{
        gap: narrow() ? 12 : 14,
        width: "100%",
        maxWidth: 980,
        marginLeft: "auto",
        marginRight: "auto",
      }}
    >
      {/* 窄屏的视角切换在壳的底部悬浮行里（拇指够得到），这里不再放一遍。 */}
      {narrow() ? null : (
        <PeriodSwitch
          items={FITNESS_STATS_SCALES}
          view={props.view}
          onViewChange={props.onViewChange}
          onPrev={() => props.onStep(-1)}
          onNext={() => props.onStep(1)}
          onToday={props.onToday}
          steppable={props.view !== "total"}
          showToday={props.view !== "total"}
        />
      )}

      {/* 「总」没有前后可翻：不套翻页器，直接画唯一的一页。 */}
      {narrow() && current().scale !== "total" ? (
        <AgendaPager
          periods={props.periods}
          onStep={props.onStep}
          render={(period) => body(period)}
        />
      ) : (
        body(current())
      )}
    </View>
  );
}

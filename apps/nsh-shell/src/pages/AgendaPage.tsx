// 日程主页：按日 / 周 / 月 / 四象限 / 浏览五种视角编排。
// 日视图沿用时间轴像素映射，周 / 月 / 浏览 / 四象限各自只读视图模型；
// 窄屏在日 / 周 / 月上包一层横向翻页器，桌面仍用工具栏前后翻页。

import { Text, View } from "nsh";
import {
  priorityNeedsMark,
  priorityToneKey,
} from "../lib/agendaPriority";
import type { AgendaPriority } from "../lib/agendaPriority";
import type { JSX } from "nsh";
import {
  TIMELINE_DEFAULTS,
  hourTickOffset,
  layoutTimelineBlock,
  nowLineOffset,
  timelineHeight,
} from "../timeline";
import type { TimelineRange } from "../timeline";
import { focusRing, METRICS, palette, sourceColor, withAlpha } from "../theme";
import { glass } from "../lib/glassRuntime";
import { BrowseView } from "./agenda/BrowseView";
import { MonthView } from "./agenda/MonthView";
import { AgendaPager } from "./agenda/Pager";
import { AGENDA_DESKTOP_PERIOD_ITEMS, PeriodSwitch } from "./agenda/PeriodSwitch";
import { QuadrantView } from "./agenda/QuadrantView";
import { WeekView } from "./agenda/WeekView";
import {
  AgendaChip,
  EmptyHint,
  ItemFlag,
  MONO_FONT,
  SheetButton,
  SourceDot,
  percent,
} from "./agenda/shared";
import type {
  AgendaBrowsePeriod,
  AgendaDayPeriod,
  AgendaItemView,
  AgendaMonthMode,
  AgendaMonthPeriod,
  AgendaPeriod,
  AgendaPeriodSet,
  AgendaQuadrantPeriod,
  AgendaScale,
  AgendaWeekPeriod,
} from "./agenda/types";

export type {
  AgendaBrowseDayView,
  AgendaBrowsePeriod,
  AgendaChipView,
  AgendaDayPeriod,
  AgendaItemKind,
  AgendaItemStatus,
  AgendaItemView,
  AgendaMonthCellView,
  AgendaMonthMode,
  AgendaMonthPeriod,
  AgendaPeriod,
  AgendaPeriodSet,
  AgendaQuadrant,
  AgendaQuadrantPeriod,
  AgendaScale,
  AgendaWeekDayView,
  AgendaWeekPeriod,
  AgendaWeekStripDay,
} from "./agenda/types";

export interface AgendaPageProps {
  readonly view: AgendaScale;
  readonly periods: AgendaPeriodSet;
  readonly monthMode: AgendaMonthMode;
  /** 浏览：以今天为中心的连续日序列（桌面左二栏与窄屏浏览共用）。 */
  readonly browse: AgendaBrowsePeriod;
  /** 搜索词：浏览只留下命中的日期。 */
  readonly browseQuery?: string;
  /** 右侧主视图正在看的那一天：在浏览里高亮。 */
  readonly selectedDateKey: string;
  /** 底部浮层盖住的高度：时间跳转器按它上移。 */
  readonly browseBottomInset?: number;
  readonly narrow?: boolean;
  /** 桌面内容列偏窄：页内显示周期切换，工具栏不再放 5 个视角分段。 */
  readonly compact?: boolean;
  readonly staleLabel?: string;
  readonly footnote?: string;
  readonly onSelectItem: (id: string, dateKey: string) => void;
  /** 在某天的某个时刻新建（点了时间轴上的空白处）。没传就不响应空白处的点击。 */
  readonly onCreateAt?: (dateKey: string, startMinute: number) => void;
  readonly onSelectDay: (dateKey: string) => void;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onViewChange: (view: AgendaScale) => void;
  readonly onMonthModeChange: (mode: AgendaMonthMode) => void;
  readonly onToday: () => void;
}

/** 窄屏顶部周条：7 天，当前日强调。 */
function DayWeekStrip(props: {
  readonly days: AgendaDayPeriod["strip"];
  readonly onOpenDay: (dateKey: string) => void;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-row"
      role="group"
      accessibilityLabel="本周"
      style={{
        borderRadius: METRICS.cardRadiusNarrow,
        paddingTop: 5,
        paddingBottom: 6,
        paddingLeft: 4,
        paddingRight: 4,
        backgroundColor: c().panelBg,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
      }}
    >
      {props.days.map((day) => (
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={`${day.dowLabel} ${day.dayLabel}`}
          accessibilityState={{ selected: day.selected }}
          onPress={() => props.onOpenDay(day.dateKey)}
          class="items-center"
          style={{
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: 0,
            gap: 2,
            paddingTop: 5,
            paddingBottom: 4,
            borderRadius: 12,
            backgroundColor: day.selected ? c().accent : "transparent",
          }}
          hoverStyle={{ backgroundColor: day.selected ? c().accent : c().fill3 }}
        >
          <Text style={{ color: day.selected ? c().onAccentMuted : c().label2, fontSize: 10 }}>
            {day.dowLabel}
          </Text>
          <Text
            style={{
              color: day.selected ? c().accentContrast : day.today ? c().accentText : c().label1,
              fontSize: 14,
              fontWeight: 600,
              fontVariant: ["tabular-nums"],
            }}
          >
            {day.dayLabel}
          </Text>
          <View
            style={{
              width: 4,
              height: 4,
              borderRadius: 2,
              backgroundColor: day.selected ? c().accentContrast : c().accent,
              visibility: day.hasItems ? "visible" : "hidden",
            }}
          />
        </View>
      ))}
    </View>
  );
}

/** `.rein-item`：绝对定位的日程块，颜色按来源取 Kit 的系统色。 */
function TimelineItem(props: {
  readonly item: () => AgendaItemView;
  readonly range: () => TimelineRange;
  readonly narrow: () => boolean;
  readonly onPress: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const item = () => props.item();
  const layout = () => layoutTimelineBlock(item(), props.range());
  const tint = () => sourceColor(item().sourceId, c());
  const compact = () => layout().compact;
  const selected = () => item().selected === true;
  const proposed = () => item().status === "proposed";
  const reminder = () => item().kind === "reminder";
  const metaSize = () => (props.narrow() ? 11 : 10.5);

  // 原型按层叠顺序：reminder > proposed > selected > :hover > 基底。
  const background = () => {
    if (reminder()) return c().fill2;
    if (proposed()) return withAlpha(tint(), 0.06);
    if (selected()) return withAlpha(tint(), 0.2);
    return withAlpha(tint(), 0.12);
  };

  const shadow = () => {
    if (selected() && (reminder() || proposed())) return `inset 3px 0 0 ${tint()}, 0 0 0 2px ${tint()}`;
    if (reminder()) return `inset 3px 0 0 ${withAlpha(tint(), 0.5)}, inset 0 0 0 0.5px ${c().separator}`;
    if (proposed()) return `inset 3px 0 0 ${tint()}`;
    if (selected()) return `inset 3px 0 0 ${tint()}, 0 0 0 2px ${tint()}`;
    return `inset 3px 0 0 ${tint()}, inset 0 0 0 0.5px ${withAlpha(tint(), 0.28)}`;
  };

  const conflictFlag = (pushRight: boolean) =>
    item().conflict ? (
      <ItemFlag tone="danger" color={tint} label="冲突" pushRight={pushRight} />
    ) : null;
  const proposedFlag = (pushRight: boolean) =>
    proposed() ? <ItemFlag tone="accent" color={tint} label="建议" pushRight={pushRight} /> : null;

  return (
    <View
      style={{
        position: "absolute",
        top: layout().top,
        height: layout().height,
        left: percent(layout().leftPercent),
        width: percent(layout().widthPercent),
        pointerEvents: "none",
      }}
    >
      <View focusVisibleStyle={focusRing()}
        role="button"
        accessibilityLabel={`${item().title} ${item().startLabel} 到 ${item().endLabel}，来源 ${item().sourceLabel}${prioritySuffix(item().priority)}`}
        accessibilityState={{ selected: selected() }}
        onPress={() => props.onPress(item().id, item().dateKey)}
        class={compact() ? "flex-row items-center" : "flex-col"}
        style={{
          position: "absolute",
          left: 4,
          right: 4,
          top: 0,
          bottom: 0,
          boxSizing: "border-box",
          pointerEvents: "auto",
          overflow: "hidden",
          gap: compact() ? 8 : 2,
          borderRadius: 7,
          paddingLeft: props.narrow() ? 12 : 11,
          paddingRight: props.narrow() ? 10 : 9,
          paddingTop: compact() ? 0 : props.narrow() ? 6 : 5,
          paddingBottom: compact() ? 0 : props.narrow() ? 6 : 5,
          backgroundColor: background(),
          boxShadow: shadow(),
          transitionProperty: "background-color, box-shadow",
          transitionDuration: 120,
          ...(proposed()
            ? { borderWidth: 1, borderStyle: "dashed" as const, borderColor: withAlpha(tint(), 0.55) }
            : {}),
        }}
        hoverStyle={
          reminder() || proposed() || selected()
            ? undefined
            : { backgroundColor: withAlpha(tint(), 0.18) }
        }
      >
        <View
          class="flex-row"
          style={{
            alignItems: compact() ? "center" : "baseline",
            gap: 8,
            minWidth: 0,
            flexGrow: compact() ? 1 : 0,
            flexShrink: 1,
          }}
        >
          <Text
            class="truncate"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              minWidth: 0,
              color: c().label1,
              fontSize: props.narrow() ? 13 : 12,
              fontWeight: 600,
              lineHeight: (props.narrow() ? 13 : 12) * 1.35,
            }}
          >
            {item().title}
          </Text>
          {compact() ? conflictFlag(false) : null}
          {compact() ? proposedFlag(false) : null}
          <Text
            style={{
              flexShrink: 0,
              color: c().label2,
              fontSize: metaSize(),
              fontVariant: ["tabular-nums"],
              numberOfLines: 1,
            }}
          >
            {`${item().startLabel}–${item().endLabel}`}
          </Text>
        </View>

        {compact() ? null : (
          <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
            <View class="flex-row items-center" style={{ gap: 4, minWidth: 0, flexShrink: 1 }}>
              <View
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  flexShrink: 0,
                  backgroundColor: tint(),
                }}
              />
              <Text class="truncate" style={{ color: c().label2, fontSize: metaSize(), minWidth: 0 }}>
                {item().sourceLabel}
              </Text>
            </View>
            {conflictFlag(true)}
            {proposedFlag(true)}
          </View>
        )}
      </View>
    </View>
  );
}

/**
 * 网格上按下的位置 → 新建条目的起始分钟（对齐到半小时）。
 *
 * 落在已有日程块上返回 null：条目自己的 onPress 已经接住了这次点击，网格不该
 * 再当成「点空白处新建」——不管这次点击会不会冒泡到父视图。
 */
function slotMinute(
  y: number,
  range: TimelineRange,
  items: readonly AgendaItemView[],
): number | null {
  for (const item of items) {
    const block = layoutTimelineBlock(item, range);
    if (y >= block.top && y < block.top + block.height) return null;
  }
  const raw = range.hourStart * 60 + (y / range.hourHeight) * 60;
  const snapped = Math.floor(raw / 30) * 30;
  return Math.max(range.hourStart * 60, Math.min((range.hourEnd - 1) * 60, snapped));
}

/** `.rein-tl`：小时刻度列 + 网格列，网格线用逐小时的 1px 视图代替 repeating-linear-gradient。 */
function Timeline(props: {
  readonly items: readonly AgendaItemView[];
  readonly range: () => TimelineRange;
  readonly narrow: () => boolean;
  readonly nowMinute?: number;
  readonly onSelectItem: (id: string, dateKey: string) => void;
  readonly dateKey: string;
  readonly onCreateAt?: (dateKey: string, startMinute: number) => void;
}) {
  const c = () => palette();
  const range = () => props.range();
  const height = () => timelineHeight(range());
  const hourCount = () => Math.max(0, range().hourEnd - range().hourStart);
  const tickIndexes = () => Array.from({ length: hourCount() + 1 }, (_, index) => index);
  const lineIndexes = () => Array.from({ length: hourCount() }, (_, index) => index);
  const nowTop = () => {
    const minute = props.nowMinute;
    return minute === undefined ? null : nowLineOffset(minute, range());
  };
  const createAt = props.onCreateAt;

  return (
    <View
      class="flex-row"
      style={{
        paddingTop: 10,
        borderRadius: props.narrow() ? METRICS.cardRadiusNarrow : METRICS.radiusCard,
        // 窄屏用内容层标准材质（低档自动退到不透明实底）；不再裸用 glassBg。
        ...(props.narrow() ? glass("panel") : { backgroundColor: c().panelBg }),
        boxShadow: `0 0 0 0.5px ${c().separator}`,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          position: "relative",
          width: props.narrow() ? METRICS.timeColNarrow : METRICS.timeCol,
          flexShrink: 0,
          height: height(),
          borderRightWidth: 1,
          borderRightColor: c().gridLineStrong,
        }}
      >
        {tickIndexes().map((index) => (
          <Text
            style={{
              position: "absolute",
              left: 0,
              right: props.narrow() ? 8 : 10,
              top: hourTickOffset(index, range()) - 6,
              textAlign: "right",
              fontFamily: MONO_FONT,
              fontSize: 10,
              color: c().label3,
            }}
          >
            {`${String(range().hourStart + index).padStart(2, "0")}:00`}
          </Text>
        ))}
      </View>

      <View
        testID="agenda-timeline-grid"
        style={{
          position: "relative",
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          height: height(),
        }}
        onPress={
          createAt
            ? (event) => {
                const minute = slotMinute(event.position.y, range(), props.items);
                if (minute !== null) createAt(props.dateKey, minute);
              }
            : undefined
        }
      >
        {lineIndexes().map((index) => (
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: (index + 1) * range().hourHeight - 1,
              height: 1,
              backgroundColor: c().gridLine,
              pointerEvents: "none",
            }}
          />
        ))}

        {props.items.map((item) => (
          <TimelineItem
            item={() => item}
            range={range}
            narrow={props.narrow}
            onPress={props.onSelectItem}
          />
        ))}

        {nowTop() !== null ? (
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: nowTop() ?? 0,
              height: 2,
              backgroundColor: c().danger,
              pointerEvents: "none",
            }}
          >
            <View
              style={{
                position: "absolute",
                left: -4,
                top: -3,
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: c().danger,
              }}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** 全天事项行。 */
function AllDayRow(props: {
  readonly items: readonly AgendaItemView[];
  readonly narrow: boolean;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  if (props.items.length === 0) return null;
  return (
    <View
      class="flex-row"
      style={{
        gap: props.narrow ? 6 : 8,
        paddingTop: props.narrow ? 0 : 2,
        paddingBottom: 2,
        flexWrap: "wrap",
        alignItems: "center",
      }}
    >
      <Text
        style={{
          width: props.narrow ? 36 : 44,
          flexShrink: 0,
          color: c().label2,
          fontSize: 11,
          textAlign: "right",
          paddingRight: 6,
        }}
      >
        全天
      </Text>
      {props.items.map((item) => (
        <View focusVisibleStyle={focusRing()}
          role="button"
          accessibilityLabel={`${item.title}，全天，来源 ${item.sourceLabel}${prioritySuffix(item.priority)}`}
          accessibilityState={{ selected: item.selected }}
          onPress={() => props.onSelectItem(item.id, item.dateKey)}
          class="flex-row items-center"
          style={{
            gap: 5,
            height: props.narrow ? 26 : 20,
            paddingLeft: props.narrow ? 9 : 7,
            paddingRight: props.narrow ? 10 : 8,
            borderRadius: 999,
            backgroundColor: withAlpha(sourceColor(item.sourceId, c()), item.selected ? 0.22 : 0.12),
            boxShadow: item.selected ? `0 0 0 1.5px ${sourceColor(item.sourceId, c())}` : undefined,
          }}
          hoverStyle={{ backgroundColor: withAlpha(sourceColor(item.sourceId, c()), 0.2) }}
        >
          <SourceDot sourceId={item.sourceId} size={5} />
          <PriorityMark priority={item.priority} />
          <Text style={{ color: c().label1, fontSize: props.narrow ? 12 : 10.5 }}>{item.title}</Text>
        </View>
      ))}
    </View>
  );
}

function DayView(props: {
  readonly day: AgendaDayPeriod;
  readonly narrow: boolean;
  readonly onSelectItem: (id: string, dateKey: string) => void;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onCreateAt?: (dateKey: string, startMinute: number) => void;
}) {
  const c = () => palette();
  // 空白态里的「新建日程」：今天落在下一个整点，其他日子从 9 点开始。
  const nextStart = () => {
    const now = props.day.nowMinute;
    if (now === undefined) return 9 * 60;
    return Math.min(22 * 60, Math.ceil((now + 5) / 60) * 60);
  };
  return (
    <View class="flex-col" style={{ gap: props.narrow ? 10 : 12 }}>
      {props.narrow ? <DayWeekStrip days={props.day.strip} onOpenDay={props.onOpenDay} /> : null}

      {props.narrow ? null : (
        <View class="flex-row flex-wrap" style={{ gap: 6 }}>
          {props.day.chips.map((chip) => (
            <AgendaChip chip={() => chip} narrow={() => false} />
          ))}
        </View>
      )}

      <AllDayRow items={props.day.allDay} narrow={props.narrow} onSelectItem={props.onSelectItem} />

      {props.day.items.length > 0 ? (
        <Timeline
          items={props.day.items}
          range={() => TIMELINE_DEFAULTS}
          narrow={() => props.narrow}
          nowMinute={props.day.nowMinute}
          onSelectItem={props.onSelectItem}
          dateKey={props.day.dateKey}
          onCreateAt={props.onCreateAt}
        />
      ) : props.day.allDay.length === 0 ? (
        <View class="flex-col items-center" style={{ gap: 6 }}>
          <EmptyHint text={props.day.emptyHint} narrow={props.narrow} />
          <SheetButton
            label="新建日程"
            onPress={() => props.onCreateAt?.(props.day.dateKey, nextStart())}
          />
        </View>
      ) : null}
    </View>
  );
}

/** 每个周期的标题与说明：窄屏翻页时邻页也有可读的标题。 */
function PeriodHead(props: { readonly period: AgendaPeriod; readonly narrow: boolean }) {
  const c = () => palette();
  if (props.narrow) {
    /* 窄屏日视图顶部已有日期标题与周条，不再重复「今日日程 / 本地时区 · N 项」。 */
    if (props.period.scale === "day" || props.period.scale === "browse") return null;
    /* 工具栏已经给出周期标题；窄屏只保留统计行，避免两行大标题重复。 */
    return <Text style={{ color: c().label2, fontSize: 11 }}>{props.period.caption}</Text>;
  }
  return (
    <View
      class={props.narrow ? "flex-col items-start" : "flex-row items-baseline justify-between flex-wrap"}
      style={{ gap: props.narrow ? 2 : 8 }}
    >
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
      <Text style={{ color: c().label2, fontSize: 11 }}>{props.period.caption}</Text>
    </View>
  );
}

function PeriodBody(props: {
  readonly period: AgendaPeriod;
  readonly narrow: boolean;
  readonly monthMode: AgendaMonthMode;
  readonly browseQuery?: string;
  readonly selectedDateKey: string;
  readonly browseBottomInset?: number;
  readonly onSelectItem: (id: string, dateKey: string) => void;
  readonly onSelectDay: (dateKey: string) => void;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onCreateAt?: (dateKey: string, startMinute: number) => void;
  readonly onMonthModeChange: (mode: AgendaMonthMode) => void;
}) {
  const period = props.period;
  return (
    <View
      class="flex-col"
      style={{
        gap: 10,
        ...(props.narrow && period.scale === "browse" ? { flexGrow: 1, minHeight: 0 } : {}),
      }}
    >
      <PeriodHead period={period} narrow={props.narrow} />
      {period.scale === "day" ? (
        <DayView
          day={period}
          narrow={props.narrow}
          onSelectItem={props.onSelectItem}
          onOpenDay={props.onOpenDay}
          onCreateAt={props.onCreateAt}
        />
      ) : null}
      {period.scale === "week" ? (
        <WeekView
          week={period as AgendaWeekPeriod}
          narrow={props.narrow}
          onOpenDay={props.onOpenDay}
          onSelectItem={props.onSelectItem}
        />
      ) : null}
      {period.scale === "month" ? (
        <MonthView
          month={period as AgendaMonthPeriod}
          mode={props.monthMode}
          narrow={props.narrow}
          onModeChange={props.onMonthModeChange}
          onSelectDay={props.onSelectDay}
          onOpenDay={props.onOpenDay}
          onSelectItem={props.onSelectItem}
          onCreateAt={props.onCreateAt}
        />
      ) : null}
      {period.scale === "quadrant" ? (
        <QuadrantView
          quadrant={period as AgendaQuadrantPeriod}
          narrow={props.narrow}
          onSelectItem={props.onSelectItem}
        />
      ) : null}
      {period.scale === "browse" ? (
        <BrowseView
          browse={period as AgendaBrowsePeriod}
          narrow={props.narrow}
          query={props.browseQuery}
          selectedDateKey={props.selectedDateKey}
          bottomInset={props.browseBottomInset}
          onOpenDay={props.onOpenDay}
          onSelectItem={props.onSelectItem}
        />
      ) : null}
    </View>
  );
}

export function AgendaPage(props: AgendaPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  const pagerScale = () =>
    props.view === "day" || props.view === "week" || props.view === "month";

  const body = (period: AgendaPeriod): JSX.Element => (
    <PeriodBody
      period={period}
      narrow={narrow()}
      monthMode={props.monthMode}
      browseQuery={props.browseQuery}
      selectedDateKey={props.selectedDateKey}
      browseBottomInset={props.browseBottomInset}
      onSelectItem={props.onSelectItem}
      onSelectDay={props.onSelectDay}
      onOpenDay={props.onOpenDay}
      onCreateAt={props.onCreateAt}
      onMonthModeChange={props.onMonthModeChange}
    />
  );

  return (
    <View
      class="flex-col"
      accessibilityLabel="日程"
      style={{
        gap: narrow() ? 12 : 14,
        width: "100%",
        maxWidth: 980,
        marginLeft: "auto",
        marginRight: "auto",
        // 窄屏浏览占满内容区：它自己就是一条虚拟列表，不再套页面滚动。
        ...(narrow() && props.view === "browse"
          ? { flexGrow: 1, minHeight: 0, paddingTop: METRICS.narrowHeadH }
          : {}),
      }}
    >
      {/* 窄屏的周期切换在壳的底部悬浮行里（拇指够得到），页面顶部只留标题与新建；
          桌面内容列偏窄时仍然放在页内，替工具栏分段承担视角切换。 */}
      {props.compact === true && !narrow() ? (
        <PeriodSwitch
          items={AGENDA_DESKTOP_PERIOD_ITEMS}
          view={props.view}
          onViewChange={props.onViewChange}
          onPrev={() => props.onStep(-1)}
          onNext={() => props.onStep(1)}
          onToday={props.onToday}
        />
      ) : null}

      {props.staleLabel ? (
        <View
          accessibilityLiveRegion="polite"
          style={{
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 8,
            backgroundColor: c().warningSoft,
          }}
        >
          <Text style={{ color: c().warningText, fontSize: 12 }}>{props.staleLabel}</Text>
        </View>
      ) : null}

      <If when={narrow() && props.view === "browse"}>
        <View class="flex-col" style={{ gap: 10, flexGrow: 1, minHeight: 0 }}>
          <PeriodHead period={props.browse} narrow={true} />
          <BrowseView
            browse={props.browse}
            narrow={true}
            query={props.browseQuery}
            selectedDateKey={props.selectedDateKey}
            bottomInset={props.browseBottomInset}
            onOpenDay={props.onOpenDay}
            onSelectItem={props.onSelectItem}
          />
        </View>
      </If>

      <If when={!(narrow() && props.view === "browse")}>
        {narrow() && pagerScale() ? (
          <AgendaPager periods={props.periods} onStep={props.onStep} render={body} />
        ) : (
          body(props.periods.current)
        )}
      </If>

      {props.footnote && !(narrow() && props.view === "browse") ? (
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.footnote}</Text>
      ) : null}
    </View>
  );
}

/**
 * 优先级在无障碍标签里的后缀。
 *
 * 只有 high / urgent 才附加：普通与低优先级说出来的话会让每一行都变长，
 * 而读屏用户真正需要被提醒的正是「这条更急」。视觉上对应 `PriorityMark`。
 */
function prioritySuffix(priority: AgendaPriority | undefined): string {
  if (priority === "urgent") {
    return "，优先 紧急";
  }
  if (priority === "high") {
    return "，优先 高";
  }
  return "";
}

/**
 * 优先级圆点。只画 high / urgent。
 *
 * 颜色一律走 `Palette` 令牌（`priorityToneKey` 返回令牌名而不是色值），
 * 否则深浅色切换时这里会第一个不一致。
 */
function PriorityMark(props: { readonly priority: AgendaPriority | undefined }) {
  if (props.priority === undefined || !priorityNeedsMark(props.priority)) {
    return null;
  }
  return (
    <View
      style={{
        width: 5,
        height: 5,
        borderRadius: 3,
        flexShrink: 0,
        // 模块级函数拿不到组件内的 `c()`，直接用导入的 `palette()`。
        backgroundColor: palette()[priorityToneKey(props.priority)],
      }}
    />
  );
}

// 日程主页：展示性时间轴网格；条目位置只由起止分钟换算像素，不改写任何日程数据。
// 样式逐条翻译自 src/theme.css 的 .rein-* 规则（含 @container shell (max-width:820px) 的窄容器覆盖）。
// NSH 没有 CSS 文件、伪元素与 color-mix()，对应位置用 withAlpha() 与显式子视图近似。

import { Text, View } from "nsh";
import type { JSX } from "nsh";
import { TIMELINE_DEFAULTS, hourTickOffset, layoutTimelineBlock, nowLineOffset, timelineHeight } from "../timeline";
import type { TimelineRange } from "../timeline";
import { METRICS, palette, sourceColor, withAlpha } from "../theme";

export type AgendaItemKind = "event" | "occurrence" | "reminder";
export type AgendaItemStatus = "confirmed" | "proposed";

export interface AgendaItemView {
  readonly id: string;
  readonly title: string;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly startLabel: string;
  readonly endLabel: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly kind: AgendaItemKind;
  readonly status?: AgendaItemStatus;
  readonly conflict?: boolean;
  readonly column?: number;
  readonly columns?: number;
  readonly selected?: boolean;
}

export interface AgendaChipView {
  readonly id: string;
  readonly label: string;
  readonly tone?: "danger" | "accent" | "warn";
  readonly sourceId?: string;
}

export interface AgendaWeekDayView {
  readonly id: string;
  readonly dowLabel: string;
  readonly dayLabel: string;
  readonly hasItems: boolean;
  readonly selected?: boolean;
}

export interface AgendaPageProps {
  readonly title: string;
  readonly timezoneLabel: string;
  readonly chips: readonly AgendaChipView[];
  readonly items: readonly AgendaItemView[];
  readonly weekDays?: readonly AgendaWeekDayView[];
  readonly range?: TimelineRange;
  readonly nowMinute?: number;
  readonly emptyHint: string;
  readonly footnote?: string;
  readonly staleLabel?: string;
  /** 手机端顶部的挂件区（宿主提供内容） */
  readonly widgets?: JSX.Element;
  readonly onSelectItem: (id: string) => void;
  readonly onSelectDay?: (id: string) => void;
  /** 窄窗口（< 820pt）：切到 theme.css 里 @container shell 的手机悬浮式度量 */
  readonly narrow?: boolean;
}

const GLASS_BLUR = "saturate(180%) blur(24px)";

/** `.rein-tl__hours span` 的等宽字体栈（原型 --font-mono）。 */
const MONO_FONT = "SF Mono, Cascadia Mono, Consolas, monospace";

/** NSH 的长度只接受 `number | \`${number}%\``，把布局换算出的百分比写成字符串。 */
function percent(value: number): `${number}%` {
  return `${value}%` as `${number}%`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** `.rein-card`：桌面是填充底 + 0.5px 描边，窄容器是玻璃材质。 */
function cardStyle(narrow: boolean) {
  const c = palette();
  return narrow
    ? {
        padding: 14,
        borderRadius: 16,
        backgroundColor: c.glassBg,
        boxShadow: c.hairlineShadow,
        backdropFilter: GLASS_BLUR,
      }
    : {
        padding: 12,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/** `.rein-item .rein-flag`：冲突 / 建议 角标。 */
function ItemFlag(props: {
  readonly tone: "danger" | "accent";
  readonly color: () => string;
  readonly label: string;
  readonly pushRight: boolean;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-row items-center"
      style={{
        height: 14,
        paddingLeft: 5,
        paddingRight: 5,
        borderRadius: 4,
        flexShrink: 0,
        marginLeft: props.pushRight ? "auto" : 0,
        backgroundColor: props.tone === "danger" ? c().danger : props.color(),
      }}
    >
      <Text style={{ color: "#ffffff", fontSize: 9, fontWeight: 600 }}>{props.label}</Text>
    </View>
  );
}

/** `.rein-badge` + `.rein-swatch`：来源 / 冲突 / 建议 胶囊。 */
function AgendaChip(props: { readonly chip: () => AgendaChipView; readonly narrow: () => boolean }) {
  const c = () => palette();
  const chip = () => props.chip();
  const colors = () => {
    const tone = chip().tone;
    if (tone === "danger") return { bg: c().dangerSoft, fg: c().danger };
    if (tone === "accent") return { bg: c().accentSoft, fg: c().accent };
    if (tone === "warn") return { bg: c().warningSoft, fg: c().warning };
    return { bg: c().fill4, fg: c().label2 };
  };
  return (
    <View
      class="flex-row items-center"
      style={{
        height: props.narrow() ? 22 : 16,
        gap: 5,
        paddingLeft: props.narrow() ? 9 : 6,
        paddingRight: props.narrow() ? 9 : 6,
        borderRadius: 999,
        backgroundColor: colors().bg,
      }}
    >
      {chip().sourceId ? (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            flexShrink: 0,
            backgroundColor: sourceColor(chip().sourceId!, c()),
          }}
        />
      ) : null}
      <Text style={{ color: colors().fg, fontSize: props.narrow() ? 12 : 10 }}>{chip().label}</Text>
    </View>
  );
}

/** `.rein-week button`：窄容器顶部的周条。 */
function WeekDay(props: {
  readonly day: () => AgendaWeekDayView;
  readonly onPress: (id: string) => void;
}) {
  const c = () => palette();
  const day = () => props.day();
  const pressed = () => day().selected === true;
  return (
    <View
      role="button"
      accessibilityLabel={`${day().dowLabel} ${day().dayLabel}`}
      accessibilityState={{ pressed: pressed() }}
      onPress={() => props.onPress(day().id)}
      class="flex-col items-center"
      style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        gap: 1,
        paddingTop: 5,
        paddingBottom: 4,
        borderRadius: 7,
        backgroundColor: pressed() ? c().accent : "transparent",
      }}
      hoverStyle={{ backgroundColor: pressed() ? c().accent : c().fill3 }}
    >
      <Text style={{ fontSize: 10, color: pressed() ? c().onAccentMuted : c().label2 }}>
        {day().dowLabel}
      </Text>
      <Text
        style={{
          fontSize: 13,
          fontWeight: 600,
          color: pressed() ? "#ffffff" : c().label1,
          fontVariant: ["tabular-nums"],
        }}
      >
        {day().dayLabel}
      </Text>
      <View
        style={{
          width: 4,
          height: 4,
          borderRadius: 2,
          backgroundColor: pressed() ? "#ffffff" : c().accent,
          visibility: day().hasItems ? "visible" : "hidden",
        }}
      />
    </View>
  );
}

/** `.rein-item`：绝对定位的日程块，颜色按来源取 Kit 的系统色。 */
function TimelineItem(props: {
  readonly item: () => AgendaItemView;
  readonly range: () => TimelineRange;
  readonly narrow: () => boolean;
  readonly onPress: (id: string) => void;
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
      <View
        role="button"
        accessibilityLabel={`${item().title} ${item().startLabel} 到 ${item().endLabel}，来源 ${item().sourceLabel}`}
        accessibilityState={{ selected: selected() }}
        onPress={() => props.onPress(item().id)}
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

/** `.rein-tl`：小时刻度列 + 网格列，网格线用逐小时的 1px 视图代替 repeating-linear-gradient。 */
function Timeline(props: {
  readonly items: readonly AgendaItemView[];
  readonly range: () => TimelineRange;
  readonly narrow: () => boolean;
  readonly nowMinute: () => number | undefined;
  readonly onSelectItem: (id: string) => void;
}) {
  const c = () => palette();
  const range = () => props.range();
  const height = () => timelineHeight(range());
  const hourCount = () => Math.max(0, range().hourEnd - range().hourStart);
  const tickIndexes = () => Array.from({ length: hourCount() + 1 }, (_, index) => index);
  const lineIndexes = () => Array.from({ length: hourCount() }, (_, index) => index);
  const nowTop = () => {
    const minute = props.nowMinute();
    return minute === undefined ? null : nowLineOffset(minute, range());
  };

  return (
    <View
      class="flex-row"
      style={{
        paddingTop: 10,
        borderRadius: props.narrow() ? 16 : METRICS.radiusCard,
        backgroundColor: props.narrow() ? c().glassBg : c().winBg,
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
        <Each of={tickIndexes()}>
          {(index) => (
            <Text
              style={{
                position: "absolute",
                left: 0,
                right: props.narrow() ? 8 : 10,
                // 原型是 transform: translateY(-6px)，这里直接并进 top。
                top: hourTickOffset(index(), range()) - 6,
                textAlign: "right",
                fontFamily: MONO_FONT,
                fontSize: 10,
                color: c().label3,
              }}
            >
              {`${pad2(range().hourStart + index())}:00`}
            </Text>
          )}
        </Each>
      </View>

      <View
        style={{
          position: "relative",
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 0,
          height: height(),
        }}
      >
        <Each of={lineIndexes()}>
          {(index) => (
            <View
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: (index() + 1) * range().hourHeight - 1,
                height: 1,
                backgroundColor: c().gridLine,
              }}
            />
          )}
        </Each>

        <Each of={props.items} key={(item) => item.id}>
          {(item) => (
            <TimelineItem
              item={item}
              range={range}
              narrow={props.narrow}
              onPress={props.onSelectItem}
            />
          )}
        </Each>

        <If when={nowTop() !== null}>
          <View
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: nowTop() ?? 0,
              height: 2,
              backgroundColor: c().danger,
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
        </If>
      </View>
    </View>
  );
}

/** 日程主页：展示性时间轴网格；条目位置只由起止分钟换算像素，不改写任何日程数据。 */
export function AgendaPage(props: AgendaPageProps) {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  const range = () => props.range ?? TIMELINE_DEFAULTS;

  return (
    <View
      class="flex-col"
      accessibilityLabel="日程"
      style={{
        gap: narrow() ? 12 : 14,
        width: "100%",
        maxWidth: 880,
        marginLeft: "auto",
        marginRight: "auto",
      }}
    >
      <If when={narrow() && props.widgets !== undefined}>
        <View style={cardStyle(narrow())}>{props.widgets}</View>
      </If>

      <If when={narrow() && props.weekDays !== undefined}>
        <View
          class="flex-row"
          role="group"
          accessibilityLabel="本周"
          style={{
            gap: 2,
            paddingTop: 2,
            paddingBottom: 4,
          }}
        >
          <Each of={props.weekDays} key={(day) => day.id}>
            {(day) => (
              <WeekDay
                day={day}
                onPress={(id) => props.onSelectDay?.(id)}
              />
            )}
          </Each>
        </View>
      </If>

      <View
        class={narrow() ? "flex-col items-start" : "flex-row items-baseline justify-between flex-wrap"}
        style={{ gap: narrow() ? 2 : 8 }}
      >
        <Text
          style={{
            color: c().label1,
            fontSize: narrow() ? 22 : 20,
            fontWeight: narrow() ? 700 : 600,
            letterSpacing: 0.2,
          }}
        >
          {props.title}
        </Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.timezoneLabel}</Text>
      </View>

      <If when={props.staleLabel}>
        <View
          accessibilityLiveRegion="polite"
          style={{
            marginTop: 10,
            marginLeft: 20,
            marginRight: 20,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 8,
            backgroundColor: c().warningSoft,
          }}
        >
          <Text style={{ color: c().warning, fontSize: 12 }}>{props.staleLabel}</Text>
        </View>
      </If>

      <View class="flex-row flex-wrap" style={{ gap: narrow() ? 8 : 6 }}>
        <Each of={props.chips} key={(chip) => chip.id}>
          {(chip) => <AgendaChip chip={chip} narrow={narrow} />}
        </Each>
      </View>

      <If
        when={props.items.length > 0}
        else={
          <View style={{ paddingTop: narrow() ? 32 : 22, paddingBottom: narrow() ? 32 : 22, paddingLeft: 12, paddingRight: 12 }}>
            <Text style={{ color: c().label2, fontSize: narrow() ? 13 : 12, textAlign: "center" }}>
              {props.emptyHint}
            </Text>
          </View>
        }
      >
        <Timeline
          items={props.items}
          range={range}
          narrow={narrow}
          nowMinute={() => props.nowMinute}
          onSelectItem={props.onSelectItem}
        />
      </If>

      <If when={props.footnote}>
        <Text style={{ color: c().label2, fontSize: 11 }}>{props.footnote}</Text>
      </If>
    </View>
  );
}

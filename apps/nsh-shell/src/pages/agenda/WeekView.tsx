// 周视图：桌面是 7 列时间轴，窄屏是「周条 + 纵向周议程」。
// 只按已投影好的 start/end 分钟画位置；重叠分列由模型层给出的 column/columns 决定。

import { Text, View } from "nsh";
import { TIMELINE_DEFAULTS } from "../../timeline";
import type { TimelineRange } from "../../timeline";
import { focusRing, METRICS, palette, sourceColor, withAlpha } from "../../theme";
import { readableOn } from "../../lib/contrast";
import { MONO_FONT, SourceDot, percent } from "./shared";
import type { AgendaItemView, AgendaWeekDayView, AgendaWeekPeriod } from "./types";

export interface WeekViewProps {
  readonly week: AgendaWeekPeriod;
  readonly narrow: boolean;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}

function itemTop(item: AgendaItemView, range: TimelineRange): number {
  return ((item.startMinute - range.hourStart * 60) / 60) * range.hourHeight;
}

function itemHeight(item: AgendaItemView, range: TimelineRange): number {
  return Math.max(22, ((item.endMinute - item.startMinute) / 60) * range.hourHeight - 2);
}

/** 周列里的事件块：时间让位给标题，最多两行。 */
function WeekBlock(props: {
  readonly item: () => AgendaItemView;
  readonly range: TimelineRange;
  readonly onPress: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const item = () => props.item();
  const tint = () => sourceColor(item().sourceId, c());
  const selected = () => item().selected === true;
  const cols = () => Math.max(1, item().columns ?? 1);
  const col = () => Math.max(0, item().column ?? 0);
  const width = () => 100 / cols();
  const compact = () => itemHeight(item(), props.range) < 40;

  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={`${item().title} ${item().startLabel} 到 ${item().endLabel}，来源 ${item().sourceLabel}`}
      accessibilityState={{ selected: selected() }}
      onPress={() => props.onPress(item().id, item().dateKey)}
      class="flex-col"
      style={{
        position: "absolute",
        top: itemTop(item(), props.range),
        height: itemHeight(item(), props.range),
        left: percent(col() * width()),
        width: percent(width()),
        boxSizing: "border-box",
        paddingLeft: 3,
        paddingRight: 3,
        overflow: "hidden",
      }}
      hoverStyle={{ opacity: 0.86 }}
    >
      <View
        style={{
          flexGrow: 1,
          borderRadius: 5,
          paddingLeft: 5,
          paddingRight: 3,
          paddingTop: compact() ? 1 : 3,
          paddingBottom: 2,
          backgroundColor: selected() ? withAlpha(tint(), 0.22) : withAlpha(tint(), 0.12),
          boxShadow: selected()
            ? `inset 2.5px 0 0 ${tint()}, 0 0 0 1.5px ${tint()}`
            : `inset 2.5px 0 0 ${tint()}, inset 0 0 0 0.5px ${withAlpha(tint(), 0.28)}`,
          overflow: "hidden",
        }}
      >
        <Text
          style={{
            color: c().label1,
            fontSize: 10.5,
            fontWeight: 600,
            lineHeight: 13,
            numberOfLines: compact() ? 1 : 2,
          }}
        >
          {item().title}
        </Text>
      </View>
    </View>
  );
}

/** 桌面周视图：时间列 + 7 个日列 + 全天行。 */
function WeekDesktop(props: WeekViewProps) {
  const c = () => palette();
  const range = TIMELINE_DEFAULTS;
  const height = (range.hourEnd - range.hourStart) * range.hourHeight;
  const hourIndexes = Array.from({ length: range.hourEnd - range.hourStart + 1 }, (_, i) => i);
  const lineIndexes = Array.from({ length: range.hourEnd - range.hourStart }, (_, i) => i);
  const hasAllDay = () => props.week.days.some((day) => day.allDay.length > 0);

  return (
    <View
      class="flex-col"
      style={{
        borderRadius: METRICS.radiusCard,
        backgroundColor: c().panelBg,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
        overflow: "hidden",
      }}
    >
      <View class="flex-row" style={{ borderBottomWidth: 1, borderBottomColor: c().separator }}>
        <View style={{ width: METRICS.timeCol, flexShrink: 0 }} />
        {props.week.days.map((day) => (
          <View focusVisibleStyle={focusRing()}
            role="button"
            accessibilityLabel={`${day.dowLabel} ${day.dayLabel}，${day.count} 项`}
            accessibilityState={{ selected: day.selected }}
            onPress={() => props.onOpenDay(day.dateKey)}
            class="items-center"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: 0,
              paddingTop: 7,
              paddingBottom: 6,
              gap: 1,
              borderRightWidth: 1,
              borderRightColor: c().gridLine,
              backgroundColor: day.today ? c().fill1 : day.selected ? c().fill2 : "transparent",
            }}
            hoverStyle={{ backgroundColor: c().fill3 }}
          >
            <Text style={{ color: c().label2, fontSize: 10 }}>{day.dowLabel}</Text>
            <Text
              style={{
                color: day.today ? c().accentText : c().label1,
                fontSize: 15,
                fontWeight: 600,
                fontVariant: ["tabular-nums"],
              }}
            >
              {day.dayLabel}
            </Text>
          </View>
        ))}
      </View>

      {hasAllDay() ? (
        <View class="flex-row" style={{ borderBottomWidth: 1, borderBottomColor: c().separator }}>
          <View
            class="items-end justify-center"
            style={{ width: METRICS.timeCol, flexShrink: 0, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
          >
            <Text style={{ color: c().label2, fontSize: 11 }}>全天</Text>
          </View>
          {props.week.days.map((day) => (
            <View
              class="flex-col"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                gap: 3,
                padding: 5,
                borderRightWidth: 1,
                borderRightColor: c().gridLine,
              }}
            >
              {day.allDay.map((item) => (
                <View focusVisibleStyle={focusRing()}
                  role="button"
                  accessibilityLabel={`${item.title}，全天，来源 ${item.sourceLabel}`}
                  onPress={() => props.onSelectItem(item.id, item.dateKey)}
                  class="flex-row items-center"
                  style={{
                    gap: 4,
                    minWidth: 0,
                    paddingLeft: 5,
                    paddingRight: 5,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderRadius: 4,
                    backgroundColor: withAlpha(sourceColor(item.sourceId, c()), 0.12),
                  }}
                  hoverStyle={{ backgroundColor: withAlpha(sourceColor(item.sourceId, c()), 0.2) }}
                >
                  <SourceDot sourceId={item.sourceId} size={4} />
                  <Text
                    class="truncate"
                    style={{ color: c().label1, fontSize: 10, minWidth: 0, flexGrow: 1 }}
                  >
                    {item.title}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      ) : null}

      <View class="flex-row" style={{ minHeight: 0 }}>
        <View
          style={{
            position: "relative",
            width: METRICS.timeCol,
            flexShrink: 0,
            height,
            borderRightWidth: 1,
            borderRightColor: c().gridLineStrong,
            paddingTop: 10,
            boxSizing: "border-box",
          }}
        >
          {hourIndexes.map((index) => (
            <Text
              style={{
                position: "absolute",
                left: 0,
                right: 10,
                top: 10 + index * range.hourHeight - 6,
                textAlign: "right",
                fontFamily: MONO_FONT,
                fontSize: 10,
                color: c().label3,
              }}
            >
              {`${String(range.hourStart + index).padStart(2, "0")}:00`}
            </Text>
          ))}
        </View>

        <View class="flex-row" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, paddingTop: 10, height: height + 10 }}>
          {props.week.days.map((day) => (
            <View
              style={{
                position: "relative",
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                height,
                borderRightWidth: 1,
                borderRightColor: c().gridLine,
                backgroundColor: day.today ? c().fill1 : "transparent",
              }}
            >
              {lineIndexes.map((index) => (
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    top: (index + 1) * range.hourHeight - 1,
                    height: 1,
                    backgroundColor: c().gridLine,
                  }}
                />
              ))}
              {day.timed.map((item) => (
                <WeekBlock item={() => item} range={range} onPress={props.onSelectItem} />
              ))}
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

/** 窄屏周条：7 天，当前日强调。 */
function WeekStrip(props: WeekViewProps) {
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
      {props.week.days.map((day) => (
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
          <Text
            style={{
              color: day.selected ? c().onAccentMuted : c().label2,
              fontSize: 10,
            }}
          >
            {day.today ? "今天" : day.dowLabel}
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
              visibility: day.count > 0 ? "visible" : "hidden",
            }}
          />
        </View>
      ))}
    </View>
  );
}

/** 周议程里的一行：时间 + 来源色条 + 标题/来源。 */
function WeekRow(props: {
  readonly item: AgendaItemView;
  readonly onPress: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const tint = sourceColor(props.item.sourceId, c());
  return (
    <View hitSlop={4} focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={`${props.item.title} ${props.item.startLabel} 到 ${props.item.endLabel}`}
      onPress={() => props.onPress(props.item.id, props.item.dateKey)}
      class="flex-row"
      style={{
        gap: 8,
        paddingTop: 5,
        paddingBottom: 5,
        paddingLeft: 2,
        paddingRight: 2,
        borderRadius: 8,
        minWidth: 0,
      }}
      hoverStyle={{ backgroundColor: c().fill3 }}
    >
      <Text
        style={{
          width: 36,
          flexShrink: 0,
          color: c().label2,
          fontSize: 10,
          fontVariant: ["tabular-nums"],
          paddingTop: 2,
        }}
      >
        {props.item.startLabel}
      </Text>
      <View style={{ width: 3, flexShrink: 0, borderRadius: 2, backgroundColor: tint }} />
      <View class="flex-col" style={{ gap: 1, minWidth: 0, flexGrow: 1 }}>
        <View class="flex-row items-center" style={{ gap: 6, minWidth: 0 }}>
          <Text class="truncate" style={{ color: c().label1, fontSize: 13, fontWeight: 500, minWidth: 0 }}>
            {props.item.title}
          </Text>
          {props.item.conflict ? (
            <View style={{ paddingLeft: 5, paddingRight: 5, borderRadius: 4, backgroundColor: c().danger }}>
              <Text style={{ color: c().dangerContrast, fontSize: 9, fontWeight: 600 }}>冲突</Text>
            </View>
          ) : null}
          {props.item.status === "proposed" ? (
            <View style={{ paddingLeft: 5, paddingRight: 5, borderRadius: 4, backgroundColor: tint }}>
              <Text style={{ color: readableOn(tint), fontSize: 9, fontWeight: 600 }}>建议</Text>
            </View>
          ) : null}
        </View>
        <Text style={{ color: c().label2, fontSize: 10.5 }}>
          {`${props.item.startLabel}–${props.item.endLabel} · ${props.item.sourceLabel}`}
        </Text>
      </View>
    </View>
  );
}

/** 窄屏周议程：7 个按日分组的小节。 */
function WeekAgenda(props: WeekViewProps) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      {props.week.days.map((day) =>
        day.count === 0 ? null : (
          <View
            class="flex-col"
            style={{
              borderRadius: METRICS.cardRadiusNarrow,
              backgroundColor: c().panelBg,
              boxShadow: `0 0 0 0.5px ${c().separator}`,
              overflow: "hidden",
            }}
          >
            <View
              class="flex-row items-baseline"
              style={{
                gap: 7,
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 9,
                paddingBottom: 5,
                backgroundColor: day.selected ? c().accentSoft : day.today ? c().fill1 : "transparent",
                borderBottomWidth: 1,
                borderBottomColor: c().separator,
              }}
            >
              <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600, fontVariant: ["tabular-nums"] }}>
                {`${Number(day.dateKey.slice(5, 7))}月${Number(day.dateKey.slice(8, 10))}日`}
              </Text>
              <Text style={{ color: c().label2, fontSize: 11 }}>
                {`${day.dowLabel}${day.today ? " · 今天" : ""}`}
              </Text>
              <Text style={{ marginLeft: "auto", color: c().label2, fontSize: 10 }}>{`${day.count} 项`}</Text>
            </View>
            <View class="flex-col" style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 7 }}>
              {day.allDay.length > 0 ? (
                <View class="flex-row flex-wrap" style={{ gap: 5, paddingBottom: 4 }}>
                  {day.allDay.map((item) => (
                    <View hitSlop={11} focusVisibleStyle={focusRing()}
                      role="button"
                      onPress={() => props.onSelectItem(item.id, item.dateKey)}
                      class="flex-row items-center"
                      style={{
                        gap: 4,
                        height: 22,
                        paddingLeft: 8,
                        paddingRight: 8,
                        borderRadius: 999,
                        backgroundColor: withAlpha(sourceColor(item.sourceId, c()), 0.13),
                      }}
                    >
                      <SourceDot sourceId={item.sourceId} size={4} />
                      <Text style={{ color: c().label1, fontSize: 11 }}>{item.title}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {day.timed.map((item) => (
                <WeekRow item={item} onPress={props.onSelectItem} />
              ))}
            </View>
          </View>
        ),
      )}
    </View>
  );
}

export function WeekView(props: WeekViewProps) {
  if (props.narrow) {
    return (
      <View class="flex-col" style={{ gap: 10 }}>
        <WeekStrip {...props} />
        <WeekAgenda {...props} />
      </View>
    );
  }
  return <WeekDesktop {...props} />;
}

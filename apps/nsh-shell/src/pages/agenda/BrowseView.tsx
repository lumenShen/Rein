// 浏览视图：从锚点日期起 10 天，列表 / 卡片两种布局。
// 卡片是横向滚动流，列表按日分组；两者共用同一份 AgendaBrowseDayView。

import { Scroll, Text, View } from "nsh";
import { palette, sourceColor, withAlpha } from "../../theme";
import { EmptyHint, PillButton, SourceDot } from "./shared";
import type {
  AgendaBrowseDayView,
  AgendaBrowseLayout,
  AgendaBrowsePeriod,
  AgendaItemView,
} from "./types";

export interface BrowseViewProps {
  readonly browse: AgendaBrowsePeriod;
  readonly layout: AgendaBrowseLayout;
  readonly narrow: boolean;
  readonly onLayoutChange: (layout: AgendaBrowseLayout) => void;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}

function dayTitle(day: AgendaBrowseDayView): string {
  return `${Number(day.dateKey.slice(5, 7))}月${Number(day.dateKey.slice(8, 10))}日`;
}

function BrowseRow(props: {
  readonly item: AgendaItemView;
  readonly onPress: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const tint = sourceColor(props.item.sourceId, c());
  return (
    <View
      role="button"
      accessibilityLabel={`${props.item.title} ${props.item.startLabel} 到 ${props.item.endLabel}`}
      onPress={() => props.onPress(props.item.id, props.item.dateKey)}
      class="flex-row"
      style={{
        gap: 8,
        paddingTop: 5,
        paddingBottom: 5,
        paddingLeft: 4,
        paddingRight: 4,
        borderRadius: 8,
        minWidth: 0,
      }}
      hoverStyle={{ backgroundColor: c().fill3 }}
    >
      <Text
        style={{
          width: 38,
          flexShrink: 0,
          color: c().label2,
          fontSize: 10,
          fontVariant: ["tabular-nums"],
          paddingTop: 2,
        }}
      >
        {props.item.allDay ? "全天" : props.item.startLabel}
      </Text>
      <View style={{ width: 3, flexShrink: 0, borderRadius: 2, backgroundColor: tint }} />
      <View class="flex-row items-center" style={{ gap: 6, minWidth: 0, flexGrow: 1 }}>
        <Text class="truncate" style={{ color: c().label1, fontSize: 12.5, minWidth: 0, flexGrow: 1 }}>
          {props.item.title}
        </Text>
        {props.item.status === "proposed" ? (
          <View style={{ paddingLeft: 5, paddingRight: 5, borderRadius: 4, backgroundColor: tint }}>
            <Text style={{ color: "#ffffff", fontSize: 9, fontWeight: 600 }}>建议</Text>
          </View>
        ) : null}
        <Text style={{ color: c().label2, fontSize: 10, flexShrink: 0 }}>{props.item.sourceLabel}</Text>
      </View>
    </View>
  );
}

function DayHeader(props: {
  readonly day: AgendaBrowseDayView;
  readonly narrow: boolean;
  readonly onOpenDay: (dateKey: string) => void;
}) {
  const c = () => palette();
  return (
    <View
      class="flex-row items-baseline"
      style={{
        gap: 7,
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 9,
        paddingBottom: 6,
        borderBottomWidth: 1,
        borderBottomColor: c().separator,
        backgroundColor: props.day.selected ? c().accentSoft : props.day.today ? c().fill1 : c().fill1,
      }}
    >
      <Text style={{ color: c().label1, fontSize: 13, fontWeight: 600, fontVariant: ["tabular-nums"] }}>
        {dayTitle(props.day)}
      </Text>
      <Text style={{ color: c().label2, fontSize: 11 }}>
        {`${props.day.caption}${props.day.today ? " · 今天" : ""}`}
      </Text>
      <Text style={{ marginLeft: "auto", color: c().label2, fontSize: 10 }}>{`${props.day.count} 项`}</Text>
      <View
        role="button"
        onPress={() => props.onOpenDay(props.day.dateKey)}
        style={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2, borderRadius: 10, backgroundColor: c().fill3 }}
        hoverStyle={{ backgroundColor: c().fill4 }}
      >
        <Text style={{ color: c().label1, fontSize: 10 }}>打开</Text>
      </View>
    </View>
  );
}

function BrowseList(props: BrowseViewProps) {
  const c = () => palette();
  const days = () => props.browse.days.filter((day) => day.count > 0);
  if (days().length === 0) {
    return <EmptyHint text="未来 10 天没有安排。" narrow={props.narrow} />;
  }
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      {days().map((day) => (
        <View
          class="flex-col"
          style={{
            borderRadius: 14,
            backgroundColor: c().panelBg,
            boxShadow: `0 0 0 0.5px ${c().separator}`,
            overflow: "hidden",
          }}
        >
          <DayHeader day={day} narrow={props.narrow} onOpenDay={props.onOpenDay} />
          <View class="flex-col" style={{ paddingLeft: 10, paddingRight: 10, paddingTop: 5, paddingBottom: 6 }}>
            {day.allDay.map((item) => (
              <BrowseRow item={item} onPress={props.onSelectItem} />
            ))}
            {day.items.map((item) => (
              <BrowseRow item={item} onPress={props.onSelectItem} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

function BrowseCard(props: {
  readonly day: AgendaBrowseDayView;
  readonly narrow: boolean;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
}) {
  const c = () => palette();
  const visible = () => [...props.day.allDay, ...props.day.items].slice(0, 4);
  const more = () => Math.max(0, props.day.count - visible().length);
  return (
    <View
      class="flex-col"
      style={{
        width: props.narrow ? 286 : 340,
        flexShrink: 0,
        borderRadius: 16,
        backgroundColor: c().panelBg,
        boxShadow: `0 0 0 0.5px ${c().separator}`,
        overflow: "hidden",
      }}
    >
      <View
        class="flex-row items-baseline"
        style={{
          gap: 6,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 11,
          paddingBottom: 8,
          backgroundColor: props.day.selected ? c().accentSoft : props.day.today ? withAlpha(c().accent, 0.06) : c().fill1,
          borderBottomWidth: 1,
          borderBottomColor: c().separator,
        }}
      >
        <Text style={{ color: c().label1, fontSize: 15, fontWeight: 600, fontVariant: ["tabular-nums"] }}>
          {dayTitle(props.day)}
        </Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          {`${props.day.caption}${props.day.today ? " · 今天" : ""}`}
        </Text>
        <Text style={{ marginLeft: "auto", color: c().label2, fontSize: 10 }}>{`${props.day.count} 项`}</Text>
      </View>

      <View class="flex-col" style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 7, paddingBottom: 9, gap: 4 }}>
        {visible().length === 0 ? (
          <Text style={{ color: c().label3, fontSize: 12, paddingTop: 8, paddingBottom: 8 }}>没有事项</Text>
        ) : (
          visible().map((item) => (
            <View
              role="button"
              onPress={() => props.onSelectItem(item.id, item.dateKey)}
              class="flex-row items-center"
              style={{
                gap: 6,
                minWidth: 0,
                paddingTop: 4,
                paddingBottom: 4,
                paddingLeft: 5,
                paddingRight: 5,
                borderRadius: 6,
                backgroundColor: withAlpha(sourceColor(item.sourceId, c()), 0.07),
              }}
              hoverStyle={{ backgroundColor: withAlpha(sourceColor(item.sourceId, c()), 0.14) }}
            >
              <SourceDot sourceId={item.sourceId} size={5} />
              <Text class="truncate" style={{ color: c().label1, fontSize: 12, minWidth: 0, flexGrow: 1 }}>
                {item.title}
              </Text>
              <Text style={{ color: c().label2, fontSize: 9.5, flexShrink: 0 }}>
                {item.allDay ? "全天" : item.startLabel}
              </Text>
            </View>
          ))
        )}
        {more() > 0 ? (
          <Text style={{ color: c().label3, fontSize: 10, paddingTop: 2 }}>{`还有 ${more()} 项`}</Text>
        ) : null}
      </View>

      <View
        role="button"
        onPress={() => props.onOpenDay(props.day.dateKey)}
        class="items-center"
        style={{
          marginTop: "auto",
          paddingTop: 7,
          paddingBottom: 8,
          borderTopWidth: 1,
          borderTopColor: c().separator,
        }}
        hoverStyle={{ backgroundColor: c().fill3 }}
      >
        <Text style={{ color: c().accent, fontSize: 11, fontWeight: 500 }}>打开当天</Text>
      </View>
    </View>
  );
}

export function BrowseView(props: BrowseViewProps) {
  const c = () => palette();
  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <View class="flex-row items-center" style={{ marginLeft: "auto", gap: 2, padding: 2, borderRadius: 8, backgroundColor: c().fill3 }}>
          <PillButton
            label="列表"
            active={props.layout === "list"}
            narrow={props.narrow}
            onPress={() => props.onLayoutChange("list")}
          />
          <PillButton
            label="卡片"
            active={props.layout === "card"}
            narrow={props.narrow}
            onPress={() => props.onLayoutChange("card")}
          />
        </View>
      </View>

      {props.layout === "card" ? (
        <Scroll
          horizontal
          scrollbar={false}
          contentStyle={{
            flexDirection: "row",
            gap: 12,
            paddingLeft: props.narrow ? 2 : 0,
            paddingRight: props.narrow ? 2 : 0,
            paddingBottom: 2,
          }}
        >
          {props.browse.days.map((day) => (
            <BrowseCard
              day={day}
              narrow={props.narrow}
              onOpenDay={props.onOpenDay}
              onSelectItem={props.onSelectItem}
            />
          ))}
        </Scroll>
      ) : (
        <BrowseList {...props} />
      )}
    </View>
  );
}

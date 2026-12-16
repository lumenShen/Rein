// 月视图：固定 6×7 月格 + 列表 / 时间线 / 进度 / 趋势四种显示方式。
// 四种方式只换格子内部的画法，数据仍然来自同一份 AgendaMonthCellView。

import { Canvas, Text, View } from "nsh";
import { focusRing, METRICS, palette, withAlpha } from "../../theme";
import type { Palette } from "../../theme";
import { Icon } from "../../components/Icon";
import { AgendaChip, EmptyHint, PillButton, SourceDot, percent } from "./shared";
import type {
  AgendaItemView,
  AgendaMonthCellView,
  AgendaMonthMode,
  AgendaMonthPeriod,
} from "./types";

export interface MonthViewProps {
  readonly month: AgendaMonthPeriod;
  readonly mode: AgendaMonthMode;
  readonly narrow: boolean;
  readonly onModeChange: (mode: AgendaMonthMode) => void;
  readonly onSelectDay: (dateKey: string) => void;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
  /** 选中日为空时给一条「新建日程」的入口。 */
  readonly onCreateAt?: (dateKey: string, startMinute: number) => void;
}

const MODE_LABEL: Record<AgendaMonthMode, string> = {
  list: "列表",
  timeline: "时间线",
  progress: "进度",
  trend: "趋势",
};

const MODE_ORDER: readonly AgendaMonthMode[] = ["list", "timeline", "progress", "trend"];

function monthDayLabel(dateKey: string): string {
  return `${Number(dateKey.slice(5, 7))}月${Number(dateKey.slice(8, 10))}日`;
}

/** 7 点折线：把所属周的完成数归一化到格子宽度。 */
function TrendLine(props: {
  readonly values: readonly number[];
  readonly sourceId?: string;
  readonly height: number;
  readonly active: boolean;
}) {
  const c = () => palette();
  return (
    <Canvas
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: "100%", height: props.height }}
      draw={(cx, size) => {
        const max = Math.max(1, ...props.values);
        const step = props.values.length > 1 ? size.width / (props.values.length - 1) : size.width;
        const color = props.sourceId
          ? sourceColorSafe(props.sourceId, c())
          : c().accent;
        cx.strokeStyle = withAlpha(color, props.active ? 0.9 : 0.45);
        cx.lineWidth = 1.2;
        cx.lineJoin = "round";
        cx.lineCap = "round";
        cx.beginPath();
        props.values.forEach((value, index) => {
          const x = index * step;
          const y = size.height - (value / max) * (size.height - 2) - 1;
          if (index === 0) cx.moveTo(x, y);
          else cx.lineTo(x, y);
        });
        cx.stroke();
      }}
    />
  );
}

function sourceColorSafe(sourceId: string, c: Palette): string {
  const map: Record<string, string> = {
    "rein.timetable": c.srcTimetable,
    "rein.agenda": c.srcAgenda,
    "rein.fitness": c.srcFitness,
    "rein.nutrition": c.srcNutrition,
  };
  return map[sourceId] ?? c.accent;
}

function MonthCell(props: {
  readonly cell: AgendaMonthCellView;
  readonly mode: AgendaMonthMode;
  readonly narrow: boolean;
  readonly rowHeight: number;
  readonly onPress: (dateKey: string) => void;
}) {
  const c = () => palette();
  const cell = () => props.cell;
  const active = () => cell().today || cell().selected;
  const dots = () => cell().dots;
  const visibleDots = () => (props.narrow ? 3 : 4);

  const cellBackground = () => {
    if (cell().selected) return c().fill2;
    if (cell().today) return withAlpha(c().accent, 0.06);
    if (!cell().inMonth) return c().fill1;
    return "transparent";
  };

  return (
    <View focusVisibleStyle={focusRing()}
      role="button"
      accessibilityLabel={`${monthDayLabel(cell().dateKey)}，${cell().count} 项`}
      accessibilityState={{ selected: cell().selected }}
      onPress={() => props.onPress(cell().dateKey)}
      class="flex-col"
      style={{
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: 0,
        height: props.rowHeight,
        boxSizing: "border-box",
        gap: 3,
        paddingTop: props.narrow ? 4 : 6,
        paddingLeft: props.narrow ? 3 : 6,
        paddingRight: props.narrow ? 3 : 6,
        paddingBottom: props.narrow ? 3 : 7,
        borderRightWidth: 1,
        borderBottomWidth: 1,
        borderRightColor: c().gridLine,
        borderBottomColor: c().gridLine,
        backgroundColor: cellBackground(),
        boxShadow: cell().selected ? `inset 0 0 0 1.5px ${c().accent}` : undefined,
        overflow: "hidden",
      }}
      hoverStyle={{ backgroundColor: cell().selected ? c().fill2 : c().fill3 }}
    >
      <View class="flex-row items-center" style={{ gap: 4, minWidth: 0 }}>
        <Text
          style={{
            color: cell().today ? c().accentText : cell().inMonth ? c().label1 : c().label3,
            fontSize: props.narrow ? 11 : 12,
            fontWeight: cell().today ? 700 : 500,
            fontVariant: ["tabular-nums"],
          }}
        >
          {cell().day}
        </Text>
        {cell().count > 0 && props.narrow ? (
          <Text style={{ marginLeft: "auto", color: c().label3, fontSize: 10.5 }}>{cell().count}</Text>
        ) : null}
      </View>

      {props.mode === "list" ? (
        props.narrow ? (
          <View class="flex-row flex-wrap" style={{ gap: 3, paddingTop: 1 }}>
            {dots()
              .slice(0, visibleDots())
              .map((dot) => (
                <View
                  style={{
                    width: 4,
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: dot.completed
                      ? withAlpha(sourceColorSafe(dot.sourceId, c()), 0.4)
                      : sourceColorSafe(dot.sourceId, c()),
                  }}
                />
              ))}
            {cell().more > 0 ? (
              <Text style={{ color: c().label3, fontSize: 10, lineHeight: 10 }}>+</Text>
            ) : null}
          </View>
        ) : (
          <View class="flex-col" style={{ gap: 3, minWidth: 0 }}>
            {cell()
              .items.slice(0, 3)
              .map((item) => (
                <View
                  class="flex-row items-center"
                  style={{
                    gap: 4,
                    minWidth: 0,
                    height: 16,
                    paddingLeft: 4,
                    paddingRight: 4,
                    borderRadius: 4,
                    backgroundColor: withAlpha(sourceColorSafe(item.sourceId, c()), 0.1),
                  }}
                >
                  <SourceDot sourceId={item.sourceId} size={4} />
                  <Text class="truncate" style={{ color: c().label1, fontSize: 10.5, minWidth: 0, flexGrow: 1 }}>
                    {item.title}
                  </Text>
                </View>
              ))}
            {cell().more > 0 ? (
              <Text style={{ color: c().label3, fontSize: 10.5, paddingLeft: 3 }}>{`还有 ${cell().more} 项`}</Text>
            ) : null}
          </View>
        )
      ) : null}

      {props.mode === "timeline" ? (
        <View class="flex-col" style={{ gap: 3, paddingTop: 2 }}>
          {cell()
            .segments.slice(0, props.narrow ? 3 : 4)
            .map((segment) => (
              <View
                style={{
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: withAlpha(
                    sourceColorSafe(segment.sourceId, c()),
                    segment.completed ? 0.35 : 0.85,
                  ),
                }}
              />
            ))}
          {cell().count === 0 ? <View style={{ height: 4 }} /> : null}
        </View>
      ) : null}

      {props.mode === "progress" ? (
        <View class="flex-col" style={{ gap: 3, paddingTop: 1 }}>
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
                width: percent(Math.max(0, Math.min(100, cell().percent))),
                height: 4,
                borderRadius: 2,
                backgroundColor: cell().percent >= 100 ? c().success : c().accent,
              }}
            />
          </View>
          <Text
            style={{
              color: cell().count > 0 ? c().label2 : c().label3,
              fontSize: props.narrow ? 10 : 10.5,
              fontVariant: ["tabular-nums"],
            }}
          >
            {cell().count > 0 ? `${cell().done}/${cell().count}` : "—"}
          </Text>
        </View>
      ) : null}

      {props.mode === "trend" ? (
        <View style={{ paddingTop: 1 }}>
          <TrendLine
            values={cell().weeklyDoneCounts}
            height={props.narrow ? 15 : 22}
            active={active()}
          />
        </View>
      ) : null}
    </View>
  );
}

/** 窄屏选中日议程：月格下面的一段可操作列表。 */
function MonthDayAgenda(props: {
  readonly cell: AgendaMonthCellView;
  readonly narrow: boolean;
  readonly onOpenDay: (dateKey: string) => void;
  readonly onSelectItem: (id: string, dateKey: string) => void;
  readonly onCreateAt?: (dateKey: string, startMinute: number) => void;
}) {
  const c = () => palette();
  const allDay = () => props.cell.items.filter((item) => item.allDay === true);
  const timed = () => props.cell.items.filter((item) => item.allDay !== true);

  return (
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
        class="flex-row items-center"
        style={{
          gap: 7,
          paddingLeft: 12,
          paddingRight: 10,
          paddingTop: 10,
          paddingBottom: 8,
          borderBottomWidth: 1,
          borderBottomColor: c().separator,
        }}
      >
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
          {monthDayLabel(props.cell.dateKey)}
        </Text>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          {`${props.cell.count} 项${props.cell.count > 0 ? ` · 完成 ${props.cell.done}` : ""}`}
        </Text>
        <View hitSlop={10} focusVisibleStyle={focusRing()}
          role="button"
          onPress={() => props.onOpenDay(props.cell.dateKey)}
          class="items-center justify-center"
          style={{
            marginLeft: "auto",
            height: 24,
            paddingLeft: 10,
            paddingRight: 10,
            borderRadius: 12,
            backgroundColor: c().accentSoft,
          }}
        >
          <Text style={{ color: c().accentText, fontSize: 11, fontWeight: 500 }}>查看当天</Text>
        </View>
      </View>

      {props.cell.count === 0 ? (
        <View class="flex-col" style={{ gap: 8, paddingBottom: 10 }}>
          <EmptyHint text="这一天没有安排。" narrow={props.narrow} />
          <If when={props.onCreateAt !== undefined}>
            <View hitSlop={4} focusVisibleStyle={focusRing()}
              role="button"
              accessibilityLabel={`在 ${monthDayLabel(props.cell.dateKey)} 新建日程`}
              onPress={() => props.onCreateAt?.(props.cell.dateKey, 9 * 60)}
              class="flex-row items-center justify-center"
              style={{
                marginLeft: 12,
                marginRight: 12,
                height: 36,
                gap: 4,
                borderRadius: 10,
                backgroundColor: c().accentSoft,
              }}
              activeStyle={{ opacity: 0.6 }}
            >
              <Icon name="plus" size={12} color={c().accent} />
              <Text style={{ color: c().accentText, fontSize: 13, fontWeight: 600 }}>在这天新建</Text>
            </View>
          </If>
        </View>
      ) : (
        <View class="flex-col" style={{ paddingLeft: 12, paddingRight: 12, paddingTop: 7, paddingBottom: 9 }}>
          {allDay().length > 0 ? (
            <View class="flex-row flex-wrap" style={{ gap: 5, paddingBottom: 5 }}>
              {allDay().map((item) => (
                <AgendaChip
                  chip={() => ({
                    id: item.id,
                    label: item.title,
                    sourceId: item.sourceId,
                  })}
                  narrow={() => props.narrow}
                  onPress={() => props.onSelectItem(item.id, item.dateKey)}
                />
              ))}
            </View>
          ) : null}
          {timed().map((item) => (
            <View hitSlop={4} focusVisibleStyle={focusRing()}
              role="button"
              onPress={() => props.onSelectItem(item.id, item.dateKey)}
              class="flex-row"
              style={{ gap: 8, paddingTop: 5, paddingBottom: 5, minWidth: 0, borderRadius: 8 }}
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
                {item.startLabel}
              </Text>
              <View
                style={{
                  width: 3,
                  flexShrink: 0,
                  borderRadius: 2,
                  backgroundColor: sourceColorSafe(item.sourceId, c()),
                }}
              />
              <View class="flex-col" style={{ gap: 1, minWidth: 0 }}>
                <Text class="truncate" style={{ color: c().label1, fontSize: 13, fontWeight: 500 }}>
                  {item.title}
                </Text>
                <Text style={{ color: c().label2, fontSize: 10.5 }}>
                  {`${item.startLabel}–${item.endLabel} · ${item.sourceLabel}`}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

export function MonthView(props: MonthViewProps) {
  const c = () => palette();
  const narrow = () => props.narrow;
  const rowHeight = () => (narrow() ? 56 : 96);
  const selectedCell = () => {
    const cells = props.month.weeks.flat();
    return cells.find((cell) => cell.selected) ?? cells.find((cell) => cell.today) ?? cells[0];
  };
  const handleCell = (dateKey: string) => {
    if (narrow()) props.onSelectDay(dateKey);
    else props.onOpenDay(dateKey);
  };

  return (
    <View class="flex-col" style={{ gap: 10 }}>
      <View class="flex-row items-center" style={{ gap: 8, flexWrap: "wrap" }}>
        <View
          class="flex-row items-center"
          role="group"
          accessibilityLabel="月历显示方式"
          style={{
            gap: 2,
            padding: 2,
            borderRadius: 8,
            backgroundColor: c().fill3,
          }}
        >
          {MODE_ORDER.map((mode) => (
            <PillButton
              label={MODE_LABEL[mode]}
              active={props.mode === mode}
              narrow={narrow()}
              onPress={() => props.onModeChange(mode)}
            />
          ))}
        </View>
        <Text style={{ color: c().label2, fontSize: 11 }}>
          {`本月 ${props.month.count} 项 · 完成 ${props.month.done}`}
        </Text>
      </View>

      <View
        style={{
          borderRadius: METRICS.cardRadiusNarrow,
          backgroundColor: c().panelBg,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
          overflow: "hidden",
        }}
      >
        <View
          class="flex-row"
          style={{ borderBottomWidth: 1, borderBottomColor: c().separator, backgroundColor: c().fill1 }}
        >
          {["周一", "周二", "周三", "周四", "周五", "周六", "周日"].map((label) => (
            <View
              class="items-center"
              style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, paddingTop: 7, paddingBottom: 5 }}
            >
              <Text style={{ color: c().label2, fontSize: narrow() ? 9.5 : 10.5 }}>{label}</Text>
            </View>
          ))}
        </View>

        {props.month.weeks.map((week) => (
          <View class="flex-row">
            {week.map((cell) => (
              <MonthCell
                cell={cell}
                mode={props.mode}
                narrow={narrow()}
                rowHeight={rowHeight()}
                onPress={handleCell}
              />
            ))}
          </View>
        ))}
      </View>

      {narrow() && selectedCell() ? (
        <MonthDayAgenda
          cell={selectedCell()!}
          narrow={narrow()}
          onOpenDay={props.onOpenDay}
          onSelectItem={props.onSelectItem}
          onCreateAt={props.onCreateAt}
        />
      ) : null}

      {narrow() ? (
        <Text style={{ color: c().label3, fontSize: 10.5, paddingLeft: 4 }}>
          点月格选中日期；「查看当天」进入日视图。
        </Text>
      ) : null}
    </View>
  );
}

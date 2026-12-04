// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的视图模型：不 import 任何 NSH 模块，
// 不做时区换算、重复规则展开或数据访问；条目的起止分钟与来源由宿主投影后传入。

import { TIMELINE_DEFAULTS, hourTickOffset, layoutTimelineBlock, nowLineOffset, timelineHeight } from "../timeline";
import type { TimelineRange } from "../timeline";
import type { SlotNode } from "../slot";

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
  readonly widgets?: SlotNode;
  readonly onSelectItem: (id: string) => void;
  readonly onSelectDay?: (id: string) => void;
}

/** 日程主页：展示性时间轴网格；条目位置只由起止分钟换算像素，不改写任何日程数据。 */
export function AgendaPage(props: AgendaPageProps) {
  const range = props.range ?? TIMELINE_DEFAULTS;
  const height = timelineHeight(range);
  const hours = Array.from({ length: range.hourEnd - range.hourStart + 1 }, (_, index) => (
    <span key={index} style={{ top: `${hourTickOffset(index, range)}px` }}>
      {String(range.hourStart + index).padStart(2, "0")}:00
    </span>
  ));
  const nowTop = props.nowMinute === undefined ? null : nowLineOffset(props.nowMinute, range);

  return (
    <section className="rein-page" data-page="agenda" aria-label="日程">
      {props.widgets ? <div className="rein-mobile-only rein-card">{props.widgets}</div> : null}
      {props.weekDays ? (
        <div className="rein-mobile-only rein-week" role="group" aria-label="本周">
          {props.weekDays.map((day) => (
            <button
              key={day.id}
              type="button"
              aria-pressed={day.selected}
              aria-label={`${day.dowLabel} ${day.dayLabel}`}
              onClick={() => props.onSelectDay?.(day.id)}
            >
              <span className="rein-dow">{day.dowLabel}</span>
              <span className="rein-num">{day.dayLabel}</span>
              <span className="rein-mark" data-has={day.hasItems} />
            </button>
          ))}
        </div>
      ) : null}

      <div className="rein-page-head">
        <h1>{props.title}</h1>
        <span className="rein-muted rein-small">{props.timezoneLabel}</span>
      </div>

      {props.staleLabel ? (
        <p className="rein-banner" role="status">
          {props.staleLabel}
        </p>
      ) : null}

      <div className="rein-chips">
        {props.chips.map((chip) => (
          <span className="rein-badge" data-tone={chip.tone} data-src={chip.sourceId} key={chip.id}>
            {chip.sourceId ? <span className="rein-swatch" /> : null}
            {chip.label}
          </span>
        ))}
      </div>

      {props.items.length === 0 ? (
        <div className="rein-empty">{props.emptyHint}</div>
      ) : (
        <div className="rein-tl">
          <div className="rein-tl__hours" style={{ height: `${height}px` }}>
            {hours}
          </div>
          <div className="rein-tl__grid" style={{ height: `${height}px` }}>
            {props.items.map((item) => {
              const layout = layoutTimelineBlock(item, range);
              const flags = (
                <>
                  {item.conflict ? (
                    <span className="rein-flag" data-tone="danger">
                      冲突
                    </span>
                  ) : null}
                  {item.status === "proposed" ? (
                    <span className="rein-flag" data-tone="accent">
                      建议
                    </span>
                  ) : null}
                </>
              );
              const time = (
                <span className="rein-time">
                  {item.startLabel}–{item.endLabel}
                </span>
              );
              return (
                <button
                  key={item.id}
                  type="button"
                  className="rein-item"
                  data-src={item.sourceId}
                  data-status={item.status}
                  data-kind={item.kind}
                  data-compact={layout.compact ? "true" : undefined}
                  data-selected={item.selected ? "true" : undefined}
                  style={{
                    top: `${layout.top}px`,
                    height: `${layout.height}px`,
                    left: `calc(${layout.leftPercent}% + 4px)`,
                    width: `calc(${layout.widthPercent}% - 8px)`,
                  }}
                  aria-label={`${item.title} ${item.startLabel} 到 ${item.endLabel}，来源 ${item.sourceLabel}`}
                  onClick={() => props.onSelectItem(item.id)}
                >
                  <span className="rein-item__head">
                    <span className="rein-t">{item.title}</span>
                    {layout.compact ? flags : null}
                    {time}
                  </span>
                  {layout.compact ? null : (
                    <span className="rein-item__meta">
                      <span className="rein-src">{item.sourceLabel}</span>
                      {flags}
                    </span>
                  )}
                </button>
              );
            })}
            {nowTop === null ? null : <div className="rein-now" style={{ top: `${nowTop}px` }} />}
          </div>
        </div>
      )}

      {props.footnote ? <p className="rein-muted rein-small">{props.footnote}</p> : null}
    </section>
  );
}

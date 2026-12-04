// NSH 绑定待 M0 验证后接入。
// 本文件只渲染宿主提供的视图模型：不 import 任何 NSH 模块，不做时区换算、重复规则展开或数据访问。

export type AgendaItemKind = "event" | "occurrence" | "reminder";

export interface AgendaItemView {
  readonly id: string;
  readonly title: string;
  readonly startLabel: string;
  readonly endLabel: string;
  readonly sourceLabel: string;
  readonly kind: AgendaItemKind;
  readonly statusLabel?: string;
}

export interface AgendaPageProps {
  readonly dateLabel: string;
  readonly timezoneLabel: string;
  readonly summary: string;
  readonly items: readonly AgendaItemView[];
  readonly emptyHint: string;
  readonly staleLabel?: string;
}

/**
 * 日程主页占位。时间轴为展示性网格，条目的起止时间由宿主投影后以标签形式传入；
 * 页面不计算 occurrence、不判断单双周、不修改任何日程数据。
 */
export function AgendaPage(props: AgendaPageProps) {
  return (
    <section className="rein-page rein-agenda" aria-label="日程">
      <header className="rein-page__header">
        <div>
          <h1 className="rein-page__title">日程</h1>
          <p className="rein-page__subtitle">
            {props.dateLabel} · {props.timezoneLabel}
          </p>
        </div>
        <p className="rein-agenda__summary">{props.summary}</p>
      </header>

      {props.staleLabel ? (
        <p className="rein-page__notice" role="status">
          {props.staleLabel}
        </p>
      ) : null}

      {props.items.length === 0 ? (
        <p className="rein-page__empty">{props.emptyHint}</p>
      ) : (
        <ol className="rein-agenda__timeline" aria-label="时间轴">
          {props.items.map((item) => (
            <li
              key={item.id}
              className="rein-agenda__item"
              data-kind={item.kind}
            >
              <span className="rein-agenda__time">
                {item.startLabel}–{item.endLabel}
              </span>
              <span className="rein-agenda__body">
                <span className="rein-agenda__item-title">{item.title}</span>
                <span className="rein-agenda__meta">
                  {item.sourceLabel}
                  {item.statusLabel ? ` · ${item.statusLabel}` : ""}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

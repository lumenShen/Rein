// NSH 绑定待 M0 验证后接入。
// 本文件只渲染左二栏列表：不 import 任何 NSH 模块，不含业务规则、权限判断或数据访问。
// 行数据、徽标与选中态都由宿主投影后传入。

import { Icon } from "./Icon";
import { ICONS } from "../icons";
import type { SlotNode } from "../slot";
import type { ListRowView, ListView } from "../view";

export interface ListPaneProps {
  readonly view: ListView;
  readonly searchQuery: string;
  readonly onSearchChange: (value: string) => void;
  readonly onRow: (row: ListRowView) => void;
}

function ListRow(props: { readonly row: ListRowView; readonly onPress: (row: ListRowView) => void }) {
  const { row } = props;
  const meta = row.meta ? <span className="rein-row__meta">{row.meta}</span> : null;
  return (
    <button
      type="button"
      className="rein-row"
      data-row-kind={row.kind}
      data-src={row.swatchSource}
      aria-selected={row.selected}
      disabled={row.disabled}
      onClick={() => props.onPress(row)}
    >
      {row.icon ? <Icon path={row.icon} className="rein-row__icon" /> : null}
      {row.dotOn === undefined ? null : <span className="rein-dot" data-on={row.dotOn} />}
      {row.swatchSource ? <span className="rein-swatch" /> : null}
      {row.metaLast ? null : meta}
      <span className="rein-row__main">
        <span className="rein-row__title">{row.title}</span>
        {row.sub ? <span className="rein-row__sub">{row.sub}</span> : null}
      </span>
      {row.metaLast ? meta : null}
      {row.badges?.map((badge) => (
        <span className="rein-badge" data-tone={badge.tone} key={badge.label}>
          {badge.label}
        </span>
      ))}
    </button>
  );
}

/** 左二栏：当前视图的列表（邮箱式）。桌面端常驻，手机端作为列表屏。 */
export function ListPane(props: ListPaneProps) {
  const { view } = props;
  const hasRows = view.sections.some((section) => section.rows.length > 0);
  /* 分组标题与行必须是 .rein-list__body 的直接子节点：包一层 div 会丢掉行间距 */
  const nodes: SlotNode[] = [];
  view.sections.forEach((section, index) => {
    if (section.title) {
      nodes.push(
        <div className="rein-list__section" key={`section-${section.title}-${index}`}>
          {section.title}
        </div>,
      );
    }
    section.rows.forEach((row) => {
      nodes.push(<ListRow key={row.id} row={row} onPress={props.onRow} />);
    });
  });

  return (
    <section className="rein-list" aria-label="列表">
      <header className="rein-list__head">
        <span className="rein-list__title">{view.title}</span>
        {view.count ? <span className="rein-list__count">{view.count}</span> : null}
        <span className="rein-list__tools">
          {view.searchPlaceholder ? (
            <label className="rein-search rein-list-search">
              <Icon path={ICONS.search} />
              <input
                value={props.searchQuery}
                placeholder={view.searchPlaceholder}
                aria-label={view.searchPlaceholder}
                onChange={(event) => props.onSearchChange(event.target.value)}
              />
            </label>
          ) : null}
        </span>
      </header>
      <div className="rein-list__body">
        {hasRows ? nodes : <div className="rein-empty">{view.emptyHint ?? "没有内容。"}</div>}
      </div>
    </section>
  );
}

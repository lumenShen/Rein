// NSH 绑定待 M0 验证后接入。
// 本文件只渲染历史记录搜索面板与详情浮层：不 import 任何 NSH 模块，不含业务规则或数据访问。

import { Icon } from "./Icon";
import { ICONS } from "../icons";
import { splitHighlight } from "../highlight";
import type { SlotNode } from "../slot";
import type { HistPanelView, InspectorView } from "../view";

export interface HistPanelProps {
  readonly view: HistPanelView;
  readonly onQueryChange: (query: string) => void;
  readonly onJump: (id: string) => void;
  readonly onClose: () => void;
}

/** 历史记录搜索：覆盖会话区，输入即时过滤，点结果跳回原文。 */
export function HistPanel(props: HistPanelProps) {
  const { view } = props;
  return (
    <aside className="rein-hist" aria-label="历史记录搜索" hidden={!view.open}>
      <label className="rein-search rein-hist__search">
        <Icon path={ICONS.search} />
        <input
          value={view.query}
          placeholder="搜索全部历史消息"
          aria-label="搜索全部历史消息"
          onChange={(event) => props.onQueryChange(event.target.value)}
        />
        <button type="button" className="rein-tb-btn" aria-label="关闭搜索" onClick={props.onClose}>
          <Icon path={ICONS.x} />
        </button>
      </label>
      <div className="rein-hist__meta">{view.meta}</div>
      <div className="rein-hist__list">
        {view.hits.length > 0 ? (
          view.hits.map((hit) => (
            <button type="button" className="rein-hit" key={hit.id} onClick={() => props.onJump(hit.id)}>
              <span className="rein-hit__head">
                <span className="rein-hit__role" data-role={hit.role}>
                  {hit.roleLabel}
                </span>
                <span>{hit.whenLabel}</span>
              </span>
              <span className="rein-hit__text">
                {splitHighlight(hit.text, view.query).map((segment, index) =>
                  segment.hit ? <mark key={index}>{segment.text}</mark> : <span key={index}>{segment.text}</span>,
                )}
              </span>
            </button>
          ))
        ) : (
          <div className="rein-empty">{view.emptyHint ?? "没有匹配的消息。"}</div>
        )}
      </div>
    </aside>
  );
}

export interface InspectorProps {
  readonly view: InspectorView;
  readonly onClose: () => void;
  readonly children?: SlotNode;
}

/** 详情浮层：桌面右下角卡片，窄容器变底部 Sheet。 */
export function Inspector(props: InspectorProps) {
  const { view } = props;
  return (
    <aside className="rein-inspector" aria-label="详情" hidden={!view.open}>
      <div className="rein-inspector__head">
        <div>
          <h2>{view.title}</h2>
          {view.sub ? <div className="rein-muted rein-small">{view.sub}</div> : null}
        </div>
        <button type="button" className="rein-tb-btn" aria-label="关闭" onClick={props.onClose}>
          <Icon path={ICONS.x} />
        </button>
      </div>
      {props.children}
    </aside>
  );
}

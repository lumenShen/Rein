// NSH 绑定待 M0 验证后接入。
// 本文件只渲染工具栏：不 import 任何 NSH 模块，不含业务规则或数据访问。
// 「每视图显示哪些控件」由 ../toolbar 的纯规则决定，这里只负责把结果画出来。

import { Icon } from "./Icon";
import { ICONS } from "../icons";
import type { SlotNode } from "../slot";
import type {
  ToolbarButtonView,
  ToolbarSearchView,
  ToolbarSegmentedView,
  ToolbarView,
} from "../view";

export interface ToolbarProps {
  readonly view: ToolbarView;
  readonly onAction: (id: string) => void;
  readonly onSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
  /** 非 macOS 平台时由壳放入窗口控件 */
  readonly windowControls?: SlotNode;
}

function ToolbarButton(props: { readonly button: ToolbarButtonView; readonly onPress: (id: string) => void }) {
  const { button } = props;
  const className =
    button.variant === "primary"
      ? "rein-tb-btn rein-tb-btn--primary"
      : button.variant === "back"
        ? "rein-tb-btn rein-tb-btn--back"
        : "rein-tb-btn";
  return (
    <button
      type="button"
      className={className}
      data-act={button.id}
      disabled={button.disabled}
      aria-pressed={button.pressed === undefined ? undefined : button.pressed}
      aria-label={button.ariaLabel}
      title={button.title}
      onClick={() => props.onPress(button.id)}
    >
      {button.icon ? <Icon path={button.icon} /> : null}
      {button.label ? <span>{button.label}</span> : null}
    </button>
  );
}

function ToolbarSegmented(props: { readonly seg: ToolbarSegmentedView; readonly onPress: (id: string) => void }) {
  return (
    <div className="rein-seg" role="group" aria-label={props.seg.ariaLabel}>
      {props.seg.items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.pressed}
          disabled={item.disabled}
          title={item.title}
          onClick={() => props.onPress(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function ToolbarSearch(props: {
  readonly search: ToolbarSearchView;
  readonly onChange: (value: string) => void;
  readonly onClose: () => void;
}) {
  const { search } = props;
  return (
    <label className={search.open ? "rein-search rein-tb-search rein-tb-search--open" : "rein-search rein-tb-search"}>
      <Icon path={ICONS.search} />
      <input
        value={search.value}
        placeholder={search.placeholder}
        aria-label={search.placeholder}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {search.open ? (
        <button type="button" className="rein-tb-btn" data-act="closeSearch" aria-label="关闭搜索" onClick={props.onClose}>
          <Icon path={ICONS.x} />
        </button>
      ) : null}
    </label>
  );
}

/** 工具栏：左侧动作 + 标题 + 右侧动作；桌面端只占主内容列，与左一栏/左二栏标题区等高。 */
export function Toolbar(props: ToolbarProps) {
  const { view } = props;
  return (
    <header className="rein-toolbar">
      <div className="rein-tbgroup">
        {view.lead.map((button) => (
          <ToolbarButton key={button.id} button={button} onPress={props.onAction} />
        ))}
        {view.leadSegments ? <ToolbarSegmented seg={view.leadSegments} onPress={props.onSegment} /> : null}
      </div>
      <div className="rein-toolbar__title">{view.title}</div>
      <div className="rein-toolbar__tools">
        {view.sync ? (
          <span className="rein-pill rein-hide-xs" data-state={view.sync.state}>
            <i />
            {view.sync.label}
          </span>
        ) : null}
        {view.pills?.map((pill) => (
          <span className="rein-pill rein-hide-xs" key={pill.label}>
            <i />
            {pill.label}
          </span>
        ))}
        {view.toolSegments ? <ToolbarSegmented seg={view.toolSegments} onPress={props.onSegment} /> : null}
        {view.search ? (
          <ToolbarSearch
            search={view.search}
            onChange={props.onSearchChange}
            onClose={() => props.onAction("closeSearch")}
          />
        ) : null}
        {view.tools.map((button) => (
          <ToolbarButton key={button.id} button={button} onPress={props.onAction} />
        ))}
      </div>
      {props.windowControls}
    </header>
  );
}

// NSH 绑定待 M0 验证后接入。
// 本文件只渲染手机端 Tab Bar 与收纳面板：不 import 任何 NSH 模块，不含业务规则或数据访问。
// 容量与收纳规则在 ../nav（主胶囊固定 5 槽，超出部分收进「更多」键）。

import { Icon } from "./Icon";
import { ICONS } from "../icons";
import { overflowCurrent, splitTabs } from "../nav";
import type { ShellNavItem } from "../nav";
import type { TabBarView } from "../view";

export interface TabBarProps {
  readonly view: TabBarView;
  readonly moreOpen: boolean;
  readonly onNavigate: (id: string) => void;
  readonly onToggleMore: () => void;
  readonly onToggleSearch: () => void;
}

/**
 * 手机端 Tab Bar：主胶囊 + 独立搜索圆键。
 * AI 页由样式隐藏搜索键（会话页自带历史搜索），主胶囊仍为 5 槽。
 */
export function TabBar(props: TabBarProps) {
  const { view } = props;
  const { direct, overflow } = splitTabs(view.items);
  const current = overflowCurrent(overflow, view.activeId);
  return (
    <nav className="rein-tabbar" aria-label="主导航">
      <div className="rein-tabbar__main">
        {direct.map((item) => (
          <button
            key={item.id}
            type="button"
            data-nav={item.id}
            aria-current={view.activeId === item.id ? "page" : undefined}
            onClick={() => props.onNavigate(item.id)}
          >
            <Icon path={item.icon} />
            <span>{item.shortLabel}</span>
          </button>
        ))}
        {overflow.length > 0 ? (
          <button
            type="button"
            data-more
            aria-expanded={props.moreOpen}
            aria-current={current ? "page" : undefined}
            aria-label={current ? current.label : "更多标签"}
            onClick={props.onToggleMore}
          >
            {current ? <Icon path={current.icon} /> : <Icon path={ICONS.more} className="rein-icon-dots" />}
            <span>{current ? current.shortLabel : "更多"}</span>
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="rein-tabbar__key"
        aria-pressed={view.searchKeyPressed}
        aria-label={view.searchKeyLabel}
        onClick={props.onToggleSearch}
      >
        <Icon path={ICONS.search} />
      </button>
    </nav>
  );
}

export interface MorePanelProps {
  readonly items: readonly ShellNavItem[];
  readonly activeId: string;
  readonly open: boolean;
  readonly onNavigate: (id: string) => void;
}

/** 收纳面板：列出被「更多」键收起的标签；位置由壳按「更多」键与输入框的实际位置设置。 */
export function MorePanel(props: MorePanelProps) {
  const { overflow } = splitTabs(props.items);
  return (
    <div className="rein-more" id="reinMorePanel" role="menu" aria-label="更多标签" hidden={!props.open || overflow.length === 0}>
      <div className="rein-more__list">
        {overflow.map((item) => (
          <button
            key={item.id}
            type="button"
            className="rein-more__item"
            data-nav={item.id}
            aria-current={props.activeId === item.id ? "page" : undefined}
            onClick={() => props.onNavigate(item.id)}
          >
            <Icon path={item.icon} />
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

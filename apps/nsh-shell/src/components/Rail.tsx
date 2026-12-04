// NSH 绑定待 M0 验证后接入。
// 本文件只渲染左一栏导航：不 import 任何 NSH 模块，不含业务规则、权限判断或数据访问。
// 视图项、徽标与账号文案都由宿主投影后传入。

import { Icon } from "./Icon";
import { ICONS } from "../icons";
import type { ShellNavItem } from "../nav";
import type { RailAccountView, RailGroupView } from "../view";
import type { SlotNode } from "../slot";

export interface RailProps {
  readonly groups: readonly RailGroupView[];
  readonly activeId: string;
  readonly account: RailAccountView;
  readonly collapsed: boolean;
  readonly onToggleCollapsed: () => void;
  readonly onNavigate: (id: string) => void;
  /** macOS 平台时由壳放入窗口控件 */
  readonly windowControls?: SlotNode;
}

/** 左一栏：主导航。折叠后只剩图标（品牌文字、导航文字、徽标与账号文案隐藏）。 */
export function Rail(props: RailProps) {
  return (
    <aside className="rein-rail" aria-label="主导航">
      <header className="rein-rail__head">
        {props.windowControls}
        <button
          className="rein-tb-btn"
          aria-label="折叠或展开侧栏"
          title="折叠 / 展开侧栏（⌘B）"
          onClick={props.onToggleCollapsed}
        >
          <Icon path={ICONS.sidebar} />
        </button>
      </header>
      <div className="rein-rail__body">
        <div className="rein-brand">
          <span className="rein-mark">R</span>
          <span>Rein</span>
        </div>
        <nav className="rein-nav" aria-label="工作区">
          {props.groups.map((group) => (
            <div className="rein-nav-group" key={group.title}>
              <div className="rein-nav-group__title">{group.title}</div>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  data-nav={item.id}
                  aria-current={props.activeId === item.id ? "page" : undefined}
                  title={item.label}
                  onClick={() => props.onNavigate(item.id)}
                >
                  <Icon path={item.icon} />
                  <span className="rein-label">{item.label}</span>
                  {item.badgeLabel ? <span className="rein-count">{item.badgeLabel}</span> : null}
                  {item.live ? <span className="rein-live" title="运行中" /> : null}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <button className="rein-account" aria-label="账号">
          <span className="rein-avatar">{props.account.avatarLabel}</span>
          <span className="rein-account__text">
            <div className="rein-account__name">{props.account.nameLabel}</div>
            <div className="rein-muted rein-small">{props.account.subLabel}</div>
          </span>
        </button>
      </div>
    </aside>
  );
}

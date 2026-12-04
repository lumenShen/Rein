// NSH 绑定待 M0 验证后接入。
// 本文件只包含纯展示结构：不 import 任何 NSH 模块，不含业务规则或数据访问。

/**
 * NSH 的 JSX 节点类型尚未锁定。M0 验证后必须替换为框架真实类型；
 * 在此之前该槽位只用于布局占位，不得参与业务判断。
 */
type SlotNode = any;

export interface ShellNavItemView {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
}

export interface AppShellProps {
  readonly accountLabel: string;
  readonly routeLabel: string;
  readonly syncLabel: string;
  readonly navItems: readonly ShellNavItemView[];
  readonly children?: SlotNode;
}

export function AppShell(props: AppShellProps) {
  return (
    <div className="rein-shell" data-rein-theme="system">
      <header className="rein-shell__header">
        <div className="rein-shell__brand" aria-label="Rein">
          Rein
        </div>
        <nav className="rein-shell__nav" aria-label="主导航">
          <ul className="rein-shell__nav-list">
            {props.navItems.map((item) => (
              <li
                key={item.id}
                className="rein-shell__nav-item"
                data-active={item.active ? "true" : "false"}
              >
                {item.label}
              </li>
            ))}
          </ul>
        </nav>
        <div className="rein-shell__status">
          <span className="rein-shell__account">{props.accountLabel}</span>
          <span className="rein-shell__sync">{props.syncLabel}</span>
        </div>
      </header>
      <main className="rein-shell__main">{props.children}</main>
      <footer className="rein-shell__footer">
        <span className="rein-shell__route">{props.routeLabel}</span>
      </footer>
    </div>
  );
}

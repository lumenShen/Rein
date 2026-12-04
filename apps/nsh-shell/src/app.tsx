// NSH 绑定待 M0 验证后接入。
// 本文件只包含纯展示的壳布局：不 import 任何 NSH 模块，不含业务规则或数据访问。
// 壳按视图模型渲染并把交互上抛；数据投影、权限判断与路由解析由宿主/适配层负责。

import { Rail } from "./components/Rail";
import { Toolbar } from "./components/Toolbar";
import { ListPane } from "./components/ListPane";
import { TabBar, MorePanel } from "./components/TabBar";
import { AiDock } from "./components/AiDock";
import { HistPanel, Inspector } from "./components/Panels";
import { WindowControls } from "./components/WindowControls";
import { buildToolbarView } from "./toolbar";
import type { ToolbarInput } from "./toolbar";
import type { SlotNode } from "./slot";
import type {
  AiDockView,
  HistPanelView,
  InspectorView,
  ListRowView,
  ListView,
  RailAccountView,
  RailGroupView,
  ShellPageId,
  ShellPane,
  ShellPlatform,
  ShellTheme,
  SyncView,
  TabBarView,
} from "./view";

export interface ShellActions {
  readonly onNavigate: (id: string) => void;
  readonly onToggleRail: () => void;
  readonly onToolbarAction: (id: string) => void;
  readonly onToolbarSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
  readonly onListRow: (row: ListRowView) => void;
  readonly onToggleMore: () => void;
  readonly onToggleMobileSearch: () => void;
  readonly onComposerChange: (value: string) => void;
  readonly onComposerSubmit: () => void;
  readonly onComposerFocus: () => void;
  readonly onStopRun: () => void;
  readonly onHistQueryChange: (query: string) => void;
  readonly onHistJump: (id: string) => void;
  readonly onCloseHist: () => void;
  readonly onCloseInspector: () => void;
}

export interface AppShellProps {
  readonly theme: ShellTheme;
  readonly platform: ShellPlatform;
  readonly page: ShellPageId;
  readonly pane: ShellPane;
  readonly railCollapsed: boolean;
  readonly statusTimeLabel: string;
  readonly navGroups: readonly RailGroupView[];
  readonly account: RailAccountView;
  readonly sync: SyncView;
  readonly offlineBanner?: string;
  readonly searchQuery: string;
  readonly mobileSearchOpen: boolean;
  readonly moreOpen: boolean;
  readonly toolbar: ToolbarInput;
  readonly list: ListView;
  readonly tabbar: TabBarView;
  readonly dock: AiDockView;
  readonly hist: HistPanelView;
  readonly inspector?: InspectorView;
  readonly inspectorContent?: SlotNode;
  readonly actions: ShellActions;
  /** 当前路由页面（由 RoutesView 产出） */
  readonly children?: SlotNode;
}

/**
 * 应用壳：桌面三栏（导航 / 列表 / 主内容）+ 每视图工具栏；
 * 窄容器下切到「列表屏 ↔ 详情屏」与悬浮式 Tab Bar、常驻 AI 输入框。
 */
export function AppShell(props: AppShellProps) {
  const toolbarView = { ...buildToolbarView(props.toolbar), sync: props.sync };
  const windowControls = <WindowControls platform={props.platform} />;

  return (
    <div className="rein-shell-frame" data-rein-theme={props.theme}>
      <div
        className="rein-shell"
        data-platform={props.platform}
        data-page={props.page}
        data-pane={props.pane}
        data-rail={props.railCollapsed ? "collapsed" : "expanded"}
      >
        <div className="rein-statusbar" aria-hidden="true">
          <span>{props.statusTimeLabel}</span>
          <span className="rein-statusbar__icons">
            <svg viewBox="0 0 16 11" fill="currentColor">
              <rect x="0" y="7" width="2.5" height="4" rx=".6" />
              <rect x="4" y="5" width="2.5" height="6" rx=".6" />
              <rect x="8" y="2.5" width="2.5" height="8.5" rx=".6" />
              <rect x="12" y="0" width="2.5" height="11" rx=".6" />
            </svg>
            <svg viewBox="0 0 16 11" fill="currentColor">
              <path d="M8 9.2a1.3 1.3 0 100 2.6 1.3 1.3 0 000-2.6zm-3-2.1a4.4 4.4 0 016 0l.9-.9a5.7 5.7 0 00-7.8 0zm-2.3-2.3a7.7 7.7 0 0110.6 0l.9-.9a9 9 0 00-12.4 0z" />
            </svg>
            <svg viewBox="0 0 16 11" fill="none" stroke="currentColor">
              <rect x=".5" y=".5" width="12" height="10" rx="3" />
              <rect x="2" y="2" width="9" height="7" rx="1.6" fill="currentColor" stroke="none" />
              <rect x="14" y="3.5" width="1.5" height="4" rx=".7" fill="currentColor" stroke="none" />
            </svg>
          </span>
        </div>

        <Toolbar
          view={toolbarView}
          onAction={props.actions.onToolbarAction}
          onSegment={props.actions.onToolbarSegment}
          onSearchChange={props.actions.onSearchChange}
          windowControls={props.platform === "macos" ? undefined : <div className="rein-wc-bar">{windowControls}</div>}
        />

        <Rail
          groups={props.navGroups}
          activeId={props.page}
          account={props.account}
          collapsed={props.railCollapsed}
          onToggleCollapsed={props.actions.onToggleRail}
          onNavigate={props.actions.onNavigate}
          windowControls={props.platform === "macos" ? <div className="rein-wc-rail">{windowControls}</div> : undefined}
        />

        <ListPane
          view={props.list}
          searchQuery={props.searchQuery}
          onSearchChange={props.actions.onSearchChange}
          onRow={props.actions.onListRow}
        />

        <section className="rein-content" aria-label="主内容">
          {props.offlineBanner ? <div className="rein-banner">{props.offlineBanner}</div> : null}
          <main className="rein-main">{props.children}</main>
          <HistPanel
            view={props.hist}
            onQueryChange={props.actions.onHistQueryChange}
            onJump={props.actions.onHistJump}
            onClose={props.actions.onCloseHist}
          />
          {props.inspector ? (
            <Inspector view={props.inspector} onClose={props.actions.onCloseInspector}>
              {props.inspectorContent}
            </Inspector>
          ) : null}
        </section>

        <AiDock
          view={props.dock}
          onChange={props.actions.onComposerChange}
          onSubmit={props.actions.onComposerSubmit}
          onFocus={props.actions.onComposerFocus}
          onStop={props.actions.onStopRun}
        />

        <TabBar
          view={props.tabbar}
          moreOpen={props.moreOpen}
          onNavigate={props.actions.onNavigate}
          onToggleMore={props.actions.onToggleMore}
          onToggleSearch={props.actions.onToggleMobileSearch}
        />
        <MorePanel
          items={props.tabbar.items}
          activeId={props.page}
          open={props.moreOpen}
          onNavigate={props.actions.onNavigate}
        />

        <div className="rein-homebar" aria-hidden="true" />
      </div>
    </div>
  );
}

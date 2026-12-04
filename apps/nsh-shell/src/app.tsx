// 应用壳：桌面三栏（导航 / 列表 / 主内容）+ 每视图工具栏；
// 窄窗口下切到「列表屏 ↔ 详情屏」与悬浮式 Tab Bar、常驻 AI 输入框。
// 壳按视图模型渲染并把交互上抛；数据投影、权限判断与路由解析由宿主/适配层负责。

import { Canvas, Scroll, Text, View, signal, windowSize } from "nsh";
import type { JSX } from "nsh";
import { Rail } from "./components/Rail";
import { Toolbar } from "./components/Toolbar";
import { ListPane } from "./components/ListPane";
import { TabBar, MorePanel } from "./components/TabBar";
import { AiDock } from "./components/AiDock";
import { HistPanel, Inspector } from "./components/Panels";
import { buildToolbarView } from "./toolbar";
import type { ToolbarInput } from "./toolbar";
import { METRICS, NARROW_BREAK, palette } from "./theme";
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
  /** 壳级路由标识：五个真实视图或演示标签 id */
  readonly page: ShellPageId | (string & {});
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
  readonly inspectorContent?: JSX.Element;
  readonly actions: ShellActions;
  /** 当前路由页面（由 RoutesView 产出） */
  readonly children?: JSX.Element;
}

/** 手机状态栏右侧的信号 / Wi-Fi / 电量图标（16×11 网格，用 Canvas 画）。 */
function StatusIcons() {
  const c = () => palette();
  return (
    <Canvas
      style={{ width: 58, height: 11 }}
      draw={(cx) => {
        cx.fillStyle = c().label1;
        for (let i = 0; i < 4; i += 1) {
          cx.fillRect(i * 4, 11 - 4 - i * 2.2, 2.5, 4 + i * 2.2);
        }
        cx.strokeStyle = c().label1;
        cx.lineWidth = 1.2;
        cx.lineCap = "round";
        cx.beginPath();
        cx.arc(27, 10.5, 1.3, 0, Math.PI * 2);
        cx.stroke();
        cx.beginPath();
        cx.arc(27, 10.5, 4.2, Math.PI * 1.25, Math.PI * 1.75);
        cx.stroke();
        cx.beginPath();
        cx.arc(27, 10.5, 7.4, Math.PI * 1.25, Math.PI * 1.75);
        cx.stroke();
        cx.lineWidth = 1;
        cx.strokeRect(41.5, 0.5, 12, 10);
        cx.fillRect(43, 2, 9, 7);
        cx.fillRect(54, 3.5, 1.5, 4);
      }}
    />
  );
}

export function AppShell(props: AppShellProps) {
  const c = () => palette();
  /** 常驻输入区布局后的高度：收纳面板的底边要落在它之上 8px */
  const dockHeight = signal(56);
  const narrow = () => windowSize().width <= NARROW_BREAK;
  const toolbarView = () => ({ ...buildToolbarView(props.toolbar), sync: props.sync });
  const showList = () => props.page !== "ai";
  const leftInset = () =>
    (props.railCollapsed ? METRICS.railCollapsedW : METRICS.railW) + (showList() ? METRICS.listW : 0);
  /** 主内容列宽度：Scroll 的内容宽度不受视口约束，必须显式给出；窄屏下 rail/list 不占位 */
  const contentWidth = () =>
    Math.max(0, windowSize().width - (narrow() ? 0 : leftInset()));

  const content = () => (
    <View
      class="flex-col"
      style={{ flexGrow: 1, minWidth: 0, minHeight: 0, backgroundColor: c().winBg }}
    >
      <Toolbar
        view={toolbarView()}
        availableWidth={contentWidth()}
        narrow={narrow()}
        onAction={props.actions.onToolbarAction}
        onSegment={props.actions.onToolbarSegment}
        onSearchChange={props.actions.onSearchChange}
      />
      {props.offlineBanner ? (
        <View
          style={{
            marginTop: 10,
            marginLeft: narrow() ? 16 : 20,
            marginRight: narrow() ? 16 : 20,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 8,
            backgroundColor: c().warningSoft,
          }}
        >
          <Text style={{ color: c().warning, fontSize: 12 }}>{props.offlineBanner}</Text>
        </View>
      ) : null}
      {props.page === "ai" ? (
        props.children
      ) : (
        <Scroll class="flex-1">
          <View
            style={
              narrow()
                ? {
                    width: contentWidth(),
                    boxSizing: "border-box",
                    paddingLeft: 16,
                    paddingRight: 16,
                    paddingTop: 104,
                    paddingBottom: 96,
                  }
                : {
                    width: contentWidth(),
                    boxSizing: "border-box",
                    paddingLeft: 20,
                    paddingRight: 20,
                    paddingTop: 16,
                    paddingBottom: 20,
                  }
            }
          >
            {props.children}
          </View>
        </Scroll>
      )}
      <HistPanel
        view={props.hist}
        narrow={narrow()}
        onQueryChange={props.actions.onHistQueryChange}
        onJump={props.actions.onHistJump}
        onClose={props.actions.onCloseHist}
      />
      {props.inspector ? (
        <Inspector
          view={props.inspector}
          narrow={narrow()}
          onClose={props.actions.onCloseInspector}
        >
          {props.inspectorContent}
        </Inspector>
      ) : null}
    </View>
  );

  return (
    <View
      class="flex-1 flex-col"
      style={{
        backgroundColor: narrow() ? undefined : c().winBg,
        backgroundImage: narrow() ? c().iosBg : undefined,
      }}
    >
      {narrow() ? (
        <View
          class="flex-row items-center justify-between"
          style={{
            height: METRICS.statusBarH,
            paddingLeft: 28,
            paddingRight: 22,
          }}
        >
          <Text style={{ color: c().label1, fontSize: 14, fontWeight: 600 }}>
            {props.statusTimeLabel}
          </Text>
          <StatusIcons />
        </View>
      ) : null}

      <View class="flex-row" style={{ flexGrow: 1, minHeight: 0 }}>
        {narrow() ? null : (
          <Rail
            groups={props.navGroups}
            activeId={props.page}
            account={props.account}
            collapsed={props.railCollapsed}
            onToggleCollapsed={props.actions.onToggleRail}
            onNavigate={props.actions.onNavigate}
          />
        )}
        {narrow()
          ? props.pane === "list"
            ? (
              <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
                <Toolbar
                  view={toolbarView()}
                  availableWidth={windowSize().width}
                  narrow
                  onAction={props.actions.onToolbarAction}
                  onSegment={props.actions.onToolbarSegment}
                  onSearchChange={props.actions.onSearchChange}
                />
                <ListPane
                  view={props.list}
                  searchQuery={props.searchQuery}
                  narrow
                  onSearchChange={props.actions.onSearchChange}
                  onRow={props.actions.onListRow}
                />
              </View>
            )
            : null
          : showList()
            ? (
              <ListPane
                view={props.list}
                searchQuery={props.searchQuery}
                narrow={false}
                onSearchChange={props.actions.onSearchChange}
                onRow={props.actions.onListRow}
              />
            )
            : null}
        {narrow() && props.pane === "list" ? null : content()}
      </View>

      <AiDock
        view={props.dock}
        narrow={narrow()}
        leftInset={leftInset()}
        onChange={props.actions.onComposerChange}
        onSubmit={props.actions.onComposerSubmit}
        onFocus={props.actions.onComposerFocus}
        onStop={props.actions.onStopRun}
        onDockHeight={(height) => dockHeight.set(height)}
      />

      {narrow() ? (
        <TabBar
          view={props.tabbar}
          moreOpen={props.moreOpen}
          showSearchKey={props.page !== "ai"}
          onNavigate={props.actions.onNavigate}
          onToggleMore={props.actions.onToggleMore}
          onToggleSearch={props.actions.onToggleMobileSearch}
        />
      ) : null}
      {narrow() ? (
        <MorePanel
          items={props.tabbar.items}
          activeId={props.page}
          open={props.moreOpen}
          dockHeight={dockHeight()}
          rightInset={
            METRICS.tabMarginX + (props.page === "ai" ? 0 : METRICS.tabGap + METRICS.tabKey) + 6
          }
          onNavigate={props.actions.onNavigate}
          onClose={props.actions.onToggleMore}
        />
      ) : null}

      {narrow() ? (
        <View
          class="items-center"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 4,
            zIndex: 7,
            pointerEvents: "none",
          }}
        >
          <View
            style={{
              width: 134,
              height: 5,
              borderRadius: 3,
              backgroundColor: c().label1,
              opacity: 0.85,
            }}
          />
        </View>
      ) : null}
    </View>
  );
}

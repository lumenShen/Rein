// 应用壳：桌面三栏（导航 / 列表 / 主内容）+ 每视图工具栏；
// 窄窗口下切到「列表屏 ↔ 详情屏」与悬浮式 Tab Bar、常驻 AI 输入框。
// 壳按视图模型渲染并把交互上抛；数据投影、权限判断与路由解析由宿主/适配层负责。

import { Canvas, Scroll, Text, View, computed, signal, windowSize } from "nsh";
import type { JSX } from "nsh";
import { Rail } from "./components/Rail";
import { Toolbar } from "./components/Toolbar";
import { ListPane } from "./components/ListPane";
import { TabBar, MorePanel } from "./components/TabBar";
import { AiDock } from "./components/AiDock";
import { GlassCaptureProvider } from "./components/GlassCaptureProvider";
import { glassCaptureActive } from "./lib/glassCapture";
import { HistPanel, Inspector } from "./components/Panels";
import { buildToolbarView } from "./toolbar";
import type { ToolbarInput } from "./toolbar";
import { METRICS, NARROW_BREAK, palette, withAlpha } from "./theme";
import { FLOAT_STACK_GAP, floatingTaskBottomOffset } from "./lib/taskFloat";
import {
  homeBarSlot,
  keyboardLift,
  showsMockHomeBar,
  showsMockStatusBar,
  sideInsets,
  statusBarSlot,
} from "./lib/systemBars";
import type {
  AiComposerAttachmentKind,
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
  readonly onOpenAccount?: () => void;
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
  /** 打开模型选择 Sheet（输入条上的模型芯片）。 */
  readonly onOpenModelPicker: () => void;
  /** 点击输入条左侧「+」菜单里的图片 / 视频 / 文件与附件。 */
  readonly onPickAttachment?: (kind: AiComposerAttachmentKind) => void;
  /** 移除输入条里的待发送附件。 */
  readonly onRemoveAttachment?: (id: string) => void;
  /** 输入框粘贴图片或文件。 */
  readonly onPasteFiles?: (files: readonly File[]) => void;
  readonly onHistQueryChange: (query: string) => void;
  readonly onHistJump: (id: string) => void;
  readonly onCloseHist: () => void;
  readonly onCloseInspector: () => void;
}

export interface AppShellProps {
  /** 壳级路由标识：五个真实视图或演示标签 id */
  readonly page: ShellPageId | (string & {});
  /**
   * 导航高亮项：二级页（健身的全部记录 / 历史统计）仍高亮它的一级页。
   * 缺省等于 `page`（一级页两者相同）；页面本身的 id 不受影响。
   */
  readonly navPage?: string;
  readonly pane: ShellPane;
  readonly railCollapsed: boolean;
  readonly statusTimeLabel: string;
  readonly navGroups: readonly RailGroupView[];
  readonly account: RailAccountView;
  readonly sync: SyncView;
  readonly offlineBanner?: string;
  /**
   * 一次性提示（阶段结束通知没送达时的兜底）。
   *
   * 系统通知是尽力而为的：没有权限、平台不支持、被限流都会失败。失败时**必须**在界面上
   * 留一句话，否则「专注结束了」这件事就没有任何出口——这是专注系统里唯一会被真正错过
   * 的时刻（旧版 `FocusNotice.delivered` 就是为它设的）。
   */
  readonly notice?: string | null;
  readonly onDismissNotice?: () => void;
  readonly searchQuery: string;
  readonly mobileSearchOpen: boolean;
  readonly moreOpen: boolean;
  readonly toolbar: ToolbarInput;
  readonly list: ListView;
  /**
   * 桌面左二栏的替身（日程的「浏览」列、番茄钟的「安排专注」面板都走它）。
   *
   * 传了它就用它替掉 `ListPane`：浏览列自己带列宽与背景，壳只负责摆在左二栏的位置。
   */
  readonly listPane?: JSX.Element;
  /**
   * 这一页不占左二栏：整列（连同列宽）让给主内容区（AI 单会话面、AI 控制中心）。
   *
   * 与 `listPane` 是两件事：那个是「换一列内容」，这个是「不放这一列」——
   * 藏了列却不让宽度，会在内容区左边留下一条空白。
   */
  readonly listPaneHidden?: boolean;
  /** 左二栏宽度：普通列表 300，番茄钟常驻安排面板单列一档，避免撑破主内容宽度换算。 */
  readonly listPaneWidth?: number;
  /**
   * 内容区交给页面自己排版（不再包一层 `Scroll`）。
   *
   * 浏览是一条虚拟列表：它需要一只确定的、可滚动的高度，塞进外层 `Scroll` 里
   * 就只能长成无限高，虚拟化也就失效了。窄屏浏览走这条路。
   */
  readonly fill?: boolean;
  /** 列表顶部的自定义区块（健身页的肌肉热力图）。 */
  readonly listHeader?: unknown;
  readonly tabbar: TabBarView;
  readonly dock: AiDockView;
  readonly hist: HistPanelView;
  readonly inspector?: InspectorView;
  /**
   * 壳根部的浮层插槽（专注抽屉 / 沉浸层 / 浮条）。
   *
   * 不能塞进 `children`：普通页面的 children 在 `Scroll` 里，绝对定位的浮层会跟着内容
   * 一起滚走。这里与 `HistPanel` / `Inspector` 同级，天然贴着窗口与导航。
   */
  readonly overlay?: JSX.Element;
  readonly inspectorContent?: JSX.Element;
  /**
   * 窄屏底部、Tab Bar 之上的一行悬浮操作（目前只给日程放视角切换）。
   *
   * 视角切换是日程页最高频的操作：放页面顶部时拇指够不到，所以由壳把它放到
   * 底部第二行（常驻输入区启用时是第三行）。传 JSX 而不是数据：这一行是页面自己的
   * 交互，壳只负责把它摆在正确的位置并让出内容区的底部内边距。
   */
  readonly bottomBar?: JSX.Element;
  /**
   * 跨页/收起后的进行中任务悬浮窗（力量训练 / 户外跑步 / 番茄钟）。
   * 挂在壳根节点而非 `content` 内的 `overlay`，确保窄屏列表屏也能看到，
   * 并由壳按实测 `dockHeight` 与 `bottomBar` 统一避让。
   */
  readonly floatingTask?: JSX.Element;
  /** 悬浮窗是否有可展示任务；传 `computed` 布尔避免每秒 tick 重建子树。 */
  readonly floatingTaskVisible?: boolean;
  readonly actions: ShellActions;
  /** 当前路由页面（由 RoutesView 产出） */
  readonly children?: JSX.Element;
}

/**
 * 手机状态栏右侧的信号 / Wi-Fi / 电量图标（16×11 网格，用 Canvas 画）。
 * 装饰图标：读屏由上方时间文字承担，画布对无障碍树隐藏、不单独播报。
 */
function StatusIcons() {
  const c = () => palette();
  return (
    <Canvas
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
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

/**
 * 顶部滚动边缘效果（HIG《Adopting Liquid Glass》§ Controls：内容滚到悬浮控件下方时
 * 要有 scroll edge effect 保住可读性）。窄屏顶栏是脱离文档流的悬浮键，页面从它下面
 * 滚过；这一层用画布顶色把顶栏占据的那一条渐隐掉，静止时正好落在内容起点之上
 * （内容 paddingTop = narrowHeadH），不遮内容。主内容列与窄屏列表屏各挂一份；
 * zIndex 4 让它压住滚动内容、又位于悬浮工具栏（zIndex 5）之下。
 */
function NarrowTopEdge() {
  const c = () => palette();
  return (
    <View
      testID="narrow-top-edge"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        height: METRICS.narrowHeadH,
        zIndex: 4,
        pointerEvents: "none",
        backgroundImage: `linear-gradient(180deg, ${c().appBgStart} 0%, ${c().appBgStart} 68%, ${withAlpha(c().appBgStart, 0.92)} 80%, ${withAlpha(c().appBgStart, 0)} 100%)`,
      }}
    />
  );
}

export function AppShell(props: AppShellProps) {
  const c = () => palette();
  /** 常驻输入区布局后的高度：任务浮窗 / 悬浮条按它让位（收纳面板已改为贴着 Tab Bar，不再用它） */
  // 窄屏输入条现在是两行（输入 + 模型/发送），初始值取一行的近似高度即可，
  // 首次布局后 onDockHeight 会立即回传真实高度。
  const dockHeight = signal<number>(METRICS.composerDockHNarrow);
  /**
   * 断点与阈值一律走 `computed`：窗口尺寸每帧都在变，但这些值只在跨过阈值时才变。
   * 直接读 `windowSize()` 会让所有读它的 getter 每帧重跑——它们创建的元素会被整棵重建，
   * 拖动窗口边缘时每一帧都在重新挂载页面。
   */
  const narrow = computed(() => windowSize().width <= NARROW_BREAK);
  const showList = () => props.listPaneHidden !== true && props.page !== "ai";
  /** 窄屏只有具备列表投影的页面才能落入列表屏；整页直出的页面（如 AI / AI 控制中心）永不渲染空白列表占位。 */
  const showNarrowList = () => narrow() && props.pane === "list" && showList();
  const leftInset = () =>
    (props.railCollapsed ? METRICS.railCollapsedW : METRICS.railW) +
    (showList() ? (props.listPaneWidth ?? METRICS.listW) : 0);
  /** 主内容列宽度：Scroll 的内容宽度不受视口约束，必须显式给出；窄屏下 rail/list 不占位 */
  const contentWidth = () =>
    Math.max(0, windowSize().width - (narrow() ? 0 : leftInset()));
  /** 日程工具栏要放 5 个视角分段；默认 1280 窗口下把同步胶囊让给标题。 */
  const toolbarSync = computed(() =>
    (props.toolbar.page === "agenda" || props.toolbar.page === "timetable") && contentWidth() < 900
      ? undefined
      : props.sync,
  );
  const toolbarView = () => ({
    ...buildToolbarView(props.toolbar),
    sync: toolbarSync(),
  });
  const showFloatingTask = computed(
    () => props.floatingTaskVisible === true && !props.moreOpen && keyboardLift() === 0,
  );
  const floatingTaskInset = () =>
    floatingTaskBottomOffset({
      narrow: narrow(),
      tabBarH: METRICS.tabBarH,
      homeBar: homeBarSlot(),
      dockEnabled: props.dock.enabled,
      dockHeight: dockHeight(),
      hasBottomBar: narrow() && props.bottomBar !== undefined && keyboardLift() === 0,
      periodBarH: METRICS.periodBarH,
    });
  /**
   * 底部悬浮行的落点：Tab Bar 之上；常驻输入区启用时再让出它的高度与 8px 间距。
   * 输入区没启用时它就是底部第二行，启用时是第三行——两种都够得着。
   */
  const bottomBarInset = () =>
    METRICS.tabBarH + homeBarSlot() + (props.dock.enabled ? dockHeight() + FLOAT_STACK_GAP : 0);
  /**
   * 底部叠起来的浮层总高：Tab Bar + 系统手势条让位 + 常驻输入区 + 悬浮行 + 任务胶囊。
   * 内容区底部内边距按它让位，否则最后一行内容会被压在玻璃条底下——
   * 输入区启用时原来只让了 96（只算了 Tab Bar），本来就少了一条输入区的高度。
   */
  const bottomStackHeight = () =>
    METRICS.tabBarH +
    (props.dock.enabled ? dockHeight() : 0) +
    (props.bottomBar ? METRICS.periodBarH + FLOAT_STACK_GAP : 0) +
    (showFloatingTask() ? METRICS.taskFloatH + FLOAT_STACK_GAP : 0);
  /**
   * 内容区底部内边距：键盘打开时按键盘让位（它盖住的比浮层还多），
   * 否则按浮层栈让位。少了这一条，点开输入框后最后一行内容就再也滚不出来。
   */
  const contentBottomInset = () => Math.max(bottomStackHeight(), keyboardLift()) + 16;
  /**
   * AI 页自己的底部让位。
   *
   * 这里不能用上面的 `contentBottomInset`：键盘打开时输入条仍然在键盘上方，
   * 内容必须让出「键盘高度 + 输入条高度」，只让键盘会让最后一条消息被输入条压住。
   * 键盘收起时与其它页一样让出 Tab Bar + 输入条。
   */
  const aiContentBottomInset = () =>
    (keyboardLift() > 0
      ? keyboardLift() + (props.dock.enabled ? dockHeight() : 0)
      : bottomStackHeight()) + 16;

  // 主内容列只创建一次：宽度这类逐帧变化的值走属性表达式（只改样式，不重建子树）。
  const content = (
    <View
      class="flex-col"
      style={{
        flexGrow: 1,
        minWidth: 0,
        minHeight: 0,
        // 手机：什么都不铺，让窗口渐变直接露出来（原本这里是 `winBg`，渐变的顶色
        // 只在状态栏那条 44px 里看得见，等于没落地）。
        // 桌面：铺一层半透明白当「内容面」，渐变透上来但压到不抢戏的强度。
        backgroundColor: narrow() ? "transparent" : c().contentBg,
      }}
    >
      {/*
        Android 窄屏：这一条透明采图提供者排在同为 zIndex 5 的工具栏之前（DOM 靠前
        = 画在工具栏键之下、NarrowTopEdge 的 z4 之上），Java 每帧只为它拍一张顶栏
        背景，工具栏键的玻璃共用这一张（docs/performance.md §17）。宽屏没有它，
        GlassSurface 的 sharedBackdrop 也不会生效，仍走各自的采图。
      */}
      {glassCaptureActive() ? (
        <GlassCaptureProvider
          testID="glass-capture-top"
          style={{
            top: 0,
            left: 0,
            right: 0,
            height: METRICS.narrowHeadH + 12,
            zIndex: 5,
          }}
        />
      ) : null}
      {props.page === "timer" ? null : (
        <Toolbar
          view={toolbarView()}
          availableWidth={contentWidth()}
          narrow={narrow()}
          onAction={props.actions.onToolbarAction}
          onSegment={props.actions.onToolbarSegment}
          onSearchChange={props.actions.onSearchChange}
        />
      )}
      {props.offlineBanner ? (
        <View
          style={{
            marginTop: 10,
            marginLeft: narrow() ? METRICS.gutterNarrow : METRICS.gutter,
            marginRight: narrow() ? METRICS.gutterNarrow : METRICS.gutter,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 8,
            backgroundColor: c().warningSoft,
          }}
        >
          <Text style={{ color: c().warningText, fontSize: 12 }}>{props.offlineBanner}</Text>
        </View>
      ) : null}
      {props.page === "ai" ? (
        <View
          class="flex-col"
          style={{
            flexGrow: 1,
            minWidth: 0,
            minHeight: 0,
            paddingBottom: aiContentBottomInset(),
          }}
        >
          {props.children}
        </View>
      ) : props.fill === true ? (
        <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
          {props.children}
        </View>
      ) : (
        <Scroll class="flex-1">
          <View
            style={
            narrow()
              ? {
                  width: contentWidth(),
                  boxSizing: "border-box",
                  paddingLeft: METRICS.gutterNarrow,
                  paddingRight: METRICS.gutterNarrow,
                  paddingTop: props.page === "timer" ? 12 : METRICS.narrowHeadH,
                  paddingBottom: contentBottomInset(),
                }
                : {
                    width: contentWidth(),
                    boxSizing: "border-box",
                    paddingLeft: METRICS.gutter,
                    paddingRight: METRICS.gutter,
                    paddingTop: 16,
                    paddingBottom: showFloatingTask() ? METRICS.taskFloatH + 36 : 20,
                  }
            }
          >
            {props.children}
          </View>
        </Scroll>
      )}
      {narrow() ? <NarrowTopEdge /> : null}
      <HistPanel
        view={props.hist}
        narrow={narrow()}
        onQueryChange={props.actions.onHistQueryChange}
        onJump={props.actions.onHistJump}
        onClose={props.actions.onCloseHist}
      />
      {/*
        详情浮层常驻挂载：开合交给组件自己的 presence。
        以前写的是 props.inspector ? <Inspector/> : null——关闭的同一帧整棵树就没了，
        收回动画没有载体（见 docs/design/motion.md）。
      */}
      <Inspector
        view={props.inspector}
        narrow={narrow()}
        onClose={props.actions.onCloseInspector}
      >
        {props.inspectorContent}
      </Inspector>
    </View>
  );

  /**
   * 桌面左二栏的清单。只创建一次：它跟着 AppShell 重跑重建的话，列表的滚动位置
   * 与搜索框的焦点都会丢。
   */
  const listPane = (
    <ListPane
      view={props.list}
      searchQuery={props.searchQuery}
      narrow={false}
      header={props.listHeader}
      onSearchChange={props.actions.onSearchChange}
      onRow={props.actions.onListRow}
    />
  );

  return (
    <View
      class="flex-1 flex-col"
      style={{
        // 窗口底只有一块渐变：手机用 `appBg`，桌面用同色相加宽一档的 `deskBg`；
        // 三栏都是叠在它上面的材质，`winBg` 只作渐变不可用时的兜底色。
        backgroundColor: c().winBg,
        backgroundImage: narrow() ? c().appBg : c().deskBg,
        // 横屏挖孔 / 圆角：渐变仍然铺满屏幕，浮层与三栏整体让位。
        paddingLeft: sideInsets().left,
        paddingRight: sideInsets().right,
      }}
    >
      {/*
        状态栏：手机由系统画（真实时钟、信号、电量，图标颜色随外观切换），
        壳只让出安全区那一条；桌面/网页没有系统状态栏，才自绘原型里的那一条。
        两者都画就是截图里那种「两个时钟叠在一起」。
      */}
      {narrow() && showsMockStatusBar() ? (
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
      {/* 系统状态栏的安全区空行：窄屏、宽屏（横屏三栏）都要，否则内容钻到时钟底下。 */}
      {showsMockStatusBar() ? null : <View style={{ height: statusBarSlot() }} />}

      {/*
        页面区：整体让出底部手势条 / 导航栏。桌面三栏与窄屏页面都走这里，
        否则侧栏最下面的账号行、列表最后一张卡会被系统横条压住。
        铺满屏幕的渐变在根节点上，所以让位不影响沉浸。
      */}
      <View
        class="flex-row"
        style={{ flexGrow: 1, minHeight: 0, paddingBottom: homeBarSlot() }}
      >
        {narrow() ? null : (
          <Rail
            groups={props.navGroups}
            activeId={props.navPage ?? props.page}
            account={props.account}
            collapsed={props.railCollapsed}
            onToggleCollapsed={props.actions.onToggleRail}
            onNavigate={props.actions.onNavigate}
            onOpenAccount={props.actions.onOpenAccount}
          />
        )}
        {narrow()
          ? showNarrowList()
            ? (
              <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
                {/* 列表屏的顶栏同样是悬浮键，列表从它下面滚过时需要同一层渐隐。 */}
                <NarrowTopEdge />
                {glassCaptureActive() ? (
                  <GlassCaptureProvider
                    testID="glass-capture-top-list"
                    style={{
                      top: 0,
                      left: 0,
                      right: 0,
                      height: METRICS.narrowHeadH + 12,
                      zIndex: 5,
                    }}
                  />
                ) : null}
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
                  header={props.listHeader}
                  narrowBottomInset={contentBottomInset()}
                  onSearchChange={props.actions.onSearchChange}
                  onRow={props.actions.onListRow}
                />
              </View>
            )
            : null
          : showList()
            ? // 左二栏的替身：日程的浏览列、番茄钟的「安排专注」都走这里。
              // 由调用方决定给不给，壳不再按页面名硬编码。
              (props.listPane ?? listPane)
            : null}
        {showNarrowList() ? null : content}
      </View>

      {/*
        Android 窄屏：底部外壳（AI 输入条、底部周期/课表条、悬浮任务胶囊、Tab Bar、
        主屏键）共用的透明采图提供者。同为 zIndex 6，DOM 排在 AiDock 与底部条之前
        = 画在底部渐隐（z5）之后、所有底部玻璃面之下；键盘抬起时跟着上移。
        docs/performance.md §17。
      */}
      {glassCaptureActive() ? (
        <GlassCaptureProvider
          testID="glass-capture-bottom"
          style={{
            left: 0,
            right: 0,
            bottom: keyboardLift(),
            height: bottomStackHeight() + homeBarSlot() + 48,
            zIndex: 6,
          }}
        />
      ) : null}

      <AiDock
        view={props.dock}
        narrow={narrow()}
        leftInset={leftInset()}
        page={props.page}
        onChange={props.actions.onComposerChange}
        onSubmit={props.actions.onComposerSubmit}
        onFocus={props.actions.onComposerFocus}
        onStop={props.actions.onStopRun}
        onOpenModelPicker={props.actions.onOpenModelPicker}
        onPickAttachment={props.actions.onPickAttachment}
        onRemoveAttachment={props.actions.onRemoveAttachment}
        onPasteFiles={props.actions.onPasteFiles}
        onDockHeight={(height) => dockHeight.set(height)}
      />

      {/* 键盘打开时这一行让给输入框：它本来就在底部第三行，抬到键盘上会压住输入区。 */}
      {narrow() && props.bottomBar && keyboardLift() === 0 ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: bottomBarInset(),
            zIndex: 6,
            paddingLeft: METRICS.tabMarginX,
            paddingRight: METRICS.tabMarginX,
            pointerEvents: "none",
          }}
        >
          {props.bottomBar}
        </View>
      ) : null}

      <If when={showFloatingTask()}>
        <View
          testID="task-float-slot"
          style={
            narrow()
              ? {
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: floatingTaskInset(),
                  zIndex: 6,
                  paddingLeft: METRICS.gutterNarrow,
                  paddingRight: METRICS.gutterNarrow,
                  alignItems: "center",
                  pointerEvents: "box-none",
                }
              : {
                  position: "absolute",
                  left: leftInset(),
                  right: 0,
                  bottom: floatingTaskInset(),
                  zIndex: 6,
                  paddingLeft: METRICS.gutter,
                  paddingRight: METRICS.gutter,
                  alignItems: "center",
                  pointerEvents: "box-none",
                }
          }
        >
          {props.floatingTask ?? null}
        </View>
      </If>

      {/* 底部渐隐：内容滚到下面时先淡出，再从玻璃条上面穿过时不会露出文字与网格。 */}
      {narrow() ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            // 渐隐要盖到屏幕最底：浮层栈之外再加手势条让位，
            // 否则手势条那一带会露出没被淡出的内容。
            height: bottomStackHeight() + homeBarSlot() + 28,
            zIndex: 5,
            pointerEvents: "none",
            backgroundImage: `linear-gradient(180deg, rgba(0,0,0,0) 0%, ${c().appBgEnd} 58%)`,
          }}
        />
      ) : null}

      {narrow() ? (
        <TabBar
          view={props.tabbar}
          moreOpen={props.moreOpen}
          // 底栏几何恒定：主胶囊 + 常驻「主页」圆键。以前那颗搜索键按页面显隐，
          // 于是每切一次页面主胶囊就变宽、底栏跟着抖——搜索因此搬到日程页顶栏左侧。
          onNavigate={props.actions.onNavigate}
          onToggleMore={props.actions.onToggleMore}
        />
      ) : null}
      {narrow() ? (
        <MorePanel
          items={props.tabbar.items}
          activeId={props.navPage ?? props.page}
          open={props.moreOpen}
          rightInset={METRICS.tabMarginX + METRICS.tabGap + METRICS.tabKey + 6}
          onNavigate={props.actions.onNavigate}
          onClose={props.actions.onToggleMore}
        />
      ) : null}

      {/* 壳根部浮层插槽（模型选择 Sheet / 专注抽屉 / 沉浸层）：
          放在壳根节点而非 content 内，保证窄屏处于列表屏（如设置/插件列表）时同样可打开。 */}
      {props.overlay}

      {/*
        底部横条：手机上有系统手势条，壳不再自绘（画了就是两条）；
        桌面/网页预览里保留这一条代表 home indicator。
      */}
      {narrow() && showsMockHomeBar() ? (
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

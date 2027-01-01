// 应用壳：桌面三栏（导航 / 列表 / 主内容）+ 每视图工具栏；
// 窄窗口下切到「列表屏 ↔ 详情屏」与悬浮式 Tab Bar、常驻 AI 输入框。
// 壳按视图模型渲染并把交互上抛；数据投影、权限判断与路由解析由宿主/适配层负责。

import { Canvas, View, computed, effect, signal, windowSize } from "nsh";
import type { JSX } from "nsh";
import { Rail } from "./components/Rail";
import { ListPane } from "./components/ListPane";
import { TabBar, MorePanel } from "./components/TabBar";
import { AiDock } from "./components/AiDock";
import { GlassCaptureProvider } from "./components/GlassCaptureProvider";
import { NarrowTopEdge, PageShell } from "./shell/PageShell.tsx";
import { TitleBar } from "./shell/TitleBar.tsx";
import { BottomBarLayer } from "./shell/BottomBarLayer.tsx";
import { bottomBarActiveKind, type BottomBarKind, type BottomBarModel } from "./shell/bottomBar.ts";
import { createBottomBarPresence } from "./shell/bottomBarRuntime.ts";
import {
  MobileBottomEdge,
  MobileStatusBar,
  largeTitleCollapseProgress,
} from "./shell/mobile/index.ts";
import { hideSyncWhenCramped, resolveShell } from "./shell/registry.ts";
import { shellGlassCaptureActive } from "./lib/glassCapture";
import { glassRefracts } from "./lib/glassRuntime";
import { HistPanel, Inspector } from "./components/Panels";
import { buildToolbarView } from "./toolbar";
import type { ToolbarInput } from "./toolbar";
import { METRICS, NARROW_BREAK, palette } from "./theme";
import { IOS27_METRICS, IosHomeIndicator } from "./ui/ios27";
import type { MotionRect } from "./ui/containerMotionTokens";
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
  PastedFileLike,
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
  /** origin = 被点工具栏键的矩形（容器遮罩过渡从按键起跳）。 */
  readonly onToolbarAction: (id: string, origin?: MotionRect | null) => void;
  readonly onToolbarSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
  /** origin = 被点行的矩形（容器遮罩过渡从行起跳）。 */
  readonly onListRow: (row: ListRowView, origin?: MotionRect | null) => void;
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
  /** 输入框粘贴 / 拖入图片或文件。 */
  readonly onPasteFiles?: (files: readonly PastedFileLike[], uris?: readonly string[]) => void;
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
   * 窄屏底部、Tab Bar 之上的悬浮操作行（纯视图模型数据，不传 JSX）。
   *
   * 哪一页用哪种控件、什么时候显示由 `registry.ts` 的 `bottomBar` 声明与壳上下文决定；
   * 这里只传当前页的模型数据，显隐切换、种类替换与内部子件增删都由壳统一播动画。
   */
  readonly bottomBar?: BottomBarModel;
  /** 全屏训练 / 跑步任务覆盖层已挂载：底部悬浮行让位（走退场动画而非立即卸载）。 */
  readonly taskOverlayActive?: boolean;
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
 * 手机状态栏右侧的信号 / Wi-Fi / 电量图标（iOS 27 18 Pro 比例，用 Canvas 精细绘制）。
 * 装饰图标：读屏由上方时间文字承担，画布对无障碍树隐藏、不单独播报。
 */
function StatusIcons() {
  const c = () => palette();
  return (
    <Canvas
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 68, height: 13 }}
      draw={(cx) => {
        const ink = c().label1;
        cx.fillStyle = ink;
        // 4 根圆头信号柱（对照 Sketch Status Bars/iPhone 18 Pro）
        const bars = [
          { x: 0, h: 4.5 },
          { x: 4.5, h: 6.8 },
          { x: 9, h: 9.2 },
          { x: 13.5, h: 11.5 },
        ];
        for (const b of bars) {
          cx.beginPath();
          cx.roundRect(b.x, 12.2 - b.h, 2.8, b.h, 1.4);
          cx.fill();
        }
        // Wi-Fi 扇形三弧 + 底部圆点
        cx.strokeStyle = ink;
        cx.lineWidth = 1.5;
        cx.lineCap = "round";
        cx.beginPath();
        cx.arc(28, 11, 1.15, 0, Math.PI * 2);
        cx.fill();
        cx.beginPath();
        cx.arc(28, 11.2, 4.4, Math.PI * 1.24, Math.PI * 1.76);
        cx.stroke();
        cx.beginPath();
        cx.arc(28, 11.2, 7.6, Math.PI * 1.24, Math.PI * 1.76);
        cx.stroke();
        // 圆角电池外壳 + 内芯 + 右侧极头
        cx.lineWidth = 1.1;
        cx.globalAlpha = 0.42;
        cx.beginPath();
        cx.roundRect(41, 0.8, 22.5, 11.4, 3.2);
        cx.stroke();
        cx.globalAlpha = 1;
        cx.beginPath();
        cx.roundRect(43, 2.7, 18.5, 7.6, 1.6);
        cx.fill();
        cx.globalAlpha = 0.45;
        cx.beginPath();
        cx.roundRect(64.6, 4.4, 1.8, 4.2, 0.9);
        cx.fill();
        cx.globalAlpha = 1;
      }}
    />
  );
}

/**
 * 顶部滚动边缘渐隐（`NarrowTopEdge`）跟着主内容列一起搬进了 `src/shell/PageShell.tsx`。
 *
 * 主内容列与窄屏列表屏用的必须是同一份实现：以前两处各写一遍，渐隐高度各算各的，
 * 滚到顶栏下面时两边颜色对不上。现在这里是唯一的导出点，两块区域共用。
 */

export function AppShell(props: AppShellProps) {
  const c = () => palette();
  /** 常驻输入区布局后的高度：任务浮窗 / 悬浮条按它让位（收纳面板已改为贴着 Tab Bar，不再用它） */
  // 窄屏输入条现在是两行（输入 + 模型/发送），初始值取一行的近似高度即可，
  // 首次布局后 onDockHeight 会立即回传真实高度。
  const dockHeight = signal<number>(METRICS.composerDockHNarrow);
  /** 窄屏列表屏的大标题滚动偏移（随切页重置为 0）。 */
  const listScrollY = signal(0);
  effect(() => {
    void props.page;
    void props.pane;
    listScrollY.set(0);
  });
  const listTitleCollapse = () =>
    props.mobileSearchOpen ? 1 : largeTitleCollapseProgress(listScrollY());
  /**
   * 断点与阈值一律走 `computed`：窗口尺寸每帧都在变，但这些值只在跨过阈值时才变。
   * 直接读 `windowSize()` 会让所有读它的 getter 每帧重跑——它们创建的元素会被整棵重建，
   * 拖动窗口边缘时每一帧都在重新挂载页面。
   */
  const narrow = computed(() => windowSize().width <= NARROW_BREAK);
  /**
   * 左二栏是否出现。整页直出的页面（AI / AI 控制中心 / 主页）在 `src/leftPanes.ts` 里
   * 登记为 `none`，App 侧据此传 `listPaneHidden`——壳不再按页面名判一次。
   */
  const showList = () => props.listPaneHidden !== true;
  /** 窄屏只有具备列表投影的页面才能落入列表屏；整页直出的页面（如 AI / AI 控制中心）永不渲染空白列表占位。 */
  const showNarrowList = () => narrow() && props.pane === "list" && showList();
  const leftInset = () =>
    (props.railCollapsed ? METRICS.railCollapsedW : METRICS.railW) +
    (showList() ? (props.listPaneWidth ?? METRICS.listW) : 0);
  /** 主内容列宽度：Scroll 的内容宽度不受视口约束，必须显式给出；窄屏下 rail/list 不占位 */
  const contentWidth = () =>
    Math.max(0, windowSize().width - (narrow() ? 0 : leftInset()));
  /**
   * 标题栏本来就挤满的页面（日程 5 个视角分段、课表 3 个视图分段）：内容列偏窄时把同步胶囊
   * 让给标题。哪几页算「挤满」由注册表的 `chrome.hideSyncWhenCramped` 说，不在这里按页面名判。
   */
  const toolbarSync = computed(() =>
    hideSyncWhenCramped(props.toolbar.page) && contentWidth() < 900 ? undefined : props.sync,
  );
  const toolbarView = () => ({
    ...buildToolbarView(props.toolbar),
    sync: toolbarSync(),
  });
  /**
   * 这一页的壳登记（`src/shell/registry.ts`）：标题栏、主内容区排版、底部导航与
   * 悬浮操作行全按它声明渲染，不在这里按页面名分叉。查表是纯函数，所以不缓存。
   */
  const shell = () => resolveShell(props.page);
  const showFloatingTask = computed(
    () => props.floatingTaskVisible === true && !props.moreOpen && keyboardLift() === 0,
  );
  /** 底部导航目标显隐：由窗口宽度与注册表 `tabBar` 共同决定（presence 负责退场期间继续挂载）。 */
  const tabBarTarget = computed(() => narrow() && shell().tabBar);
  const tabBarSlotH = () => (tabBarTarget() ? METRICS.tabBarH : 0);
  /** 底部悬浮操作行的目标种类：只有这一处按上下文判定，宿主不再自己筛一遍条件。 */
  const activeBottomBarKind = computed<BottomBarKind | null>(() =>
    bottomBarActiveKind({
      page: props.page,
      narrow: narrow(),
      pane: props.pane,
      mobileSearchOpen: props.mobileSearchOpen,
      moreOpen: props.moreOpen,
      keyboardOpen: keyboardLift() > 0,
      taskOverlayActive: props.taskOverlayActive === true,
    }),
  );
  const bottomBarTarget = computed(() => activeBottomBarKind() !== null);
  /** 底部导航条进出场（首次挂载直接落终值，窄→宽或声明翻转时先播退场再卸载）。 */
  const tabBarPresence = createBottomBarPresence({
    open: () => tabBarTarget(),
    variant: "bar",
  });
  const floatingTaskInset = () =>
    floatingTaskBottomOffset({
      narrow: narrow(),
      tabBarH: tabBarSlotH(),
      homeBar: homeBarSlot(),
      dockEnabled: props.dock.enabled,
      dockHeight: dockHeight(),
      hasBottomBar: bottomBarTarget(),
      periodBarH: METRICS.periodBarH,
    });
  /**
   * 底部悬浮行的落点：Tab Bar（若本页声明显示）之上；常驻输入区启用时再让出它的高度与 8px 间距。
   * 输入区没启用时它就是底部第二行，启用时是第三行——两种都够得着。
   */
  const bottomBarInset = () =>
    tabBarSlotH() + homeBarSlot() + (props.dock.enabled ? dockHeight() + FLOAT_STACK_GAP : 0);
  /**
   * 底部叠起来的浮层总高：Tab Bar（若显示）+ 系统手势条让位 + 常驻输入区 + 目标悬浮行 + 任务胶囊。
   * 内容区底部内边距按目标态让位：退场中的玻璃条可以短暂掠过内容上方，内容不必跟着多留一段再缩回。
   */
  const bottomStackHeight = () =>
    tabBarSlotH() +
    (props.dock.enabled ? dockHeight() : 0) +
    (bottomBarTarget() ? METRICS.periodBarH + FLOAT_STACK_GAP : 0) +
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

  /**
   * 主内容列只创建一次：宽度这类逐帧变化的值走属性表达式（只改样式，不重建子树）。
   */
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
        标题栏 + 标题按钮区 + 主内容区走同一个页面壳（`src/shell/PageShell.tsx`）：
        这一页要不要标题栏、内容区要不要包 Scroll、底部按哪种口径让位，
        由注册表的 `chrome` 决定，不再在这里按页面名分叉。
      */}
      <PageShell
        definition={shell()}
        narrow={narrow()}
        availableWidth={contentWidth()}
        toolbar={toolbarView()}
        banner={props.offlineBanner}
        fill={props.fill === true}
        bottomInset={contentBottomInset()}
        composerInset={aiContentBottomInset()}
        floatingTaskVisible={showFloatingTask()}
        captureGlass={shellGlassCaptureActive() && glassRefracts()}
        onAction={props.actions.onToolbarAction}
        onSegment={props.actions.onToolbarSegment}
        onSearchChange={props.actions.onSearchChange}
      >
        {props.children}
      </PageShell>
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
        <MobileStatusBar timeLabel={props.statusTimeLabel} icons={<StatusIcons />} />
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
                {/* 采图 provider 只在有折射 consumer 的高档挂载：低/中档不白做逐帧同步截帧回读。 */}
                {shellGlassCaptureActive() && glassRefracts() ? (
                  <GlassCaptureProvider
                    testID="glass-capture-top-list"
                    style={{
                      top: 0,
                      left: 0,
                      right: 0,
                      height: Math.max(IOS27_METRICS.scrollEdgeTopSoftH, METRICS.narrowHeadH) + 8,
                      zIndex: 5,
                    }}
                  />
                ) : null}
                {/* 列表屏的标题栏与内容屏是同一个控件（`TitleBar`），滚缩大标题时行内标题渐显。 */}
                <TitleBar
                  view={toolbarView()}
                  availableWidth={windowSize().width}
                  narrow
                  hidden={false}
                  inlineTitleOpacity={listTitleCollapse()}
                  onAction={props.actions.onToolbarAction}
                  onSegment={props.actions.onToolbarSegment}
                  onSearchChange={props.actions.onSearchChange}
                />
                <ListPane
                  view={props.list}
                  searchQuery={props.searchQuery}
                  narrow
                  header={props.listHeader}
                  largeTitle={props.mobileSearchOpen ? undefined : toolbarView().title}
                  largeTitleCollapse={listTitleCollapse()}
                  onScrollY={(y) => listScrollY.set(y)}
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
        高度紧贴最顶一颗底部壳控件上方留 6pt 余量（`GlassSurface` 折射溢出为 0），
        避免向上越界盖住页内悬浮控件（如日程浏览模式的时间跳转器 `TextureView`）而
        触发 `Backdrop.requiresHardwareView` 退回慢速 `HardwareRenderer`。
        docs/performance.md §17。
      */}
      {shellGlassCaptureActive() && glassRefracts() ? (
        <GlassCaptureProvider
          testID="glass-capture-bottom"
          style={{
            left: 0,
            right: 0,
            bottom: keyboardLift(),
            height: bottomStackHeight() + homeBarSlot() + (showFloatingTask() ? 14 : 6),
            zIndex: 6,
          }}
        />
      ) : null}

      <AiDock
        view={props.dock}
        narrow={narrow()}
        dimmed={narrow() && props.moreOpen}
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

      {/* 键盘打开时这一行让给输入框：退场期间留在原槽位淡出，不跟着键盘升起。 */}
      <BottomBarLayer
        activeKind={activeBottomBarKind()}
        bottomInset={bottomBarInset()}
        model={props.bottomBar}
      />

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

      {/* 底部滚动柔边：统一委托至 iOS 27 `MobileBottomEdge`（IosScrollEdgeEffect + GradualBlur）。 */}
      {narrow() ? (
        <MobileBottomEdge height={bottomStackHeight() + homeBarSlot() + 28} />
      ) : null}

      {/* 底部标签栏按注册表 `tabBar` + 窄屏声明式驱动：非首次挂载的显隐走 presence 动画。 */}
      <If when={tabBarPresence.mounted()}>
        <TabBar
          view={props.tabbar}
          moreOpen={props.moreOpen}
          // 底栏几何恒定：主胶囊 + 常驻「主页」圆键。搜索键在日程页顶栏左侧。
          // 退场期间回调加 closing 守卫，避免退场残影触发导航。
          onNavigate={(id) => {
            if (!tabBarPresence.closing()) props.actions.onNavigate(id);
          }}
          onToggleMore={() => {
            if (!tabBarPresence.closing()) props.actions.onToggleMore();
          }}
          style={tabBarPresence.panelStyle()}
          disabled={tabBarPresence.closing()}
        />
      </If>
      <If when={tabBarTarget()}>
        <MorePanel
          items={props.tabbar.items}
          activeId={props.navPage ?? props.page}
          open={props.moreOpen}
          rightInset={METRICS.tabMarginX + METRICS.tabGap + METRICS.tabKey + 4}
          onNavigate={props.actions.onNavigate}
          onClose={props.actions.onToggleMore}
        />
      </If>

      {/* 壳根部浮层插槽（模型选择 Sheet / 专注抽屉 / 沉浸层）：
          显式抬到 zIndex 20（高于底栏 z6、输入条 z6..8、更多菜单 z12 与 Inspector z14），
          避免 `overlay` 根容器缺省 zIndex 0 被底部常驻输入条拦截点击。 */}
      {props.overlay ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            zIndex: 20,
            pointerEvents: "box-none",
          }}
        >
          {props.overlay}
        </View>
      ) : null}

      {/*
        底部横条：手机上有系统手势条，壳不再自绘（画了就是两条）；
        桌面/网页预览里统一走 iOS 27 `IosHomeIndicator`（144×5pt）。
      */}
      {narrow() && showsMockHomeBar() ? (
        <View
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 25,
            pointerEvents: "none",
          }}
        >
          <IosHomeIndicator />
        </View>
      ) : null}
    </View>
  );
}

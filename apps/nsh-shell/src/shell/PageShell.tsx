// 页面壳：标题栏 + 标题按钮区 + 主内容区，一页的全部「壳」都在这里。
//
// 这是壳的四个统一控件的组合层（第四个是底栏，由 `src/app.tsx` 通过
// `src/shell/BottomBarLayer.tsx` 按 `registry.ts` 的 `tabBar` / `bottomBar` 声明摆在页面区下方）：
//
//   <PageShell>                      ← 本文件：内容列
//     ├─ 玻璃采图提供者（Android 窄屏）
//     ├─ <TitleBar>                  ← 标题栏 + 标题按钮区（src/shell/TitleBar.tsx）
//     ├─ 离线 / 错误告警条
//     ├─ 主内容区                     ← scroll / fill / composer 三种排版
//     └─ 顶部滚动边缘渐隐
//
// 页面只交内容（`children`），不再自己画标题、不再自己判断「这一页要不要 Scroll」。
// 之前这些判断是 `src/app.tsx` 里按页面名写的字面量（`props.page === "ai"`、
// `props.page === "timer"`、`props.fill`），现在由 `registry.ts` 的 `chrome` 决定。
//
// 主内容区为什么不单独成一个组件：三种排版各自是不同根节点（Scroll / View），
// 而组件体只执行一次，写在外面的三元式不会随属性变化重算。所以分支留在 JSX
// 表达式里（与原实现一致），由壳这一层统一持有。

import { Text, View, effect, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassCaptureProvider } from "../components/GlassCaptureProvider";
import { GradualBlur } from "../components/GradualBlur";
import { RubberBandScrollView } from "../components/RubberBandScrollView.tsx";
import { METRICS, palette } from "../theme";
import { IOS27_METRICS, IosScrollEdgeEffect } from "../ui/ios27";
import type { ToolbarView } from "../view";
import type { MotionRect } from "../ui/containerMotionTokens";
import { TitleBar } from "./TitleBar.tsx";
import { MobileLargeTitle, largeTitleCollapseProgress } from "./mobile/index.ts";
import type { PageShellDefinition } from "./types.ts";

export interface PageShellProps {
  /** 这一页壳的登记（`resolveShell(page)`）。 */
  readonly definition: PageShellDefinition;
  readonly narrow: boolean;
  /** 主内容列可用宽度：标题栏两侧留位与内容宽度都按它算。 */
  readonly availableWidth: number;
  readonly toolbar: ToolbarView;
  /** 离线 / 启动失败等一次性告警条。 */
  readonly banner?: string;
  /** 内容区自己排版（虚拟列表需要确定高度）；与 `chrome.fill` 任一成立即生效。 */
  readonly fill?: boolean;
  /** 内容区底部让位：普通页按浮层栈，会话页按「键盘 + 输入条」。 */
  readonly bottomInset: number;
  readonly composerInset: number;
  /** 有跨页进行中的任务时，桌面内容区底部要多让一截胶囊。 */
  readonly floatingTaskVisible?: boolean;
  /** Android 窄屏：为顶栏玻璃拍一张共用背景图。 */
  readonly captureGlass?: boolean;
  readonly onAction: (id: string, origin?: MotionRect | null) => void;
  readonly onSegment: (id: string) => void;
  readonly onSearchChange: (value: string) => void;
  readonly children?: JSX.Element;
}

const BANNER_MARGIN_TOP = 10;

/**
 * 顶部滚动边缘效果（HIG《Adopting Liquid Glass》§ Controls：内容滚到悬浮控件下方时
 * 要有 scroll edge effect 保住可读性）。窄屏顶栏是脱离文档流的悬浮键，页面从它下面
 * 滚过；这一层用画布顶色把顶栏占据的那一条渐隐掉，静止时正好落在内容起点之上
 * （内容 paddingTop = narrowHeadH），不遮内容。
 * zIndex 4 让它压住滚动内容、又位于悬浮工具栏（zIndex 5）之下。
 */
export function NarrowTopEdge() {
  const c = () => palette();
  // 渐隐带严格对齐悬浮顶栏高度 `METRICS.narrowHeadH`（58pt），静止时正好止步于内容起点之上，
  // 保证「今日日程」与 34pt 大标题静止态完全锐利，仅在内容滚入顶栏下方时触发柔边虚化。
  const edgeHeight = METRICS.narrowHeadH;
  return (
    <View
      testID="narrow-top-edge"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        height: edgeHeight,
        zIndex: 4,
        pointerEvents: "none",
      }}
    >
      <IosScrollEdgeEffect
        edge="top"
        mode="soft"
        height={edgeHeight}
        baseColor={c().appBgStart}
        zIndex={0}
      />
      <GradualBlur position="top" height={edgeHeight - 4} strength={1.35} divCount={5} curve="ease-out" zIndex={1} />
    </View>
  );
}

export function PageShell(props: PageShellProps) {
  const c = () => palette();
  const chrome = () => props.definition.chrome;
  const scrollY = signal(0);
  // 切换页面时归零大标题滚动进度，避免上一页的滚动量带入新页顶栏。
  effect(() => {
    void props.definition.id;
    scrollY.set(0);
  });
  const useFill = () => props.fill === true || chrome().fill === true;
  const useLargeTitle = () =>
    props.narrow &&
    chrome().titleBar !== false &&
    chrome().largeTitle === true &&
    chrome().bottomInset !== "composer" &&
    !useFill() &&
    props.toolbar.search?.open !== true;
  const collapseProgress = () => (useLargeTitle() ? largeTitleCollapseProgress(scrollY()) : 1);
  /** 窄屏内容顶部：缺省让出悬浮标题栏整条，声明 `narrowPaddingTop` 的页面可自行覆盖。 */
  const narrowPaddingTop = () => chrome().narrowPaddingTop ?? METRICS.narrowHeadH;
  /** 页面壳标准内容区留白：普通页给滚动内容 View，`fillPadding` 页给自管滚动容器。 */
  const contentPaddingStyle = (): ViewStyle =>
    props.narrow
      ? {
          width: props.availableWidth,
          boxSizing: "border-box",
          paddingLeft: METRICS.gutterNarrow,
          paddingRight: METRICS.gutterNarrow,
          paddingTop: narrowPaddingTop(),
          paddingBottom: props.bottomInset,
        }
      : {
          width: props.availableWidth,
          boxSizing: "border-box",
          paddingLeft: METRICS.gutter,
          paddingRight: METRICS.gutter,
          paddingTop: 16,
          paddingBottom:
            props.floatingTaskVisible === true ? METRICS.taskFloatH + 36 : 20,
        };

  return (
    <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
      {/*
        Android 窄屏：这一条透明采图提供者排在同为 zIndex 5 的工具栏之前（DOM 靠前
        = 画在工具栏键之下、NarrowTopEdge 的 z4 之上），Java 每帧只为它拍一张顶栏
        背景，工具栏键的玻璃共用这一张（docs/performance.md §17）。宽屏没有它，
        GlassSurface 的 sharedBackdrop 也不会生效，仍走各自的采图。
      */}
      {props.captureGlass === true ? (
        <GlassCaptureProvider
          testID="glass-capture-top"
          style={{
            top: 0,
            left: 0,
            right: 0,
            height: Math.max(IOS27_METRICS.scrollEdgeTopSoftH, METRICS.narrowHeadH) + 8,
            zIndex: 5,
          }}
        />
      ) : null}

      <TitleBar
        view={props.toolbar}
        availableWidth={props.availableWidth}
        narrow={props.narrow}
        hidden={chrome().titleBar === false}
        inlineTitleOpacity={collapseProgress()}
        onAction={props.onAction}
        onSegment={props.onSegment}
        onSearchChange={props.onSearchChange}
      />

      {props.banner ? (
        <View
          style={{
            marginTop: BANNER_MARGIN_TOP,
            marginLeft: props.narrow ? METRICS.gutterNarrow : METRICS.gutter,
            marginRight: props.narrow ? METRICS.gutterNarrow : METRICS.gutter,
            paddingLeft: 12,
            paddingRight: 12,
            paddingTop: 8,
            paddingBottom: 8,
            borderRadius: 12,
            backgroundColor: c().warningSoft,
          }}
        >
          <Text style={{ color: c().warningText, fontSize: 12 }}>{props.banner}</Text>
        </View>
      ) : null}

      {chrome().bottomInset === "composer" ? (
        /* AI 会话面：键盘打开时输入条仍在键盘上方，内容要让出「键盘 + 输入条」。 */
        <View
          class="flex-col"
          style={{
            flexGrow: 1,
            minWidth: 0,
            minHeight: 0,
            // 窄屏顶栏是悬浮层：会话面同样从标题栏下方起排，不被顶部渐隐与玻璃键盖住。
            paddingTop: props.narrow && chrome().titleBar !== false ? narrowPaddingTop() : 0,
            paddingBottom: props.composerInset,
          }}
        >
          {props.children}
        </View>
      ) : useFill() ? (
        /* 虚拟列表 / 自管滚动主内容区：它们需要一只确定的、可滚动的高度，塞进外层 Scroll 就会长成无限高。 */
        <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
          {chrome().fillPadding === true ? (
            <View style={[{ flexGrow: 1, minHeight: 0 }, contentPaddingStyle()]}>
              {props.children}
            </View>
          ) : (
            props.children
          )}
        </View>
      ) : (
        /* 主页面滚动容器：手指/鼠标拖拽与滚轮越界统一走纯 translateY 橡皮筋（不用 scale 拉伸）。 */
        <RubberBandScrollView
          testID="page-shell-scroll"
          class="flex-1"
          onScroll={(event) => {
            if (useLargeTitle()) scrollY.set(Math.max(0, event.offset.y));
          }}
          contentStyle={contentPaddingStyle()}
        >
          <If when={useLargeTitle()}>
            <MobileLargeTitle
              title={props.toolbar.title}
              collapseProgress={collapseProgress()}
            />
          </If>
          {props.children}
        </RubberBandScrollView>
      )}

      {props.narrow ? <NarrowTopEdge /> : null}
    </View>
  );
}

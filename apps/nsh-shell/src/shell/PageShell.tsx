// 页面壳：标题栏 + 标题按钮区 + 主内容区，一页的全部「壳」都在这里。
//
// 这是壳的四个统一控件的组合层（第四个是底栏，由 `src/app.tsx` 直接摆在页面区下方）：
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

import { Scroll, Text, View } from "nsh";
import type { JSX } from "nsh";
import { GlassCaptureProvider } from "../components/GlassCaptureProvider";
import { METRICS, palette, withAlpha } from "../theme";
import type { ToolbarView } from "../view";
import { TitleBar } from "./TitleBar.tsx";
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
  /** 内容区自己排版（虚拟列表需要确定高度）。 */
  readonly fill?: boolean;
  /** 内容区底部让位：普通页按浮层栈，会话页按「键盘 + 输入条」。 */
  readonly bottomInset: number;
  readonly composerInset: number;
  /** 有跨页进行中的任务时，桌面内容区底部要多让一截胶囊。 */
  readonly floatingTaskVisible?: boolean;
  /** Android 窄屏：为顶栏玻璃拍一张共用背景图。 */
  readonly captureGlass?: boolean;
  readonly onAction: (id: string) => void;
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

export function PageShell(props: PageShellProps) {
  const c = () => palette();
  const chrome = () => props.definition.chrome;
  /** 窄屏内容顶部：沉浸页自己从 12px 起排，其余让出悬浮标题栏整条。 */
  const narrowPaddingTop = () => chrome().narrowPaddingTop ?? METRICS.narrowHeadH;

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
            height: METRICS.narrowHeadH + 12,
            zIndex: 5,
          }}
        />
      ) : null}

      <TitleBar
        view={props.toolbar}
        availableWidth={props.availableWidth}
        narrow={props.narrow}
        hidden={chrome().titleBar === false}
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
            borderRadius: 8,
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
            paddingBottom: props.composerInset,
          }}
        >
          {props.children}
        </View>
      ) : props.fill === true ? (
        /* 虚拟列表：它需要一只确定的、可滚动的高度，塞进外层 Scroll 就会长成无限高。 */
        <View class="flex-col" style={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
          {props.children}
        </View>
      ) : (
        <Scroll class="flex-1">
          <View
            style={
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
                  }
            }
          >
            {props.children}
          </View>
        </Scroll>
      )}

      {props.narrow ? <NarrowTopEdge /> : null}
    </View>
  );
}

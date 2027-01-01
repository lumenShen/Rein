// Apple iOS 27 UI Kit · Sheet（1:1 对照 `Sheets` & `Sheets (iPhone)` 50 个 Symbol）。
// 全应用唯一的 Sheet / 抽屉面板：窄屏 `medium` / `inspector`（四周内缩 8pt、r=34 液态玻璃）、
// `large`（贴底全宽、顶双角 r=38 实底）、桌面居中卡片（r=32）；`placement="bottom"`
// 让分栏训练 / 跑步等场景在宽屏也保持底部抽屉（而非居中对话框）。
// 统一内置 60×4pt 顶把手下拉关闭（`createDrawerDrag`）、关闭 / 主操作 / 返回键与叠层缩放栈。

import { View, cleanup, effect, signal, windowSize } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { createDrawerDrag } from "../../components/Drawer";
import { createPresence } from "../../lib/motionRuntime";
import { globalSheetStack, sheetTransformForDepth } from "../../lib/sheetStack";
import { homeBarSlot } from "../../lib/systemBars";
import { palette } from "../../theme";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import { dismissOnBack } from "./modalDismiss";
import {
  SheetGrabber,
  SheetHeader,
  type SheetLeadingAction,
  type SheetPrimaryAction,
} from "./SheetChrome";

let nextIosSheetId = 1;

export type Ios27SheetDetent = "medium" | "inspector" | "large";
export type Ios27SheetPlacement = "auto" | "bottom";

export type Ios27SheetLeadingAction = SheetLeadingAction;

export interface Ios27SheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly detent?: Ios27SheetDetent;
  /** `auto`：窄屏底部 / 宽屏居中卡片；`bottom`：宽窄屏都贴底（分栏训练 / 跑步等底部抽屉）。 */
  readonly placement?: Ios27SheetPlacement;
  readonly title?: string;
  readonly subtitle?: string;
  readonly desktopMaxWidth?: number;
  readonly desktopMaxHeight?: number;
  /** 铺满最大高度（表单 / 登录等需要稳定滚动区的 Sheet），而不是按内容高度收缩。 */
  readonly fill?: boolean;
  readonly showGrabber?: boolean;
  readonly grabberStyle?: ViewStyle;
  readonly grabberTestID?: string;
  readonly popupStyle?: ViewStyle;
  readonly surfaceColor?: string;
  readonly backdropColor?: string;
  readonly backdrop?: boolean;
  /** 内嵌在已让出安全区的沉浸页里时传 `false`，避免再叠一次手势条高度。 */
  readonly respectSafeArea?: boolean;
  /** 分栏训练：抽屉只盖左栏，右侧操控区继续可按。 */
  readonly insetRight?: number;
  readonly closeOnBackdrop?: boolean;
  readonly primaryAction?: SheetPrimaryAction;
  readonly leadingAction?: SheetLeadingAction;
  readonly headerTrailing?: JSX.Element;
  readonly footer?: JSX.Element;
  readonly zIndex?: number;
  readonly accessibilityLabel?: string;
  readonly closeTestID?: string;
  readonly closeLabel?: string;
  readonly testID?: string;
  readonly onClose: () => void;
  readonly children?: JSX.Element;
}

export function IosSheet(props: Ios27SheetProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const sheetId = `ios27-sheet-${nextIosSheetId++}`;
  const stackVersion = signal(0);
  const detent = () => props.detent ?? "medium";
  const isBottom = () => props.placement === "bottom" || props.narrow;
  const isInsetEdges = () => props.placement === "bottom" || (props.narrow && detent() !== "large");
  /** 桌面居中卡片按 Apple macOS 27 规格（r=26、13/11pt 排版、24pt 控件）。 */
  const isMac = () => !props.narrow && props.placement !== "bottom";

  const unsub = globalSheetStack.subscribe(() => stackVersion.update((v) => v + 1));

  effect(() => {
    if (props.open) globalSheetStack.push(sheetId);
    else globalSheetStack.remove(sheetId);
  });

  cleanup(() => {
    globalSheetStack.remove(sheetId);
    unsub();
  });

  const drag = createDrawerDrag({ onDismiss: props.onClose });
  dismissOnBack(() => props.open, props.onClose);
  const presence = createPresence({
    open: () => props.open,
    kind: isBottom() ? "sheet" : "dialog",
    anchor: isBottom() ? "bottom" : "center",
  });

  const depth = () => {
    void stackVersion();
    return globalSheetStack.depthOf(sheetId);
  };
  const stackTx = () => sheetTransformForDepth(depth());
  const isStackedUnder = () => depth() > 0;

  const desktopW = () =>
    Math.min(props.desktopMaxWidth ?? 460, Math.max(300, windowSize().width - 48));
  const desktopMaxH = () =>
    Math.min(props.desktopMaxHeight ?? 680, Math.max(320, windowSize().height - 64));
  const narrowMaxH = () =>
    Math.max(280, Math.round(windowSize().height * (detent() === "large" ? 0.9 : 0.86)));

  const panelWidth = (): ViewStyle =>
    props.placement === "bottom"
      ? { width: "100%", maxWidth: props.desktopMaxWidth ?? 560 }
      : { width: props.narrow ? "100%" : desktopW() };

  const panelMaxH = () => {
    if (props.placement === "bottom") {
      return props.narrow
        ? narrowMaxH()
        : Math.min(props.desktopMaxHeight ?? 680, Math.max(280, windowSize().height - 32));
    }
    return props.narrow ? narrowMaxH() : desktopMaxH();
  };

  const panelRadii = (): ViewStyle => {
    if (props.placement === "bottom") {
      return { borderRadius: IOS27_METRICS.sheetMediumRadius };
    }
    if (!props.narrow) {
      const r = isStackedUnder()
        ? stackTx().borderRadius
        : isMac()
          ? MACOS27_METRICS.windowRadius
          : IOS27_METRICS.sheetCardRadius;
      return { borderRadius: r };
    }
    if (detent() === "large") {
      return {
        borderTopLeftRadius: IOS27_METRICS.sheetLargeTopRadius,
        borderTopRightRadius: IOS27_METRICS.sheetLargeTopRadius,
        borderBottomLeftRadius: 0,
        borderBottomRightRadius: 0,
      };
    }
    return { borderRadius: IOS27_METRICS.sheetMediumRadius };
  };

  const largeMobileStyle = (): ViewStyle =>
    props.narrow && detent() === "large"
      ? {
          overflow: "hidden",
          backgroundColor: props.surfaceColor ?? k().backgrounds.elevatedPrimary,
          boxShadow: c().sheetShadow,
        }
      : props.surfaceColor !== undefined
        ? { backgroundColor: props.surfaceColor }
        : {};

  const horizontalInset = () => {
    if (!isInsetEdges()) return 0;
    return IOS27_METRICS.sheetInset;
  };

  const bottomInset = () => {
    if (!isInsetEdges()) return 0;
    if (props.respectSafeArea === false) return IOS27_METRICS.sheetInset;
    return Math.max(IOS27_METRICS.sheetInset, homeBarSlot());
  };

  return (
    <If when={presence.mounted()}>
      <View
        testID={props.testID ?? "ios27-sheet-root"}
        class="flex-col"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: props.zIndex ?? 50 + Math.max(0, globalSheetStack.size() - depth()),
          alignItems:
            props.placement === "bottom" && (props.insetRight ?? 0) > 0 ? "flex-start" : "center",
          justifyContent: isBottom() ? "flex-end" : "center",
          paddingLeft: isInsetEdges() ? horizontalInset() : props.narrow ? 0 : 24,
          paddingRight: isInsetEdges()
            ? horizontalInset() + (props.placement === "bottom" ? (props.insetRight ?? 0) : 0)
            : props.narrow
              ? 0
              : 24,
          paddingTop: props.narrow ? 24 : 32,
          paddingBottom: isBottom() ? bottomInset() : 32,
          pointerEvents: props.backdrop === false ? "box-none" : "auto",
        }}
      >
        <If when={props.backdrop !== false}>
          <View
            testID={props.testID ? `${props.testID}-backdrop` : "ios27-sheet-backdrop"}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: 0,
              bottom: 0,
              backgroundColor: props.backdropColor ?? k().materials.sheetOverlay,
              opacity: presence.scrimStyle().opacity,
            }}
            onPress={() => {
              if (props.closeOnBackdrop !== false && !isStackedUnder()) props.onClose();
            }}
          />
        </If>

        <GlassSurface
          testID={props.testID ? `${props.testID}-panel` : "ios27-sheet-panel"}
          kind="sheet"
          lightGroup="modal"
          enabled={props.narrow ? detent() !== "large" : true}
          onLayout={drag.onLayout}
          class="flex-col"
          accessibilityLabel={props.accessibilityLabel ?? props.title}
          style={{
            ...panelWidth(),
            maxHeight: panelMaxH(),
            ...(props.fill === true ? { height: panelMaxH() } : {}),
            ...panelRadii(),
            ...largeMobileStyle(),
            paddingBottom: props.narrow && detent() === "large" ? homeBarSlot() : 0,
            ...props.popupStyle,
            ...presence.panelStyle(),
            ...(isBottom() ? drag.panelStyle() : {}),
            ...(isStackedUnder() && props.placement !== "bottom"
              ? { transform: [{ translateY: stackTx().translateY }, { scale: stackTx().scale }] }
              : {}),
          }}
        >
          <View
            class="flex-col"
            style={{
              flexGrow: 1,
              flexShrink: 1,
              minHeight: 0,
              overflow: "hidden",
              ...panelRadii(),
            }}
          >
          <If when={isBottom() && props.showGrabber !== false}>
            <SheetGrabber
              handlers={drag.handlers}
              testID={props.grabberTestID}
              style={props.grabberStyle}
            />
          </If>

          <If when={props.title !== undefined || props.leadingAction !== undefined}>
            <SheetHeader
              isMac={isMac()}
              narrow={props.narrow}
              title={props.title}
              subtitle={props.subtitle}
              leadingAction={props.leadingAction}
              headerTrailing={props.headerTrailing}
              primaryAction={props.primaryAction}
              closeTestID={props.closeTestID}
              closeLabel={props.closeLabel}
              onClose={props.onClose}
            />
          </If>

          <View class="flex-col" style={{ flexGrow: 1, flexShrink: 1, minHeight: 0 }}>
            {props.children}
          </View>

          <If when={props.footer !== undefined}>
            <View style={{ flexShrink: 0 }}>{props.footer}</View>
          </If>

          <If when={isStackedUnder()}>
            <View
              style={{
                position: "absolute", left: 0, right: 0, top: 0, bottom: 0,
                backgroundColor: `rgba(16, 24, 40, ${stackTx().veilOpacity || 0.14})`,
                pointerEvents: "none",
              }}
            />
          </If>
          </View>
        </GlassSurface>
      </View>
    </If>
  );
}

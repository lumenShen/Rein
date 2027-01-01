// 根级工作表宿主：统一委托至 Apple iOS 27 `src/ui/ios27/Sheet.tsx`（`IosSheet`）。
// 外层包根级 `<Overlay>`：从 `overflow: hidden` 的常驻输入条、分支按钮或消息气泡里弹出时，
// 抽屉依然铺满根视图并置于最上层，不被父容器裁剪。根浮层在收回动画播完才卸载。

import { Overlay, View, cleanup, effect, signal, windowSize } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { IosSheet, type Ios27SheetDetent, type Ios27SheetLeadingAction, type Ios27SheetPlacement } from "../ui/ios27";
import { createPresence } from "../lib/motionRuntime";

export interface FloatingSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly detent?: Ios27SheetDetent;
  readonly placement?: Ios27SheetPlacement;
  readonly title?: string;
  readonly subtitle?: string;
  readonly desktopMaxWidth?: number;
  readonly desktopMaxHeight?: number;
  readonly fill?: boolean;
  readonly showGrabber?: boolean;
  readonly grabberStyle?: ViewStyle;
  readonly grabberTestID?: string;
  readonly popupStyle?: ViewStyle;
  readonly surfaceColor?: string;
  readonly backdropColor?: string;
  readonly backdrop?: boolean;
  readonly respectSafeArea?: boolean;
  readonly insetRight?: number;
  readonly closeOnBackdrop?: boolean;
  readonly primaryAction?: {
    readonly label: string;
    readonly icon?: "check" | "plus";
    readonly disabled?: boolean;
    readonly onPress: () => void;
  };
  readonly leadingAction?: Ios27SheetLeadingAction;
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

export function FloatingSheet(props: FloatingSheetProps): JSX.Element {
  // 只负责根 Overlay 的挂载时长：收回动画播完再卸载，IosSheet 自己的 presence 才演得完。
  const presence = createPresence({
    open: () => props.open,
    kind: props.narrow || props.placement === "bottom" ? "sheet" : "dialog",
    anchor: props.narrow || props.placement === "bottom" ? "bottom" : "center",
  });
  // 先让 IosSheet 以 open=false 挂载，下一拍再翻成 true：否则 IosSheet 的 presence
  // 在创建时就看到 open=true，会直接以终值出现、丢掉进场动画。
  const visible = signal(false);
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  const clearShowTimer = () => {
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };
  effect(() => {
    clearShowTimer();
    if (props.open) {
      showTimer = setTimeout(() => {
        showTimer = null;
        visible.set(true);
      }, 0);
    } else {
      visible.set(false);
    }
  });
  cleanup(clearShowTimer);

  return (
    <If when={presence.mounted()}>
      <Overlay onCancel={props.onClose}>
        <View
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            width: windowSize().width,
            height: windowSize().height,
            pointerEvents: presence.closing() ? "none" : "auto",
          }}
        >
          <IosSheet
            open={visible()}
            narrow={props.narrow}
            detent={props.detent ?? "large"}
            placement={props.placement}
            title={props.title}
            subtitle={props.subtitle}
            desktopMaxWidth={props.desktopMaxWidth}
            desktopMaxHeight={props.desktopMaxHeight}
            fill={props.fill}
            showGrabber={props.showGrabber}
            grabberStyle={props.grabberStyle}
            grabberTestID={props.grabberTestID}
            popupStyle={props.popupStyle}
            surfaceColor={props.surfaceColor}
            backdropColor={props.backdropColor}
            backdrop={props.backdrop}
            respectSafeArea={props.respectSafeArea}
            insetRight={props.insetRight}
            closeOnBackdrop={props.closeOnBackdrop}
            primaryAction={props.primaryAction}
            leadingAction={props.leadingAction}
            headerTrailing={props.headerTrailing}
            footer={props.footer}
            zIndex={props.zIndex}
            accessibilityLabel={props.accessibilityLabel}
            closeTestID={props.closeTestID}
            closeLabel={props.closeLabel}
            testID={props.testID ?? "floating-sheet"}
            onClose={props.onClose}
          >
            {props.children}
          </IosSheet>
        </View>
      </Overlay>
    </If>
  );
}

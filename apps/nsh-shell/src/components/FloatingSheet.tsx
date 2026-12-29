// 悬浮工作表兼容包装：统一委托至 Apple iOS 27 `src/ui/ios27/Sheet.tsx`（`IosSheet`）。
// 外层包根级 `<Overlay>`：从 `overflow: hidden` 的常驻输入条、分支按钮或消息气泡里弹出时，
// 抽屉依然铺满根视图并置于最上层，不被父容器裁剪。

import { Overlay, View, windowSize } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { IosSheet, type Ios27SheetDetent } from "../ui/ios27";

export interface FloatingSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly detent?: Ios27SheetDetent;
  readonly title?: string;
  readonly subtitle?: string;
  readonly desktopMaxWidth?: number;
  readonly desktopMaxHeight?: number;
  readonly showGrabber?: boolean;
  readonly grabberStyle?: ViewStyle;
  readonly popupStyle?: ViewStyle;
  readonly surfaceColor?: string;
  readonly backdropColor?: string;
  readonly closeOnBackdrop?: boolean;
  readonly testID?: string;
  readonly onClose: () => void;
  readonly children?: JSX.Element;
}

export function FloatingSheet(props: FloatingSheetProps): JSX.Element {
  return (
    <If when={props.open}>
      <Overlay onCancel={props.onClose}>
        <View
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            width: windowSize().width,
            height: windowSize().height,
          }}
        >
          <IosSheet
            open={true}
            narrow={props.narrow}
            detent={props.detent ?? "large"}
            title={props.title}
            subtitle={props.subtitle}
            desktopMaxWidth={props.desktopMaxWidth}
            desktopMaxHeight={props.desktopMaxHeight}
            showGrabber={props.showGrabber}
            grabberStyle={props.grabberStyle}
            popupStyle={props.popupStyle}
            surfaceColor={props.surfaceColor}
            backdropColor={props.backdropColor}
            closeOnBackdrop={props.closeOnBackdrop}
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

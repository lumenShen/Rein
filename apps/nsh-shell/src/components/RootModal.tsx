// 根级模态容器：基于 NSH `<Overlay>` 铺满窗口，支持 Esc/返回关闭与遮罩点击关闭。
import { Overlay, View, windowSize } from "nsh";
import type { JSX, ViewStyle } from "nsh";

export interface RootModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly backdropColor?: string;
  readonly closeOnBackdrop?: boolean;
  readonly style?: ViewStyle;
  readonly testID?: string;
  readonly children?: JSX.Element;
}

export function RootModal(props: RootModalProps): JSX.Element {
  return (
    <If when={props.open}>
      <Overlay onCancel={props.onClose}>
        <View
          testID={props.testID}
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            width: windowSize().width,
            height: windowSize().height,
            alignItems: "center",
            justifyContent: "center",
            ...props.style,
          }}
        >
          <View
            testID={props.testID ? `${props.testID}-backdrop` : undefined}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              backgroundColor: props.backdropColor ?? "rgba(10, 12, 18, 0.55)",
            }}
            onPress={() => {
              if (props.closeOnBackdrop !== false) props.onClose();
            }}
          />
          <View
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "box-none",
            }}
          >
            {props.children}
          </View>
        </View>
      </Overlay>
    </If>
  );
}

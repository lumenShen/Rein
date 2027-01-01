// Apple iOS 27 UI Kit 液态玻璃警告弹窗宿主：统一委托至 `src/ui/ios27/Alert.tsx`（`IosAlert`）。
// 外层包根级 `<Overlay>`：即使从深层的消息气泡 / 滚动区 / 另一个 Sheet 里触发，
// 确认框也铺满根视图并压在 Sheet 之上，不被父容器裁剪或遮挡。

import { Overlay, View, cleanup, effect, signal, windowSize } from "nsh";
import type { JSX } from "nsh";
import { createPresence } from "../lib/motionRuntime";
import { IosAlert, type Ios27AlertAction } from "../ui/ios27";

export interface AlertAction {
  readonly id: string;
  readonly label: string;
  readonly tone?: "default" | "accent" | "danger";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

export interface AlertDialogProps {
  readonly open: boolean;
  readonly narrow?: boolean;
  readonly title: string;
  readonly message?: string;
  readonly actions: readonly AlertAction[];
  readonly onDismiss?: () => void;
  /** 默认 `false`：警告框按 HIG 需由明确按钮选择关闭，不因点到背景而消失。 */
  readonly closeOnBackdrop?: boolean;
  readonly testID?: string;
}

function mapRole(tone: AlertAction["tone"]): Ios27AlertAction["role"] {
  if (tone === "accent") return "primary";
  if (tone === "danger") return "destructive";
  return "secondary";
}

export function AlertDialog(props: AlertDialogProps): JSX.Element {
  const presence = createPresence({
    open: () => props.open,
    kind: "dialog",
    anchor: "center",
  });
  // 同上：等 IosAlert 以 open=false 先挂载，保留进场动画。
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
      <Overlay onCancel={props.onDismiss}>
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
          <IosAlert
            open={visible()}
            narrow={props.narrow}
            title={props.title}
            message={props.message}
            closeOnBackdrop={props.closeOnBackdrop ?? false}
            onDismiss={props.onDismiss}
            testID={props.testID ?? "alert-dialog"}
            actions={props.actions.map((act) => ({
              id: act.id,
              label: act.label,
              role: mapRole(act.tone),
              disabled: act.disabled,
              onPress: act.onPress,
            }))}
          />
        </View>
      </Overlay>
    </If>
  );
}

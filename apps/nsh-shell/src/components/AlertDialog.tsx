// Apple iOS 27 UI Kit 液态玻璃警告弹窗兼容包装：统一委托至 `src/ui/ios27/Alert.tsx`（`IosAlert`）。

import type { JSX } from "nsh";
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
  readonly testID?: string;
}

function mapRole(tone: AlertAction["tone"]): Ios27AlertAction["role"] {
  if (tone === "accent") return "primary";
  if (tone === "danger") return "destructive";
  return "secondary";
}

export function AlertDialog(props: AlertDialogProps): JSX.Element {
  return (
    <IosAlert
      open={props.open}
      narrow={props.narrow}
      title={props.title}
      message={props.message}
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
  );
}

// 番茄钟的「提前结束 / 放弃本段」确认弹窗（统一委托至 Apple iOS 27 `IosAlert`）。
//
// 只在会写入中止记录、或会作废已投入时间时出现：
//   - 打开时宿主已经把计时暂停（用户思考时不能偷偷损失专注时间）；
//   - 取消后若原本在运行则恢复，原本就暂停则保持暂停；
//   - 默认焦点语义落在安全的取消动作上，确认按钮写清真实后果（结束并休息 / 放弃本段）。

import { Text, View } from "nsh";
import { Icon } from "./Icon";
import { palette, timerTone } from "../theme";
import { IosAlert } from "../ui/ios27";

export interface TimerConfirmDialogProps {
  readonly open: boolean;
  readonly kind: "skip" | "abandon";
  readonly title: string;
  readonly body: string;
  readonly note?: string | null;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly busy?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

export function FocusConfirmDialog(props: TimerConfirmDialogProps) {
  const c = () => palette();
  const abandon = () => props.kind === "abandon";

  return (
    <IosAlert
      open={props.open}
      title={props.title}
      message={props.body}
      maxWidth={400}
      zIndex={130}
      closeOnBackdrop={false}
      backdropTestID="timer-confirm-backdrop"
      panelTestID="timer-confirm-dialog"
      actions={[
        {
          id: "cancel",
          label: props.cancelLabel,
          accessibilityLabel: `取消 · ${props.cancelLabel}`,
          role: "secondary",
          disabled: props.busy === true,
          onPress: props.onCancel,
        },
        {
          id: "confirm",
          label: props.busy === true ? "正在处理…" : props.confirmLabel,
          accessibilityLabel: `确认 · ${props.confirmLabel}`,
          role: abandon() ? "destructive" : "primary",
          disabled: props.busy === true,
          onPress: props.onConfirm,
        },
      ]}
    >
      <View class="flex-col" style={{ gap: 10, paddingLeft: 8, paddingRight: 8 }}>
        <View
          class="items-center justify-center"
          style={{
            width: 40,
            height: 40,
            borderRadius: 12,
            backgroundColor: abandon() ? c().dangerSoft : timerTone("pause").soft,
          }}
        >
          <Icon
            name={abandon() ? "reset" : "stop"}
            size={19}
            color={abandon() ? c().dangerText : timerTone("pause").ink}
            strokeWidth={1.9}
          />
        </View>
        <If when={props.note !== null && props.note !== undefined && props.note.length > 0}>
          <View
            class="flex-row items-start"
            style={{
              gap: 7,
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 8,
              paddingBottom: 8,
              borderRadius: 12,
              backgroundColor: c().fill2,
            }}
          >
            <View style={{ marginTop: 1, flexShrink: 0 }}>
              <Icon name="timer" size={13} color={c().label2} />
            </View>
            <Text style={{ color: c().label2, fontSize: 11.5, lineHeight: 16, flex: 1, minWidth: 0 }}>
              {props.note ?? ""}
            </Text>
          </View>
        </If>
      </View>
    </IosAlert>
  );
}

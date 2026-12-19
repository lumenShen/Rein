// 番茄钟的「提前结束 / 放弃本段」确认弹窗。
//
// 只在会写入中止记录、或会作废已投入时间时出现：
//   - 打开时宿主已经把计时暂停（用户思考时不能偷偷损失专注时间）；
//   - 取消后若原本在运行则恢复，原本就暂停则保持暂停；
//   - 默认焦点语义落在安全的取消动作上，确认按钮写清真实后果（结束并休息 / 放弃本段）。

import { Text, View } from "nsh";

import { Icon } from "./Icon";
import { palette, timerTone } from "../theme";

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
  const accent = () => (abandon() ? c().danger : timerTone("pause").solid);
  const accentInk = () => (abandon() ? c().dangerContrast : timerTone("pause").onSolid);

  return (
    <If when={props.open}>
      <View
        testID="timer-confirm-backdrop"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 130,
          backgroundColor: "rgba(8,12,20,0.44)",
          alignItems: "center",
          justifyContent: "center",
          padding: 18,
        }}
      >
        <View
          role="dialog"
          testID="timer-confirm-dialog"
          accessibilityLabel={props.title}
          class="flex-col"
          style={{
            width: "100%",
            maxWidth: 400,
            padding: 20,
            gap: 12,
            borderRadius: 22,
            backgroundColor: c().panelBg,
            borderWidth: 0.5,
            borderColor: c().separator,
            boxShadow: c().sheetShadow,
          }}
        >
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

          <View class="flex-col" style={{ gap: 5 }}>
            <Text style={{ color: c().label1, fontSize: 17, fontWeight: "700", lineHeight: 23 }}>
              {props.title}
            </Text>
            <Text style={{ color: c().label2, fontSize: 13, lineHeight: 20 }}>
              {props.body}
            </Text>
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
                borderRadius: 10,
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

          <View class="flex-row items-center justify-end" style={{ gap: 8, marginTop: 2 }}>
            <View
              role="button"
              accessibilityLabel={`取消 · ${props.cancelLabel}`}
              accessibilityState={{ disabled: props.busy === true }}
              focusVisibleStyle={{ outlineWidth: 2, outlineColor: c().accent, outlineOffset: 2 }}
              disabled={props.busy === true}
              onPress={props.onCancel}
              hoverStyle={{ opacity: 0.86 }}
              activeStyle={{ opacity: 0.72 }}
              class="items-center justify-center"
              style={{
                minWidth: 104,
                height: 44,
                paddingLeft: 16,
                paddingRight: 16,
                borderRadius: 22,
                backgroundColor: c().fill4,
              }}
            >
              <Text style={{ color: c().label1, fontSize: 13.5, fontWeight: "600" }}>
                {props.cancelLabel}
              </Text>
            </View>

            <View
              role="button"
              accessibilityLabel={`确认 · ${props.confirmLabel}`}
              accessibilityState={{ disabled: props.busy === true }}
              focusVisibleStyle={{ outlineWidth: 2, outlineColor: accent(), outlineOffset: 2 }}
              disabled={props.busy === true}
              onPress={props.onConfirm}
              hoverStyle={props.busy === true ? undefined : { opacity: 0.88 }}
              activeStyle={props.busy === true ? undefined : { opacity: 0.72 }}
              class="items-center justify-center"
              style={{
                minWidth: 116,
                height: 44,
                paddingLeft: 16,
                paddingRight: 16,
                borderRadius: 22,
                backgroundColor: accent(),
                opacity: props.busy === true ? 0.62 : 1,
              }}
            >
              <Text style={{ color: accentInk(), fontSize: 13.5, fontWeight: "700" }}>
                {props.busy === true ? "正在处理…" : props.confirmLabel}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </If>
  );
}

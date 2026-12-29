// 全局底部胶囊提示框（Toast）：用于同步结果、保存/删除反馈与一次性状态提示。
//
// 设计原则：
// - 悬浮在主内容区底部中央（不挤占主内容布局，不放「×」按钮等用户手动关闭）；
// - 自动定时消失，轻点胶囊本身也可立即收起；
// - 浅/深色下都保持高对比度与柔和层级投影，语义状态通过轻巧色点区分。

import { Text, View, colorScheme } from "nsh";
import { createToastPresence } from "../lib/componentMotionRuntime";
import { focusRing, palette } from "../theme";

export type ToastTone = "info" | "success" | "warning" | "error";

export interface ToastMessage {
  readonly id: number;
  readonly text: string;
  readonly tone: ToastTone;
}

export interface ToastOverlayProps {
  readonly toast: ToastMessage | null;
  readonly narrow: boolean;
  /** 桌面三栏下避开侧栏与左二栏，使胶囊居中于主内容列。 */
  readonly leftInset: number;
  /** 距离窗口底部的偏移量（自动避开移动底栏 / AI 输入条 / 系统手势条）。 */
  readonly bottomOffset: number;
  readonly onDismiss?: () => void;
}

/** 依据消息长度与语义计算合理的自动停留时长（毫秒）。 */
export function toastDurationMs(text: string, tone: ToastTone): number {
  if (tone === "error") return 4400;
  if (tone === "warning") return 3800;
  return text.length > 24 ? 3600 : 2600;
}

export function ToastOverlay(props: ToastOverlayProps) {
  const c = () => palette();
  const dark = () => colorScheme() === "dark";

  const dotColorOf = (tone: ToastTone): string | null => {
    const colors = c();
    if (tone === "success") return colors.success;
    if (tone === "error") return colors.danger;
    if (tone === "warning") return colors.warning;
    return null;
  };

  const toastPresence = createToastPresence<ToastMessage>(() => props.toast);

  return (
    <If when={toastPresence.mounted()}>
      <View
        testID="app-toast-wrap"
        accessibilityLiveRegion="polite"
        style={{
          position: "absolute",
          left: props.narrow ? 0 : props.leftInset,
          right: 0,
          bottom: props.bottomOffset,
          paddingLeft: 20,
          paddingRight: 20,
          alignItems: "center",
          pointerEvents: "box-none",
          zIndex: 60,
        }}
      >
        <View hitSlop={3} focusVisibleStyle={focusRing()}
          testID="app-toast"
          role="button"
          accessibilityLabel={toastPresence.current()?.text ?? ""}
          onPress={() => {
            if (toastPresence.closing()) return;
            if (props.onDismiss) props.onDismiss();
            else toastPresence.dismiss();
          }}
          class="flex-row items-center"
          style={{
            ...toastPresence.style(),
            minHeight: 38,
            maxWidth: props.narrow ? 344 : 520,
            gap: 8,
            paddingLeft: dotColorOf(toastPresence.current()?.tone ?? "info") ? 14 : 18,
            paddingRight: 18,
            paddingTop: 9,
            paddingBottom: 9,
            borderRadius: 999,
            backgroundColor: dark() ? c().ctlBg : c().panelBg,
            boxShadow: dark()
              ? "0 0 0 0.5px rgba(255,255,255,0.14), 0 10px 28px rgba(0,0,0,0.48), 0 2px 8px rgba(0,0,0,0.32)"
              : "0 0 0 0.5px rgba(0,0,0,0.08), 0 8px 24px rgba(0,0,0,0.12), 0 2px 6px rgba(0,0,0,0.06)",
          }}
        >
          {dotColorOf(toastPresence.current()?.tone ?? "info") ? (
            <View
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                backgroundColor: dotColorOf(toastPresence.current()?.tone ?? "info")!,
                flexShrink: 0,
              }}
            />
          ) : null}
          <Text
            style={{
              color: c().label1,
              fontSize: 13,
              fontWeight: 500,
              lineHeight: 18,
              flexShrink: 1,
            }}
          >
            {toastPresence.current()?.text ?? ""}
          </Text>
        </View>
      </View>
    </If>
  );
}

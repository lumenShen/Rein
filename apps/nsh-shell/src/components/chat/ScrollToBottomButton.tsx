// 悬浮液态玻璃「回到底部」圆键（1:1 复刻自 AI-Bulter `features/chat/scroll_to_bottom_button.tsx`）。
//
// - 滞回显隐（离底 >= 120px 显示，<= 64px 隐藏）；
// - 进场 translateY(8→0) + scale(0.88→1)（180ms EASE_OUT），退场 120ms EASE_IN；
// - 按压向 2.5D 点光源场发射光斑（`emitLight`）。

import { View } from "nsh";
import type { JSX } from "nsh";
import { createPresence } from "../../lib/motionRuntime";
import { IosButton } from "../../ui/ios27";

export interface ScrollToBottomButtonProps {
  readonly visible: boolean;
  readonly bottomOffset?: number;
  readonly onPress: () => void;
  readonly testID?: string;
}

export function ScrollToBottomButton(props: ScrollToBottomButtonProps): JSX.Element {
  const presence = createPresence({
    open: () => props.visible,
    kind: "menu",
    anchor: "bottom",
  });

  return (
    <If when={presence.mounted()}>
      <View
        testID={props.testID ?? "scroll-to-bottom-btn"}
        style={[
          {
            position: "absolute",
            right: 16,
            bottom: props.bottomOffset ?? 16,
            zIndex: 12,
          },
          presence.panelStyle(),
        ]}
      >
        <IosButton
          variant="glass"
          size="large"
          icon="chevD"
          accessibilityLabel="回到底部"
          onPress={props.onPress}
          style={{ width: 40, height: 40, borderRadius: 20 }}
        />
      </View>
    </If>
  );
}

// Apple iOS 27 UI Kit · Alert（1:1 对照 `Alerts` 18 个 Symbol）。
// 300pt 宽（可扩展 maxWidth）、r=34 液态玻璃卡片、14pt 外内边距、48pt 全胶囊操作键
//（2 键横排 gap=8；1 或 3+ 键竖排 gap=12），支持 1/2 组嵌入式 52pt 文本框（r=26）与自定义内容区。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { createPresence, holdLast } from "../../lib/motionRuntime";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { IosTextField } from "./TextField";
import { dismissOnBack } from "./modalDismiss";

export interface Ios27AlertAction {
  readonly id: string;
  readonly label: string;
  readonly role?: "primary" | "secondary" | "destructive";
  readonly disabled?: boolean;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
}

export interface Ios27AlertInput {
  readonly id: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly secure?: boolean;
  readonly onChange: (value: string) => void;
}

export interface Ios27AlertProps {
  readonly open: boolean;
  readonly title: string;
  readonly message?: string;
  readonly inputs?: readonly Ios27AlertInput[];
  readonly actions: readonly Ios27AlertAction[];
  /** 可选自定义内容槽（供 CloseGuard / Update / FocusConfirm 等复合确认框复用）。 */
  readonly children?: JSX.Element;
  readonly maxWidth?: number;
  /** 显式传入 `false` 时切到 macOS 27 桌面 Alert 规格（260pt、r=26、28pt 胶囊键、13pt 排版）。 */
  readonly narrow?: boolean;
  readonly zIndex?: number;
  readonly closeOnBackdrop?: boolean;
  readonly onDismiss?: () => void;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly backdropTestID?: string;
  readonly panelTestID?: string;
  readonly panelStyle?: ViewStyle;
}

export function IosAlert(props: Ios27AlertProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  dismissOnBack(() => props.open && props.onDismiss !== undefined, () => props.onDismiss?.());
  const presence = createPresence({
    open: () => props.open,
    kind: "dialog",
    anchor: "center",
  });

  const title = holdLast(() => props.title, presence.mounted);
  const message = holdLast(() => props.message, presence.mounted);
  const actions = holdLast(() => props.actions, presence.mounted);

  const actionBg = (role: Ios27AlertAction["role"]): string => {
    if (role === "primary") return c().accent;
    if (role === "destructive") return c().dangerSoft;
    return k().fills.tertiary;
  };

  const actionFg = (role: Ios27AlertAction["role"]): string => {
    if (role === "primary") return c().accentContrast;
    if (role === "destructive") return c().dangerText;
    return c().label1;
  };

  const sideBySide = () => (actions()?.length ?? 0) === 2;
  const desktop = () => props.narrow === false;
  const cardMaxW = () => props.maxWidth ?? (desktop() ? MACOS27_METRICS.alertW : IOS27_METRICS.alertW);
  const cardRadius = () => (desktop() ? MACOS27_METRICS.alertRadius : IOS27_METRICS.alertRadius);
  const cardPad = () => (desktop() ? MACOS27_METRICS.alertPad : IOS27_METRICS.alertPad);
  const btnH = () => (desktop() ? MACOS27_METRICS.alertBtnH : IOS27_METRICS.alertBtnH);
  const btnGap = () =>
    sideBySide()
      ? desktop()
        ? MACOS27_METRICS.alertBtnGapH
        : IOS27_METRICS.alertBtnGapH
      : desktop()
        ? MACOS27_METRICS.alertBtnGapV
        : IOS27_METRICS.alertBtnGapV;

  return (
    <If when={presence.mounted()}>
      <View
        testID={props.backdropTestID ?? props.testID ?? "ios27-alert"}
        class="items-center justify-center"
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
          zIndex: props.zIndex ?? 60,
          paddingLeft: 24,
          paddingRight: 24,
        }}
      >
        <View
          onPress={() => {
            if (props.closeOnBackdrop !== false) props.onDismiss?.();
          }}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            backgroundColor: k().materials.alertOverlay,
            opacity: presence.scrimStyle().opacity,
          }}
        />

        <View
          role="dialog"
          testID={props.panelTestID}
          accessibilityLabel={props.accessibilityLabel ?? title() ?? ""}
          style={[
            { width: "100%", maxWidth: cardMaxW() },
            presence.panelStyle(),
          ]}
        >
          <GlassSurface
            kind="sheet"
            lightGroup="modal"
            class="flex-col"
            style={{
              borderRadius: cardRadius(),
              padding: cardPad(),
              gap: desktop() ? 12 : 14,
              ...props.panelStyle,
            }}
          >
            <View class="flex-col" style={{ paddingLeft: desktop() ? 4 : 8, paddingRight: desktop() ? 4 : 8, paddingTop: desktop() ? 4 : 8, gap: 6 }}>
              <Text
                style={{
                  color: c().label1,
                  fontSize: desktop() ? 13 : 17,
                  lineHeight: desktop() ? 16 : 22,
                  fontWeight: desktop() ? "700" : "600",
                  textAlign: props.children !== undefined ? "left" : "center",
                }}
              >
                {title() ?? ""}
              </Text>
              <If when={(message() ?? "").length > 0}>
                <Text
                  style={{
                    color: c().label2,
                    fontSize: desktop() ? 13 : 15,
                    lineHeight: desktop() ? 18 : 21,
                    textAlign: props.children !== undefined ? "left" : "center",
                  }}
                >
                  {message() ?? ""}
                </Text>
              </If>
            </View>

            <If when={(props.inputs?.length ?? 0) > 0}>
              <View
                class="flex-col"
                style={{
                  borderRadius: IOS27_METRICS.textFieldRadius,
                  backgroundColor: k().fills.tertiary,
                  overflow: "hidden",
                }}
              >
                <Each of={props.inputs ?? []}>
                  {(inp, idx) => (
                    <View
                      style={
                        idx() > 0
                          ? { borderTopWidth: 0.5, borderTopColor: k().separators.nonOpaque }
                          : undefined
                      }
                    >
                      <IosTextField
                        value={inp().value}
                        placeholder={inp().placeholder}
                        secure={inp().secure}
                        variant="grouped"
                        size="regular"
                        onChange={inp().onChange}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </If>

            {props.children ?? null}

            <If when={(actions()?.length ?? 0) > 0}>
              <View
                class={sideBySide() ? "flex-row" : "flex-col"}
                style={{ gap: btnGap() }}
              >
                <Each of={actions() ?? []}>
                  {(act) => (
                    <View
                      testID={act().testID}
                      role="button"
                      disabled={act().disabled === true}
                      accessibilityLabel={act().accessibilityLabel ?? act().label}
                      accessibilityState={{ disabled: act().disabled === true }}
                      focusVisibleStyle={focusRing()}
                      onPress={act().disabled === true ? undefined : act().onPress}
                      class="items-center justify-center"
                      style={{
                        flexGrow: sideBySide() ? 1 : 0,
                        flexBasis: sideBySide() ? 0 : "auto",
                        height: btnH(),
                        borderRadius: btnH() / 2,
                        paddingLeft: desktop() ? 12 : 16,
                        paddingRight: desktop() ? 12 : 16,
                        backgroundColor: actionBg(act().role),
                        opacity: act().disabled === true ? 0.5 : 1,
                        ...pressStyle("button").transitionStyle,
                      }}
                      activeStyle={act().disabled === true ? undefined : pressStyle("button").activeStyle}
                    >
                      <Text
                        class="truncate"
                        style={{
                          color: actionFg(act().role),
                          fontSize: desktop() ? 13 : 17,
                          lineHeight: desktop() ? 16 : 22,
                          fontWeight: act().role === "primary" ? "600" : "500",
                        }}
                      >
                        {act().label}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </GlassSurface>
        </View>
      </View>
    </If>
  );
}

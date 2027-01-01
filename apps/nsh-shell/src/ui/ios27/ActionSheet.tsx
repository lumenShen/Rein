// Apple 跨端动作表（iOS 27 `Action Sheets` / macOS 27 居中动作面板）：
// - 窄屏：液态玻璃浮卡，r=34、14pt 内边距、48pt 全胶囊纵向堆叠操作键（gap=10）；
// - 桌面：居中卡片沿用 macOS 27 Alert 规格（r=26、16pt 内边距、28pt 操作键、gap=6、13pt 文字）；
// 支持标题 / 说明、图标与第二行说明的富选项、破坏性 / 主操作角色与取消键。

import { Overlay, Text, View, windowSize } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { createPresence, holdLast } from "../../lib/motionRuntime";
import { homeBarSlot } from "../../lib/systemBars";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

export interface Ios27ActionSheetAction {
  readonly id: string;
  readonly label: string;
  /** 可选第二行说明（附件来源等带描述的选项）。 */
  readonly description?: string;
  readonly icon?: IconName;
  readonly role?: "default" | "primary" | "destructive";
  readonly disabled?: boolean;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
}

export interface Ios27ActionSheetProps {
  readonly open: boolean;
  readonly title?: string;
  readonly message?: string;
  readonly actions: readonly Ios27ActionSheetAction[];
  readonly cancelLabel?: string;
  /** 取消键的读屏名（缺省同 `cancelLabel`），用于保留「关闭添加附件」这类语境名。 */
  readonly cancelAccessibilityLabel?: string;
  readonly narrow?: boolean;
  readonly onClose: () => void;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosActionSheet(props: Ios27ActionSheetProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const narrow = () => props.narrow !== false;
  const desktop = () => !narrow();
  const radius = () =>
    desktop() ? MACOS27_METRICS.alertRadius : IOS27_METRICS.actionSheetRadius;
  const pad = () => (desktop() ? MACOS27_METRICS.alertPad : IOS27_METRICS.actionSheetPad);
  const gap = () =>
    desktop() ? MACOS27_METRICS.alertBtnGapV : IOS27_METRICS.actionSheetBtnGap;
  const btnH = () => (desktop() ? MACOS27_METRICS.alertBtnH : IOS27_METRICS.actionSheetBtnH);
  const presence = createPresence({
    open: () => props.open,
    kind: narrow() ? "sheet" : "dialog",
    anchor: narrow() ? "bottom" : "center",
  });

  const title = holdLast(() => props.title, presence.mounted);
  const message = holdLast(() => props.message, presence.mounted);
  const actions = holdLast(() => props.actions, presence.mounted);

  const btnBg = (role: Ios27ActionSheetAction["role"]): string => {
    if (role === "primary") return c().accent;
    if (role === "destructive") return c().dangerSoft;
    return k().fills.tertiary;
  };

  const btnFg = (role: Ios27ActionSheetAction["role"]): string => {
    if (role === "primary") return c().accentContrast;
    if (role === "destructive") return c().dangerText;
    return c().label1;
  };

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
        }}
      >
      <View
        testID={props.testID ?? "ios27-action-sheet"}
        class="flex-col items-center"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: 62,
          justifyContent: narrow() ? "flex-end" : "center",
          paddingLeft: 16,
          paddingRight: 16,
          paddingBottom: narrow() ? homeBarSlot() + 12 : 24,
        }}
      >
        <View
          onPress={props.onClose}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backgroundColor: k().materials.sheetOverlay,
            opacity: presence.scrimStyle().opacity,
          }}
        />

        <View
          role="dialog"
          accessibilityLabel={title() ?? "操作菜单"}
          style={[
            {
              width: "100%",
              maxWidth: narrow()
                ? 370
                : Math.max(IOS27_METRICS.actionSheetW, MACOS27_METRICS.alertW, 300),
            },
            presence.panelStyle(),
            props.style,
          ]}
        >
          <GlassSurface
            kind="sheet"
            lightGroup="modal"
            class="flex-col"
            style={{
              borderRadius: radius(),
              padding: pad(),
              gap: gap(),
            }}
          >
            <If when={(title() ?? "").length > 0 || (message() ?? "").length > 0}>
              <View class="flex-col" style={{ padding: desktop() ? 4 : 8, gap: 6 }}>
                <If when={(title() ?? "").length > 0}>
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: desktop() ? 13 : 17,
                      lineHeight: desktop() ? 16 : 22,
                      fontWeight: desktop() ? "700" : "600",
                    }}
                  >
                    {title() ?? ""}
                  </Text>
                </If>
                <If when={(message() ?? "").length > 0}>
                  <Text
                    style={{
                      color: c().label2,
                      fontSize: desktop() ? 13 : 15,
                      lineHeight: desktop() ? 18 : 20,
                    }}
                  >
                    {message() ?? ""}
                  </Text>
                </If>
              </View>
            </If>

            <View class="flex-col" style={{ gap: gap() }}>
              <Each of={actions() ?? []}>
                {(act) => {
                  const rich = () =>
                    act().icon !== undefined || (act().description ?? "").length > 0;
                  const iconColor = () =>
                    act().role === "destructive" ? c().dangerText : c().accent;
                  const label = () => (
                    <Text
                      class="truncate"
                      style={{
                        color: btnFg(act().role),
                        fontSize: desktop() ? 13 : 17,
                        lineHeight: desktop() ? 16 : 22,
                        fontWeight: act().role === "primary" || desktop() ? "600" : "500",
                      }}
                    >
                      {act().label}
                    </Text>
                  );
                  return (
                    <View
                      testID={act().testID}
                      role="button"
                      disabled={act().disabled === true}
                      accessibilityLabel={act().accessibilityLabel ?? act().label}
                      accessibilityState={{ disabled: act().disabled === true }}
                      focusVisibleStyle={focusRing()}
                      onPress={act().disabled === true ? undefined : act().onPress}
                      class={rich() ? "flex-row items-center" : "items-center justify-center"}
                      style={{
                        minHeight: rich() && desktop() ? 36 : btnH(),
                        borderRadius: rich() ? (desktop() ? 18 : 24) : btnH() / 2,
                        paddingLeft: rich() ? 14 : desktop() ? 12 : 16,
                        paddingRight: rich() ? 14 : desktop() ? 12 : 16,
                        paddingTop: rich() ? (desktop() ? 6 : 9) : 0,
                        paddingBottom: rich() ? (desktop() ? 6 : 9) : 0,
                        gap: 12,
                        backgroundColor: btnBg(act().role),
                        opacity: act().disabled === true ? 0.5 : 1,
                        ...pressStyle("button").transitionStyle,
                      }}
                      activeStyle={act().disabled === true ? undefined : pressStyle("button").activeStyle}
                    >
                      <If when={act().icon !== undefined}>
                        <View
                          class="items-center justify-center"
                          style={{
                            width: desktop() ? 26 : 32,
                            height: desktop() ? 26 : 32,
                            borderRadius: desktop() ? 13 : 16,
                            backgroundColor: c().accentSoft,
                            flexShrink: 0,
                          }}
                        >
                          <Icon name={act().icon!} size={desktop() ? 14 : 17} color={iconColor()} />
                        </View>
                      </If>
                      <If when={rich()} else={label()}>
                        <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          {label()}
                          <If when={(act().description ?? "").length > 0}>
                            <Text
                              class="truncate"
                              style={{ color: c().label2, fontSize: desktop() ? 11 : 12.5 }}
                            >
                              {act().description ?? ""}
                            </Text>
                          </If>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>

              <If when={props.cancelLabel !== undefined}>
                <View
                  role="button"
                  accessibilityLabel={props.cancelAccessibilityLabel ?? props.cancelLabel}
                  focusVisibleStyle={focusRing()}
                  onPress={props.onClose}
                  class="items-center justify-center"
                  style={{
                    height: btnH(),
                    borderRadius: btnH() / 2,
                    paddingLeft: desktop() ? 12 : 16,
                    paddingRight: desktop() ? 12 : 16,
                    backgroundColor: k().fills.secondary,
                    marginTop: desktop() ? 0 : 2,
                    ...pressStyle("button").transitionStyle,
                  }}
                  activeStyle={pressStyle("button").activeStyle}
                >
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: desktop() ? 13 : 17,
                      lineHeight: desktop() ? 16 : 22,
                      fontWeight: "600",
                    }}
                  >
                    {props.cancelLabel ?? "取消"}
                  </Text>
                </View>
              </If>
            </View>
          </GlassSurface>
        </View>
      </View>
      </View>
      </Overlay>
    </If>
  );
}

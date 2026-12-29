// Apple iOS 27 UI Kit · Action Sheet（1:1 对照 `Action Sheets` 4 个 Symbol）。
// 液态玻璃浮卡：r=34、14pt 内边距、48pt 全胶囊纵向堆叠操作键（gap=10），
// Title 17/22 Semibold、Description 15 Regular，支持取消键与破坏性角色。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { createPresence, holdLast } from "../../lib/motionRuntime";
import { homeBarSlot } from "../../lib/systemBars";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

export interface Ios27ActionSheetAction {
  readonly id: string;
  readonly label: string;
  readonly role?: "default" | "primary" | "destructive";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

export interface Ios27ActionSheetProps {
  readonly open: boolean;
  readonly title?: string;
  readonly message?: string;
  readonly actions: readonly Ios27ActionSheetAction[];
  readonly cancelLabel?: string;
  readonly narrow?: boolean;
  readonly onClose: () => void;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosActionSheet(props: Ios27ActionSheetProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const narrow = () => props.narrow !== false;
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
              maxWidth: narrow() ? 370 : Math.max(IOS27_METRICS.actionSheetW, 300),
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
              borderRadius: IOS27_METRICS.actionSheetRadius,
              padding: IOS27_METRICS.actionSheetPad,
              gap: IOS27_METRICS.actionSheetBtnGap,
            }}
          >
            <If when={(title() ?? "").length > 0 || (message() ?? "").length > 0}>
              <View class="flex-col" style={{ padding: 8, gap: 6 }}>
                <If when={(title() ?? "").length > 0}>
                  <Text
                    style={{
                      color: c().label1,
                      fontSize: 17,
                      lineHeight: 22,
                      fontWeight: "600",
                    }}
                  >
                    {title() ?? ""}
                  </Text>
                </If>
                <If when={(message() ?? "").length > 0}>
                  <Text
                    style={{
                      color: c().label2,
                      fontSize: 15,
                      lineHeight: 20,
                    }}
                  >
                    {message() ?? ""}
                  </Text>
                </If>
              </View>
            </If>

            <View class="flex-col" style={{ gap: IOS27_METRICS.actionSheetBtnGap }}>
              <Each of={actions() ?? []}>
                {(act) => (
                  <View
                    role="button"
                    disabled={act().disabled === true}
                    accessibilityLabel={act().label}
                    accessibilityState={{ disabled: act().disabled === true }}
                    focusVisibleStyle={focusRing()}
                    onPress={act().disabled === true ? undefined : act().onPress}
                    class="items-center justify-center"
                    style={{
                      height: IOS27_METRICS.actionSheetBtnH,
                      borderRadius: IOS27_METRICS.actionSheetBtnH / 2,
                      paddingLeft: 16,
                      paddingRight: 16,
                      backgroundColor: btnBg(act().role),
                      opacity: act().disabled === true ? 0.5 : 1,
                      ...pressStyle("button").transitionStyle,
                    }}
                    activeStyle={act().disabled === true ? undefined : pressStyle("button").activeStyle}
                  >
                    <Text
                      class="truncate"
                      style={{
                        color: btnFg(act().role),
                        fontSize: 17,
                        lineHeight: 22,
                        fontWeight: act().role === "primary" ? "600" : "500",
                      }}
                    >
                      {act().label}
                    </Text>
                  </View>
                )}
              </Each>

              <If when={props.cancelLabel !== undefined}>
                <View
                  role="button"
                  accessibilityLabel={props.cancelLabel}
                  focusVisibleStyle={focusRing()}
                  onPress={props.onClose}
                  class="items-center justify-center"
                  style={{
                    height: IOS27_METRICS.actionSheetBtnH,
                    borderRadius: IOS27_METRICS.actionSheetBtnH / 2,
                    paddingLeft: 16,
                    paddingRight: 16,
                    backgroundColor: k().fills.secondary,
                    marginTop: 2,
                    ...pressStyle("button").transitionStyle,
                  }}
                  activeStyle={pressStyle("button").activeStyle}
                >
                  <Text style={{ color: c().label1, fontSize: 17, lineHeight: 22, fontWeight: "600" }}>
                    {props.cancelLabel ?? "取消"}
                  </Text>
                </View>
              </If>
            </View>
          </GlassSurface>
        </View>
      </View>
    </If>
  );
}

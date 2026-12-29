// Apple iOS 27 UI Kit · Menu（1:1 对照 `Menus` 96 个 Symbol）。
// 液态玻璃浮层菜单：iPhone（250pt 宽、r=32、10pt 内边距、42/60pt 行）与
// iPad/桌面（238pt 宽、r=32、8pt 内边距、38/54pt 行、键盘快捷键），支持顶排 Control Group
// 快捷操作组（57/50pt）、分区标题（13/15 Medium）、1px Vibrant 分隔线、选中勾与破坏性项。

import { Scroll, Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { createPresence } from "../../lib/motionRuntime";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

export interface Ios27MenuQuickAction {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  readonly role?: "default" | "destructive";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

export interface Ios27MenuItem {
  readonly id: string;
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly subtitle?: string;
  readonly icon?: IconName;
  readonly shortcut?: string;
  readonly selected?: boolean;
  readonly submenu?: boolean;
  readonly role?: "default" | "destructive";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

export interface Ios27MenuSection {
  readonly id?: string;
  readonly title?: string;
  readonly items: readonly Ios27MenuItem[];
}

export interface Ios27MenuProps {
  readonly open: boolean;
  readonly sections: readonly Ios27MenuSection[];
  readonly quickActions?: readonly Ios27MenuQuickAction[];
  /** `phone`（250pt / 42pt 行）或 `compact`（iPad/桌面 238pt / 38pt 行）。 */
  readonly density?: "phone" | "compact";
  readonly anchor?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  readonly anchorStyle?: ViewStyle;
  readonly width?: number;
  readonly maxHeight?: ViewStyle["maxHeight"];
  readonly zIndex?: number;
  readonly onClose: () => void;
  readonly testID?: string;
}

export function IosMenu(props: Ios27MenuProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const isPhone = () => (props.density ?? "phone") === "phone";
  const presence = createPresence({
    open: () => props.open,
    kind: "menu",
    anchor: props.anchor ?? "bottom-right",
  });

  const pad = () => (isPhone() ? IOS27_METRICS.menuPhonePad : IOS27_METRICS.menuPadPad);
  const rowH = (hasSub: boolean) =>
    isPhone()
      ? hasSub
        ? IOS27_METRICS.menuPhoneSubRowH
        : IOS27_METRICS.menuPhoneRowH
      : hasSub
        ? IOS27_METRICS.menuPadSubRowH
        : IOS27_METRICS.menuPadRowH;

  const hasSelectable = () =>
    props.sections.some((sec) => sec.items.some((it) => it.selected !== undefined));

  const itemColor = (item: Ios27MenuItem): string => {
    if (item.disabled) return c().label3;
    if (item.role === "destructive") return c().dangerText;
    return c().label1;
  };

  return (
    <If when={presence.mounted()}>
      <View
        onPress={props.onClose}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: (props.zIndex ?? 58) - 1,
        }}
      />
      <GlassSurface
        testID={props.testID ?? "ios27-menu"}
        role="menu"
        kind="sheet"
        lightGroup="modal"
        class="flex-col"
        style={{
          position: "absolute",
          zIndex: props.zIndex ?? 58,
          width: props.width ?? (isPhone() ? IOS27_METRICS.menuPhoneW : IOS27_METRICS.menuPadW),
          maxHeight: props.maxHeight ?? "70%",
          padding: pad(),
          borderRadius: IOS27_METRICS.menuRadius,
          boxSizing: "border-box",
          ...props.anchorStyle,
          ...presence.panelStyle(),
        }}
      >
        <If when={(props.quickActions?.length ?? 0) > 0}>
          <View class="flex-row items-center" style={{ gap: 4, flexShrink: 0 }}>
            <Each of={props.quickActions ?? []}>
              {(act) => {
                const fg = () =>
                  act().disabled
                    ? c().label3
                    : act().role === "destructive"
                      ? c().dangerText
                      : c().label1;
                return (
                  <View
                    role="button"
                    disabled={act().disabled === true}
                    accessibilityLabel={act().label}
                    accessibilityState={{ disabled: act().disabled === true }}
                    focusVisibleStyle={focusRing()}
                    onPress={act().disabled === true ? undefined : act().onPress}
                    class="flex-col items-center justify-center"
                    style={{
                      flexGrow: 1,
                      flexBasis: 0,
                      height: isPhone()
                        ? IOS27_METRICS.menuQuickActionPhoneH
                        : IOS27_METRICS.menuQuickActionPadH,
                      gap: 4,
                      borderRadius: 18,
                      opacity: act().disabled === true ? 0.5 : 1,
                      ...pressStyle("button").transitionStyle,
                    }}
                    hoverStyle={act().disabled ? undefined : { backgroundColor: c().iosSel }}
                    activeStyle={act().disabled ? undefined : pressStyle("button").activeStyle}
                  >
                    <Icon name={act().icon} size={18} color={fg()} />
                    <Text class="truncate" style={{ color: fg(), fontSize: 12, lineHeight: 14, fontWeight: "500" }}>
                      {act().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <View
            style={{
              height: 1,
              marginLeft: 8,
              marginRight: 8,
              marginTop: 8,
              marginBottom: 8,
              backgroundColor: k().separators.vibrant,
              flexShrink: 0,
            }}
          />
        </If>

        <Scroll>
          <View class="flex-col" style={{ gap: 2 }}>
            <Each of={props.sections}>
              {(section, sIdx) => (
                <View class="flex-col" style={{ gap: 2 }}>
                  <If when={sIdx() > 0}>
                    <View
                      style={{
                        height: 1,
                        marginLeft: 8,
                        marginRight: 8,
                        marginTop: 6,
                        marginBottom: 6,
                        backgroundColor: k().separators.vibrant,
                      }}
                    />
                  </If>
                  <If when={(section().title ?? "").length > 0}>
                    <Text
                      style={{
                        color: c().label2,
                        fontSize: 13,
                        lineHeight: 15,
                        fontWeight: "500",
                        paddingLeft: 12,
                        paddingRight: 12,
                        paddingTop: 4,
                        paddingBottom: 4,
                      }}
                    >
                      {section().title ?? ""}
                    </Text>
                  </If>
                  <Each of={section().items}>
                    {(item) => {
                      const fg = () => itemColor(item());
                      const hasSub = () => (item().subtitle ?? "").length > 0;
                      return (
                        <View
                          role="button"
                          disabled={item().disabled === true}
                          accessibilityLabel={item().accessibilityLabel ?? item().label}
                          accessibilityState={{
                            selected: item().selected === true,
                            disabled: item().disabled === true,
                          }}
                          focusVisibleStyle={focusRing()}
                          onPress={item().disabled === true ? undefined : item().onPress}
                          class="flex-row items-center"
                          style={{
                            minHeight: rowH(hasSub()),
                            gap: 10,
                            paddingLeft: 12,
                            paddingRight: 12,
                            paddingTop: 6,
                            paddingBottom: 6,
                            borderRadius: 18,
                            backgroundColor: item().selected === true ? c().iosSel : "transparent",
                            ...pressStyle("row").transitionStyle,
                          }}
                          hoverStyle={item().disabled ? undefined : { backgroundColor: c().iosSel }}
                          activeStyle={item().disabled ? undefined : pressStyle("row").activeStyle}
                        >
                          <If when={hasSelectable()}>
                            <View class="items-center justify-center" style={{ width: 14, flexShrink: 0 }}>
                              {item().selected === true ? (
                                <Icon name="check" size={14} strokeWidth={2.2} color={fg()} />
                              ) : null}
                            </View>
                          </If>

                          <If when={item().icon !== undefined}>
                            <View class="items-center justify-center" style={{ width: 22, flexShrink: 0 }}>
                              <Icon name={item().icon!} size={isPhone() ? 19 : 17} color={fg()} />
                            </View>
                          </If>

                          <View class="flex-col" style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text
                              class="truncate"
                              style={{
                                color: fg(),
                                fontSize: isPhone() ? 17 : 15,
                                lineHeight: 20,
                                fontWeight: "400",
                              }}
                            >
                              {item().label}
                            </Text>
                            <If when={hasSub()}>
                              <Text class="truncate" style={{ color: c().label2, fontSize: 13, lineHeight: 16 }}>
                                {item().subtitle ?? ""}
                              </Text>
                            </If>
                          </View>

                          <If when={(item().shortcut ?? "").length > 0}>
                            <Text style={{ color: c().label3, fontSize: 13, fontWeight: "500" }}>
                              {item().shortcut ?? ""}
                            </Text>
                          </If>

                          <If when={item().submenu === true}>
                            <Icon name="chevR" size={13} strokeWidth={2.2} color={c().label3} />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </GlassSurface>
    </If>
  );
}

// Apple iOS 27 UI Kit · Edit Menu（1:1 对照 `Edit Menu` 12 个 Symbol）。
// 44pt 高全胶囊液态玻璃横条（r=22），15pt Regular 横排操作项 + 1×18pt 竖分隔线，
// 超出单页容量时自动显示 36×36pt 翻页圆键（‹ / ›）。

import { Text, View, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import { createPresence } from "../../lib/motionRuntime";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";

export interface Ios27EditMenuAction {
  readonly id: string;
  readonly label: string;
  readonly role?: "default" | "destructive";
  readonly onPress: () => void;
}

export interface Ios27EditMenuProps {
  readonly open: boolean;
  readonly actions: readonly Ios27EditMenuAction[];
  /** 每页最多显示的操作数，超出自动分页，默认 4。 */
  readonly pageSize?: number;
  readonly onClose?: () => void;
  readonly anchorStyle?: ViewStyle;
  readonly testID?: string;
}

export function IosEditMenu(props: Ios27EditMenuProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const page = signal(0);
  const pageSize = () => Math.max(1, props.pageSize ?? 4);

  const presence = createPresence({
    open: () => props.open,
    kind: "menu",
    anchor: "bottom",
  });

  const totalPages = () => Math.max(1, Math.ceil(props.actions.length / pageSize()));
  const safePage = () => Math.min(page(), totalPages() - 1);
  const visibleActions = () => {
    const start = safePage() * pageSize();
    return props.actions.slice(start, start + pageSize());
  };

  return (
    <If when={presence.mounted()}>
      <If when={props.onClose !== undefined}>
        <View
          onPress={props.onClose}
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            zIndex: 56,
          }}
        />
      </If>

      <GlassSurface
        testID={props.testID ?? "ios27-edit-menu"}
        role="menu"
        kind="bar"
        lightGroup="modal"
        class="flex-row items-center"
        style={{
          position: "absolute",
          zIndex: 57,
          height: IOS27_METRICS.editMenuH,
          borderRadius: IOS27_METRICS.editMenuH / 2,
          paddingLeft: safePage() > 0 ? 4 : 6,
          paddingRight: safePage() < totalPages() - 1 ? 4 : 6,
          ...props.anchorStyle,
          ...presence.panelStyle(),
        }}
      >
        <If when={safePage() > 0}>
          <View
            role="button"
            hitSlop={4}
            accessibilityLabel="上一页操作"
            focusVisibleStyle={focusRing()}
            onPress={() => page.set(Math.max(0, safePage() - 1))}
            class="items-center justify-center"
            style={{
              width: IOS27_METRICS.editMenuIndicator,
              height: IOS27_METRICS.editMenuIndicator,
              borderRadius: IOS27_METRICS.editMenuIndicator / 2,
              backgroundColor: k().fills.vibrantTertiary,
            }}
            hoverStyle={{ backgroundColor: c().iosSel }}
          >
            <Icon name="chevL" size={14} strokeWidth={2.2} color={c().label1} />
          </View>
        </If>

        <Each of={visibleActions()}>
          {(act, idx) => (
            <View class="flex-row items-center">
              <If when={idx() > 0}>
                <View
                  style={{
                    width: 1,
                    height: 18,
                    backgroundColor: k().fills.vibrantPrimary,
                    flexShrink: 0,
                  }}
                />
              </If>
              <View
                role="button"
                accessibilityLabel={act().label}
                focusVisibleStyle={focusRing()}
                onPress={() => {
                  act().onPress();
                  props.onClose?.();
                }}
                class="items-center justify-center"
                style={{
                  height: 36,
                  paddingLeft: 14,
                  paddingRight: 14,
                  borderRadius: 18,
                  ...pressStyle("row").transitionStyle,
                }}
                hoverStyle={{ backgroundColor: c().iosSel }}
                activeStyle={pressStyle("row").activeStyle}
              >
                <Text
                  style={{
                    color: act().role === "destructive" ? c().dangerText : c().label1,
                    fontSize: 15,
                    lineHeight: 18,
                    fontWeight: "400",
                  }}
                >
                  {act().label}
                </Text>
              </View>
            </View>
          )}
        </Each>

        <If when={safePage() < totalPages() - 1}>
          <View
            role="button"
            hitSlop={4}
            accessibilityLabel="更多操作"
            focusVisibleStyle={focusRing()}
            onPress={() => page.set(Math.min(totalPages() - 1, safePage() + 1))}
            class="items-center justify-center"
            style={{
              width: IOS27_METRICS.editMenuIndicator,
              height: IOS27_METRICS.editMenuIndicator,
              borderRadius: IOS27_METRICS.editMenuIndicator / 2,
              backgroundColor: k().fills.vibrantTertiary,
            }}
            hoverStyle={{ backgroundColor: c().iosSel }}
          >
            <Icon name="chevR" size={14} strokeWidth={2.2} color={c().label1} />
          </View>
        </If>
      </GlassSurface>
    </If>
  );
}

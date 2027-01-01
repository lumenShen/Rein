// Apple 跨端菜单（iOS 27 `Menus` / macOS 27 `Menus` 两套规范合一）：
// - `phone`：iOS 27 iPhone —— 250pt 宽、r=32、10pt 内边距、42/60pt 行、57pt Control Group；
// - `compact`：iOS 27 iPad —— 238pt 宽、r=32、8pt 内边距、38/54pt 行、50pt Control Group；
// - `desktop`：macOS 27 —— 244pt 宽、r=12、6pt 内边距、24pt 行、11pt 分隔线、13pt Medium 文字、
//   `menuBg` 振动材质与 `#0069f9` 悬停高亮。
// 行与快捷操作实现在 `MenuRow.tsx`；本文件只负责面板布局、定位与分区。

import { Scroll, Text, View, effect, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import type { IconName } from "../../icons";
import { glassBackdrop } from "../../lib/glassRuntime";
import { createPresence } from "../../lib/motionRuntime";
import { palette } from "../../theme";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";
import { IOS27_METRICS } from "./metrics.ts";
import { dismissOnBack } from "./modalDismiss";
import { IosMenuItemRow, IosMenuQuickActionRow } from "./MenuRow";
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
  readonly testID?: string;
  readonly onPress: () => void;
}

export interface Ios27MenuSection {
  readonly id?: string;
  readonly title?: string;
  readonly items: readonly Ios27MenuItem[];
}

export type Ios27MenuDensity = "phone" | "compact" | "desktop";

export interface Ios27MenuProps {
  readonly open: boolean;
  readonly sections: readonly Ios27MenuSection[];
  readonly quickActions?: readonly Ios27MenuQuickAction[];
  /** `phone`（iOS iPhone）/ `compact`（iOS iPad）/ `desktop`（macOS 27）。 */
  readonly density?: Ios27MenuDensity;
  readonly anchor?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  readonly anchorStyle?: ViewStyle;
  /**
   * 用 `position: fixed` 挂到根视图坐标系：给嵌在滚动容器 / 消息气泡里的
   * 触发式菜单用（`anchorStyle` 传窗口坐标），避免被祖先裁切，也不占文档流高度。
   */
  readonly fixed?: boolean;
  readonly width?: number;
  readonly maxHeight?: ViewStyle["maxHeight"];
  readonly zIndex?: number;
  readonly accessibilityLabel?: string;
  /** 面板底部说明（如锁定原因），不随菜单项滚动。 */
  readonly footer?: string;
  readonly onClose: () => void;
  readonly testID?: string;
}

export function IosMenu(props: Ios27MenuProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const m = () => macos27();
  const density = () => props.density ?? "phone";
  const isPhone = () => density() === "phone";
  const isDesktop = () => density() === "desktop";
  /** 桌面端悬停项：macOS 菜单是整行蓝底白字。 */
  const hoveredId = signal<string | null>(null);

  dismissOnBack(() => props.open, props.onClose);
  const presence = createPresence({
    open: () => props.open,
    kind: "menu",
    anchor: props.anchor ?? "bottom-right",
  });

  effect(() => {
    if (!props.open) hoveredId.set(null);
  });

  const panelWidth = () =>
    isDesktop()
      ? 244
      : isPhone()
        ? IOS27_METRICS.menuPhoneW
        : IOS27_METRICS.menuPadW;

  const padding = () =>
    isDesktop()
      ? 5
      : isPhone()
        ? IOS27_METRICS.menuPhonePad
        : IOS27_METRICS.menuPadPad;

  const radius = () =>
    isDesktop() ? MACOS27_METRICS.menuRadius : IOS27_METRICS.menuRadius;

  const listGap = () => (isDesktop() ? 0 : 2);

  const hasSelectable = () =>
    props.sections.some((sec) => sec.items.some((it) => it.selected !== undefined));

  const backdropPosition = () => (props.fixed === true ? "fixed" : "absolute");

  const panelSurfaceStyle = (): ViewStyle => {
    if (!isDesktop()) return {};
    return {
      backgroundColor: m().materials.menuBg,
      backdropFilter: glassBackdrop(26),
      borderWidth: 0.5,
      borderColor: m().materials.menuSeparator,
      boxShadow: c().composerShadow,
    };
  };

  const separator = () => (
    <View
      style={
        isDesktop()
          ? {
              height: MACOS27_METRICS.menuSeparatorH,
              marginLeft: 6,
              marginRight: 6,
              flexShrink: 0,
              justifyContent: "center",
            }
          : {
              height: 1,
              marginLeft: 8,
              marginRight: 8,
              marginTop: 6,
              marginBottom: 6,
              backgroundColor: k().separators.vibrant,
              flexShrink: 0,
            }
      }
    >
      <If when={isDesktop()}>
        <View style={{ height: 1, backgroundColor: m().materials.menuSeparator }} />
      </If>
    </View>
  );

  return (
    <If when={presence.mounted()}>
      <View
        testID={props.testID ? `${props.testID}-backdrop` : "ios27-menu-backdrop"}
        onPress={props.onClose}
        style={{
          position: backdropPosition(),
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
        accessibilityLabel={props.accessibilityLabel ?? "菜单"}
        kind={isDesktop() ? "bar" : "sheet"}
        enabled={!isDesktop()}
        lightGroup="modal"
        class="flex-col"
        style={{
          position: backdropPosition(),
          zIndex: props.zIndex ?? 58,
          width: props.width ?? panelWidth(),
          maxHeight: props.maxHeight ?? "70%",
          padding: padding(),
          borderRadius: radius(),
          boxSizing: "border-box",
          ...panelSurfaceStyle(),
          ...props.anchorStyle,
          ...presence.panelStyle(),
        }}
      >
        <If when={(props.quickActions?.length ?? 0) > 0}>
          <View class="flex-row items-center" style={{ gap: 4, flexShrink: 0 }}>
            <Each of={props.quickActions ?? []}>
              {(act) => <IosMenuQuickActionRow act={act()} density={density()} />}
            </Each>
          </View>
          {separator()}
        </If>

        <Scroll>
          <View class="flex-col" style={{ gap: listGap() }}>
            <Each of={props.sections}>
              {(section, sIdx) => (
                <View class="flex-col" style={{ gap: listGap() }}>
                  <If when={sIdx() > 0}>{separator()}</If>
                  <If when={(section().title ?? "").length > 0}>
                    <Text
                      style={{
                        color: isDesktop() ? m().labels.primary : c().label2,
                        fontSize: 13,
                        lineHeight: isDesktop() ? 16 : 15,
                        fontWeight: isDesktop() ? "700" : "500",
                        paddingLeft: isDesktop() ? 10 : 12,
                        paddingRight: isDesktop() ? 10 : 12,
                        paddingTop: 4,
                        paddingBottom: 4,
                      }}
                    >
                      {section().title ?? ""}
                    </Text>
                  </If>
                  <Each of={section().items}>
                    {(item) => (
                      <IosMenuItemRow
                        item={item()}
                        density={density()}
                        hasSelectable={hasSelectable()}
                        hovered={hoveredId() === item().id}
                        onHover={(id) => hoveredId.set(id)}
                      />
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>

        <If when={(props.footer ?? "").length > 0}>
          <Text
            style={{
              color: isDesktop() ? m().labels.secondary : c().label3,
              fontSize: 11,
              lineHeight: isDesktop() ? 15 : 15,
              paddingLeft: isDesktop() ? 10 : 12,
              paddingRight: isDesktop() ? 10 : 12,
              paddingTop: isDesktop() ? 4 : 6,
              paddingBottom: 2,
              flexShrink: 0,
            }}
          >
            {props.footer ?? ""}
          </Text>
        </If>
      </GlassSurface>
    </If>
  );
}

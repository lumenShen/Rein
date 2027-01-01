// Apple iOS 27 UI Kit · Navigation Chrome（Toolbars / Tab Bar / Sidebar 基础件）。
// 1:1 对照 `Toolbars`（44/48/34pt 液态玻璃键组、Back 胶囊、Standard 54 / Large 105 顶栏）
// 与 `Sidebars`（54pt 分区抬头、44pt r=22 导航行、0/1/2 三级缩进）。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";

export interface Ios27ToolbarGroupItem {
  readonly id: string;
  readonly icon: IconName;
  readonly label: string;
  readonly selected?: boolean;
  readonly tinted?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

/** iOS 27 工具栏水平液态玻璃键组（1 键 44×44 / 2 键 104×44 / 3 键 160×44）。 */
export function IosToolbarButtonGroup(props: {
  readonly items: readonly Ios27ToolbarGroupItem[];
  readonly size?: 38 | 44 | 48;
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}): JSX.Element {
  const c = () => palette();
  const h = () => props.size ?? IOS27_METRICS.toolbarBtn44;
  const inner = () => h() - 8;
  return (
    <GlassSurface
      testID={props.testID}
      sharedBackdrop={props.sharedBackdrop}
      captureGroup={props.captureGroup}
      kind="bar"
      class="flex-row items-center"
      style={{
        height: h(),
        borderRadius: h() / 2,
        paddingLeft: 4,
        paddingRight: 4,
        gap: 6,
        ...props.style,
      }}
    >
      <Each of={props.items}>
        {(item) => {
          const disabled = () => item().disabled === true;
          const selected = () => item().selected === true;
          return (
            <View
              role="button"
              hitSlop={inner() < 44 ? Math.ceil((44 - inner()) / 2) : undefined}
              disabled={disabled()}
              accessibilityLabel={item().label}
              accessibilityState={{ selected: selected(), disabled: disabled() }}
              focusVisibleStyle={focusRing()}
              onPress={disabled() ? undefined : item().onPress}
              class="items-center justify-center"
              style={{
                width: inner(),
                height: inner(),
                borderRadius: inner() / 2,
                backgroundColor: selected() ? c().accent : "transparent",
                opacity: disabled() ? 0.42 : 1,
                ...pressStyle("icon").transitionStyle,
              }}
              hoverStyle={disabled() ? undefined : { backgroundColor: selected() ? c().accent : c().iosSel }}
              activeStyle={disabled() ? undefined : pressStyle("icon").activeStyle}
            >
              <Icon
                name={item().icon}
                size={18}
                color={selected() ? c().accentContrast : item().tinted ? c().iosAccent : c().label1}
              />
            </View>
          );
        }}
      </Each>
    </GlassSurface>
  );
}

/** iOS 27 Top Navigation Bar（Standard 54pt / Large Title 105pt）。 */
export function IosNavigationBar(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly large?: boolean;
  readonly leading?: JSX.Element;
  readonly trailing?: JSX.Element;
  readonly style?: ViewStyle;
}): JSX.Element {
  const c = () => palette();
  return (
    <View
      class="flex-col"
      style={{
        paddingLeft: 16,
        paddingRight: 16,
        gap: props.large ? 8 : 0,
        ...props.style,
      }}
    >
      <View
        class="flex-row items-center justify-between"
        style={{ height: IOS27_METRICS.toolbarTopH, gap: 8 }}
      >
        <View class="flex-row items-center" style={{ gap: 8, flexShrink: 0 }}>
          {props.leading ?? null}
        </View>

        <If when={props.large !== true}>
          <View class="flex-col items-center justify-center" style={{ flex: 1, minWidth: 0 }}>
            <Text class="truncate" style={{ color: c().label1, fontSize: 17, lineHeight: 22, fontWeight: "600" }}>
              {props.title}
            </Text>
            <If when={(props.subtitle ?? "").length > 0}>
              <Text class="truncate" style={{ color: c().label2, fontSize: 12, lineHeight: 14 }}>
                {props.subtitle ?? ""}
              </Text>
            </If>
          </View>
        </If>

        <View class="flex-row items-center justify-end" style={{ gap: 8, flexShrink: 0 }}>
          {props.trailing ?? null}
        </View>
      </View>

      <If when={props.large === true}>
        <View class="flex-col" style={{ gap: 2, paddingBottom: 6 }}>
          <Text style={{ color: c().label1, fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.4 }}>
            {props.title}
          </Text>
          <If when={(props.subtitle ?? "").length > 0}>
            <Text style={{ color: c().label2, fontSize: 15, lineHeight: 20 }}>
              {props.subtitle ?? ""}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}

/** iOS 27 Sidebar 分区抬头（54pt 高，17/22 Medium，可选展开/收起指示器）。 */
export function IosSidebarHeader(props: {
  readonly title: string;
  readonly detail?: string;
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
}): JSX.Element {
  const c = () => palette();
  return (
    <View
      role={props.onToggle ? "button" : undefined}
      focusVisibleStyle={props.onToggle ? focusRing() : undefined}
      onPress={props.onToggle}
      class="flex-row items-center justify-between"
      style={{
        height: 36,
        paddingLeft: 12,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 4,
      }}
    >
      <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600" }}>{props.title}</Text>
      <View class="flex-row items-center" style={{ gap: 4 }}>
        <If when={(props.detail ?? "").length > 0}>
          <Text style={{ color: c().label3, fontSize: 12 }}>{props.detail ?? ""}</Text>
        </If>
        <If when={props.expanded !== undefined}>
          <Icon name={props.expanded ? "chevD" : "chevR"} size={13} color={c().label3} />
        </If>
      </View>
    </View>
  );
}

/** iOS 27 Sidebar 导航行（Level 0/1/2 缩进，r=22 胶囊选中态，支持折叠仅显示图标）。 */
export function IosSidebarItem(props: {
  readonly label: string;
  readonly icon: IconName;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly collapsed?: boolean;
  readonly level?: 0 | 1 | 2;
  readonly badgeLabel?: string;
  readonly liveDot?: boolean;
  readonly compact?: boolean;
  readonly tooltip?: string;
  readonly onPress: () => void;
}): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const m = () => macos27();
  const levelIndent = () => (props.collapsed ? 0 : (props.level ?? 0) * 18);
  const h = () => (props.compact === true ? MACOS27_METRICS.sidebarMediumRowH : IOS27_METRICS.sidebarRowH);
  const selBg = () => (props.compact === true ? m().fills.selected : k().fills.tertiary);

  return (
    <View
      role="button"
      disabled={props.disabled === true}
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.selected === true, disabled: props.disabled === true }}
      tooltip={props.tooltip ?? props.label}
      focusVisibleStyle={focusRing()}
      onPress={props.disabled === true ? undefined : props.onPress}
      class={props.collapsed ? "flex-row items-center justify-center" : "flex-row items-center"}
      style={{
        height: h(),
        marginLeft: levelIndent(),
        gap: 9,
        paddingLeft: props.collapsed ? 0 : 10,
        paddingRight: props.collapsed ? 0 : 10,
        borderRadius: props.compact === true ? MACOS27_METRICS.sidebarRowRadius : IOS27_METRICS.sidebarRowRadius,
        backgroundColor: props.selected === true ? selBg() : "transparent",
        opacity: props.disabled === true ? 0.5 : 1,
      }}
      hoverStyle={
        props.disabled === true
          ? undefined
          : { backgroundColor: props.selected === true ? selBg() : c().fill3 }
      }
    >
      <Icon name={props.icon} size={18} color={c().accent} />
      <If when={props.collapsed !== true}>
        <Text
          class="truncate"
          style={{
            color: c().label1,
            fontSize: props.compact === true ? 13 : 15,
            fontWeight: props.selected === true ? "600" : "400",
            flex: 1,
            minWidth: 0,
          }}
        >
          {props.label}
        </Text>
      </If>
      <If when={props.collapsed !== true && (props.badgeLabel ?? "").length > 0}>
        <Text style={{ color: c().label2, fontSize: 12, fontVariant: ["tabular-nums"] }}>
          {props.badgeLabel ?? ""}
        </Text>
      </If>
      <If when={props.collapsed !== true && props.liveDot === true}>
        <View
          style={{
            width: 7,
            height: 7,
            borderRadius: 3.5,
            backgroundColor: c().success,
          }}
        />
      </If>
    </View>
  );
}

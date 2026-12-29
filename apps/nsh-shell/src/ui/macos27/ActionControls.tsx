// Apple macOS 27 UI Kit 桌面动作与容器控件：DisclosureButton、PopupButton、GroupBox。
// 几何、圆角、字号与明暗底色 1:1 对照 `Apple macOS 27 UI Kit.sketch`。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { createDisclosureMotion, pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import {
  MACOS27_CONTROL_SIZES,
  MACOS27_METRICS,
  type Macos27ControlSize,
} from "./metrics.ts";
import { macos27 } from "./theme";

export interface MacDisclosureButtonProps {
  readonly expanded: boolean;
  readonly size?: Macos27ControlSize;
  readonly disabled?: boolean;
  readonly accessibilityLabel: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onToggle: () => void;
}

export function MacDisclosureButton(props: MacDisclosureButtonProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const spec = () => MACOS27_CONTROL_SIZES[props.size ?? "regular"];
  const disabled = () => props.disabled === true;
  const disclosure = createDisclosureMotion(() => props.expanded);
  const press = () => pressStyle("icon");

  return (
    <View
      testID={props.testID}
      role="button"
      hitSlop={spec().height < 40 ? Math.ceil((44 - spec().height) / 2) : undefined}
      disabled={disabled()}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ expanded: props.expanded, disabled: disabled() }}
      focusVisibleStyle={focusRing()}
      onPress={disabled() ? undefined : props.onToggle}
      class="items-center justify-center"
      style={{
        width: spec().height,
        height: spec().height,
        borderRadius: spec().buttonRadius,
        backgroundColor: m().fills.controlBezel,
        opacity: disabled() ? 0.45 : 1,
        flexShrink: 0,
        ...press().transitionStyle,
        ...props.style,
      }}
      hoverStyle={disabled() ? undefined : { backgroundColor: c().fill4 }}
      activeStyle={disabled() ? undefined : press().activeStyle}
    >
      <View style={disclosure.style()}>
        <Icon name="chevR" size={Math.max(10, spec().fontSize - 1)} strokeWidth={2.1} color={c().label1} />
      </View>
    </View>
  );
}

export interface MacPopupButtonProps {
  readonly label: string;
  readonly kind?: "popup" | "pulldown";
  readonly size?: Macos27ControlSize;
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onPress: () => void;
}

export function MacPopupButton(props: MacPopupButtonProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const spec = () => MACOS27_CONTROL_SIZES[props.size ?? "regular"];
  const disabled = () => props.disabled === true;
  const press = () => pressStyle("button");

  return (
    <View
      testID={props.testID}
      role="button"
      hitSlop={spec().height < 40 ? Math.ceil((44 - spec().height) / 2) : undefined}
      disabled={disabled()}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ expanded: props.expanded === true, disabled: disabled() }}
      focusVisibleStyle={focusRing()}
      onPress={disabled() ? undefined : props.onPress}
      class="flex-row items-center justify-between"
      style={{
        height: spec().height,
        paddingLeft: Math.max(7, spec().padX - 4),
        paddingRight: 8,
        gap: 6,
        borderRadius: spec().buttonRadius,
        backgroundColor: m().fills.controlBezel,
        opacity: disabled() ? 0.45 : 1,
        ...press().transitionStyle,
        ...props.style,
      }}
      hoverStyle={disabled() ? undefined : { backgroundColor: c().fill4 }}
      activeStyle={disabled() ? undefined : press().activeStyle}
    >
      <Text
        class="truncate"
        style={{ color: c().label1, fontSize: spec().fontSize, fontWeight: "500" }}
      >
        {props.label}
      </Text>
      <Icon
        name="chevD"
        size={Math.max(10, spec().fontSize - 2)}
        strokeWidth={2.1}
        color={c().label2}
      />
    </View>
  );
}

export interface MacGroupBoxProps {
  readonly title?: string;
  readonly footer?: string;
  readonly padding?: number;
  readonly gap?: number;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly children?: JSX.Element;
}

export function MacGroupBox(props: MacGroupBoxProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  return (
    <View testID={props.testID} class="flex-col" style={{ gap: 6, ...props.style }}>
      <If when={(props.title ?? "").length > 0}>
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "600", paddingLeft: 4 }}>
          {props.title ?? ""}
        </Text>
      </If>
      <View
        class="flex-col"
        style={{
          borderRadius: MACOS27_METRICS.groupBoxRadius,
          backgroundColor: m().backgrounds.groupBox,
          boxShadow: `0 0 0 0.5px ${c().separator}`,
          padding: props.padding ?? 12,
          gap: props.gap ?? 10,
        }}
      >
        {props.children}
      </View>
      <If when={(props.footer ?? "").length > 0}>
        <Text style={{ color: c().label2, fontSize: 11, paddingLeft: 4 }}>
          {props.footer ?? ""}
        </Text>
      </If>
    </View>
  );
}

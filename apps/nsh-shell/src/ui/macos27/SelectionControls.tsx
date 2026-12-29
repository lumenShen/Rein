// Apple macOS 27 UI Kit 选择控件：Checkbox（三态）与 RadioButton。
// 几何、圆角、字号与明暗底色 1:1 对照 `Apple macOS 27 UI Kit.sketch`。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { MACOS27_CONTROL_SIZES, type Macos27ControlSize } from "./metrics.ts";
import { macos27 } from "./theme";

export interface MacCheckboxProps {
  readonly checked: boolean;
  readonly mixed?: boolean;
  readonly label?: string;
  readonly size?: Macos27ControlSize;
  readonly tone?: "accent" | "danger";
  readonly disabled?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onChange: (checked: boolean) => void;
}

export function MacCheckbox(props: MacCheckboxProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const spec = () => MACOS27_CONTROL_SIZES[props.size ?? "regular"];
  const disabled = () => props.disabled === true;
  const active = () => props.checked || props.mixed === true;
  const activeFill = () => (props.tone === "danger" ? c().danger : c().accent);
  const markColor = () => (props.tone === "danger" ? c().dangerContrast : c().accentContrast);
  const press = () => pressStyle("icon");

  return (
    <View
      testID={props.testID}
      role="checkbox"
      hitSlop={spec().checkboxRowH < 36 ? Math.ceil((44 - spec().checkboxRowH) / 2) : undefined}
      disabled={disabled()}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{
        checked: props.mixed === true ? "mixed" : props.checked,
        disabled: disabled(),
      }}
      focusVisibleStyle={focusRing()}
      onPress={disabled() ? undefined : () => props.onChange(!props.checked)}
      class="flex-row items-center"
      style={{
        minHeight: spec().checkboxRowH,
        gap: 7,
        opacity: disabled() ? 0.48 : 1,
        ...press().transitionStyle,
        ...props.style,
      }}
      activeStyle={disabled() ? undefined : press().activeStyle}
    >
      <View
        class="items-center justify-center"
        style={{
          width: spec().checkboxSize,
          height: spec().checkboxSize,
          borderRadius: spec().checkboxRadius,
          backgroundColor: active() ? activeFill() : m().fills.primary,
          boxShadow: active() ? undefined : `0 0 0 0.5px ${c().separator}`,
          flexShrink: 0,
        }}
      >
        <If when={props.mixed === true}>
          <View
            style={{
              width: Math.max(6, Math.round(spec().checkboxSize * 0.44)),
              height: 2,
              borderRadius: 1,
              backgroundColor: markColor(),
            }}
          />
        </If>
        <If when={props.mixed !== true && props.checked}>
          <Icon
            name="check"
            size={Math.max(9, spec().checkboxSize - 5)}
            strokeWidth={2.4}
            color={markColor()}
          />
        </If>
      </View>
      <If when={(props.label ?? "").length > 0}>
        <Text
          style={{
            color: c().label1,
            fontSize: spec().fontSize,
            fontWeight: "500",
          }}
        >
          {props.label ?? ""}
        </Text>
      </If>
    </View>
  );
}

export function MacRadioIndicator(props: {
  readonly checked: boolean;
  readonly size?: Macos27ControlSize;
}): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const spec = () => MACOS27_CONTROL_SIZES[props.size ?? "regular"];
  return (
    <View
      class="items-center justify-center"
      style={{
        width: spec().radioSize,
        height: spec().radioSize,
        borderRadius: spec().radioSize / 2,
        backgroundColor: props.checked ? c().accent : m().fills.primary,
        boxShadow: props.checked ? undefined : `0 0 0 0.5px ${c().separator}`,
        flexShrink: 0,
      }}
    >
      <If when={props.checked}>
        <View
          style={{
            width: spec().radioDotSize,
            height: spec().radioDotSize,
            borderRadius: spec().radioDotSize / 2,
            backgroundColor: c().accentContrast,
          }}
        />
      </If>
    </View>
  );
}

export interface MacRadioButtonProps {
  readonly checked: boolean;
  readonly label?: string;
  readonly size?: Macos27ControlSize;
  readonly disabled?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onSelect: () => void;
}

export function MacRadioButton(props: MacRadioButtonProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const spec = () => MACOS27_CONTROL_SIZES[props.size ?? "regular"];
  const disabled = () => props.disabled === true;
  const press = () => pressStyle("icon");

  return (
    <View
      testID={props.testID}
      role="radio"
      hitSlop={spec().checkboxRowH < 36 ? Math.ceil((44 - spec().checkboxRowH) / 2) : undefined}
      disabled={disabled()}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ checked: props.checked, selected: props.checked, disabled: disabled() }}
      focusVisibleStyle={focusRing()}
      onPress={disabled() ? undefined : props.onSelect}
      class="flex-row items-center"
      style={{
        minHeight: spec().checkboxRowH,
        gap: 7,
        opacity: disabled() ? 0.48 : 1,
        ...press().transitionStyle,
        ...props.style,
      }}
      activeStyle={disabled() ? undefined : press().activeStyle}
    >
      <MacRadioIndicator checked={props.checked} size={props.size} />
      <If when={(props.label ?? "").length > 0}>
        <Text
          style={{
            color: c().label1,
            fontSize: spec().fontSize,
            fontWeight: "500",
          }}
        >
          {props.label ?? ""}
        </Text>
      </If>
    </View>
  );
}

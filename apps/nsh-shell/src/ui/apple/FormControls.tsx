// Apple 统一自适应表单控件：
// - `appleInputStyle` / `AppleTextField`: 桌面端对齐 macOS 27 TextField（r=7, 1px 描边, 13pt），
//   窄屏对齐 iOS 27 TextField（40/52pt, 14/17pt），消灭全仓重复 `inputStyle` / `fieldInputStyle`；
// - `AppleToggle`: 桌面端遵循 macOS 27 Switch（44×20 / 54×24 强调蓝），窄屏遵循 iOS 27 Toggle（64×28 系统绿）；
// - `AppleStepper`: 统一带数值读数的步进器（委托 `IosStepper`）。

import { Text, View } from "nsh";
import type { InputStyle, JSX, ViewStyle } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/Icon";
import { focusRing, inputThemeColors, palette } from "../../theme";
import { MONO_FONT } from "../surfaces";
import { IOS27_METRICS } from "../ios27/metrics.ts";
import { IosStepper } from "../ios27/Stepper";
import { IosToggle } from "../ios27/Toggle";
import { MACOS27_CONTROL_SIZES } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";

export interface AppleInputStyleOptions {
  readonly variant?: "outlined" | "filled";
  readonly size?: "compact" | "regular";
  readonly mono?: boolean;
}

/**
 * 全仓唯一表单输入框样式配方（替代各页重复定义的 `inputStyle` / `fieldInputStyle`）。
 * 桌面端对齐 macOS 27 TextField（Large 28 / Form 32, r=7, 13pt），窄屏对齐 iOS 27（40pt, r=10, 14pt）。
 */
export function appleInputStyle(
  narrow: boolean,
  options?: AppleInputStyleOptions,
): InputStyle {
  const c = palette();
  const m = macos27();
  const filled = options?.variant === "filled";
  const compact = options?.size === "compact";
  const mac = compact ? MACOS27_CONTROL_SIZES.large : MACOS27_CONTROL_SIZES.large;
  const h = narrow ? (compact ? 36 : 40) : compact ? mac.height : 32;
  const r = narrow ? (compact ? 9 : 10) : mac.textFieldRadius;
  return {
    height: h,
    paddingLeft: narrow ? 12 : 10,
    paddingRight: narrow ? 12 : 10,
    borderRadius: r,
    backgroundColor: filled ? c.fill3 : c.panelBg,
    boxShadow: filled ? undefined : `0 0 0 0.5px ${c.separator}`,
    ...inputThemeColors("solid", narrow),
    fontSize: narrow ? 14 : 13,
    ...(options?.mono === true ? { fontFamily: MONO_FONT } : {}),
    borderColor: filled ? undefined : m.backgrounds.textFieldBorder,
  };
}

export interface AppleTextFieldProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit?: () => void;
  readonly placeholder?: string;
  readonly accessibilityLabel?: string;
  readonly narrow?: boolean;
  readonly size?: "compact" | "regular";
  readonly variant?: "outlined" | "filled" | "pill" | "grouped";
  readonly leadingIcon?: "search" | "link" | "lock" | "user";
  readonly masked?: boolean;
  readonly multiline?: boolean;
  readonly readonly?: boolean;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  readonly mono?: boolean;
  readonly clearable?: boolean;
  readonly autoComplete?: string;
  readonly autoCapitalize?: "none" | "sentences" | "words" | "characters";
  readonly autoCorrect?: boolean;
  readonly errorText?: string | null;
  readonly grow?: boolean;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly inputStyle?: InputStyle;
}

export function AppleTextField(props: AppleTextFieldProps): JSX.Element {
  const c = () => palette();
  const narrow = () => props.narrow === true;
  const variant = () => props.variant ?? "outlined";
  const compact = () => props.size === "compact";
  const h = () => {
    if (variant() === "pill") return narrow() ? IOS27_METRICS.textFieldH : 36;
    if (narrow()) return compact() ? 36 : 40;
    return compact() ? MACOS27_CONTROL_SIZES.large.height : 32;
  };
  const radius = () => {
    if (variant() === "grouped") return 0;
    if (variant() === "pill") return h() / 2;
    return narrow() ? (compact() ? 9 : 10) : MACOS27_CONTROL_SIZES.large.textFieldRadius;
  };
  const showClear = () =>
    props.clearable === true &&
    props.disabled !== true &&
    props.readonly !== true &&
    props.multiline !== true &&
    props.value.length > 0;

  return (
    <View
      class="flex-col"
      style={{
        gap: 4,
        flexShrink: 1,
        ...(props.grow === true ? { flexGrow: 1, flexBasis: 0, minWidth: 0 } : {}),
      }}
    >
      <View
        class="flex-row items-center"
        style={{
          minHeight: h(),
          paddingLeft: variant() === "grouped" ? 14 : narrow() ? 12 : 10,
          paddingRight: variant() === "grouped" ? 14 : narrow() ? 10 : 8,
          gap: 6,
          borderRadius: radius(),
          backgroundColor:
            variant() === "grouped"
              ? "transparent"
              : variant() === "filled" || variant() === "pill"
                ? c().fill3
                : c().panelBg,
          boxShadow:
            variant() === "outlined" ? `0 0 0 0.5px ${c().separator}` : undefined,
          opacity: props.disabled === true ? 0.5 : 1,
          ...props.style,
        }}
      >
        <If when={props.leadingIcon !== undefined}>
          <Icon name={props.leadingIcon!} size={14} color={c().label2} />
        </If>

        <Input
          testID={props.testID}
          class="flex-1"
          value={props.value}
          placeholder={props.placeholder}
          accessibilityLabel={props.accessibilityLabel ?? props.placeholder}
          masked={props.masked === true}
          multiline={props.multiline === true}
          readonly={props.readonly === true}
          disabled={props.disabled === true}
          autoFocus={props.autoFocus}
          autoComplete={props.autoComplete as never}
          autoCapitalize={props.autoCapitalize}
          autoCorrect={props.autoCorrect}
          onChange={({ value }) => props.onChange(value)}
          onSubmit={props.onSubmit}
          style={{
            height: props.multiline === true ? undefined : h(),
            minHeight: props.multiline === true ? Math.max(72, h()) : undefined,
            fontSize: narrow() ? 14 : 13,
            ...inputThemeColors("solid", narrow()),
            ...(props.mono === true ? { fontFamily: MONO_FONT } : {}),
            backgroundColor: "transparent",
            ...props.inputStyle,
          }}
        />

        <If when={showClear()}>
          <View
            role="button"
            hitSlop={10}
            accessibilityLabel="清空输入"
            focusVisibleStyle={focusRing()}
            onPress={() => props.onChange("")}
            class="items-center justify-center"
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              backgroundColor: c().fill4,
              flexShrink: 0,
            }}
            hoverStyle={{ backgroundColor: c().fill5 }}
          >
            <Icon name="x" size={11} strokeWidth={2.2} color={c().label2} />
          </View>
        </If>
      </View>

      <If when={(props.errorText ?? "").length > 0}>
        <Text style={{ color: c().dangerText, fontSize: 11.5, paddingLeft: 4 }}>
          {props.errorText ?? ""}
        </Text>
      </If>
    </View>
  );
}

export interface AppleToggleProps {
  readonly checked: boolean;
  readonly narrow?: boolean;
  readonly disabled?: boolean;
  readonly accessibilityLabel: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onChange: (checked: boolean) => void;
}

/** 自适应开关：窄屏走 iOS 27（64×28 系统绿），桌面走 macOS 27（44×20 强调蓝）。 */
export function AppleToggle(props: AppleToggleProps): JSX.Element {
  const isMobile = () => props.narrow !== false;
  return (
    <IosToggle
      testID={props.testID}
      checked={props.checked}
      disabled={props.disabled}
      platform={isMobile() ? "ios" : "macos"}
      macSize="small"
      accessibilityLabel={props.accessibilityLabel}
      style={props.style}
      onChange={props.onChange}
    />
  );
}

export interface AppleStepperProps {
  readonly value: number;
  readonly valueText?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  readonly mono?: boolean;
  readonly accessibilityLabel: string;
  readonly decrementLabel?: string;
  readonly incrementLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onChange: (next: number) => void;
}

export function AppleStepper(props: AppleStepperProps): JSX.Element {
  const c = () => palette();
  return (
    <View class="flex-row items-center" style={{ gap: 10, flexShrink: 0, ...props.style }}>
      <If when={(props.valueText ?? "").length > 0}>
        <Text
          style={{
            color: c().label1,
            fontSize: 13.5,
            fontWeight: "600",
            fontVariant: ["tabular-nums"],
            ...(props.mono === true ? { fontFamily: MONO_FONT } : {}),
          }}
        >
          {props.valueText ?? ""}
        </Text>
      </If>
      <IosStepper
        testID={props.testID}
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel}
        decrementLabel={props.decrementLabel}
        incrementLabel={props.incrementLabel}
        onChange={props.onChange}
      />
    </View>
  );
}

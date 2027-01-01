// Apple iOS 27 UI Kit · Button（1:1 对照 `Buttons` 264 个 Symbol）。
// 5 变体（bordered / borderedProminent / borderless / glass / glassProminent）×
// 3 尺码（small 28 / medium 34 / large 50|46）× 2 角色（default / destructive）×
// 全胶囊（capsule）或正圆图标键（circle），自动补足 44pt 触控命中区与焦点环。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import type { LightGroup } from "../../lib/lightField";
import { focusRing, palette } from "../../theme";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { IOS27_METRICS } from "./tokens.ts";
import { semanticButtonColors } from "./theme";

export type Ios27ButtonVariant =
  | "bordered"
  | "borderedProminent"
  | "borderless"
  | "glass"
  | "glassProminent";

export type Ios27ButtonSize = "small" | "medium" | "large";
export type Ios27ButtonRole = "default" | "destructive";

export interface Ios27ButtonProps {
  readonly label?: string;
  readonly icon?: IconName;
  readonly trailingIcon?: IconName;
  readonly variant?: Ios27ButtonVariant;
  readonly size?: Ios27ButtonSize;
  readonly role?: Ios27ButtonRole;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly grow?: boolean;
  readonly fullWidth?: boolean;
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
  readonly lightGroup?: LightGroup;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly tooltip?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onPress?: () => void;
}

function sizeSpec(size: Ios27ButtonSize, isGlass: boolean, iconOnly: boolean) {
  if (size === "small") {
    return {
      height: IOS27_METRICS.buttonSmallH,
      padX: iconOnly ? 0 : 10,
      fontSize: 15,
      iconSize: 15,
      gap: 4,
      hitSlop: 8,
    };
  }
  if (size === "large") {
    const height = isGlass ? IOS27_METRICS.buttonLargeGlassH : IOS27_METRICS.buttonLargeH;
    return {
      height,
      padX: iconOnly ? 0 : 20,
      fontSize: 17,
      iconSize: 18,
      gap: 4,
      hitSlop: 0,
    };
  }
  return {
    height: IOS27_METRICS.buttonMediumH,
    padX: iconOnly ? 0 : 12,
    fontSize: 17,
    iconSize: 17,
    gap: 4,
    hitSlop: 5,
  };
}

export function IosButton(props: Ios27ButtonProps): JSX.Element {
  const c = () => palette();
  const variant = () => props.variant ?? "bordered";
  const btnRole = () => props.role ?? "default";
  const size = () => props.size ?? "medium";
  const disabled = () => props.disabled === true;
  const isGlass = () => variant() === "glass" || variant() === "glassProminent";
  const iconOnly = () => props.label === undefined && props.icon !== undefined;
  const spec = () => sizeSpec(size(), isGlass(), iconOnly());
  const colors = () => semanticButtonColors(c(), variant(), btnRole(), disabled());
  const press = () => pressStyle(iconOnly() ? "icon" : "button");

  const layoutStyle = (): ViewStyle => {
    const s = spec();
    const radius = s.height / 2;
    return {
      height: s.height,
      minWidth: iconOnly() ? s.height : undefined,
      width: props.fullWidth ? "100%" : iconOnly() ? s.height : undefined,
      flexGrow: props.grow ? 1 : 0,
      flexShrink: props.grow ? 1 : 0,
      flexBasis: props.grow ? 0 : undefined,
      paddingLeft: s.padX,
      paddingRight: s.padX,
      gap: s.gap,
      borderRadius: radius,
      backgroundColor: colors().bg,
      opacity: disabled() ? 0.52 : 1,
      ...press().transitionStyle,
      ...props.style,
    };
  };

  const content = () => {
    const s = spec();
    const fg = colors().fg;
    const weight = variant() === "borderedProminent" || variant() === "glassProminent" || isGlass()
      ? "500"
      : "400";
    return (
      <>
        {props.icon ? <Icon name={props.icon} size={s.iconSize} color={fg} /> : null}
        {props.label !== undefined ? (
          <Text
            class="truncate"
            style={{
              color: fg,
              fontSize: s.fontSize,
              lineHeight: 18,
              fontWeight: weight,
            }}
          >
            {props.label}
          </Text>
        ) : null}
        {props.trailingIcon ? <Icon name={props.trailingIcon} size={s.iconSize - 2} color={fg} /> : null}
      </>
    );
  };

  const a11yState = () => ({
    disabled: disabled(),
    ...(props.selected !== undefined ? { selected: props.selected } : {}),
  });

  if (variant() === "glass") {
    return (
      <GlassSurface
        kind="key"
        emitLight={!disabled()}
        sharedBackdrop={props.sharedBackdrop}
        captureGroup={props.captureGroup}
        lightGroup={props.lightGroup}
        pressed={props.selected === true}
        tint={colors().tint}
        testID={props.testID}
        role="button"
        disabled={disabled()}
        tooltip={props.tooltip}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityHint={props.accessibilityHint}
        accessibilityState={a11yState()}
        focusVisibleStyle={focusRing()}
        onPress={disabled() ? undefined : props.onPress}
        class="flex-row items-center justify-center"
        style={layoutStyle()}
        hoverStyle={disabled() ? undefined : { backgroundColor: c().iosSel }}
        activeStyle={disabled() ? undefined : press().activeStyle}
      >
        {content()}
      </GlassSurface>
    );
  }

  return (
    <View
      testID={props.testID}
      role="button"
      hitSlop={spec().hitSlop > 0 ? spec().hitSlop : undefined}
      disabled={disabled()}
      tooltip={props.tooltip}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={a11yState()}
      focusVisibleStyle={focusRing()}
      onPress={disabled() ? undefined : props.onPress}
      class="flex-row items-center justify-center"
      style={layoutStyle()}
      hoverStyle={
        disabled()
          ? undefined
          : variant() === "borderedProminent" || variant() === "glassProminent"
            ? { opacity: 0.9 }
            : { backgroundColor: c().fill4 }
      }
      activeStyle={disabled() ? undefined : press().activeStyle}
    >
      {content()}
    </View>
  );
}

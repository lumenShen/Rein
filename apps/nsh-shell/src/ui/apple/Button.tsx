// Apple 统一自适应按钮：桌面端遵循 macOS 27 五档控件规格（mini 16 / small 20 / regular 24 / large 28 胶囊 / extraLarge 36 胶囊），
// 窄屏遵循 iOS 27 胶囊规格（small 28 / medium 34 / large 46|50）；内置焦点环、44pt 命中区、WCAG AA 对比度与物理按压反馈。

import { Text, View } from "nsh";
import type { JSX, ViewProps, ViewStyle } from "nsh";
import { GlassSurface } from "../../components/GlassSurface";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { pressStyle } from "../../lib/componentMotionRuntime";
import type { LightGroup } from "../../lib/lightField";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "../ios27/metrics.ts";
import { semanticButtonColors } from "../ios27/theme";
import { MACOS27_CONTROL_SIZES } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";

export type AppleButtonTone =
  | "default"
  | "primary"
  | "tinted"
  | "danger"
  | "dangerSolid"
  | "borderless"
  | "glass"
  | "glassProminent";

export type AppleButtonSize = "small" | "regular" | "large";

export interface AppleButtonProps {
  readonly label?: string;
  readonly icon?: IconName;
  readonly trailingIcon?: IconName;
  readonly narrow?: boolean;
  readonly tone?: AppleButtonTone;
  readonly size?: AppleButtonSize;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly grow?: boolean;
  readonly fullWidth?: boolean;
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
  readonly lightGroup?: LightGroup;
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly accessibilityState?: ViewProps["accessibilityState"];
  readonly tooltip?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onPress?: () => void;
}

function resolveMetrics(narrow: boolean, size: AppleButtonSize, isGlass: boolean, iconOnly: boolean) {
  if (narrow) {
    if (size === "small") {
      return { height: IOS27_METRICS.buttonSmallH, radius: 14, padX: iconOnly ? 0 : 11, fontSize: 13, iconSize: 14, gap: 5 };
    }
    if (size === "large") {
      const h = isGlass ? IOS27_METRICS.buttonLargeGlassH : IOS27_METRICS.buttonLargeH;
      return { height: h, radius: h / 2, padX: iconOnly ? 0 : 18, fontSize: 15, iconSize: 17, gap: 6 };
    }
    return { height: 38, radius: 19, padX: iconOnly ? 0 : 14, fontSize: 14, iconSize: 15, gap: 6 };
  }
  const mac =
    size === "small"
      ? MACOS27_CONTROL_SIZES.regular
      : size === "large"
        ? MACOS27_CONTROL_SIZES.extraLarge
        : MACOS27_CONTROL_SIZES.large;
  return {
    height: mac.height,
    radius: mac.buttonRadius,
    padX: iconOnly ? 0 : Math.max(10, mac.padX - 4),
    fontSize: size === "small" ? 12 : mac.fontSize,
    iconSize: size === "small" ? 13 : 14,
    gap: 5,
  };
}

export function AppleButton(props: AppleButtonProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const narrow = () => props.narrow === true;
  const tone = () => props.tone ?? "default";
  const size = () => props.size ?? "regular";
  const disabled = () => props.disabled === true;
  const iconOnly = () => props.label === undefined && props.icon !== undefined;
  const isGlass = () => tone() === "glass" || tone() === "glassProminent";
  const metrics = () => resolveMetrics(narrow(), size(), isGlass(), iconOnly());
  const press = () => pressStyle(iconOnly() ? "icon" : "button");

  const colors = () => {
    const t = tone();
    if (disabled()) {
      return {
        bg: t === "borderless" || isGlass() ? "transparent" : c().fill3,
        fg: c().label3,
        shadow: undefined as string | undefined,
        tint: null as string | null,
      };
    }
    if (t === "primary") {
      return { bg: c().accent, fg: c().accentContrast, shadow: undefined, tint: null };
    }
    if (t === "tinted") {
      return { bg: c().accentSoft, fg: c().accentText, shadow: undefined, tint: null };
    }
    if (t === "danger") {
      return { bg: c().dangerSoft, fg: c().dangerText, shadow: undefined, tint: null };
    }
    if (t === "dangerSolid") {
      return { bg: c().danger, fg: c().dangerContrast, shadow: undefined, tint: null };
    }
    if (t === "borderless") {
      return { bg: "transparent", fg: c().accentText, shadow: undefined, tint: null };
    }
    if (t === "glass" || t === "glassProminent") {
      const s = semanticButtonColors(c(), t, "default", false);
      return { bg: s.bg, fg: s.fg, shadow: undefined, tint: s.tint };
    }
    // default: macOS 27 bezel on desktop, iOS 27 control fill on mobile
    if (props.selected === true) {
      return { bg: c().accentSoft, fg: c().accentText, shadow: undefined, tint: null };
    }
    return {
      bg: narrow() ? c().ctlBg : m().fills.controlBezel,
      fg: c().label1,
      shadow: narrow() ? c().ctlShadow : undefined,
      tint: null,
    };
  };

  const hitSlop = () => {
    const h = metrics().height;
    return h < 44 ? Math.ceil((44 - h) / 2) : undefined;
  };

  const layoutStyle = (): ViewStyle => {
    const mt = metrics();
    const col = colors();
    return {
      height: mt.height,
      minWidth: iconOnly() ? mt.height : undefined,
      width: props.fullWidth ? "100%" : iconOnly() ? mt.height : undefined,
      flexGrow: props.grow ? 1 : 0,
      flexShrink: props.grow ? 1 : 0,
      flexBasis: props.grow ? 0 : undefined,
      paddingLeft: mt.padX,
      paddingRight: mt.padX,
      gap: mt.gap,
      borderRadius: mt.radius,
      backgroundColor: col.bg,
      boxShadow: col.shadow,
      opacity: disabled() ? 0.5 : 1,
      ...press().transitionStyle,
      ...props.style,
    };
  };

  const content = () => {
    const mt = metrics();
    const fg = colors().fg;
    const emphasized =
      tone() === "primary" ||
      tone() === "dangerSolid" ||
      tone() === "glassProminent" ||
      props.selected === true;
    return (
      <>
        {props.icon ? <Icon name={props.icon} size={mt.iconSize} color={fg} /> : null}
        {props.label !== undefined ? (
          <Text
            class="truncate"
            style={{
              color: fg,
              fontSize: mt.fontSize,
              fontWeight: emphasized ? "600" : "500",
            }}
          >
            {props.label}
          </Text>
        ) : null}
        {props.trailingIcon ? (
          <Icon name={props.trailingIcon} size={Math.max(11, mt.iconSize - 2)} color={fg} />
        ) : null}
      </>
    );
  };

  const a11yState = () => ({
    disabled: disabled(),
    ...(props.selected !== undefined ? { selected: props.selected } : {}),
    ...props.accessibilityState,
  });

  if (tone() === "glass") {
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
      hitSlop={hitSlop()}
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
          : tone() === "primary" || tone() === "dangerSolid" || tone() === "glassProminent"
            ? { opacity: 0.9 }
            : { backgroundColor: tone() === "danger" ? c().dangerSoft : c().fill4 }
      }
      activeStyle={disabled() ? undefined : press().activeStyle}
    >
      {content()}
    </View>
  );
}

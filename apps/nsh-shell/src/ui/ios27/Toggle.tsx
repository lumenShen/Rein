// Apple iOS 27 UI Kit · Toggle（1:1 对照 `Toggles` 14 个 Symbol）。
// 64×28pt 全胶囊轨道（padding 2，r=14）+ 38×24pt 胶囊滑块（r=13，x=2/24），
// 按下时滑块形变为液态玻璃放大镜（morph scaleX/Y + 边缘高光），支持 AX 开关标识。

import { View, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { createToggleMotion, pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27, isIos27Dark } from "./theme";
import { MACOS27_CONTROL_SIZES, type Macos27ControlSize } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";

export interface Ios27ToggleProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly accessibilityLabel: string;
  /** 是否显示 iOS 辅助功能 On/Off 标识（竖线 `|` 与圆环 `○`）。 */
  readonly showLabels?: boolean;
  /** 覆写开启态轨道颜色，缺省 iOS 为 System Green、macOS 为 System Blue。 */
  readonly onColor?: string;
  /** 平台规范：默认 `"ios"`（64×28 绿）；`"macos"` 按 macOS 27 五档开关（蓝）。 */
  readonly platform?: "ios" | "macos";
  readonly macSize?: Macos27ControlSize;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosToggle(props: Ios27ToggleProps): JSX.Element {
  const k = () => ios27();
  const m = () => macos27();
  const c = () => palette();
  const pressed = signal(false);

  const reducedTransition = () => pressStyle("button").transitionStyle;
  const isMac = () => props.platform === "macos";
  const dims = () => {
    if (!isMac()) {
      return {
        trackW: IOS27_METRICS.toggleW,
        trackH: IOS27_METRICS.toggleH,
        pad: IOS27_METRICS.togglePad,
        knobW: IOS27_METRICS.toggleKnobW,
        knobH: IOS27_METRICS.toggleKnobH,
        knobR: IOS27_METRICS.toggleKnobRadius,
      };
    }
    const spec = MACOS27_CONTROL_SIZES[props.macSize ?? "regular"];
    return {
      trackW: spec.switchW,
      trackH: spec.switchH,
      pad: spec.switchPad,
      knobW: spec.switchKnobW,
      knobH: spec.switchKnobH,
      knobR: spec.switchKnobH / 2,
    };
  };
  const travel = () => {
    const d = dims();
    return d.trackW - d.pad * 2 - d.knobW;
  };

  const isDisabled = () => props.disabled === true;
  const isGlassPressed = () => pressed() && !isDisabled();

  const motion = createToggleMotion(
    () => props.checked,
    () => travel(),
  );

  const trackBg = () => {
    if (props.checked) return props.onColor ?? (isMac() ? m().system.blue : k().system.green);
    return isMac() ? m().fills.primary : k().labels.tertiary;
  };

  const knobStyle = (): ViewStyle => {
    const dark = isIos27Dark();
    const glass = isGlassPressed();
    const d = dims();
    return {
      ...motion.knobStyle(true),
      position: "absolute",
      left: d.pad,
      top: d.pad,
      width: d.knobW,
      height: d.knobH,
      borderRadius: d.knobR,
      backgroundColor: glass
        ? dark
          ? "rgba(255,255,255,0.28)"
          : "rgba(255,255,255,0.62)"
        : "#ffffff",
      borderWidth: glass ? 1 : 0,
      borderColor: glass
        ? dark
          ? "rgba(255,255,255,0.42)"
          : "rgba(255,255,255,0.85)"
        : "transparent",
      boxShadow: glass
        ? "0 6px 16px rgba(0,0,0,0.22), inset 0 1px 1px rgba(255,255,255,0.7)"
        : "0 2px 5px rgba(0,0,0,0.16), 0 0.5px 2px rgba(0,0,0,0.1)",
    };
  };

  return (
    <View
      testID={props.testID}
      role="switch"
      hitSlop={dims().trackH < 44 ? Math.ceil((44 - dims().trackH) / 2) : undefined}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ checked: props.checked, disabled: isDisabled() }}
      disabled={isDisabled()}
      focusVisibleStyle={focusRing()}
      onPressDown={() => {
        if (isDisabled()) return;
        pressed.set(true);
        motion.pressIn();
      }}
      onPressUp={() => {
        pressed.set(false);
        motion.pressOut();
      }}
      onTouchCancel={() => {
        pressed.set(false);
        motion.pressOut();
      }}
      onPress={() => {
        pressed.set(false);
        motion.pressOut();
        if (!isDisabled()) props.onChange(!props.checked);
      }}
      style={{
        position: "relative",
        width: dims().trackW,
        height: dims().trackH,
        borderRadius: dims().trackH / 2,
        backgroundColor: trackBg(),
        opacity: isDisabled() ? 0.5 : 1,
        flexShrink: 0,
        justifyContent: "center",
        ...reducedTransition(),
        ...props.style,
      }}
    >
      {/* iOS AX On/Off 辅助标签（Sketch: 1×10 竖线 + 10×10 1px 圆环） */}
      <If when={props.showLabels === true}>
        <View
          style={{
            position: "absolute",
            left: 12.5,
            top: 9,
            width: 1,
            height: 10,
            borderRadius: 0.5,
            backgroundColor: "#ffffff",
            opacity: props.checked ? 1 : 0,
            pointerEvents: "none",
          }}
        />
        <View
          style={{
            position: "absolute",
            right: 8,
            top: 9,
            width: 10,
            height: 10,
            borderRadius: 5,
            borderWidth: 1,
            borderColor: c().label2,
            opacity: props.checked ? 0 : 1,
            pointerEvents: "none",
          }}
        />
      </If>

      {/* 38×24 胶囊滑块（按下时扩展为液态玻璃透镜） */}
      <View style={knobStyle()} />
    </View>
  );
}

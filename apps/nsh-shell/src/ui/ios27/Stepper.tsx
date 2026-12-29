// Apple iOS 27 UI Kit · Stepper（1:1 对照 `Steppers` 14 个 Symbol）。
// 92×32pt 全胶囊（r=16），左右 46×32pt 减/加区（17pt Semibold），中间 1×24pt 分隔线，
// 上下各补 hitSlop=6 满足 44pt 触控目标。另提供带数值显示的 `IosLabeledStepper`。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27, isIos27Dark } from "./theme";

export interface Ios27StepperProps {
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly accessibilityLabel: string;
  readonly decrementLabel?: string;
  readonly incrementLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onChange: (next: number) => void;
}

export function clampStepperValue(
  value: number,
  delta: number,
  min?: number,
  max?: number,
): number {
  const next = value + delta;
  const lo = min !== undefined ? Math.max(min, next) : next;
  return max !== undefined ? Math.min(max, lo) : lo;
}

export function IosStepper(props: Ios27StepperProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const step = () => props.step ?? 1;
  const canDec = () =>
    props.disabled !== true && (props.min === undefined || props.value > props.min);
  const canInc = () =>
    props.disabled !== true && (props.max === undefined || props.value < props.max);

  const trackBg = () => (isIos27Dark() ? k().fills.quaternary : k().fills.tertiary);
  const press = () => pressStyle("segment");
  const segActive = (ok: boolean) =>
    ok ? { ...press().activeStyle, backgroundColor: "rgba(0,0,0,0.12)" } : undefined;

  return (
    <View
      testID={props.testID}
      role="group"
      accessibilityLabel={props.accessibilityLabel}
      class="flex-row items-center"
      style={{
        width: IOS27_METRICS.stepperW,
        height: IOS27_METRICS.stepperH,
        borderRadius: IOS27_METRICS.stepperH / 2,
        backgroundColor: trackBg(),
        overflow: "hidden",
        flexShrink: 0,
        opacity: props.disabled === true ? 0.5 : 1,
        ...props.style,
      }}
    >
      <View
        role="button"
        hitSlop={6}
        disabled={!canDec()}
        accessibilityLabel={props.decrementLabel ?? `减少${props.accessibilityLabel}`}
        accessibilityState={{ disabled: !canDec() }}
        focusVisibleStyle={focusRing()}
        onPress={() => {
          if (canDec()) props.onChange(clampStepperValue(props.value, -step(), props.min, props.max));
        }}
        class="items-center justify-center"
        style={{
          width: IOS27_METRICS.stepperHalfW - 0.5,
          height: IOS27_METRICS.stepperH,
          ...press().transitionStyle,
        }}
        hoverStyle={canDec() ? { backgroundColor: "rgba(0,0,0,0.06)" } : undefined}
        activeStyle={segActive(canDec())}
      >
        <Icon
          name="minus"
          size={16}
          strokeWidth={2.1}
          color={canDec() ? c().label1 : c().label3}
        />
      </View>

      <View
        style={{
          width: 1,
          height: IOS27_METRICS.stepperDividerH,
          backgroundColor: k().labels.tertiary,
          flexShrink: 0,
        }}
      />

      <View
        role="button"
        hitSlop={6}
        disabled={!canInc()}
        accessibilityLabel={props.incrementLabel ?? `增加${props.accessibilityLabel}`}
        accessibilityState={{ disabled: !canInc() }}
        focusVisibleStyle={focusRing()}
        onPress={() => {
          if (canInc()) props.onChange(clampStepperValue(props.value, step(), props.min, props.max));
        }}
        class="items-center justify-center"
        style={{
          width: IOS27_METRICS.stepperHalfW - 0.5,
          height: IOS27_METRICS.stepperH,
          ...press().transitionStyle,
        }}
        hoverStyle={canInc() ? { backgroundColor: "rgba(0,0,0,0.06)" } : undefined}
        activeStyle={segActive(canInc())}
      >
        <Icon
          name="plus"
          size={16}
          strokeWidth={2.1}
          color={canInc() ? c().label1 : c().label3}
        />
      </View>
    </View>
  );
}

export interface Ios27LabeledStepperProps extends Ios27StepperProps {
  readonly valueText: string;
}

/** 带数值读数的组合步进器（用于表单 / 番茄钟参数行，右置标准 92×32 iOS 27 Stepper）。 */
export function IosLabeledStepper(props: Ios27LabeledStepperProps): JSX.Element {
  const c = () => palette();
  return (
    <View class="flex-row items-center" style={{ gap: 10 }}>
      <Text
        style={{
          color: c().label1,
          fontSize: 15,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.valueText}
      </Text>
      <IosStepper
        value={props.value}
        min={props.min}
        max={props.max}
        step={props.step}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel}
        decrementLabel={props.decrementLabel}
        incrementLabel={props.incrementLabel}
        testID={props.testID}
        onChange={props.onChange}
      />
    </View>
  );
}

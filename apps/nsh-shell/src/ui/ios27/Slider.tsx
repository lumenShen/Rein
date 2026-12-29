// Apple iOS 27 UI Kit · Slider（1:1 对照 `Sliders` 30 个 Symbol）。
// 52pt 高，6pt 胶囊轨道（r=3，Fills/1 Primary + System Blue 填充），可选 4×4pt 刻度点与
// 两侧 32pt 符号，37×24pt 胶囊白滑块按下/拖动时形变为 57×38pt 液态玻璃透镜并 1:1 跟手。

import { PanResponder, View, reduceMotion, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27, isIos27Dark } from "./theme";

export interface Ios27SliderProps {
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly disabled?: boolean;
  readonly minIcon?: IconName;
  readonly maxIcon?: IconName;
  /** 可选刻度点数（Sketch 标准为 9 颗 4×4pt 圆点）。 */
  readonly tickCount?: number;
  readonly tintColor?: string;
  readonly accessibilityLabel: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
  readonly onChange: (value: number) => void;
  readonly onChangeEnd?: (value: number) => void;
}

export function normalizeSliderValue(
  raw: number,
  min: number,
  max: number,
  step?: number,
): number {
  if (max <= min) return min;
  const clamped = Math.max(min, Math.min(max, raw));
  if (step !== undefined && step > 0) {
    const snapped = min + Math.round((clamped - min) / step) * step;
    return Math.max(min, Math.min(max, Number(snapped.toFixed(6))));
  }
  return clamped;
}

export function sliderRatio(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.max(0, Math.min(1, (value - min) / (max - min)));
}

export function IosSlider(props: Ios27SliderProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const min = () => props.min ?? 0;
  const max = () => props.max ?? 1;
  const disabled = () => props.disabled === true;

  const trackWidth = signal(0);
  const dragging = signal(false);
  let dragOriginRatio = 0;

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const ratio = () => sliderRatio(props.value, min(), max());
  const knobW = IOS27_METRICS.sliderKnobW;
  const knobH = IOS27_METRICS.sliderKnobH;
  const usableTravel = () => Math.max(1, trackWidth() - knobW);

  const emitFromRatio = (nextRatio: number, end = false): void => {
    const clamped = Math.max(0, Math.min(1, nextRatio));
    const nextVal = normalizeSliderValue(
      min() + clamped * (max() - min()),
      min(),
      max(),
      props.step,
    );
    props.onChange(nextVal);
    if (end) props.onChangeEnd?.(nextVal);
  };

  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => !disabled(),
    onMoveShouldSetPanResponder: (_evt, gs) => !disabled() && Math.abs(gs.dx) >= 2,
    onPanResponderGrant: () => {
      if (disabled()) return;
      dragging.set(true);
      dragOriginRatio = ratio();
    },
    onPanResponderMove: (_evt, gs) => {
      if (disabled()) return;
      emitFromRatio(dragOriginRatio + gs.dx / usableTravel(), false);
    },
    onPanResponderRelease: (_evt, gs) => {
      dragging.set(false);
      if (disabled()) return;
      emitFromRatio(dragOriginRatio + gs.dx / usableTravel(), true);
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
    },
    onPanResponderTerminationRequest: () => false,
  });

  const tickIndices = (): readonly number[] => {
    const n = props.tickCount ?? 0;
    if (n < 2) return [];
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(i);
    return out;
  };

  const knobLeft = () => ratio() * Math.max(0, trackWidth() - knobW);
  const fillWidth = () => {
    const w = trackWidth();
    if (w <= 0) return 0;
    return Math.min(w, knobLeft() + knobW * 0.5);
  };

  const knobStyle = (): ViewStyle => {
    const active = dragging() && !disabled();
    const dark = isIos27Dark();
    return {
      position: "absolute",
      left: knobLeft(),
      top: (IOS27_METRICS.sliderH - knobH) / 2,
      width: knobW,
      height: knobH,
      borderRadius: knobH / 2,
      backgroundColor: active
        ? dark
          ? "rgba(255,255,255,0.28)"
          : "rgba(255,255,255,0.62)"
        : "#ffffff",
      borderWidth: active ? 1 : 0,
      borderColor: active
        ? dark
          ? "rgba(255,255,255,0.44)"
          : "rgba(255,255,255,0.88)"
        : "transparent",
      boxShadow: active
        ? "0 8px 20px rgba(0,0,0,0.22), inset 0 1px 1px rgba(255,255,255,0.75)"
        : k().materials.knobShadow,
      transform: active && !reduced() ? [{ scaleX: 1.54 }, { scaleY: 1.58 }] : undefined,
      pointerEvents: "none",
    };
  };

  return (
    <View
      testID={props.testID}
      role="adjustable"
      accessibilityLabel={props.accessibilityLabel}
      accessibilityState={{ disabled: disabled() }}
      accessibilityValue={{ min: min(), max: max(), now: props.value }}
      focusVisibleStyle={focusRing()}
      class="flex-row items-center"
      style={{
        height: IOS27_METRICS.sliderH,
        gap: 12,
        opacity: disabled() ? 0.5 : 1,
        ...props.style,
      }}
    >
      <If when={props.minIcon !== undefined}>
        <View class="items-center justify-center" style={{ width: 32, height: IOS27_METRICS.sliderH }}>
          <Icon name={props.minIcon!} size={17} color={c().label2} />
        </View>
      </If>

      <View
        {...responder.panHandlers}
        onLayout={(e) => trackWidth.set(e.bounds.size.width)}
        style={{
          position: "relative",
          flexGrow: 1,
          flexShrink: 1,
          minWidth: 80,
          height: IOS27_METRICS.sliderH,
          justifyContent: "center",
        }}
      >
        {/* 6pt 胶囊轨道 */}
        <View
          style={{
            width: "100%",
            height: IOS27_METRICS.sliderTrackH,
            borderRadius: IOS27_METRICS.sliderTrackH / 2,
            backgroundColor: k().fills.primary,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              width: fillWidth(),
              height: IOS27_METRICS.sliderTrackH,
              borderRadius: IOS27_METRICS.sliderTrackH / 2,
              backgroundColor: props.tintColor ?? c().iosAccent,
            }}
          />
        </View>

        {/* 可选 4×4pt 刻度点 */}
        <If when={tickIndices().length > 0}>
          <View
            class="flex-row items-center justify-between"
            style={{
              position: "absolute",
              left: 16,
              right: 16,
              top: IOS27_METRICS.sliderH / 2 + 8,
              pointerEvents: "none",
            }}
          >
            <Each of={tickIndices()}>
              {() => (
                <View
                  style={{
                    width: IOS27_METRICS.sliderTickSize,
                    height: IOS27_METRICS.sliderTickSize,
                    borderRadius: IOS27_METRICS.sliderTickSize / 2,
                    backgroundColor: k().labels.quaternary,
                  }}
                />
              )}
            </Each>
          </View>
        </If>

        {/* 37×24pt 胶囊滑块（拖动时形变为 57×38pt 液态玻璃透镜） */}
        <View style={knobStyle()} />
      </View>

      <If when={props.maxIcon !== undefined}>
        <View class="items-center justify-center" style={{ width: 32, height: IOS27_METRICS.sliderH }}>
          <Icon name={props.maxIcon!} size={17} color={c().label2} />
        </View>
      </If>
    </View>
  );
}

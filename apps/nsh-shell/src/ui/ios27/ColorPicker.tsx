// Apple iOS 27 UI Kit · Color Picker（1:1 对照 `Color Pickers` 9 个 Symbol）。
// 导航栏（吸管 + 标题 + 关闭）+ 分段切换（网格 / 滑块）+ 12×10 精确色板（r=8）+
// 不透明度条（34pt 胶囊 + 75×34 百分比框）+ 色卡区（75×75 预览 + 2×5 30pt 圆点 + 添加键）。

import { Text, View, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import { focusRing, palette, withAlpha } from "../../theme";
import { MONO_FONT } from "../surfaces";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27 } from "./theme";
import { IosSegmentedControl } from "./SegmentedControl";
import { IosSlider } from "./Slider";
import { IOS27_COLOR_GRID, IOS27_DEFAULT_SWATCHES, hexToRgb, rgbToHex } from "./colorGridData.ts";

export interface Ios27ColorPickerProps {
  readonly value: string;
  /** 透明度 `0..1`，默认 1。 */
  readonly opacity?: number;
  readonly title?: string;
  readonly swatches?: readonly string[];
  readonly onChange: (hex: string, opacity: number) => void;
  readonly onAddSwatch?: (hex: string) => void;
  readonly onClose?: () => void;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosColorPicker(props: Ios27ColorPickerProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const mode = signal<"grid" | "sliders">("grid");
  const localSwatches = signal<readonly string[]>(props.swatches ?? IOS27_DEFAULT_SWATCHES);
  const currentHex = () => props.value.toLowerCase();
  const currentAlpha = () => Math.max(0, Math.min(1, props.opacity ?? 1));
  const rgb = () => hexToRgb(currentHex());

  const updateChannel = (channel: "r" | "g" | "b", nextVal: number) => {
    const cur = rgb();
    const nextHex = rgbToHex({ ...cur, [channel]: nextVal });
    props.onChange(nextHex, currentAlpha());
  };

  const addCurrentSwatch = () => {
    const hex = currentHex();
    if (props.onAddSwatch) {
      props.onAddSwatch(hex);
      return;
    }
    const existing = localSwatches();
    if (!existing.includes(hex)) {
      localSwatches.set([...existing.slice(0, 8), hex]);
    }
  };

  const swatchesList = () => props.swatches ?? localSwatches();

  return (
    <View
      testID={props.testID ?? "ios27-color-picker"}
      class="flex-col"
      style={{
        width: "100%",
        maxWidth: IOS27_METRICS.colorPickerPhoneW,
        padding: 16,
        gap: 14,
        ...props.style,
      }}
    >
      {/* Header */}
      <View class="flex-row items-center justify-between" style={{ height: 34 }}>
        <View class="items-center justify-center" style={{ width: 28, height: 28 }}>
          <Icon name="eyedropper" size={18} color={c().label1} />
        </View>
        <Text style={{ color: c().label1, fontSize: 17, lineHeight: 22, fontWeight: "600" }}>
          {props.title ?? "颜色"}
        </Text>
        {props.onClose ? (
          <View
            role="button"
            hitSlop={8}
            accessibilityLabel="关闭颜色选择器"
            focusVisibleStyle={focusRing()}
            onPress={props.onClose}
            class="items-center justify-center"
            style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: k().fills.tertiary }}
          >
            <Icon name="x" size={15} color={c().label1} />
          </View>
        ) : (
          <View style={{ width: 28, height: 28 }} />
        )}
      </View>

      {/* Mode Segmented Control */}
      <IosSegmentedControl
        size="small"
        accessibilityLabel="选色方式"
        items={[
          { id: "grid", label: "网格" },
          { id: "sliders", label: "滑块" },
        ]}
        activeId={mode()}
        onChange={(id) => mode.set(id as "grid" | "sliders")}
      />

      {/* Color Grid (12×10) */}
      <If when={mode() === "grid"}>
        <View
          class="flex-col"
          style={{
            borderRadius: IOS27_METRICS.colorGridRadius,
            overflow: "hidden",
          }}
        >
          <Each of={IOS27_COLOR_GRID}>
            {(row) => (
              <View class="flex-row" style={{ width: "100%" }}>
                <Each of={row()}>
                  {(hex) => {
                    const selected = () => currentHex() === hex().toLowerCase();
                    return (
                      <View
                        role="button"
                        accessibilityLabel={`颜色 ${hex()}`}
                        accessibilityState={{ selected: selected() }}
                        focusVisibleStyle={focusRing()}
                        onPress={() => props.onChange(hex(), currentAlpha())}
                        style={{
                          flex: 1,
                          height: 26,
                          backgroundColor: hex(),
                          borderWidth: selected() ? 2.5 : 0,
                          borderColor: "#ffffff",
                        }}
                      />
                    );
                  }}
                </Each>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* RGB Sliders Mode */}
      <If when={mode() === "sliders"}>
        <View class="flex-col" style={{ gap: 6 }}>
          <View class="flex-row items-center justify-between">
            <Text style={{ color: c().label2, fontSize: 13, fontWeight: "600" }}>红 (R)</Text>
            <Text style={{ color: c().label1, fontSize: 13, fontFamily: MONO_FONT }}>{String(rgb().r)}</Text>
          </View>
          <IosSlider
            accessibilityLabel="红色通道"
            value={rgb().r}
            min={0}
            max={255}
            step={1}
            tintColor={k().system.red}
            onChange={(v) => updateChannel("r", v)}
          />
          <View class="flex-row items-center justify-between">
            <Text style={{ color: c().label2, fontSize: 13, fontWeight: "600" }}>绿 (G)</Text>
            <Text style={{ color: c().label1, fontSize: 13, fontFamily: MONO_FONT }}>{String(rgb().g)}</Text>
          </View>
          <IosSlider
            accessibilityLabel="绿色通道"
            value={rgb().g}
            min={0}
            max={255}
            step={1}
            tintColor={k().system.green}
            onChange={(v) => updateChannel("g", v)}
          />
          <View class="flex-row items-center justify-between">
            <Text style={{ color: c().label2, fontSize: 13, fontWeight: "600" }}>蓝 (B)</Text>
            <Text style={{ color: c().label1, fontSize: 13, fontFamily: MONO_FONT }}>{String(rgb().b)}</Text>
          </View>
          <IosSlider
            accessibilityLabel="蓝色通道"
            value={rgb().b}
            min={0}
            max={255}
            step={1}
            tintColor={k().system.blue}
            onChange={(v) => updateChannel("b", v)}
          />
        </View>
      </If>

      {/* Opacity Meter */}
      <View class="flex-col" style={{ gap: 6, borderTopWidth: 0.5, borderTopColor: k().separators.opaque, paddingTop: 10 }}>
        <Text style={{ color: c().label2, fontSize: 13, fontWeight: "600" }}>不透明度</Text>
        <View class="flex-row items-center" style={{ gap: 10 }}>
          <View style={{ flex: 1 }}>
            <IosSlider
              accessibilityLabel="不透明度"
              value={currentAlpha()}
              min={0}
              max={1}
              step={0.01}
              tintColor={currentHex()}
              onChange={(v) => props.onChange(currentHex(), v)}
              style={{ height: IOS27_METRICS.colorOpacityH }}
            />
          </View>
          <View
            class="items-center justify-center"
            style={{
              width: 72,
              height: IOS27_METRICS.colorOpacityH,
              borderRadius: 8,
              backgroundColor: k().fills.tertiary,
            }}
          >
            <Text style={{ color: c().label1, fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>
              {`${Math.round(currentAlpha() * 100)}%`}
            </Text>
          </View>
        </View>
      </View>

      {/* Swatches Footer */}
      <View class="flex-row items-center" style={{ gap: 16, borderTopWidth: 0.5, borderTopColor: k().separators.opaque, paddingTop: 12 }}>
        <View
          style={{
            width: IOS27_METRICS.colorSwatchPreview,
            height: IOS27_METRICS.colorSwatchPreview,
            borderRadius: 10,
            backgroundColor: withAlpha(currentHex(), currentAlpha()),
            borderWidth: 0.5,
            borderColor: k().separators.nonOpaque,
            flexShrink: 0,
          }}
        />
        <View class="flex-row" style={{ flex: 1, flexWrap: "wrap", gap: 12 }}>
          <Each of={swatchesList()}>
            {(swatch) => {
              const active = () => currentHex() === swatch().toLowerCase();
              return (
                <View
                  role="button"
                  hitSlop={7}
                  accessibilityLabel={`预设颜色 ${swatch()}`}
                  accessibilityState={{ selected: active() }}
                  focusVisibleStyle={focusRing()}
                  onPress={() => props.onChange(swatch(), currentAlpha())}
                  class="items-center justify-center"
                  style={{
                    width: IOS27_METRICS.colorSwatchDot,
                    height: IOS27_METRICS.colorSwatchDot,
                    borderRadius: IOS27_METRICS.colorSwatchDot / 2,
                    backgroundColor: swatch(),
                  }}
                >
                  <If when={active()}>
                    <View
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 12,
                        borderWidth: 2,
                        borderColor: "#ffffff",
                      }}
                    />
                  </If>
                </View>
              );
            }}
          </Each>
          <View
            role="button"
            hitSlop={7}
            accessibilityLabel="保存当前颜色到色卡"
            focusVisibleStyle={focusRing()}
            onPress={addCurrentSwatch}
            class="items-center justify-center"
            style={{
              width: IOS27_METRICS.colorSwatchDot,
              height: IOS27_METRICS.colorSwatchDot,
              borderRadius: IOS27_METRICS.colorSwatchDot / 2,
              backgroundColor: k().fills.primary,
            }}
          >
            <Icon name="plus" size={14} strokeWidth={2.2} color={c().label1} />
          </View>
        </View>
      </View>
    </View>
  );
}

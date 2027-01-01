// 编辑供应商页的「选择供应商」弹层（对齐 AI-Bulter `provider_preset_sheet.tsx`）：
// 上方网格展示内置预设（含品牌角标与选中实底），底部整行提供「自定义供应商」。

import { Scroll, Text, View } from "nsh";
import type { JSX } from "nsh";
import { FloatingSheet } from "../FloatingSheet";
import { Icon } from "../Icon";
import { ProviderBrandIcon } from "../ModelBrandIcon";
import { focusRing, palette } from "../../theme";
import {
  CUSTOM_PROVIDER_ID,
  CUSTOM_PROVIDER_PRESET,
  MODEL_PROVIDER_PRESETS,
  type ModelProviderPreset,
} from "../../lib/modelPresets.ts";

const BUILTIN_PRESETS = MODEL_PROVIDER_PRESETS.filter((preset) => preset.id !== CUSTOM_PROVIDER_ID);

export interface ProviderPresetSheetProps {
  readonly open: boolean;
  readonly narrow: boolean;
  readonly selectedPresetId: string;
  readonly onSelect: (preset: ModelProviderPreset) => void;
  readonly onClose: () => void;
}

export function ProviderPresetSheet(props: ProviderPresetSheetProps): JSX.Element {
  const c = () => palette();
  const pick = (preset: ModelProviderPreset): void => {
    props.onSelect(preset);
    props.onClose();
  };

  const presetTile = (
    preset: ModelProviderPreset,
    fullWidth: boolean,
  ): JSX.Element => {
    const active = () => props.selectedPresetId === preset.id;
    return (
      <View
        role="button"
        accessibilityLabel={preset.label}
        accessibilityState={{ selected: active() }}
        focusVisibleStyle={focusRing()}
        onPress={() => pick(preset)}
        class="flex-row items-center"
        style={{
          width: fullWidth ? "100%" : undefined,
          minHeight: fullWidth ? 50 : 54,
          paddingLeft: 12,
          paddingRight: 10,
          paddingTop: 10,
          paddingBottom: 10,
          gap: 9,
          borderRadius: 11,
          backgroundColor: active() ? c().accent : c().fill3,
        }}
        hoverStyle={{ backgroundColor: active() ? c().accent : c().fill4 }}
        activeStyle={{ transform: [{ scale: 0.98 }] }}
      >
        <If
          when={preset.id === CUSTOM_PROVIDER_ID}
          else={
            <ProviderBrandIcon
              name={preset.label}
              id={preset.id}
              baseUrl={preset.baseUrl}
              size={20}
              mono={active()}
            />
          }
        >
          <Icon
            name="sliders"
            size={18}
            color={active() ? c().accentContrast : c().label2}
          />
        </If>
        <Text
          class="truncate"
          style={{
            flex: 1,
            minWidth: 0,
            color: active() ? c().accentContrast : c().label1,
            fontSize: fullWidth ? 14.5 : 13.5,
            fontWeight: "500",
          }}
        >
          {preset.id === CUSTOM_PROVIDER_ID ? "自定义供应商" : preset.label}
        </Text>
        <View
          class="items-center justify-center"
          style={{
            width: 18,
            height: 18,
            borderRadius: 9,
            backgroundColor: active() ? c().onAccentBadge : "transparent",
            flexShrink: 0,
          }}
        >
          <If when={active()}>
            <Icon name="check" size={11} strokeWidth={3} color={c().accentContrast} />
          </If>
        </View>
      </View>
    );
  };

  return (
    <FloatingSheet
      open={props.open}
      narrow={props.narrow}
      title="选择供应商"
      desktopMaxWidth={500}
      testID="provider-preset-sheet"
      onClose={props.onClose}
    >
      <Scroll
        contentStyle={{
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 4,
          paddingBottom: 16,
          gap: 12,
        }}
      >
        <Text style={{ color: c().label2, fontSize: 12, fontWeight: "500" }}>供应商预设</Text>
        <View class="flex-row flex-wrap" style={{ gap: 8 }}>
          {BUILTIN_PRESETS.map((preset) => (
            <View
              class="flex-row"
              style={{ width: props.narrow ? "48%" : "31.5%", minWidth: 0 }}
            >
              {presetTile(preset, false)}
            </View>
          ))}
        </View>
        {presetTile(CUSTOM_PROVIDER_PRESET, true)}
      </Scroll>
    </FloatingSheet>
  );
}

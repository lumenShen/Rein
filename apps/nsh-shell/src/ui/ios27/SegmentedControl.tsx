// Apple iOS 27 UI Kit · Segmented Control（1:1 对照 `Segmented Controls` 16 个 Symbol）。
// Small 32pt（内键 28pt，r=16/14）与 Large 48pt（内键 44pt，r=24/22），padding 2pt，
// 轨道为 Fills/3 Tertiary（或 Liquid Glass 变体），滑块接入 `PillTrack` 物理弹簧与
// 按压膨胀/擦洗吸附，label 13.5pt Medium/Semibold（字距 -0.4）。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { PillTrack } from "../../components/PillTrack";
import { pressStyle } from "../../lib/componentMotionRuntime";
import type { LightGroup } from "../../lib/lightField";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27 } from "./theme";

export interface Ios27SegmentItem {
  readonly id: string;
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
  readonly tooltip?: string;
}

export interface Ios27SegmentedControlProps {
  readonly items: readonly Ios27SegmentItem[];
  readonly activeId: string;
  readonly onChange: (id: string) => void;
  /** `small` 32pt / `large` 48pt / `compact` 38pt（窄屏工具栏紧凑胶囊）。 */
  readonly size?: "small" | "large" | "compact";
  /** `surface` 标准浅灰轨道；`glass` 液态玻璃浮层轨道。 */
  readonly variant?: "surface" | "glass";
  readonly disabled?: boolean;
  readonly sharedBackdrop?: boolean;
  readonly captureGroup?: string;
  readonly lightGroup?: LightGroup;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosSegmentedControl(props: Ios27SegmentedControlProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const size = () => props.size ?? "small";
  const variant = () => props.variant ?? "surface";
  const disabled = () => props.disabled === true;

  const trackHeight = () => {
    if (size() === "large") return IOS27_METRICS.segmentedLargeH;
    if (size() === "compact") return 38;
    return IOS27_METRICS.segmentedSmallH;
  };
  const pad = () => (variant() === "glass" ? 3 : IOS27_METRICS.segmentedPad);
  const innerHeight = () => trackHeight() - pad() * 2;
  const radius = () => trackHeight() / 2;

  return (
    <View
      role="group"
      accessibilityLabel={props.accessibilityLabel}
      style={{
        opacity: disabled() ? 0.5 : 1,
        ...props.style,
      }}
    >
      <PillTrack
        testID={props.testID}
        items={props.items}
        activeId={props.activeId}
        onSelect={(id) => {
          if (disabled()) return;
          const target = props.items.find((it) => it.id === id);
          if (target?.disabled === true) return;
          props.onChange(id);
        }}
        variant={variant()}
        sharedBackdrop={props.sharedBackdrop}
        captureGroup={props.captureGroup}
        lightGroup={props.lightGroup}
        padding={pad()}
        borderRadius={radius()}
        style={{
          height: trackHeight(),
          backgroundColor: variant() === "surface" ? k().fills.tertiary : undefined,
        }}
        renderItem={(item, active) => {
          const itemDisabled = () => disabled() || item().disabled === true;
          return (
            <View
              role="button"
              hitSlop={innerHeight() < 36 ? Math.ceil((44 - innerHeight()) / 2) : undefined}
              disabled={itemDisabled()}
              tooltip={item().tooltip}
              accessibilityLabel={item().accessibilityLabel ?? item().label}
              accessibilityState={{
                pressed: active(),
                selected: active(),
                disabled: itemDisabled(),
              }}
              focusVisibleStyle={focusRing()}
              onPress={() => {
                if (!itemDisabled()) props.onChange(item().id);
              }}
              class="items-center justify-center"
              style={{
                flexGrow: 1,
                flexShrink: 1,
                flexBasis: 0,
                minWidth: 0,
                height: innerHeight(),
                paddingLeft: variant() === "glass" ? 6 : size() === "large" ? 14 : 10,
                paddingRight: variant() === "glass" ? 6 : size() === "large" ? 14 : 10,
                borderRadius: innerHeight() / 2,
                ...pressStyle("segment").transitionStyle,
              }}
              hoverStyle={itemDisabled() ? undefined : { opacity: 0.85 }}
              activeStyle={itemDisabled() ? undefined : pressStyle("segment").activeStyle}
            >
              <Text
                class="truncate"
                style={{
                  color: itemDisabled()
                    ? c().label3
                    : variant() === "glass"
                      ? active()
                        ? c().iosAccent
                        : k().labels.glassPrimary
                      : active()
                        ? c().label1
                        : c().label2,
                  fontSize: variant() === "glass" ? 13 : size() === "large" ? 14 : 13.5,
                  lineHeight: 18,
                  letterSpacing: variant() === "glass" ? -0.2 : -0.4,
                  fontWeight: active() ? "600" : "500",
                }}
              >
                {item().label}
              </Text>
            </View>
          );
        }}
      />
    </View>
  );
}

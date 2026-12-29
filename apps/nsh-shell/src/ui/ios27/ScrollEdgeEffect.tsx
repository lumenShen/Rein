// Apple iOS 27 UI Kit · Scroll Edge Effect, Badge & Home Indicator（1:1 对照 `System`）。
// - `IosScrollEdgeEffect`: Top Hard（112pt 实雾 + 发丝边）/ Top Soft（77pt 渐变渐隐）/ Bottom Soft；
// - `IosBadge`: 24pt 全胶囊徽标（或 compact 18pt），AA 对比度语义色；
// - `IosHomeIndicator`: 144×5pt 底部手势条。

import { Text, View } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { glassBackdrop } from "../../lib/glassRuntime";
import { palette, withAlpha } from "../../theme";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27, isIos27Dark } from "./theme";

export interface Ios27ScrollEdgeEffectProps {
  readonly edge: "top" | "bottom";
  /** `soft` 渐变渐隐（默认 77pt）；`hard` 实雾裁切（默认 112pt + 发丝分隔线）。 */
  readonly mode?: "soft" | "hard";
  readonly height?: number;
  readonly baseColor?: string;
  readonly zIndex?: number;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosScrollEdgeEffect(props: Ios27ScrollEdgeEffectProps): JSX.Element {
  const c = () => palette();
  const mode = () => props.mode ?? "soft";
  const isTop = () => props.edge === "top";
  const h = () =>
    props.height ??
    (mode() === "hard" ? IOS27_METRICS.scrollEdgeTopHardH : IOS27_METRICS.scrollEdgeTopSoftH);

  const color = () => props.baseColor ?? (isTop() ? c().appBgStart : c().appBgEnd);
  const dark = () => isIos27Dark();

  if (mode() === "hard") {
    return (
      <View
        testID={props.testID ?? "ios27-scroll-edge-hard"}
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: isTop() ? 0 : undefined,
          bottom: isTop() ? undefined : 0,
          height: h(),
          zIndex: props.zIndex ?? 4,
          backgroundColor: withAlpha(color(), dark() ? 0.55 : 0.85),
          backdropFilter: glassBackdrop(18),
          borderBottomWidth: isTop() ? 0.5 : 0,
          borderTopWidth: isTop() ? 0 : 0.5,
          borderColor: dark() ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.05)",
          pointerEvents: "none",
          ...props.style,
        }}
      />
    );
  }

  return (
    <View
      testID={props.testID ?? "ios27-scroll-edge-soft"}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: isTop() ? 0 : undefined,
        bottom: isTop() ? undefined : 0,
        height: h(),
        zIndex: props.zIndex ?? 4,
        backgroundImage: isTop()
          ? `linear-gradient(180deg,${color()} 0%,${withAlpha(color(), 0.72)} 48%,${withAlpha(color(), 0)} 100%)`
          : `linear-gradient(0deg,${color()} 0%,${withAlpha(color(), 0.72)} 48%,${withAlpha(color(), 0)} 100%)`,
        pointerEvents: "none",
        ...props.style,
      }}
    />
  );
}

export type Ios27BadgeTone = "danger" | "accent" | "warning" | "success" | "neutral";

export interface Ios27BadgeProps {
  readonly label: string;
  readonly tone?: Ios27BadgeTone;
  /** `solid`（iOS App 通知红点实底 24pt）；`soft`（内联状态胶囊）。 */
  readonly variant?: "solid" | "soft";
  readonly size?: "micro" | "compact" | "regular";
  readonly dotColor?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function IosBadge(props: Ios27BadgeProps): JSX.Element {
  const c = () => palette();
  const tone = () => props.tone ?? "danger";
  const variant = () => props.variant ?? "solid";
  const micro = () => props.size === "micro";
  const compact = () => props.size === "compact";

  const colors = (): { bg: string; fg: string } => {
    if (variant() === "solid") {
      if (tone() === "accent") return { bg: c().accent, fg: c().accentContrast };
      if (tone() === "warning") return { bg: c().warning, fg: c().warningContrast };
      if (tone() === "success") return { bg: c().success, fg: c().successContrast };
      if (tone() === "neutral") return { bg: c().fill5, fg: c().label1 };
      return { bg: c().danger, fg: c().dangerContrast };
    }
    if (tone() === "danger") return { bg: c().dangerSoft, fg: c().dangerText };
    if (tone() === "accent") return { bg: c().accentSoft, fg: c().accentText };
    if (tone() === "warning") return { bg: c().warningSoft, fg: c().warningText };
    if (tone() === "success") return { bg: c().successSoft, fg: c().successText };
    return { bg: c().fill4, fg: c().label2 };
  };

  const h = () => (micro() ? 18 : compact() ? 20 : IOS27_METRICS.badgeH);

  return (
    <View
      testID={props.testID}
      class="flex-row items-center justify-center"
      style={{
        minWidth: h(),
        height: h(),
        paddingLeft: micro() ? 6 : compact() ? 7 : 8,
        paddingRight: micro() ? 6 : compact() ? 7 : 8,
        gap: 5,
        borderRadius: h() / 2,
        backgroundColor: colors().bg,
        flexShrink: 0,
        ...props.style,
      }}
    >
      <If when={props.dotColor !== undefined}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: props.dotColor,
            flexShrink: 0,
          }}
        />
      </If>
      <Text
        style={{
          color: colors().fg,
          fontSize: micro() ? 10 : compact() ? 11 : 14,
          fontWeight: "600",
          fontVariant: ["tabular-nums"],
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** iOS 27 Home Indicator（144×5pt 胶囊，20pt 高安全盒）。 */
export function IosHomeIndicator(props?: { readonly style?: ViewStyle }): JSX.Element {
  const k = () => ios27();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      class="items-center justify-center"
      style={{ width: "100%", height: 20, pointerEvents: "none", ...props?.style }}
    >
      <View
        style={{
          width: IOS27_METRICS.homeIndicatorW,
          height: IOS27_METRICS.homeIndicatorH,
          borderRadius: 100,
          backgroundColor: k().labels.primary,
          opacity: 0.85,
        }}
      />
    </View>
  );
}

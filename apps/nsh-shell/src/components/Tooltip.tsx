// 轻量悬浮提示气泡（1:1 复刻自 AI-Bulter `ui/primitives/tooltip.tsx`）。
//
// 仅鼠标悬停延迟 220ms 弹出（触屏静默），键盘聚焦立即弹出；
// 进场 ±4px + scale(0.96→1) 180ms EASE_OUT，退场 ±2px + scale(0.98) 120ms EASE_IN。

import { Text, View, cleanup, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { createPresence } from "../lib/motionRuntime";
import { glassBackdrop } from "../lib/glassRuntime";
import { MACOS27_METRICS } from "../ui/macos27/metrics.ts";
import { macos27 } from "../ui/macos27/theme";

export interface TooltipProps {
  readonly label: string;
  readonly side?: "top" | "bottom";
  readonly delayMs?: number;
  readonly disabled?: boolean;
  readonly style?: ViewStyle;
  readonly children: JSX.Element;
}

export function Tooltip(props: TooltipProps): JSX.Element {
  const m = () => macos27();
  const open = signal(false);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  cleanup(clearTimer);

  const presence = createPresence({
    open: () => open() && !props.disabled && props.label.length > 0,
    kind: "menu",
    anchor: props.side === "bottom" ? "top" : "bottom",
  });

  const scheduleOpen = (): void => {
    if (props.disabled) return;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      open.set(true);
    }, props.delayMs ?? 220);
  };

  const closeNow = (): void => {
    clearTimer();
    open.set(false);
  };

  const isBottom = () => props.side === "bottom";

  return (
    <View
      onMouseEnter={scheduleOpen}
      onMouseLeave={closeNow}
      style={[{ position: "relative" }, props.style]}
    >
      {props.children}
      <If when={presence.mounted()}>
        <View
          style={[
            {
              position: "absolute",
              left: 0,
              right: 0,
              top: isBottom() ? "100%" : undefined,
              bottom: isBottom() ? undefined : "100%",
              marginTop: isBottom() ? 6 : 0,
              marginBottom: isBottom() ? 0 : 6,
              alignItems: "center",
              zIndex: 55,
              pointerEvents: "none",
            },
            presence.panelStyle(),
          ]}
        >
          <View
            style={{
              minHeight: MACOS27_METRICS.tooltipMinH,
              paddingLeft: MACOS27_METRICS.tooltipPadX,
              paddingRight: MACOS27_METRICS.tooltipPadX,
              paddingTop: MACOS27_METRICS.tooltipPadY,
              paddingBottom: MACOS27_METRICS.tooltipPadY,
              borderRadius: MACOS27_METRICS.tooltipRadius,
              backgroundColor: m().materials.tooltipBg,
              backdropFilter: glassBackdrop(18),
              boxShadow: m().materials.tooltipShadow,
            }}
          >
            <Text
              class="truncate"
              style={{
                color: m().materials.tooltipText,
                fontSize: MACOS27_METRICS.tooltipFontSize,
                fontWeight: "500",
              }}
            >
              {props.label}
            </Text>
          </View>
        </View>
      </If>
    </View>
  );
}

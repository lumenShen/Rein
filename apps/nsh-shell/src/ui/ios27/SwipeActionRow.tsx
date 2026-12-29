// Apple iOS 27 UI Kit · Swipe Action Row（1:1 对照 `Lists/Rows with Swipe Actions`）。
// 左滑/右滑显露 44pt 胶囊滑动操作键（Symbol 60×44 或 Symbol+Label 84×44），
// 1:1 跟手拖动并在越过半程阈值时吸附展开，遵守 `reduceMotion()`。

import { PanResponder, Text, View, createAnimatedValue, reduceMotion, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../icons";
import { readableOn } from "../../lib/contrast";
import { pressStyle } from "../../lib/componentMotionRuntime";
import { focusRing, palette } from "../../theme";
import { IOS27_METRICS } from "./metrics.ts";

export interface Ios27SwipeAction {
  readonly id: string;
  readonly label?: string;
  readonly icon: IconName;
  readonly tone?: "accent" | "danger" | "warning" | "neutral";
  readonly onPress: () => void;
}

export interface Ios27SwipeActionRowProps {
  readonly leadingActions?: readonly Ios27SwipeAction[];
  readonly trailingActions?: readonly Ios27SwipeAction[];
  readonly children: JSX.Element;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

function actionWidth(a: Ios27SwipeAction): number {
  return a.label !== undefined && a.label.length > 0 ? 84 : 60;
}

export function IosSwipeActionRow(props: Ios27SwipeActionRowProps): JSX.Element {
  const c = () => palette();
  const tx = createAnimatedValue(0);
  const openSide = signal<"none" | "leading" | "trailing">("none");
  let startOffset = 0;

  const leadingWidth = () =>
    (props.leadingActions ?? []).reduce((sum, a) => sum + actionWidth(a) + 6, 0);
  const trailingWidth = () =>
    (props.trailingActions ?? []).reduce((sum, a) => sum + actionWidth(a) + 6, 0);

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  const snapTo = (side: "none" | "leading" | "trailing") => {
    openSide.set(side);
    const target =
      side === "leading" ? leadingWidth() : side === "trailing" ? -trailingWidth() : 0;
    if (reduced()) tx.set(target);
    else void tx.timing(target, { duration: 180 });
  };

  const responder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_evt, gs) =>
      Math.abs(gs.dx) > 8 && Math.abs(gs.dx) > Math.abs(gs.dy) * 1.4,
    onPanResponderGrant: () => {
      startOffset =
        openSide() === "leading"
          ? leadingWidth()
          : openSide() === "trailing"
            ? -trailingWidth()
            : 0;
    },
    onPanResponderMove: (_evt, gs) => {
      const raw = startOffset + gs.dx;
      const minX = -trailingWidth();
      const maxX = leadingWidth();
      tx.set(Math.max(minX, Math.min(maxX, raw)));
    },
    onPanResponderRelease: (_evt, gs) => {
      const next = startOffset + gs.dx;
      if (next > leadingWidth() * 0.45 && leadingWidth() > 0) snapTo("leading");
      else if (next < -trailingWidth() * 0.45 && trailingWidth() > 0) snapTo("trailing");
      else snapTo("none");
    },
    onPanResponderTerminate: () => snapTo("none"),
  });

  const actionBg = (tone: Ios27SwipeAction["tone"]): string => {
    if (tone === "danger") return c().danger;
    if (tone === "warning") return c().warning;
    if (tone === "neutral") return c().fill5;
    return c().accent;
  };

  const renderTray = (actions: readonly Ios27SwipeAction[], align: "left" | "right") => (
    <View
      class="flex-row items-center"
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: align === "left" ? 6 : undefined,
        right: align === "right" ? 6 : undefined,
        gap: 6,
      }}
    >
      <Each of={actions}>
        {(act) => {
          const bg = () => actionBg(act().tone);
          const fg = () => readableOn(bg());
          return (
            <View
              role="button"
              accessibilityLabel={act().label ?? act().id}
              focusVisibleStyle={focusRing()}
              onPress={() => {
                snapTo("none");
                act().onPress();
              }}
              class="flex-row items-center justify-center"
              style={{
                width: actionWidth(act()),
                height: IOS27_METRICS.listSwipeActionH,
                borderRadius: IOS27_METRICS.listSwipeActionH / 2,
                gap: 6,
                backgroundColor: bg(),
                ...pressStyle("icon").transitionStyle,
              }}
              activeStyle={pressStyle("icon").activeStyle}
            >
              <Icon name={act().icon} size={17} color={fg()} />
              <If when={(act().label ?? "").length > 0}>
                <Text style={{ color: fg(), fontSize: 13, fontWeight: "500" }}>
                  {act().label ?? ""}
                </Text>
              </If>
            </View>
          );
        }}
      </Each>
    </View>
  );

  return (
    <View
      testID={props.testID}
      style={{ position: "relative", overflow: "hidden", ...props.style }}
    >
      <If when={(props.leadingActions?.length ?? 0) > 0}>
        {renderTray(props.leadingActions ?? [], "left")}
      </If>
      <If when={(props.trailingActions?.length ?? 0) > 0}>
        {renderTray(props.trailingActions ?? [], "right")}
      </If>
      <View {...responder.panHandlers} style={{ transform: [{ translateX: tx }] }}>
        {props.children}
      </View>
    </View>
  );
}

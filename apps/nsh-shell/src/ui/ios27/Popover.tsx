// Apple iOS 27 UI Kit · Popover（1:1 对照 `Popovers (iPad Only)` 26 个 Symbol）。
// 13pt 圆角材质面板 + 12 方向弧形 Cartouche 箭头（56×13pt）+ 强柔和投影（popoverShadow），
// 点击外部透明遮罩关闭，内置 `createPresence("menu")` 入退场动效。

import { Canvas, View } from "nsh";
import type { CanvasRenderingContext2D, JSX, ViewStyle } from "nsh";
import { glass } from "../../lib/glassRuntime";
import { createPresence } from "../../lib/motionRuntime";
import { palette } from "../../theme";
import { MACOS27_METRICS } from "../macos27/metrics.ts";
import { macos27 } from "../macos27/theme";
import { IOS27_METRICS } from "./metrics.ts";
import { dismissOnBack } from "./modalDismiss";

export type Ios27PopoverArrow =
  | "top-leading"
  | "top-middle"
  | "top-trailing"
  | "bottom-leading"
  | "bottom-middle"
  | "bottom-trailing"
  | "leading-top"
  | "leading-middle"
  | "leading-bottom"
  | "trailing-top"
  | "trailing-middle"
  | "trailing-bottom"
  | "none";

export interface Ios27PopoverProps {
  readonly open: boolean;
  readonly arrow?: Ios27PopoverArrow;
  readonly onClose: () => void;
  /** 定位容器覆盖样式（如 `{ right: 16, top: 56 }`）。 */
  readonly anchorStyle?: ViewStyle;
  /** `ios`（默认，iOS 27 13pt 圆角）或 `macos`（macOS 27 20pt 圆角 / popoverBg 材质）。 */
  readonly density?: "ios" | "macos";
  /** `position: fixed` 挂到根视图坐标系（触发式浮层不占文档流、不被祖先裁切）。 */
  readonly fixed?: boolean;
  readonly width?: number;
  readonly maxHeight?: number;
  readonly zIndex?: number;
  readonly testID?: string;
  readonly children?: JSX.Element;
}

function drawCartouche(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  direction: "top" | "bottom" | "leading" | "trailing",
  fill: string,
): void {
  ctx.save();
  ctx.fillStyle = fill;
  const cx = w / 2;
  const cy = h / 2;
  ctx.translate(cx, cy);
  if (direction === "bottom") ctx.rotate(Math.PI);
  else if (direction === "leading") ctx.rotate(-Math.PI / 2);
  else if (direction === "trailing") ctx.rotate(Math.PI / 2);

  // 基准朝上：56×13 Apple 平滑贝塞尔箭头轮廓
  const hw = 28;
  const hh = 6.5;
  ctx.beginPath();
  ctx.moveTo(-hw, hh);
  ctx.bezierCurveTo(-14, hh, -8, -hh, 0, -hh);
  ctx.bezierCurveTo(8, -hh, 14, hh, hw, hh);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function IosPopover(props: Ios27PopoverProps): JSX.Element {
  const c = () => palette();
  const m = () => macos27();
  const isMac = () => props.density === "macos";
  const arrow = () => props.arrow ?? "top-middle";
  const side = (): "top" | "bottom" | "leading" | "trailing" | "none" => {
    const a = arrow();
    if (a === "none") return "none";
    if (a.startsWith("top")) return "top";
    if (a.startsWith("bottom")) return "bottom";
    if (a.startsWith("leading")) return "leading";
    return "trailing";
  };

  dismissOnBack(() => props.open, props.onClose);
  const presence = createPresence({
    open: () => props.open,
    kind: "menu",
    anchor: side() === "bottom" ? "bottom" : "top",
  });

  const arrowW = () => (isMac() ? MACOS27_METRICS.popoverArrowW : IOS27_METRICS.popoverArrowW);
  const arrowH = () => (isMac() ? MACOS27_METRICS.popoverArrowH : IOS27_METRICS.popoverArrowH);
  const radius = () => (isMac() ? MACOS27_METRICS.popoverRadius : IOS27_METRICS.popoverRadius);
  const surfaceBg = () => (isMac() ? m().materials.popoverBg : glass("bar").backgroundColor);
  const surfaceStyle = (): ViewStyle =>
    isMac()
      ? {
          ...glass("bar"),
          backgroundColor: m().materials.popoverBg,
          boxShadow: c().composerShadow,
        }
      : { ...glass("bar") };

  const arrowAlign = (): "flex-start" | "center" | "flex-end" => {
    const a = arrow();
    if (a.endsWith("leading") || a.endsWith("top")) return "flex-start";
    if (a.endsWith("trailing") || a.endsWith("bottom")) return "flex-end";
    return "center";
  };

  const renderHorizontalArrow = (dir: "top" | "bottom") => (
    <View
      style={{
        width: "100%",
        alignItems: arrowAlign(),
        paddingLeft: 14,
        paddingRight: 14,
      }}
    >
      <Canvas
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: arrowW(), height: arrowH() }}
        draw={(ctx) => drawCartouche(ctx, arrowW(), arrowH(), dir, surfaceBg())}
      />
    </View>
  );

  const renderVerticalArrow = (dir: "leading" | "trailing") => (
    <View
      style={{
        height: "100%",
        justifyContent: arrowAlign(),
        paddingTop: 14,
        paddingBottom: 14,
      }}
    >
      <Canvas
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: arrowH(), height: arrowW() }}
        draw={(ctx) => drawCartouche(ctx, arrowH(), arrowW(), dir, surfaceBg())}
      />
    </View>
  );

  const isHorizontalLayout = () => side() === "leading" || side() === "trailing";
  const positionMode = () => (props.fixed === true ? "fixed" : "absolute");

  return (
    <If when={presence.mounted()}>
      <View
        testID={props.testID ? `${props.testID}-backdrop` : "ios27-popover-backdrop"}
        onPress={props.onClose}
        style={{
          position: positionMode(),
          left: 0,
          right: 0,
          top: 0,
          bottom: 0,
          zIndex: (props.zIndex ?? 54) - 1,
        }}
      />
      <View
        testID={props.testID ?? "ios27-popover"}
        role="dialog"
        class={isHorizontalLayout() ? "flex-row items-stretch" : "flex-col"}
        style={{
          position: positionMode(),
          zIndex: props.zIndex ?? 54,
          ...props.anchorStyle,
          ...presence.panelStyle(),
        }}
      >
        {side() === "top" ? renderHorizontalArrow("top") : null}
        {side() === "leading" ? renderVerticalArrow("leading") : null}

        <View
          style={{
            width: props.width ?? 280,
            maxHeight: props.maxHeight,
            borderRadius: radius(),
            ...surfaceStyle(),
            overflow: "hidden",
          }}
        >
          {props.children}
        </View>

        {side() === "trailing" ? renderVerticalArrow("trailing") : null}
        {side() === "bottom" ? renderHorizontalArrow("bottom") : null}
      </View>
    </If>
  );
}

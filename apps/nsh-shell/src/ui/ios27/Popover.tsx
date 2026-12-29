// Apple iOS 27 UI Kit · Popover（1:1 对照 `Popovers (iPad Only)` 26 个 Symbol）。
// 13pt 圆角材质面板 + 12 方向弧形 Cartouche 箭头（56×13pt）+ 强柔和投影（popoverShadow），
// 点击外部透明遮罩关闭，内置 `createPresence("menu")` 入退场动效。

import { Canvas, View } from "nsh";
import type { CanvasRenderingContext2D, JSX, ViewStyle } from "nsh";
import { glassBackdrop } from "../../lib/glassRuntime";
import { createPresence } from "../../lib/motionRuntime";
import { IOS27_METRICS } from "./metrics.ts";
import { ios27, isIos27Dark } from "./theme";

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
  const k = () => ios27();
  const arrow = () => props.arrow ?? "top-middle";
  const side = (): "top" | "bottom" | "leading" | "trailing" | "none" => {
    const a = arrow();
    if (a === "none") return "none";
    if (a.startsWith("top")) return "top";
    if (a.startsWith("bottom")) return "bottom";
    if (a.startsWith("leading")) return "leading";
    return "trailing";
  };

  const presence = createPresence({
    open: () => props.open,
    kind: "menu",
    anchor: side() === "bottom" ? "bottom" : "top",
  });

  const surfaceBg = () => (isIos27Dark() ? k().materials.regular : k().materials.thick);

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
        style={{ width: IOS27_METRICS.popoverArrowW, height: IOS27_METRICS.popoverArrowH }}
        draw={(ctx) =>
          drawCartouche(
            ctx,
            IOS27_METRICS.popoverArrowW,
            IOS27_METRICS.popoverArrowH,
            dir,
            surfaceBg(),
          )
        }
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
        style={{ width: IOS27_METRICS.popoverArrowH, height: IOS27_METRICS.popoverArrowW }}
        draw={(ctx) =>
          drawCartouche(
            ctx,
            IOS27_METRICS.popoverArrowH,
            IOS27_METRICS.popoverArrowW,
            dir,
            surfaceBg(),
          )
        }
      />
    </View>
  );

  const isHorizontalLayout = () => side() === "leading" || side() === "trailing";

  return (
    <If when={presence.mounted()}>
      <View
        onPress={props.onClose}
        style={{
          position: "absolute",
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
          position: "absolute",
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
            borderRadius: IOS27_METRICS.popoverRadius,
            backgroundColor: surfaceBg(),
            backdropFilter: glassBackdrop(24),
            boxShadow: k().materials.popoverShadow,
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

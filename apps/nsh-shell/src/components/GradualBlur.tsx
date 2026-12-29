// 分层渐进模糊（1:1 复刻自 AI-Bulter `ui/primitives/gradual_blur.tsx`）。
//
// 叠放 `divCount` 层带错位线性渐变 `maskImage` 的 `backdropFilter: blur(...)`，
// 让顶部/底部悬浮标题栏与导航栏下沿从实糊平滑过渡到清晰内容，消除硬切线。

import { View } from "nsh";
import type { JSX, ViewStyle } from "nsh";

export type GradualBlurPosition = "top" | "bottom" | "left" | "right";
export type GradualBlurCurve = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "bezier";

export interface GradualBlurProps {
  readonly position?: GradualBlurPosition;
  /** 渐进模糊带厚度（pt），默认 68（对齐 PageHeader）。 */
  readonly height?: number;
  /** 模糊强度倍率，默认 1.6。 */
  readonly strength?: number;
  /** 叠加层数，默认 6。 */
  readonly divCount?: number;
  readonly curve?: GradualBlurCurve;
  readonly exponential?: boolean;
  readonly opacity?: number;
  readonly zIndex?: number;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export interface GradualBlurSlice {
  readonly blurPx: number;
  readonly maskGradient: string;
}

function evalCurve(p: number, curve: GradualBlurCurve): number {
  const t = Math.max(0, Math.min(1, p));
  switch (curve) {
    case "linear":
      return t;
    case "ease-in":
      return t * t;
    case "ease-out":
      return 1 - (1 - t) * (1 - t);
    case "ease-in-out":
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case "bezier":
      return t * t * (3 - 2 * t);
  }
}

function directionFor(position: GradualBlurPosition): string {
  switch (position) {
    case "top":
      return "to top";
    case "bottom":
      return "to bottom";
    case "left":
      return "to left";
    case "right":
      return "to right";
  }
}

/** 纯函数计算每层模糊半径与错位渐变遮罩（对齐 `gradual_blur.tsx` 算法）。 */
export function buildGradualBlurSlices(
  position: GradualBlurPosition = "top",
  divCount = 6,
  strength = 1.6,
  curve: GradualBlurCurve = "ease-out",
  exponential = false,
): readonly GradualBlurSlice[] {
  const count = Math.max(1, Math.min(12, Math.round(divCount)));
  const increment = 100 / count;
  const dir = directionFor(position);
  const slices: GradualBlurSlice[] = [];

  for (let i = 1; i <= count; i++) {
    const progress = evalCurve(i / count, curve);
    const blurPx = exponential
      ? Number((Math.pow(2, progress * 4) * 0.0625 * strength).toFixed(2))
      : Number((0.0625 * (progress * count + 1) * strength * 4).toFixed(2));

    const p1 = Math.max(0, Math.round((increment * i - increment) * 10) / 10);
    const p2 = Math.min(100, Math.round(increment * i * 10) / 10);
    const p3 = Math.min(100, Math.round((increment * i + increment) * 10) / 10);
    const p4 = Math.min(100, Math.round((increment * i + increment * 2) * 10) / 10);

    let stops = `transparent ${p1}%, black ${p2}%`;
    if (p3 <= 100 && p3 > p2) stops += `, black ${p3}%`;
    if (p4 <= 100 && p4 > p3) stops += `, transparent ${p4}%`;

    slices.push({
      blurPx,
      maskGradient: `linear-gradient(${dir}, ${stops})`,
    });
  }

  return slices;
}

export function GradualBlur(props: GradualBlurProps): JSX.Element {
  const position = () => props.position ?? "top";
  const height = () => props.height ?? 68;
  const slices = () =>
    buildGradualBlurSlices(
      position(),
      props.divCount ?? 6,
      props.strength ?? 1.6,
      props.curve ?? "ease-out",
      props.exponential === true,
    );

  const containerStyle = (): ViewStyle => {
    const pos = position();
    const base: ViewStyle = {
      position: "absolute",
      zIndex: props.zIndex ?? 4,
      pointerEvents: "none",
      opacity: props.opacity ?? 1,
      overflow: "hidden",
      ...props.style,
    };
    if (pos === "top") return { ...base, left: 0, right: 0, top: 0, height: height() };
    if (pos === "bottom") return { ...base, left: 0, right: 0, bottom: 0, height: height() };
    if (pos === "left") return { ...base, top: 0, bottom: 0, left: 0, width: height() };
    return { ...base, top: 0, bottom: 0, right: 0, width: height() };
  };

  return (
    <View testID={props.testID ?? "gradual-blur"} style={containerStyle()}>
      <Each of={slices()}>
        {(slice) => (
          <View
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              backdropFilter: `blur(${slice().blurPx}px)`,
              maskImage: slice().maskGradient,
              pointerEvents: "none",
            }}
          />
        )}
      </Each>
    </View>
  );
}

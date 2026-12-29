// Apple iOS 27 UI Kit · Progress Indicators（1:1 对照 `Progress Indicators` 10 个 Symbol）。
// 1. `IosActivityIndicator`: 8 瓣辐射旋转指示器（small 14 / regular 20 / large 35），
//    精确按 Sketch 8 瓣透明度阶梯（1.0 → 0.15）步进，尊重 `reduceMotion()`；
// 2. `IosProgressBar`: 4pt 胶囊进度条（Fills/1 Primary 轨道 + System Blue 进度）及 44pt 列表行形态。

import { Canvas, Text, View, cleanup, effect, reduceMotion, signal } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { palette } from "../../theme";
import { IOS27_METRICS } from "./tokens.ts";
import { ios27 } from "./theme";

/** Sketch `Indeterminate Spinner` 8 瓣精确透明度（顺时针 0°..315°）。 */
export const SPINNER_PETAL_OPACITIES = [1.0, 0.87, 0.75, 0.63, 0.51, 0.39, 0.27, 0.15] as const;

export type Ios27SpinnerSize = "small" | "regular" | "large";

export interface Ios27ActivityIndicatorProps {
  readonly size?: Ios27SpinnerSize;
  readonly color?: string;
  /** 带文案时按 Sketch `Indeterminate Spinner with Label`（62pt 高、17/22 次级字）排布。 */
  readonly label?: string;
  readonly animating?: boolean;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

function spinnerSpec(size: Ios27SpinnerSize) {
  if (size === "small") {
    return { box: IOS27_METRICS.spinnerSmall, petalW: 2, petalH: 4, radius: 1 };
  }
  if (size === "large") {
    return { box: IOS27_METRICS.spinnerLarge, petalW: 5, petalH: 13, radius: 2 };
  }
  return { box: IOS27_METRICS.spinnerRegular, petalW: 2.67, petalH: 6.67, radius: 1.33 };
}

export function IosActivityIndicator(props: Ios27ActivityIndicatorProps): JSX.Element {
  const c = () => palette();
  const phase = signal(0);
  const active = () => props.animating !== false;
  const spec = () => spinnerSpec(props.size ?? "regular");

  const reduced = (): boolean => {
    try {
      return reduceMotion() === true;
    } catch {
      return false;
    }
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  effect(() => {
    stop();
    if (!active() || reduced()) return;
    timer = setInterval(() => {
      phase.update((n) => (n + 1) % 8);
    }, 100);
  });

  cleanup(stop);

  const spinnerCanvas = (
    <Canvas
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: spec().box, height: spec().box, flexShrink: 0 }}
      draw={(ctx) => {
        const s = spec();
        const step = phase();
        const cx = s.box / 2;
        const cy = s.box / 2;
        const strokeColor = props.color ?? c().label2;
        for (let i = 0; i < 8; i++) {
          const opIdx = (8 - ((i - step + 8) % 8)) % 8;
          const angle = (i * Math.PI) / 4;
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(angle);
          ctx.globalAlpha = SPINNER_PETAL_OPACITIES[opIdx];
          ctx.fillStyle = strokeColor;
          const x = -s.petalW / 2;
          const y = -cy;
          const w = s.petalW;
          const h = s.petalH;
          const r = Math.min(s.radius, w / 2, h / 2);
          ctx.beginPath();
          ctx.moveTo(x + r, y);
          ctx.lineTo(x + w - r, y);
          ctx.quadraticCurveTo(x + w, y, x + w, y + r);
          ctx.lineTo(x + w, y + h - r);
          ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
          ctx.lineTo(x + r, y + h);
          ctx.quadraticCurveTo(x, y + h, x, y + h - r);
          ctx.lineTo(x, y + r);
          ctx.quadraticCurveTo(x, y, x + r, y);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }}
    />
  );

  if (props.label === undefined) {
    return (
      <View
        testID={props.testID}
        role="progressbar"
        accessibilityLabel="正在加载"
        style={{ width: spec().box, height: spec().box, ...props.style }}
      >
        {spinnerCanvas}
      </View>
    );
  }

  return (
    <View
      testID={props.testID}
      role="progressbar"
      accessibilityLabel={props.label}
      class="flex-row items-center justify-center"
      style={{
        minHeight: 62,
        gap: 10,
        paddingLeft: 16,
        paddingRight: 16,
        ...props.style,
      }}
    >
      {spinnerCanvas}
      <Text style={{ color: c().label2, fontSize: 17, lineHeight: 22 }}>{props.label}</Text>
    </View>
  );
}

export interface Ios27ProgressBarProps {
  /** 进度 `0..1`。 */
  readonly progress: number;
  readonly color?: string;
  readonly trackColor?: string;
  readonly height?: number;
  /** 包裹为 Sketch `Table View Row`（44pt 高 + 16pt 左右内边距 + 底分隔线）。 */
  readonly asRow?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function IosProgressBar(props: Ios27ProgressBarProps): JSX.Element {
  const c = () => palette();
  const k = () => ios27();
  const pct = () => clampProgress(props.progress);
  const h = () => props.height ?? IOS27_METRICS.progressBarH;

  const bar = (
    <View
      testID={props.asRow ? undefined : props.testID}
      role="progressbar"
      accessibilityLabel={props.accessibilityLabel ?? "进度"}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(pct() * 100) }}
      style={{
        width: "100%",
        height: h(),
        borderRadius: h() / 2,
        backgroundColor: props.trackColor ?? k().fills.primary,
        overflow: "hidden",
        ...(props.asRow ? {} : props.style),
      }}
    >
      <View
        style={{
          width: `${Math.round(pct() * 1000) / 10}%`,
          height: h(),
          borderRadius: h() / 2,
          backgroundColor: props.color ?? c().iosAccent,
        }}
      />
    </View>
  );

  if (props.asRow !== true) return bar;

  return (
    <View
      testID={props.testID}
      class="justify-center"
      style={{
        height: IOS27_METRICS.progressRowH,
        paddingLeft: IOS27_METRICS.listInsetX,
        paddingRight: IOS27_METRICS.listInsetX,
        boxShadow: `0 0.5px 0 ${k().separators.opaque}`,
        ...props.style,
      }}
    >
      {bar}
    </View>
  );
}

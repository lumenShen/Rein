// 透明采图提供者：让 Java 每帧只为这一条外壳区域拍一张背景，
// 再由 native 端（Shaders::provide_backdrop）切给上方所有 `sharedBackdrop`
// 的玻璃面（见 docs/performance.md §17）。
//
// 它自己完全透明，只保留 `sample_backdrop` 的读取（否则 Java 不会为它拍图）。
// 它不参与布局、不拦截触摸；画幅就是外壳玻璃面所在的那一条区域。

import { Shader } from "nsh";
import type { JSX, ViewStyle } from "nsh";

import { glassCaptureActive } from "../lib/glassCapture";
import { glassRefracts } from "../lib/glassRuntime";
import { glassCaptureProviderWgsl } from "../lib/glassShader";

export interface GlassCaptureProviderProps {
  readonly testID?: string;
  /** 可选采图分组名：仅向同 `captureGroup` 的 `sharedBackdrop` 消费者分发。 */
  readonly captureGroup?: string;
  readonly style?: ViewStyle;
}

export function GlassCaptureProvider(props: GlassCaptureProviderProps): JSX.Element {
  return (
    <Shader
      testID={props.testID}
      source={glassCaptureProviderWgsl(props.captureGroup)}
      renderScale={0.25}
      style={{ position: "absolute", pointerEvents: "none", ...props.style }}
    />
  );
}

export interface GlassCaptureStripProps extends GlassCaptureProviderProps {
  /** 条件开关（默认 `true`）；仅当本项与 Android 窄屏高画质同时成立时才挂载 provider。 */
  readonly enabled?: boolean;
}

/**
 * 泛化的局部 / 浮层共享背景采图条：
 * 任何页面只要在多个 `GlassSurface` 控件之前放一条 `<GlassCaptureStrip captureGroup="..." />`
 * 并在这些控件上传 `sharedBackdrop captureGroup="..."`，即可在 Android 窄屏高画质下
 * 合并为一次 `0.25×` 背景采图，非 Android 或中低档下自动零开销不挂载。
 */
export function GlassCaptureStrip(props: GlassCaptureStripProps): JSX.Element {
  return (
    <If when={props.enabled !== false && glassCaptureActive() && glassRefracts()}>
      <GlassCaptureProvider
        testID={props.testID}
        captureGroup={props.captureGroup}
        style={props.style}
      />
    </If>
  );
}

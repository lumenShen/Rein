// 透明采图提供者：让 Java 每帧只为这一条外壳区域拍一张背景，
// 再由 native 端（Shaders::provide_backdrop）切给上方所有 `sharedBackdrop`
// 的玻璃面（见 docs/performance.md §17）。
//
// 它自己完全透明，只保留 `sample_backdrop` 的读取（否则 Java 不会为它拍图）。
// 它不参与布局、不拦截触摸；画幅就是外壳玻璃面所在的那一条区域。

import { Shader } from "nsh";
import type { JSX, ViewStyle } from "nsh";

import { GLASS_CAPTURE_PROVIDER_WGSL } from "../lib/glassShader";

export interface GlassCaptureProviderProps {
  readonly testID: string;
  readonly style?: ViewStyle;
}

export function GlassCaptureProvider(props: GlassCaptureProviderProps): JSX.Element {
  return (
    <Shader
      testID={props.testID}
      source={GLASS_CAPTURE_PROVIDER_WGSL}
      renderScale={0.25}
      style={{ position: "absolute", pointerEvents: "none", ...props.style }}
    />
  );
}

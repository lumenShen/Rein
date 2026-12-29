// Apple iOS 27 手机端底部滚动边缘柔边效果（1:1 对照 `Scroll Edge Effect`）。
// 用 `IosScrollEdgeEffect(edge="bottom", mode="soft")` + `GradualBlur(position="bottom")`
// 替代裸写 `linear-gradient`，让滚过 Tab Bar / AI 输入条下方的内容平滑淡出。

import { View } from "nsh";
import type { JSX } from "nsh";
import { GradualBlur } from "../../components/GradualBlur";
import { palette } from "../../theme";
import { IosScrollEdgeEffect } from "../../ui/ios27";

export interface MobileBottomEdgeProps {
  /** 底部柔边总高度（覆盖底部浮层栈 + 手势安全区 + 柔边过渡带）。 */
  readonly height: number;
}

export function MobileBottomEdge(props: MobileBottomEdgeProps): JSX.Element {
  const c = () => palette();
  const h = () => Math.max(77, props.height);

  return (
    <View
      testID="mobile-bottom-edge"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: h(),
        zIndex: 5,
        pointerEvents: "none",
      }}
    >
      <IosScrollEdgeEffect
        edge="bottom"
        mode="soft"
        height={h()}
        baseColor={c().appBgEnd}
        zIndex={0}
      />
      <GradualBlur
        position="bottom"
        height={Math.min(h(), 92)}
        strength={1.35}
        divCount={5}
        curve="ease-out"
        zIndex={1}
      />
    </View>
  );
}

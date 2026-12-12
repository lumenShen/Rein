// 沉浸页各面板共用的材质与度量。
//
// 规则与壳一致：卡片是内容层（桌面实底 + 发丝描边，窄屏玻璃）；玻璃只属于浮在内容
// 之上的控制面（顶栏、底部三层浮窗、抽屉）。颜色一律在渲染时读 `palette()`，
// 这样切换浅 / 深色时面板跟着重画。

import { palette, METRICS } from "../../theme";
import type { ViewStyle } from "nsh";

export const GLASS_BLUR = "saturate(180%) blur(24px)";

/** 内容卡片。 */
export function card(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: 16,
        borderRadius: 18,
        backgroundColor: c.glassBg,
        boxShadow: c.hairlineShadow,
        backdropFilter: GLASS_BLUR,
      }
    : {
        padding: 16,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/** 卡片之外的小控件（次级按钮、徽标）。 */
export function capsule(narrow: boolean): ViewStyle {
  const c = palette();
  return {
    height: 32,
    paddingLeft: 14,
    paddingRight: 14,
    borderRadius: METRICS.radiusCtl,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: narrow ? c.glassBg : c.ctlBg,
    boxShadow: c.ctlShadow,
  };
}

/** 浮在内容之上的控制面（底部三层浮窗、抽屉）。 */
export function floating(): ViewStyle {
  const c = palette();
  return {
    backgroundColor: c.glassBg,
    boxShadow: c.glassKeyShadow,
    backdropFilter: GLASS_BLUR,
  };
}

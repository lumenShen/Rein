// 沉浸页各面板共用的材质与度量。
//
// 规则与壳一致：卡片是内容层（桌面实底 + 发丝描边，窄屏玻璃）；玻璃只属于浮在内容
// 之上的控制面（顶栏、底部三层浮窗、抽屉）。颜色一律在渲染时读 `palette()`，
// 这样切换浅 / 深色时面板跟着重画。

import { glass } from "../../lib/glassRuntime";
import { palette, METRICS } from "../../theme";
import type { ViewStyle } from "nsh";

// modularity-allow: 这里是 `fill1` + 固定 padding 16 的沉浸页卡片，
// 与 `ui/surfaces.cardStyle(narrow)` 的 panelBg / METRICS 两档不是同一级。
/** 内容卡片。 */
export function card(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: 16,
        borderRadius: 18,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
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

/**
 * 浮在内容之上的控制面（顶栏、底部三层浮窗）。抽屉走 `src/components/Drawer.tsx`。
 *
 * 旧 CSS 浮动面统一到最高频的 `bar` 材质（α .44 / saturate 150% / blur 4px /
 * frameShadow + 1px 方向性内高光），与玻璃引擎其余面一致。
 */
export function floating(): ViewStyle {
  return { ...glass("bar") };
}

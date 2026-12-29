// Apple iOS 27 手机端应用 UI 壳统一出口。

export {
  LARGE_TITLE_FADE_END,
  LARGE_TITLE_FADE_START,
  MOBILE_BACK_LABEL_EXTRA,
  MOBILE_GROUP_GAP,
  MOBILE_GROUP_INNER,
  MOBILE_GROUP_PAD_X,
  MOBILE_MIN_TITLE_WIDTH,
  MOBILE_NAV_GAP,
  MOBILE_NAV_KEY,
  MOBILE_TITLE_FONT,
  groupMobileNavButtons,
  largeTitleCollapseProgress,
  measureMobileNavBar,
  mobileNavClusterWidth,
  mobileNavSideWidth,
  statusBarTrailingPadding,
} from "./layout.ts";
export type { MobileNavCluster, MobileNavMetrics } from "./layout.ts";
export { MobileStatusBar } from "./MobileStatusBar";
export type { MobileStatusBarProps } from "./MobileStatusBar";
export { MobileLargeTitle, MobileNavBar } from "./MobileNavBar";
export type { MobileNavBarProps } from "./MobileNavBar";
export { MobileBottomEdge } from "./MobileScrollEdges";
export type { MobileBottomEdgeProps } from "./MobileScrollEdges";

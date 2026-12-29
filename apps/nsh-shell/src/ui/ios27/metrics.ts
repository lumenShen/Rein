// Apple iOS 27 UI Kit 排版刻度与全量 1:1 几何尺寸（提取自 `Apple iOS 27 UI Kit.sketch`）。
// 纯常量模块、零 NSH 运行时依赖。

export interface Ios27TypeStyle {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontWeight: "400" | "500" | "600" | "700";
  readonly letterSpacing?: number;
}

/** 11 级 iOS 27 Dynamic Type 排版刻度（提取自 `Text Styles and Dynamic Type`）。 */
export const IOS27_TYPE: Readonly<Record<
  | "largeTitle"
  | "largeTitleBold"
  | "title1"
  | "title1Bold"
  | "title2"
  | "title2Bold"
  | "title3"
  | "title3Bold"
  | "headline"
  | "body"
  | "bodyBold"
  | "callout"
  | "calloutBold"
  | "subheadline"
  | "subheadlineBold"
  | "footnote"
  | "footnoteBold"
  | "caption1"
  | "caption1Bold"
  | "caption2"
  | "caption2Bold",
  Ios27TypeStyle
>> = {
  largeTitle: { fontSize: 34, lineHeight: 41, fontWeight: "400", letterSpacing: -0.4 },
  largeTitleBold: { fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: -0.4 },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: "400", letterSpacing: -0.3 },
  title1Bold: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.3 },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: "400", letterSpacing: -0.2 },
  title2Bold: { fontSize: 22, lineHeight: 28, fontWeight: "700", letterSpacing: -0.2 },
  title3: { fontSize: 20, lineHeight: 25, fontWeight: "400" },
  title3Bold: { fontSize: 20, lineHeight: 25, fontWeight: "600" },
  headline: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 22, fontWeight: "400" },
  bodyBold: { fontSize: 17, lineHeight: 22, fontWeight: "600" },
  callout: { fontSize: 16, lineHeight: 21, fontWeight: "400" },
  calloutBold: { fontSize: 16, lineHeight: 21, fontWeight: "600" },
  subheadline: { fontSize: 15, lineHeight: 20, fontWeight: "400" },
  subheadlineBold: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  footnote: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
  footnoteBold: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  caption1: { fontSize: 12, lineHeight: 16, fontWeight: "400" },
  caption1Bold: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  caption2: { fontSize: 11, lineHeight: 13, fontWeight: "400" },
  caption2Bold: { fontSize: 11, lineHeight: 13, fontWeight: "600" },
};

/** Apple iOS 27 UI Kit 全部基础组件 1:1 几何尺寸（pt）。 */
export const IOS27_METRICS = {
  buttonSmallH: 28,
  buttonMediumH: 34,
  buttonLargeH: 50,
  buttonLargeGlassH: 46,
  toggleW: 64,
  toggleH: 28,
  togglePad: 2,
  toggleKnobW: 38,
  toggleKnobH: 24,
  toggleKnobRadius: 13,
  togglePressedKnobW: 59,
  togglePressedKnobH: 37,
  stepperW: 92,
  stepperH: 32,
  stepperHalfW: 46,
  stepperDividerH: 24,
  sliderH: 52,
  sliderTrackH: 6,
  sliderKnobW: 37,
  sliderKnobH: 24,
  sliderPressedKnobW: 57,
  sliderPressedKnobH: 38,
  sliderTickSize: 4,
  segmentedSmallH: 32,
  segmentedLargeH: 48,
  segmentedPad: 2,
  textFieldH: 52,
  textFieldCompactH: 38,
  textFieldPadX: 16,
  textFieldRadius: 26,
  searchFieldH: 44,
  searchFieldLargeH: 48,
  progressBarH: 4,
  progressRowH: 44,
  spinnerSmall: 14,
  spinnerRegular: 20,
  spinnerLarge: 35,
  pageControlH: 44,
  pageControlPillH: 24,
  pageControlDot: 8,
  pageControlDotMid: 6,
  pageControlDotEdge: 4,
  alertW: 300,
  alertRadius: 34,
  alertPad: 14,
  alertBtnH: 48,
  alertBtnGapH: 8,
  alertBtnGapV: 12,
  actionSheetW: 260,
  actionSheetRadius: 34,
  actionSheetPad: 14,
  actionSheetBtnH: 48,
  actionSheetBtnGap: 10,
  sheetMediumRadius: 34,
  sheetLargeTopRadius: 38,
  sheetCardRadius: 32,
  sheetInset: 8,
  sheetHeaderH: 70,
  sheetGrabberW: 60,
  sheetGrabberH: 4,
  sheetGrabberRadius: 2.5,
  popoverRadius: 13,
  popoverArrowW: 56,
  popoverArrowH: 13,
  menuPhoneW: 250,
  menuPadW: 238,
  menuRadius: 32,
  menuPhonePad: 10,
  menuPadPad: 8,
  menuPhoneRowH: 42,
  menuPhoneSubRowH: 60,
  menuPadRowH: 38,
  menuPadSubRowH: 54,
  menuQuickActionPhoneH: 57,
  menuQuickActionPadH: 50,
  editMenuH: 44,
  editMenuIndicator: 36,
  listGroupRadius: 26,
  listRowH: 52,
  listRowLargeH: 68,
  listInsetX: 16,
  listSwipeActionH: 44,
  dateCellSize: 38,
  dateTimeTriggerH: 36,
  dateCompactW: 320,
  dateCompactRadius: 13,
  dateWheelH: 215,
  dateWheelRowH: 34,
  dateWheelBarRadius: 7,
  colorPickerPhoneW: 386,
  colorPickerPadW: 402,
  colorGridRadius: 8,
  colorOpacityH: 34,
  colorSwatchPreview: 75,
  colorSwatchDot: 30,
  toolbarTopH: 54,
  toolbarLargeH: 105,
  toolbarBtn44: 44,
  toolbarBtn48: 48,
  toolbarCloseBtn: 34,
  tabBarPhoneH: 62,
  tabBarPhoneItemH: 54,
  tabBarPadH: 44,
  tabBarPadItemH: 36,
  sidebarW: 260,
  sidebarHeaderH: 54,
  sidebarRowH: 44,
  sidebarRowRadius: 22,
  badgeH: 24,
  homeIndicatorW: 144,
  homeIndicatorH: 5,
  scrollEdgeTopHardH: 112,
  scrollEdgeTopSoftH: 77,
} as const;

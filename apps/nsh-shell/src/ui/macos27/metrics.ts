// Apple macOS 27 UI Kit 排版刻度、五档控件尺码与精确几何度量
//（1:1 提取自 `Apple macOS 27 UI Kit.sketch`）。纯常量模块、零 NSH 运行时依赖。

export interface Macos27TypeStyle {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontWeight: "400" | "500" | "600" | "700" | "800";
}

/** 11 级 macOS 27 排版刻度（Default / Emphasized，直接提取自 Sketch Text Styles）。 */
export const MACOS27_TYPE: Readonly<Record<
  | "largeTitle"
  | "largeTitleEmphasized"
  | "title1"
  | "title1Emphasized"
  | "title2"
  | "title2Emphasized"
  | "title3"
  | "title3Emphasized"
  | "headline"
  | "headlineEmphasized"
  | "body"
  | "bodyEmphasized"
  | "callout"
  | "calloutEmphasized"
  | "subheadline"
  | "subheadlineEmphasized"
  | "footnote"
  | "footnoteEmphasized"
  | "caption1"
  | "caption1Emphasized"
  | "caption2"
  | "caption2Emphasized",
  Macos27TypeStyle
>> = {
  largeTitle: { fontSize: 26, lineHeight: 32, fontWeight: "400" },
  largeTitleEmphasized: { fontSize: 26, lineHeight: 32, fontWeight: "700" },
  title1: { fontSize: 22, lineHeight: 26, fontWeight: "400" },
  title1Emphasized: { fontSize: 22, lineHeight: 26, fontWeight: "700" },
  title2: { fontSize: 17, lineHeight: 22, fontWeight: "400" },
  title2Emphasized: { fontSize: 17, lineHeight: 22, fontWeight: "700" },
  title3: { fontSize: 15, lineHeight: 20, fontWeight: "400" },
  title3Emphasized: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  headline: { fontSize: 13, lineHeight: 16, fontWeight: "700" },
  headlineEmphasized: { fontSize: 13, lineHeight: 16, fontWeight: "800" },
  body: { fontSize: 13, lineHeight: 16, fontWeight: "400" },
  bodyEmphasized: { fontSize: 13, lineHeight: 16, fontWeight: "600" },
  callout: { fontSize: 12, lineHeight: 15, fontWeight: "400" },
  calloutEmphasized: { fontSize: 12, lineHeight: 15, fontWeight: "600" },
  subheadline: { fontSize: 11, lineHeight: 14, fontWeight: "400" },
  subheadlineEmphasized: { fontSize: 11, lineHeight: 14, fontWeight: "600" },
  footnote: { fontSize: 10, lineHeight: 13, fontWeight: "400" },
  footnoteEmphasized: { fontSize: 10, lineHeight: 13, fontWeight: "600" },
  caption1: { fontSize: 10, lineHeight: 13, fontWeight: "400" },
  caption1Emphasized: { fontSize: 10, lineHeight: 13, fontWeight: "600" },
  caption2: { fontSize: 10, lineHeight: 13, fontWeight: "400" },
  caption2Emphasized: { fontSize: 10, lineHeight: 13, fontWeight: "600" },
};

export type Macos27ControlSize = "mini" | "small" | "regular" | "large" | "extraLarge";

export interface Macos27ControlSizeSpec {
  readonly height: number;
  readonly buttonRadius: number;
  readonly textFieldRadius: number;
  readonly fontSize: number;
  readonly padX: number;
  readonly textFieldPadX: number;
  readonly switchW: number;
  readonly switchH: number;
  readonly switchPad: number;
  readonly switchKnobW: number;
  readonly switchKnobH: number;
  readonly checkboxSize: number;
  readonly checkboxRadius: number;
  readonly checkboxRowH: number;
  readonly radioSize: number;
  readonly radioDotSize: number;
  readonly sliderTrackH: number;
  readonly sliderKnobW: number;
  readonly sliderKnobH: number;
  readonly stepperW: number;
}

/**
 * macOS 27 五档控件规格（1 Mn / 2 Sm / 3 Rg / 4 Lg / 5 XL）。
 * 注意：`large`（28pt）与 `extraLarge`（36pt）的按钮/分段/弹出键在 Sketch 中采用全胶囊圆角（`height / 2`），
 * `mini`/`small`/`regular` 采用圆角矩形（`4 / 5 / 6pt`）；文本框五档均为圆角矩形（`4 / 5 / 6 / 7 / 9pt`）。
 */
export const MACOS27_CONTROL_SIZES: Readonly<Record<Macos27ControlSize, Macos27ControlSizeSpec>> = {
  mini: {
    height: 16,
    buttonRadius: 4,
    textFieldRadius: 4,
    fontSize: 10,
    padX: 7,
    textFieldPadX: 6,
    switchW: 36,
    switchH: 16,
    switchPad: 1.5,
    switchKnobW: 21,
    switchKnobH: 13,
    checkboxSize: 12,
    checkboxRadius: 3.5,
    checkboxRowH: 14,
    radioSize: 12,
    radioDotSize: 4,
    sliderTrackH: 4,
    sliderKnobW: 16,
    sliderKnobH: 12,
    stepperW: 13,
  },
  small: {
    height: 20,
    buttonRadius: 5,
    textFieldRadius: 5,
    fontSize: 11,
    padX: 10,
    textFieldPadX: 6,
    switchW: 44,
    switchH: 20,
    switchPad: 2,
    switchKnobW: 26,
    switchKnobH: 16,
    checkboxSize: 14,
    checkboxRadius: 4.5,
    checkboxRowH: 18,
    radioSize: 14,
    radioDotSize: 4.8,
    sliderTrackH: 4,
    sliderKnobW: 18,
    sliderKnobH: 14,
    stepperW: 17,
  },
  regular: {
    height: 24,
    buttonRadius: 6,
    textFieldRadius: 6,
    fontSize: 13,
    padX: 16,
    textFieldPadX: 6,
    switchW: 54,
    switchH: 24,
    switchPad: 2,
    switchKnobW: 32,
    switchKnobH: 20,
    checkboxSize: 16,
    checkboxRadius: 5.5,
    checkboxRowH: 24,
    radioSize: 16,
    radioDotSize: 4.8,
    sliderTrackH: 6,
    sliderKnobW: 20,
    sliderKnobH: 16,
    stepperW: 20,
  },
  large: {
    height: 28,
    buttonRadius: 14,
    textFieldRadius: 7,
    fontSize: 13,
    padX: 16,
    textFieldPadX: 8,
    switchW: 64,
    switchH: 28,
    switchPad: 2,
    switchKnobW: 38,
    switchKnobH: 24,
    checkboxSize: 18,
    checkboxRadius: 6.5,
    checkboxRowH: 28,
    radioSize: 18,
    radioDotSize: 5,
    sliderTrackH: 6,
    sliderKnobW: 24,
    sliderKnobH: 20,
    stepperW: 23,
  },
  extraLarge: {
    height: 36,
    buttonRadius: 18,
    textFieldRadius: 9,
    fontSize: 13,
    padX: 16,
    textFieldPadX: 10,
    switchW: 80,
    switchH: 36,
    switchPad: 3,
    switchKnobW: 47,
    switchKnobH: 30,
    checkboxSize: 18,
    checkboxRadius: 6.5,
    checkboxRowH: 36,
    radioSize: 18,
    radioDotSize: 5,
    sliderTrackH: 6,
    sliderKnobW: 24,
    sliderKnobH: 20,
    stepperW: 30,
  },
};

/** macOS 27 窗口、浮层、菜单、工具栏与容器精确尺寸（pt）。 */
export const MACOS27_METRICS = {
  windowRadius: 26,
  alertW: 260,
  alertRadius: 26,
  alertPad: 16,
  alertBtnH: 28,
  alertBtnGapH: 8,
  alertBtnGapV: 6,
  menuRadius: 12,
  menuRowMiniH: 19,
  menuRowSmallH: 22,
  menuRowRegularH: 24,
  menuHoverRadius: 8,
  menuSeparatorH: 11,
  menuHeaderH: 24,
  popoverRadius: 20,
  popoverArrowW: 46,
  popoverArrowH: 10.5,
  tooltipMinH: 19,
  tooltipPadX: 6,
  tooltipPadY: 3,
  tooltipRadius: 6,
  tooltipFontSize: 11,
  groupBoxRadius: 12,
  formRadius: 12,
  formRowH: 40,
  formRowLargeH: 48,
  sidebarSmallRowH: 24,
  sidebarMediumRowH: 32,
  sidebarLargeRowH: 40,
  sidebarRowRadius: 8,
  sidebarHeaderH: 18,
  sidebarHeaderLargeH: 20,
  toolbarHeight: 52,
  toolbarMediumBtnH: 24,
  toolbarXlBtnH: 36,
  progressLinearSmallH: 6,
  progressLinearRegularH: 10,
  spinnerSmall: 16,
  spinnerRegular: 32,
  notificationW: 344,
  notificationH: 78,
} as const;

// Apple macOS 27 UI Kit 颜色与材质令牌（1:1 提取自 `Apple macOS 27 UI Kit.sketch`）。
// 纯数据结构、零 NSH 运行时依赖，可在 `node --test` 中直接校验。

export {
  MACOS27_CONTROL_SIZES,
  MACOS27_METRICS,
  MACOS27_TYPE,
} from "./metrics.ts";
export type {
  Macos27ControlSize,
  Macos27ControlSizeSpec,
  Macos27TypeStyle,
} from "./metrics.ts";

export interface Macos27SystemColors {
  readonly red: string;
  readonly orange: string;
  readonly yellow: string;
  readonly green: string;
  readonly mint: string;
  readonly teal: string;
  readonly cyan: string;
  readonly blue: string;
  readonly indigo: string;
  readonly purple: string;
  readonly pink: string;
  readonly brown: string;
}

export interface Macos27Grays {
  readonly black: string;
  readonly white: string;
  readonly gray: string;
  readonly vibrantGray: string;
}

export interface Macos27Labels {
  readonly primary: string;
  readonly secondary: string;
  readonly tertiary: string;
  readonly quaternary: string;
  readonly quinary: string;
  readonly senary: string;
  readonly vibrantPrimary: string;
  readonly vibrantSecondary: string;
  readonly vibrantTertiary: string;
  readonly vibrantQuaternary: string;
  readonly vibrantQuinary: string;
}

export interface Macos27Fills {
  readonly primary: string;
  readonly secondary: string;
  readonly tertiary: string;
  readonly quaternary: string;
  readonly quinary: string;
  readonly vibrantPrimary: string;
  readonly vibrantSecondary: string;
  readonly vibrantTertiary: string;
  readonly vibrantQuaternary: string;
  readonly vibrantQuinary: string;
  readonly selected: string;
  readonly controlBezel: string;
  readonly overGlassBezel: string;
}

export interface Macos27Backgrounds {
  readonly window: string;
  readonly groupBox: string;
  readonly textField: string;
  readonly textFieldBorder: string;
  readonly formSurface: string;
  readonly formRowBorder: string;
}

export interface Macos27Materials {
  readonly menuBg: string;
  readonly menuHoverBg: string;
  readonly popoverBg: string;
  readonly alertBg: string;
  readonly tooltipBg: string;
  readonly tooltipText: string;
  readonly tooltipShadow: string;
  readonly separator: string;
  readonly menuSeparator: string;
  readonly focusRingColor: string;
}

export interface Macos27ColorSet {
  readonly system: Macos27SystemColors;
  readonly vibrantSystem: Macos27SystemColors;
  readonly grays: Macos27Grays;
  readonly labels: Macos27Labels;
  readonly fills: Macos27Fills;
  readonly backgrounds: Macos27Backgrounds;
  readonly materials: Macos27Materials;
}

export const MACOS27_LIGHT: Macos27ColorSet = {
  system: {
    red: "#ff383c",
    orange: "#ff8d28",
    yellow: "#ffcc00",
    green: "#34c759",
    mint: "#00c8b3",
    teal: "#00c3d0",
    cyan: "#00c0e8",
    blue: "#0088ff",
    indigo: "#6155f5",
    purple: "#cb30e0",
    pink: "#ff2d55",
    brown: "#ac7f5e",
  },
  vibrantSystem: {
    red: "#f52f32",
    orange: "#f58625",
    yellow: "#f5c200",
    green: "#26bf4d",
    mint: "#00bda9",
    teal: "#00b3bf",
    cyan: "#00abcf",
    blue: "#0078f0",
    indigo: "#5c50e6",
    purple: "#b72bc9",
    pink: "#f5234b",
    brown: "#9e7354",
  },
  grays: {
    black: "#000000",
    white: "#ffffff",
    gray: "#8e8e93",
    vibrantGray: "#848489",
  },
  labels: {
    primary: "rgba(0,0,0,0.85)",
    secondary: "rgba(0,0,0,0.5)",
    tertiary: "rgba(0,0,0,0.25)",
    quaternary: "rgba(0,0,0,0.1)",
    quinary: "rgba(0,0,0,0.05)",
    senary: "rgba(0,0,0,0.03)",
    vibrantPrimary: "#363636",
    vibrantSecondary: "#737373",
    vibrantTertiary: "#b2b2b2",
    vibrantQuaternary: "#d9d9d9",
    vibrantQuinary: "#e6e6e6",
  },
  fills: {
    primary: "rgba(0,0,0,0.1)",
    secondary: "rgba(0,0,0,0.08)",
    tertiary: "rgba(0,0,0,0.05)",
    quaternary: "rgba(0,0,0,0.03)",
    quinary: "rgba(0,0,0,0.02)",
    vibrantPrimary: "rgba(0,0,0,0.15)",
    vibrantSecondary: "rgba(0,0,0,0.07)",
    vibrantTertiary: "rgba(0,0,0,0.05)",
    vibrantQuaternary: "rgba(0,0,0,0.03)",
    vibrantQuinary: "rgba(0,0,0,0.02)",
    selected: "rgba(0,0,0,0.11)",
    controlBezel: "rgba(0,0,0,0.08)",
    overGlassBezel: "rgba(0,0,0,0.12)",
  },
  backgrounds: {
    window: "#ffffff",
    groupBox: "rgba(0,0,0,0.03)",
    textField: "#ffffff",
    textFieldBorder: "rgba(0,0,0,0.05)",
    formSurface: "rgba(0,0,0,0.03)",
    formRowBorder: "rgba(0,0,0,0.05)",
  },
  materials: {
    menuBg: "rgba(230,230,230,0.55)",
    menuHoverBg: "#0069f9",
    popoverBg: "rgba(255,255,255,0.7)",
    alertBg: "rgba(255,255,255,0.7)",
    tooltipBg: "rgba(231,231,231,0.85)",
    tooltipText: "#4c4c4c",
    tooltipShadow: "0 2px 8px rgba(0,0,0,0.2), 0 0 2px rgba(0,0,0,0.4)",
    separator: "rgba(60,60,67,0.29)",
    menuSeparator: "rgba(0,0,0,0.07)",
    focusRingColor: "#0088ff",
  },
};

export const MACOS27_DARK: Macos27ColorSet = {
  system: {
    red: "#ff4245",
    orange: "#ff9230",
    yellow: "#ffd600",
    green: "#30d158",
    mint: "#00dac3",
    teal: "#00d2e0",
    cyan: "#3cd3fe",
    blue: "#0091ff",
    indigo: "#6d7cff",
    purple: "#db34f2",
    pink: "#ff375f",
    brown: "#b78a66",
  },
  vibrantSystem: {
    red: "#ff4747",
    orange: "#ff9e33",
    yellow: "#ffe014",
    green: "#3bdb63",
    mint: "#2de0cd",
    teal: "#2dd7e0",
    cyan: "#47d8fc",
    blue: "#0a99ff",
    indigo: "#7163ff",
    purple: "#e647fc",
    pink: "#ff4169",
    brown: "#c29672",
  },
  grays: {
    black: "#000000",
    white: "#ffffff",
    gray: "#98989d",
    vibrantGray: "#a2a2a7",
  },
  labels: {
    primary: "#ffffff",
    secondary: "rgba(255,255,255,0.55)",
    tertiary: "rgba(255,255,255,0.25)",
    quaternary: "rgba(255,255,255,0.1)",
    quinary: "rgba(255,255,255,0.05)",
    senary: "rgba(255,255,255,0.03)",
    vibrantPrimary: "rgba(255,255,255,0.96)",
    vibrantSecondary: "#8a8a8a",
    vibrantTertiary: "#4c4c4c",
    vibrantQuaternary: "#262626",
    vibrantQuinary: "#121212",
  },
  fills: {
    primary: "rgba(255,255,255,0.1)",
    secondary: "rgba(255,255,255,0.08)",
    tertiary: "rgba(255,255,255,0.05)",
    quaternary: "rgba(255,255,255,0.03)",
    quinary: "rgba(255,255,255,0.02)",
    vibrantPrimary: "rgba(255,255,255,0.14)",
    vibrantSecondary: "rgba(255,255,255,0.08)",
    vibrantTertiary: "rgba(255,255,255,0.05)",
    vibrantQuaternary: "rgba(255,255,255,0.04)",
    vibrantQuinary: "rgba(255,255,255,0.03)",
    selected: "rgba(255,255,255,0.11)",
    controlBezel: "rgba(255,255,255,0.07)",
    overGlassBezel: "rgba(255,255,255,0.12)",
  },
  backgrounds: {
    window: "#1e1e1e",
    groupBox: "rgba(255,255,255,0.03)",
    textField: "#1e1e1e",
    textFieldBorder: "rgba(255,255,255,0.04)",
    formSurface: "rgba(255,255,255,0.03)",
    formRowBorder: "rgba(255,255,255,0.05)",
  },
  materials: {
    menuBg: "rgba(90,90,90,0.5)",
    menuHoverBg: "#0069f9",
    popoverBg: "rgba(26,26,26,0.9)",
    alertBg: "rgba(26,26,26,0.85)",
    tooltipBg: "rgba(38,38,38,0.8)",
    tooltipText: "rgba(255,255,255,0.96)",
    tooltipShadow: "0 2px 8px rgba(0,0,0,0.2), 0 0 2px rgba(0,0,0,0.4), 0 0 0 0.6px rgba(255,255,255,0.15)",
    separator: "rgba(255,255,255,0.1)",
    menuSeparator: "rgba(255,255,255,0.08)",
    focusRingColor: "#0091ff",
  },
};

export function macos27Tokens(dark: boolean): Macos27ColorSet {
  return dark ? MACOS27_DARK : MACOS27_LIGHT;
}

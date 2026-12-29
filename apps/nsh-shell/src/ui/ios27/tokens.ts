// Apple iOS 27 UI Kit 颜色与材质令牌（1:1 提取自 `Apple iOS 27 UI Kit.sketch`）。
// 纯数据结构、零 NSH 运行时依赖，可在 `node --test` 中直接校验。

export { IOS27_METRICS, IOS27_TYPE } from "./metrics.ts";
export type { Ios27TypeStyle } from "./metrics.ts";

export interface Ios27SystemColors {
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

export interface Ios27Grays {
  readonly gray: string;
  readonly gray2: string;
  readonly gray3: string;
  readonly gray4: string;
  readonly gray5: string;
  readonly gray6: string;
}

export interface Ios27Labels {
  readonly primary: string;
  readonly secondary: string;
  readonly tertiary: string;
  readonly quaternary: string;
  readonly quinary: string;
  readonly vibrantPrimary: string;
  readonly vibrantSecondary: string;
  readonly vibrantTertiary: string;
  readonly vibrantQuaternary: string;
  readonly glassPrimary: string;
  readonly glassSecondary: string;
  readonly glassTertiary: string;
  readonly glassQuaternary: string;
}

export interface Ios27Fills {
  readonly primary: string;
  readonly secondary: string;
  readonly tertiary: string;
  readonly quaternary: string;
  readonly quinary: string;
  readonly vibrantPrimary: string;
  readonly vibrantSecondary: string;
  readonly vibrantTertiary: string;
}

export interface Ios27Backgrounds {
  readonly primary: string;
  readonly secondary: string;
  readonly tertiary: string;
  readonly elevatedPrimary: string;
  readonly elevatedSecondary: string;
  readonly elevatedTertiary: string;
  readonly groupedPrimary: string;
  readonly groupedSecondary: string;
  readonly groupedTertiary: string;
  readonly groupedElevatedPrimary: string;
  readonly groupedElevatedSecondary: string;
  readonly groupedElevatedTertiary: string;
}

export interface Ios27Separators {
  readonly opaque: string;
  readonly nonOpaque: string;
  readonly vibrant: string;
}

export interface Ios27Materials {
  readonly thick: string;
  readonly regular: string;
  readonly thin: string;
  readonly ultrathin: string;
  readonly alertOverlay: string;
  readonly sheetOverlay: string;
  readonly iPadSheetOverlay: string;
  readonly grabber: string;
  readonly popoverShadow: string;
  readonly knobShadow: string;
  readonly segmentThumbBg: string;
  readonly segmentThumbShadow: string;
  readonly cursor: string;
}

export interface Ios27ColorSet {
  readonly system: Ios27SystemColors;
  readonly grays: Ios27Grays;
  readonly labels: Ios27Labels;
  readonly fills: Ios27Fills;
  readonly backgrounds: Ios27Backgrounds;
  readonly separators: Ios27Separators;
  readonly materials: Ios27Materials;
}

export const IOS27_LIGHT: Ios27ColorSet = {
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
  grays: {
    gray: "#8e8e93",
    gray2: "#aeaeb2",
    gray3: "#c7c7cc",
    gray4: "#d1d1d6",
    gray5: "#e5e5ea",
    gray6: "#f2f2f7",
  },
  labels: {
    primary: "#000000",
    secondary: "rgba(60,60,67,0.6)",
    tertiary: "rgba(60,60,67,0.3)",
    quaternary: "rgba(60,60,67,0.18)",
    quinary: "rgba(60,60,67,0.09)",
    vibrantPrimary: "#000000",
    vibrantSecondary: "#999999",
    vibrantTertiary: "#bfbfbf",
    vibrantQuaternary: "#d9d9d9",
    glassPrimary: "#1a1a1a",
    glassSecondary: "#727272",
    glassTertiary: "#bfbfbf",
    glassQuaternary: "#d9d9d9",
  },
  fills: {
    primary: "rgba(120,120,120,0.2)",
    secondary: "rgba(120,120,128,0.16)",
    tertiary: "rgba(118,118,128,0.12)",
    quaternary: "rgba(116,116,128,0.08)",
    quinary: "rgba(0,0,0,0.02)",
    vibrantPrimary: "#cccccc",
    vibrantSecondary: "#e0e0e0",
    vibrantTertiary: "#ededed",
  },
  backgrounds: {
    primary: "#ffffff",
    secondary: "#f2f2f7",
    tertiary: "#ffffff",
    elevatedPrimary: "#ffffff",
    elevatedSecondary: "#f2f2f7",
    elevatedTertiary: "#ffffff",
    groupedPrimary: "#f2f2f7",
    groupedSecondary: "#ffffff",
    groupedTertiary: "#f2f2f7",
    groupedElevatedPrimary: "#f2f2f7",
    groupedElevatedSecondary: "#ffffff",
    groupedElevatedTertiary: "#f2f2f7",
  },
  separators: {
    opaque: "#c6c6c8",
    nonOpaque: "rgba(0,0,0,0.12)",
    vibrant: "#e6e6e6",
  },
  materials: {
    thick: "rgba(255,255,255,0.84)",
    regular: "rgba(255,255,255,0.6)",
    thin: "rgba(255,255,255,0.4)",
    ultrathin: "rgba(255,255,255,0.12)",
    alertOverlay: "rgba(41,41,58,0.23)",
    sheetOverlay: "rgba(0,0,0,0.2)",
    iPadSheetOverlay: "rgba(0,0,0,0.1618)",
    grabber: "#cfcfcf",
    popoverShadow: "0 10px 44px rgba(0,0,0,0.24), 0 0 0 0.5px rgba(0,0,0,0.08)",
    knobShadow: "0 6px 13px rgba(0,0,0,0.12), 0 0.5px 4px rgba(0,0,0,0.12)",
    segmentThumbBg: "#ffffff",
    segmentThumbShadow: "0 2px 12px rgba(0,0,0,0.08), 0 0 0 0.5px rgba(0,0,0,0.06)",
    cursor: "#007aff",
  },
};

export const IOS27_DARK: Ios27ColorSet = {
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
  grays: {
    gray: "#8e8e93",
    gray2: "#636366",
    gray3: "#48484a",
    gray4: "#3a3a3c",
    gray5: "#2c2c2e",
    gray6: "#1c1c1e",
  },
  labels: {
    primary: "#ffffff",
    secondary: "rgba(235,235,245,0.6)",
    tertiary: "rgba(235,235,245,0.3)",
    quaternary: "rgba(235,235,245,0.16)",
    quinary: "rgba(235,235,245,0.09)",
    vibrantPrimary: "#ffffff",
    vibrantSecondary: "#999999",
    vibrantTertiary: "#404040",
    vibrantQuaternary: "#262626",
    glassPrimary: "#ededed",
    glassSecondary: "#8a8a8a",
    glassTertiary: "#404040",
    glassQuaternary: "#262626",
  },
  fills: {
    primary: "rgba(120,120,128,0.36)",
    secondary: "rgba(120,120,128,0.32)",
    tertiary: "rgba(118,118,128,0.24)",
    quaternary: "rgba(118,118,128,0.18)",
    quinary: "rgba(118,118,128,0.02)",
    vibrantPrimary: "#333333",
    vibrantSecondary: "#1f1f1f",
    vibrantTertiary: "#121212",
  },
  backgrounds: {
    primary: "#000000",
    secondary: "#1c1c1e",
    tertiary: "#2c2c2e",
    elevatedPrimary: "#1c1c1e",
    elevatedSecondary: "#2c2c2e",
    elevatedTertiary: "#3a3a3c",
    groupedPrimary: "#000000",
    groupedSecondary: "#1c1c1e",
    groupedTertiary: "#2c2c2e",
    groupedElevatedPrimary: "#1c1c1e",
    groupedElevatedSecondary: "#2c2c2e",
    groupedElevatedTertiary: "#3a3a3c",
  },
  separators: {
    opaque: "#38383a",
    nonOpaque: "rgba(255,255,255,0.12)",
    vibrant: "#1a1a1a",
  },
  materials: {
    thick: "rgba(0,0,0,0.6)",
    regular: "rgba(0,0,0,0.41)",
    thin: "rgba(0,0,0,0.26)",
    ultrathin: "rgba(255,255,255,0.06)",
    alertOverlay: "rgba(18,18,18,0.56)",
    sheetOverlay: "rgba(0,0,0,0.48)",
    iPadSheetOverlay: "rgba(0,0,0,0.1618)",
    grabber: "rgba(255,255,255,0.28)",
    popoverShadow: "0 10px 44px rgba(0,0,0,0.52), 0 0 0 0.5px rgba(255,255,255,0.12)",
    knobShadow: "0 6px 13px rgba(0,0,0,0.24), 0 0.5px 4px rgba(0,0,0,0.2)",
    segmentThumbBg: "rgba(255,255,255,0.27)",
    segmentThumbShadow: "0 2px 12px rgba(0,0,0,0.24), 0 0 0 0.5px rgba(255,255,255,0.08)",
    cursor: "#0091ff",
  },
};

export function ios27Tokens(dark: boolean): Ios27ColorSet {
  return dark ? IOS27_DARK : IOS27_LIGHT;
}

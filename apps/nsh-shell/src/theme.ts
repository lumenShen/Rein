// 壳的设计 token 与度量。数值取自 docs/design/shell-ui-spec.md 与原型实现，
// 是 NSH 侧的唯一样式来源：NSH 没有 CSS 文件，样式只能通过 class / style 表达。
// 颜色按 colorScheme() 切换浅/深，不依赖 CSS 变量。

import { colorScheme } from "nsh";

export interface Palette {
  readonly label1: string;
  readonly label2: string;
  readonly label3: string;
  readonly label4: string;
  readonly fill1: string;
  readonly fill2: string;
  readonly fill3: string;
  readonly fill4: string;
  readonly fill5: string;
  readonly fillSel: string;
  readonly separator: string;
  readonly accent: string;
  readonly accentContrast: string;
  readonly accentSoft: string;
  readonly danger: string;
  readonly warning: string;
  readonly success: string;
  readonly dangerSoft: string;
  readonly warningSoft: string;
  readonly successSoft: string;
  readonly winBg: string;
  readonly sidebarBg: string;
  readonly listBg: string;
  readonly ctlBg: string;
  readonly ctlShadow: string;
  readonly gridLine: string;
  readonly gridLineStrong: string;
  readonly srcTimetable: string;
  readonly srcAgenda: string;
  readonly srcFitness: string;
  readonly srcNutrition: string;
  readonly iosAccent: string;
  readonly iosSel: string;
  readonly glassBg: string;
  readonly glassHairline: string;
  /** 玻璃描边：0 0 0 .5px + 描边色 */
  readonly hairlineShadow: string;
  readonly glassShadow: string;
  readonly glassKeyShadow: string;
  readonly iosBg: string;
  readonly composerShadow: string;
  readonly composerFocusShadow: string;
  readonly inspectorShadow: string;
  readonly hitMark: string;
  /** 选中行（强调色底）上的次级文字 */
  readonly onAccentMuted: string;
  readonly onAccentBadge: string;
}

const LIGHT: Palette = {
  label1: "rgba(0,0,0,0.85)",
  label2: "rgba(0,0,0,0.50)",
  label3: "rgba(0,0,0,0.25)",
  label4: "rgba(0,0,0,0.10)",
  fill1: "rgba(0,0,0,0.02)",
  fill2: "rgba(0,0,0,0.03)",
  fill3: "rgba(0,0,0,0.05)",
  fill4: "rgba(0,0,0,0.07)",
  fill5: "rgba(0,0,0,0.15)",
  fillSel: "rgba(0,0,0,0.11)",
  separator: "rgba(0,0,0,0.10)",
  accent: "#0078f0",
  accentContrast: "#ffffff",
  accentSoft: "rgba(0,120,240,0.12)",
  danger: "#f52f32",
  warning: "#ff8d28",
  success: "#26bf4d",
  dangerSoft: "rgba(245,47,50,0.12)",
  warningSoft: "rgba(255,141,40,0.14)",
  successSoft: "rgba(38,191,77,0.14)",
  winBg: "#ffffff",
  sidebarBg: "rgba(250,250,250,0.80)",
  listBg: "rgba(246,246,246,0.86)",
  ctlBg: "#ffffff",
  ctlShadow: "0 0 0 0.5px rgba(0,0,0,0.12), 0 1px 2px rgba(0,0,0,0.12)",
  gridLine: "rgba(0,0,0,0.08)",
  gridLineStrong: "rgba(0,0,0,0.14)",
  srcTimetable: "#0078f0",
  srcAgenda: "#6155f5",
  srcFitness: "#26bf4d",
  srcNutrition: "#ff8d28",
  iosAccent: "#0088ff",
  iosSel: "rgba(120,120,128,0.16)",
  glassBg: "rgba(248,248,248,0.72)",
  glassHairline: "rgba(0,0,0,0.10)",
  hairlineShadow: "0 0 0 0.5px rgba(0,0,0,0.10)",
  glassShadow: "0 0 0 0.5px rgba(0,0,0,0.10), 0 8px 15px rgba(0,0,0,0.06)",
  glassKeyShadow: "0 0 0 0.5px rgba(0,0,0,0.10), 0 8px 18px rgba(0,0,0,0.10)",
  iosBg: "linear-gradient(180deg,#eaf3ff 0%,#f4f6fb 38%,#fbf5ef 100%)",
  composerShadow: "0 0 0 0.5px rgba(0,0,0,0.14), 0 10px 26px rgba(0,0,0,0.14)",
  composerFocusShadow: "0 0 0 1.5px #0078f0, 0 10px 26px rgba(0,0,0,0.16)",
  inspectorShadow: "0 0 0 0.5px rgba(0,0,0,0.18), 0 14px 38px rgba(0,0,0,0.26)",
  hitMark: "rgba(255,141,40,0.40)",
  onAccentMuted: "rgba(255,255,255,0.82)",
  onAccentBadge: "rgba(255,255,255,0.22)",
};

const DARK: Palette = {
  label1: "rgba(255,255,255,0.96)",
  label2: "rgba(255,255,255,0.55)",
  label3: "rgba(255,255,255,0.25)",
  label4: "rgba(255,255,255,0.10)",
  fill1: "rgba(255,255,255,0.02)",
  fill2: "rgba(255,255,255,0.03)",
  fill3: "rgba(255,255,255,0.05)",
  fill4: "rgba(255,255,255,0.08)",
  fill5: "rgba(255,255,255,0.14)",
  fillSel: "rgba(255,255,255,0.11)",
  separator: "rgba(255,255,255,0.10)",
  accent: "#0a99ff",
  accentContrast: "#ffffff",
  accentSoft: "rgba(10,153,255,0.20)",
  danger: "#ff4245",
  warning: "#ff9230",
  success: "#30d158",
  dangerSoft: "rgba(255,66,69,0.18)",
  warningSoft: "rgba(255,146,48,0.18)",
  successSoft: "rgba(48,209,88,0.18)",
  winBg: "#1e1e1e",
  sidebarBg: "rgba(12,12,12,0.85)",
  listBg: "rgba(22,22,22,0.86)",
  ctlBg: "#2c2c2c",
  ctlShadow: "0 0 0 0.5px rgba(255,255,255,0.10), 0 1px 2px rgba(0,0,0,0.4)",
  gridLine: "rgba(255,255,255,0.08)",
  gridLineStrong: "rgba(255,255,255,0.14)",
  srcTimetable: "#0a99ff",
  srcAgenda: "#7163ff",
  srcFitness: "#30d158",
  srcNutrition: "#ff9230",
  iosAccent: "#0091ff",
  iosSel: "rgba(153,153,153,0.24)",
  glassBg: "rgba(44,44,46,0.72)",
  glassHairline: "rgba(255,255,255,0.12)",
  hairlineShadow: "0 0 0 0.5px rgba(255,255,255,0.12)",
  glassShadow: "0 0 0 0.5px rgba(0,0,0,0.5), 0 8px 15px rgba(0,0,0,0.32)",
  glassKeyShadow: "0 0 0 0.5px rgba(0,0,0,0.5), 0 8px 18px rgba(0,0,0,0.40)",
  iosBg: "linear-gradient(180deg,#16233b 0%,#1a1d27 40%,#231f1c 100%)",
  composerShadow: "0 0 0 0.5px rgba(255,255,255,0.16), 0 10px 26px rgba(0,0,0,0.50)",
  composerFocusShadow: "0 0 0 1.5px #0a99ff, 0 10px 26px rgba(0,0,0,0.55)",
  inspectorShadow: "0 0 0 0.5px rgba(255,255,255,0.14), 0 14px 38px rgba(0,0,0,0.55)",
  hitMark: "rgba(255,146,48,0.40)",
  onAccentMuted: "rgba(255,255,255,0.82)",
  onAccentBadge: "rgba(255,255,255,0.22)",
};

/** 当前外观下的调色板；在渲染中读取即可随系统浅/深色切换。 */
export function palette(): Palette {
  return colorScheme() === "dark" ? DARK : LIGHT;
}

/** 窗口窄于该宽度切到手机悬浮式布局（原型的 @container shell 断点）。 */
export const NARROW_BREAK = 820;

export const METRICS = {
  railW: 216,
  railCollapsedW: 64,
  listW: 300,
  headH: 52,
  rowH: 32,
  radiusRow: 8,
  radiusCtl: 6,
  radiusWin: 12,
  radiusCard: 10,
  hourH: 56,
  timeCol: 64,
  timeColNarrow: 52,
  tbBtnH: 30,
  tbBtnMinW: 30,
  tbIcon: 15,
  tbFont: 12,
  searchH: 30,
  searchRadius: 8,
  segPad: 2,
  segRadius: 8,
  segBtnH: 24,
  segBtnRadius: 6,
  statusBarH: 44,
  navKey: 48,
  navKeyRadius: 24,
  tabMainH: 62,
  tabMainRadius: 31,
  tabH: 54,
  tabRadius: 27,
  tabIcon: 24,
  tabFont: 10,
  tabKey: 62,
  tabGap: 8,
  tabMarginX: 12,
  /** Tab Bar 占用的总高度：上内边距 8 + 主胶囊 62 + 下内边距 10 */
  tabBarH: 80,
  rowMinHNarrow: 52,
  rowRadiusNarrow: 16,
  sheetRadius: 26,
  msgRadius: 18,
  msgRadiusNarrow: 20,
  msgMaxW: 580,
  composerRadius: 26,
  composerRadiusNarrow: 30,
  composerInputH: 34,
  composerInputHNarrow: 44,
  composerBtn: 36,
  composerBtnNarrow: 44,
  moreW: 240,
  moreRadius: 26,
  morePad: 6,
  moreRowH: 52,
  moreRowRadius: 20,
  moreIcon: 22,
  moreFont: 15,
  inspectorW: 340,
} as const;

export const SOURCE_LABEL: Record<string, string> = {
  "rein.timetable": "课表",
  "rein.agenda": "日程",
  "rein.fitness": "健身",
  "rein.nutrition": "营养",
};

/** 日程块的来源色；未知来源退到强调色。 */
export function sourceColor(sourceId: string, colors: Palette): string {
  switch (sourceId) {
    case "rein.timetable":
      return colors.srcTimetable;
    case "rein.agenda":
      return colors.srcAgenda;
    case "rein.fitness":
      return colors.srcFitness;
    case "rein.nutrition":
      return colors.srcNutrition;
    default:
      return colors.accent;
  }
}

/** 给 #rrggbb 颜色加透明度，用于原型里 color-mix(in srgb, c N%, transparent) 的场合。 */
export function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const r = Number.parseInt(value.slice(0, 2), 16);
  const g = Number.parseInt(value.slice(2, 4), 16);
  const b = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

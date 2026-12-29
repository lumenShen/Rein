// 壳的设计 token 与度量。数值取自 docs/design/shell-ui-spec.md 与原型实现，
// 是 NSH 侧的唯一样式来源：NSH 没有 CSS 文件，样式只能通过 class / style 表达。
// 颜色按 colorScheme() 切换浅/深，不依赖 CSS 变量。

import { colorScheme } from "nsh";
import type { ViewStyle } from "nsh";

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
  /**
   * 语义色：可作填充 / 图标 / 描边（图示非文本对比度 ≥ 3:1）。
   *
   * 蓝底压深到白字也达 AA：以前用亮蓝 `#0078f0` + 近黑字虽然公式能过线，但饱和蓝亮度低，
   * 黑字压上去人眼发闷发糊；现在压深一档配白字 `accentContrast`。
   */
  readonly accent: string;
  /** 压在 `accent` 实底上的**白字**（两套明暗均 ≥ 4.5:1）。其余三种语义实底仍是深墨 `*Contrast`。 */
  readonly accentContrast: string;
  readonly accentSoft: string;
  readonly danger: string;
  readonly warning: string;
  readonly success: string;
  readonly dangerSoft: string;
  readonly warningSoft: string;
  readonly successSoft: string;
  /**
   * **文字专用**语义色：在 winBg / glassSolid / sheetBg / ctlBg 与自身 `*Soft` 底上
   * 都 ≥ 4.5:1（`tests/palette-contrast.test.mjs` 守门）。`<Text style={{ color }}>` 用它们；
   * 填充 / 图标 / 描边继续用上面的 `accent / danger / warning / success`。
   * 浅色下原色当小字只有 2.06–4.25:1，深色下 `danger` on `dangerSoft` 3.95、`accent` on
   * `accentSoft` 4.15——所以文字必须走这一组更深 / 更亮的值。
   */
  readonly accentText: string;
  readonly dangerText: string;
  readonly warningText: string;
  readonly successText: string;
  /** 品牌 / 头像渐变：两端都深到白字 ≥ 4.8:1（浅 / 深同策略，不再硬编码浅天蓝渐变）。 */
  readonly brandGrad: string;
  readonly avatarGrad: string;
  /** 压在品牌 / 头像渐变上的文字色（两套渐变下白字均 ≥ 4.8:1）。 */
  readonly onBrand: string;
  /** 地图瓦片加载前的页面底色（与 OpenFreeMap liberty / dark 样式底接近，避免白闪）。 */
  readonly mapBg: string;
  /** 压在 `danger / warning / success` 实底上的文字色（深墨字，与 `accentContrast` 的白字区分）。 */
  readonly dangerContrast: string;
  readonly warningContrast: string;
  readonly successContrast: string;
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
  /** 番茄钟专注记录（`rein.focus`）的来源色：与课表/日程/运动/营养都区分开。 */
  readonly srcFocus: string;
  /**
   * 心率区间第五档（极限）的颜色。
   *
   * 前四档直接用 accent / success / warning / danger；v3 调色板里没有紫色，
   * 而 v2 的五档区间条（蓝 → 绿 → 橙 → 红 → 紫）少一档就分不出「无氧」与「极限」。
   * 这枚令牌只给心率区间条用。
   */
  readonly hrPeak: string;
  readonly iosAccent: string;
  readonly iosSel: string;
  readonly glassBg: string;
  /**
   * 低档位（不透明）的玻璃底。
   *
   * 没有背景模糊时，半透明的 `glassBg` 压在高对比内容上就是一层脏灰；
   * 低档位要的是「一块实色卡片」。这个值是按 `glassBg` 叠在窗口渐变上
   * 得到的等效实色取的，换底色时请一起调。
   */
  readonly glassSolid: string;
  readonly glassHairline: string;
  /** 玻璃描边：0 0 0 .5px + 描边色 */
  readonly hairlineShadow: string;
  readonly glassShadow: string;
  readonly glassKeyShadow: string;
  readonly sheetBg: string;
  /** 抽屉的层级投影（一层发丝描边 + 一层大范围柔影）。 */
  readonly sheetShadow: string;
  /** 抽屉顶部拖动条的把手色。 */
  readonly sheetGrabber: string;
  /** Sheet / 弹层背后的遮罩色：随浅 / 深色走（以前各处硬编码 rgba(0,0,0,0.28)）。 */
  readonly sheetScrim: string;
  readonly appBg: string;
  /** `appBg` 渐变的顶端色标：窄屏顶部滚动边缘效果（悬浮顶栏下沿的渐隐）取这个值。 */
  readonly appBgStart: string;
  readonly appBgEnd: string;
  /**
   * 桌面窗口底：手机那套渐变的桌面版。
   *
   * 为什么不是同一个字符串：手机窗口窄、内容面被玻璃条切成小块，`appBg` 的
   * 起伏已经够用；同一串色标平铺到 1280 宽、800 高的窗口上几乎看不出方向，
   * 等于没落地。这里保持同一组色相与同一方向，只把跨度拉开一档。
   */
  readonly deskBg: string;
  readonly contentBg: string;
  /**
   * 页面级面板（时间轴 / 周列 / 月格 / 四象限卡）：一张不透明的「纸」。
   *
   * 刻意不做半透明：面板高度是**内容高度**（时间轴可达 1000px 以上，而且会被
   * 滚动裁切），任何铺在它上面的渐变都会被拉成看不见的一整条；而把它调成半透明，
   * 网格线又会跟着底下的渐变一起发灰。渐变留给画布与页面留白。
   */
  readonly panelBg: string;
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
  // 文字层级必须过 WCAG AA（正文 4.5:1）。原来 0.50 / 0.25 在白底上只有
  // 3.95:1 和 1.83:1 —— 「没有事项」「还有 N 项」这类提示文字是内容不是装饰，
  // 必须可读。现在 0.62 / 0.55 分别是 6.14:1 与 4.76:1，同时保持 label2 > label3 的层级。
  label2: "rgba(0,0,0,0.62)",
  label3: "rgba(0,0,0,0.55)",
  label4: "rgba(0,0,0,0.10)",
  fill1: "rgba(0,0,0,0.02)",
  fill2: "rgba(0,0,0,0.03)",
  fill3: "rgba(0,0,0,0.05)",
  fill4: "rgba(0,0,0,0.07)",
  fill5: "rgba(0,0,0,0.15)",
  fillSel: "rgba(0,0,0,0.11)",
  separator: "rgba(0,0,0,0.10)",
  // 深一档的蓝：白字 5.57:1（AA），压在白底上 5.57:1、glassSolid 5.10:1、sheetBg 4.98:1。
  accent: "#0066cc",
  accentContrast: "#ffffff",
  accentSoft: "rgba(0,102,204,0.12)",
  danger: "#f52f32",
  warning: "#ff8d28",
  success: "#26bf4d",
  dangerSoft: "rgba(245,47,50,0.12)",
  warningSoft: "rgba(255,141,40,0.14)",
  successSoft: "rgba(38,191,77,0.14)",
  accentText: "#0059b8",
  dangerText: "#b31317",
  warningText: "#8f4a00",
  successText: "#0d6e2d",
  dangerContrast: "#05080d",
  warningContrast: "#05080d",
  successContrast: "#05080d",
  brandGrad: "linear-gradient(160deg,#0062c8 0%,#00448f 100%)",
  avatarGrad: "linear-gradient(160deg,#0066d6 0%,#004a98 100%)",
  onBrand: "#ffffff",
  mapBg: "#eef1f4",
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
  srcFocus: "#00a3a3",
  hrPeak: "#a855f7",
  iosAccent: "#0088ff",
  iosSel: "rgba(120,120,128,0.16)",
  glassBg: "rgba(248,248,248,0.72)",
  glassSolid: "#f4f5f7",
  glassHairline: "rgba(0,0,0,0.10)",
  hairlineShadow: "0 0 0 0.5px rgba(0,0,0,0.10)",
  glassShadow: "0 0 0 0.5px rgba(0,0,0,0.10), 0 8px 15px rgba(0,0,0,0.06)",
  glassKeyShadow: "0 0 0 0.5px rgba(0,0,0,0.10), 0 8px 18px rgba(0,0,0,0.10)",
  sheetBg: "#f2f2f4",
  sheetShadow: "0 0 0 0.5px rgba(0,0,0,0.06), 0 10px 30px rgba(0,0,0,0.16), 0 2px 6px rgba(0,0,0,0.06)",
  sheetGrabber: "rgba(0,0,0,0.20)",
  sheetScrim: "rgba(0,0,0,0.28)",
  appBg: "linear-gradient(180deg,#f5f6fa 0%,#f2f2f7 100%)",
  /** 窄屏背景的顶端色标：悬浮顶栏下沿的内容渐隐从这里起（与 `appBg` 顶色一致，对齐 iOS 27 System Gray 6）。 */
  appBgStart: "#f5f6fa",
  /** 窄屏背景的最后一个色标：底部渐隐用它收口，否则玻璃条底下会露出内容。 */
  appBgEnd: "#f2f2f7",
  deskBg: "linear-gradient(180deg,#e8f3ff 0%,#f8fbfd 52%,#fdf8f1 100%)",
  /**
   * 内容列的底色：半透明的中性面，叠在 `appBg` 之上。
   *
   * 桌面三栏是同一块渐变画布上的三层材质（侧栏 / 列表 / 内容），内容列用一层
   * 半透明白把渐变压到「看得到但不抢戏」的强度：整块渐变全强度铺在 1280 宽的
   * 工作窗口上会显脏，而完全不铺又让渐变只剩边缘一条。
   */
  contentBg: "rgba(255,255,255,0.10)",
  panelBg: "#ffffff",
  composerShadow: "0 0 0 0.5px rgba(0,0,0,0.14), 0 10px 26px rgba(0,0,0,0.14)",
  composerFocusShadow: "0 0 0 1.5px #0066cc, 0 10px 26px rgba(0,0,0,0.16)",
  inspectorShadow: "0 0 0 0.5px rgba(0,0,0,0.18), 0 14px 38px rgba(0,0,0,0.26)",
  hitMark: "rgba(255,141,40,0.40)",
  // 选中蓝底上的次级白字：92% 白压在 #0066cc 上 4.97:1（AA）。
  onAccentMuted: "rgba(255,255,255,0.92)",
  onAccentBadge: "rgba(255,255,255,0.22)",
};

const DARK: Palette = {
  label1: "rgba(255,255,255,0.96)",
  label2: "rgba(255,255,255,0.55)",
  // 提升到 0.50：0.47 只在 winBg #1e1e1e（4.70:1）上过 AA，压在高一档的深色材质上
  // 会掉到 4.5 以下——glassSolid #2b2b2f 4.37、sheetBg #28282c 4.43、ctlBg #2c2c2c 4.32、
  // glassBg 叠画布渐变 4.43–4.44。0.50 在全部深色表面上 ≥ 4.72:1（tests/palette-contrast 守）。
  label3: "rgba(255,255,255,0.50)",
  label4: "rgba(255,255,255,0.10)",
  fill1: "rgba(255,255,255,0.02)",
  fill2: "rgba(255,255,255,0.03)",
  fill3: "rgba(255,255,255,0.05)",
  fill4: "rgba(255,255,255,0.08)",
  fill5: "rgba(255,255,255,0.14)",
  fillSel: "rgba(255,255,255,0.11)",
  separator: "rgba(255,255,255,0.10)",
  // 深色模式同样用白字：压深到 #0b74de 后白字 4.60:1（AA），在 #2c2c2c 材质上仍 ≥ 3:1。
  accent: "#0b74de",
  accentContrast: "#ffffff",
  accentSoft: "rgba(11,116,222,0.20)",
  danger: "#ff4245",
  warning: "#ff9230",
  success: "#30d158",
  dangerSoft: "rgba(255,66,69,0.18)",
  warningSoft: "rgba(255,146,48,0.18)",
  successSoft: "rgba(48,209,88,0.18)",
  accentText: "#5cb8ff",
  dangerText: "#ff8588",
  warningText: "#ffa24a",
  successText: "#40d866",
  dangerContrast: "#05080d",
  warningContrast: "#05080d",
  successContrast: "#05080d",
  brandGrad: "linear-gradient(160deg,#0070dd 0%,#004a98 100%)",
  avatarGrad: "linear-gradient(160deg,#0070dd 0%,#004c9e 100%)",
  onBrand: "#ffffff",
  mapBg: "#20242b",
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
  srcFocus: "#2fd4d4",
  hrPeak: "#bf6bff",
  iosAccent: "#0091ff",
  iosSel: "rgba(153,153,153,0.24)",
  glassBg: "rgba(44,44,46,0.72)",
  glassSolid: "#2b2b2f",
  glassHairline: "rgba(255,255,255,0.12)",
  hairlineShadow: "0 0 0 0.5px rgba(255,255,255,0.12)",
  glassShadow: "0 0 0 0.5px rgba(0,0,0,0.5), 0 8px 15px rgba(0,0,0,0.32)",
  glassKeyShadow: "0 0 0 0.5px rgba(0,0,0,0.5), 0 8px 18px rgba(0,0,0,0.40)",
  sheetBg: "#28282c",
  sheetShadow: "0 0 0 0.5px rgba(255,255,255,0.10), 0 10px 30px rgba(0,0,0,0.60), 0 2px 6px rgba(0,0,0,0.40)",
  sheetGrabber: "rgba(255,255,255,0.26)",
  sheetScrim: "rgba(0,0,0,0.46)",
  appBg: "linear-gradient(180deg,#0a0a0c 0%,#000000 100%)",
  appBgStart: "#0a0a0c",
  appBgEnd: "#000000",
  deskBg: "linear-gradient(180deg,#161f2c 0%,#1a1a1c 52%,#201d19 100%)",
  contentBg: "rgba(30,30,30,0.20)",
  panelBg: "#1e1e1e",
  composerShadow: "0 0 0 0.5px rgba(255,255,255,0.16), 0 10px 26px rgba(0,0,0,0.50)",
  composerFocusShadow: "0 0 0 1.5px #0b74de, 0 10px 26px rgba(0,0,0,0.55)",
  inspectorShadow: "0 0 0 0.5px rgba(255,255,255,0.14), 0 14px 38px rgba(0,0,0,0.55)",
  hitMark: "rgba(255,146,48,0.40)",
  // 深色 accent 较深，次级白字用纯白才达 4.60:1（半透明白会跌破 4.5）。
  onAccentMuted: "#ffffff",
  onAccentBadge: "rgba(255,255,255,0.22)",
};

/** 当前外观下的调色板；在渲染中读取即可随系统浅/深色切换。 */
export function palette(): Palette {
  return colorScheme() === "dark" ? DARK : LIGHT;
}

/**
 * 输入框主题配色：显式提供正文、占位符、光标与选区色。
 * Android `EditText` 未传 `placeholderColor` 时会落回默认深色提示字（暗色主题下变成黑字），
 * 统一走此函数可确保所有平台的文本框严格跟随主题。
 */
/** 番茄钟阶段色：语义与历史数据解耦，白字压在 solid 上全部过 AA。 */
export type TimerToneKey = "focus" | "short" | "long" | "pause" | "idle";

export interface TimerTone {
  /** 环、进度与主按钮实底（可压白字）。 */
  readonly solid: string;
  /** 实底上的前景文字。 */
  readonly onSolid: string;
  /** 小号阶段文字（在面板/soft 底上对比达标）。 */
  readonly ink: string;
  /** 当前颗/阶段浅底。 */
  readonly soft: string;
  /** 大卡片背景的极轻着色。 */
  readonly softer: string;
  /** 环形轨道、边框与进度上的强调色。 */
  readonly line: string;
  readonly ring: string;
}

const TIMER_TONES: Record<"light" | "dark", Record<TimerToneKey, TimerTone>> = {
  light: {
    focus: {
      solid: "#0b6fe8",
      onSolid: "#ffffff",
      ink: "#0a63ce",
      soft: "rgba(11,111,232,0.11)",
      softer: "rgba(11,111,232,0.055)",
      line: "#0b6fe8",
      ring: "rgba(11,111,232,0.24)",
    },
    short: {
      solid: "#0f7b5a",
      onSolid: "#ffffff",
      ink: "#0b6e52",
      soft: "rgba(15,123,90,0.11)",
      softer: "rgba(15,123,90,0.055)",
      line: "#0f7b5a",
      ring: "rgba(15,123,90,0.24)",
    },
    long: {
      solid: "#0b6e7d",
      onSolid: "#ffffff",
      ink: "#0a5f6c",
      soft: "rgba(11,110,125,0.11)",
      softer: "rgba(11,110,125,0.055)",
      line: "#0b6e7d",
      ring: "rgba(11,110,125,0.24)",
    },
    pause: {
      solid: "#a84a07",
      onSolid: "#ffffff",
      ink: "#92400e",
      soft: "rgba(217,119,6,0.12)",
      softer: "rgba(217,119,6,0.06)",
      line: "#d97706",
      ring: "rgba(217,119,6,0.28)",
    },
    idle: {
      solid: "#64748b",
      onSolid: "#ffffff",
      ink: "#475569",
      soft: "rgba(100,116,139,0.10)",
      softer: "rgba(100,116,139,0.055)",
      line: "#64748b",
      ring: "rgba(100,116,139,0.24)",
    },
  },
  dark: {
    focus: {
      solid: "#1a6ed8",
      onSolid: "#ffffff",
      ink: "#84c2ff",
      soft: "rgba(98,176,255,0.14)",
      softer: "rgba(98,176,255,0.075)",
      line: "#62b0ff",
      ring: "rgba(98,176,255,0.34)",
    },
    short: {
      solid: "#13845e",
      onSolid: "#ffffff",
      ink: "#6fe0b0",
      soft: "rgba(69,211,154,0.13)",
      softer: "rgba(69,211,154,0.07)",
      line: "#45d39a",
      ring: "rgba(69,211,154,0.32)",
    },
    long: {
      solid: "#107583",
      onSolid: "#ffffff",
      ink: "#79dfe9",
      soft: "rgba(79,209,222,0.13)",
      softer: "rgba(79,209,222,0.07)",
      line: "#4fd1de",
      ring: "rgba(79,209,222,0.32)",
    },
    pause: {
      solid: "#a65410",
      onSolid: "#ffffff",
      ink: "#ffc47d",
      soft: "rgba(255,180,84,0.14)",
      softer: "rgba(255,180,84,0.075)",
      line: "#ffb454",
      ring: "rgba(255,180,84,0.34)",
    },
    idle: {
      solid: "#64748b",
      onSolid: "#ffffff",
      ink: "#cbd5e1",
      soft: "rgba(148,163,184,0.12)",
      softer: "rgba(148,163,184,0.065)",
      line: "#94a3b8",
      ring: "rgba(148,163,184,0.24)",
    },
  },
};

export function timerTone(key: TimerToneKey): TimerTone {
  return TIMER_TONES[colorScheme() === "dark" ? "dark" : "light"][key];
}

/** 沉浸层是固定深色画布：不跟随浅色模式退回深字，始终取深底上达标的阶段色。 */
export function timerToneDark(key: TimerToneKey): TimerTone {
  return TIMER_TONES.dark[key];
}

export function inputThemeColors(surface: "solid" | "glass" = "solid", narrow = false) {
  const c = palette();
  return {
    color: c.label1,
    placeholderColor: surface === "glass" ? c.label2 : c.label3,
    caretColor: narrow ? c.iosAccent : c.accent,
    selectionColor: c.accentSoft,
  } as const;
}

/**
 * 键盘焦点环（HIG 无障碍：用键盘 / 辅助技术导航时，当前焦点必须看得见）。
 *
 * 走 `outline` 而不是 `boxShadow`：不覆盖控件自己的投影与玻璃层级投影，
 * 2pt 实线 + 2pt 间距，在浅 / 深与玻璃面上都用强调色保持对比度。
 * 用法：可交互的 `<View role="button">` / `<GlassSurface>` 传
 * `focusVisibleStyle={focusRing()}`——只在键盘把焦点移上来时出现，
 * 指针点击不会留下一个环。
 */
/**
 * 正文卡片的统一描边 / 投影。
 *
 * 浅色模式在 0.5px 发丝描边外加一层极轻的环境影，让纸面从页面渐变上浮起；
 * 深色模式只留发丝描边，避免黑底上叠影发脏。所有正文卡片共用这一条，不再各自写颜色。
 */
export function cardOutline(): string {
  const c = palette();
  return colorScheme() === "dark"
    ? `0 0 0 0.5px ${c.separator}`
    : `0 0 0 0.5px ${c.separator}, 0 2px 8px rgba(0,0,0,0.03)`;
}

export function focusRing(): ViewStyle {
  const c = palette();
  return {
    outlineWidth: 2,
    outlineColor: c.accent,
    outlineStyle: "solid",
    outlineOffset: 2,
  };
}

/** 窗口窄于该宽度切到手机悬浮式布局（原型的 @container shell 断点）。 */
export const NARROW_BREAK = 820;

/**
 * 对齐线：贴窗口左右边的一次性外边距。
 *
 * 以前这些值散在各处（Tab Bar 12、页面内容 16、常驻输入区 12、桌面内容 20），
 * 于是卡片左边缘、按钮左边缘和导航左边缘互相差 2–4px——单个看都居中，
 * 摆在一起就是「整块 UI 歪了」。这里收成两个值，谁贴边谁用它。
 */
const GUTTER_NARROW = 16;
const GUTTER_WIDE = 20;

export const METRICS = {
  railW: 216,
  railCollapsedW: 64,
  listW: 300,
  /** 番茄钟左二栏「安排专注」常驻面板宽：控件密度高于普通列表，单独一档。 */
  planPaneW: 380,
  headH: 52,
  rowH: 32,
  radiusRow: 8,
  radiusCtl: 6,
  radiusWin: 12,
  radiusCard: 10,
  /** 窄屏内容卡片圆角（Agenda 周条 / 月格 / 时间轴等）。 */
  cardRadiusNarrow: 16,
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
  statusBarH: 54,
  /**
   * 对齐线（窄屏）：页面内容、悬浮工具栏、Tab Bar、常驻输入区、底部悬浮行共用。
   * 底部导航的左右边必须落在卡片竖线上，否则底栏看起来像浮在别处。
   */
  gutterNarrow: GUTTER_NARROW,
  /** 对齐线（桌面三栏的内容列）。 */
  gutter: GUTTER_WIDE,
  /**
   * 卡片内边距：卡片里的图标与文字都从这条线起排。
   * 图标框宽 = cardIconBox，右邻文本因此落在同一条竖线上。
   */
  cardPadNarrow: 16,
  cardPad: 16,
  /** 页面内相邻正文卡片之间的间距（与卡片内外边距同一套节奏）。 */
  cardGapNarrow: 12,
  cardGap: 14,
  cardIconBox: 20,
  /**
   * 48pt 的旧导航键尺寸：窄屏顶栏已全部改用下面的 narrowKey(38)。
   * 仍被「设置页卡片里的分段选择器」当玻璃胶囊的高度用，别再往新顶栏上套。
   */
  navKey: 48,
  navKeyRadius: 24,
  /**
   * 窄屏导航键（44pt）：1:1 对照 `Apple iOS 27 UI Kit.sketch` · `Toolbars / Buttons / 44pt`。
   * 所有页面的窄屏顶栏单键均为 44×44 液态玻璃圆键，多中性键自动合成为 44pt 高水平玻璃胶囊组，
   * 主操作采用蓝色染色玻璃 Prominent 圆键，返回胶囊同高 44pt。
   */
  narrowKey: 44,
  narrowKeyRadius: 22,
  /**
   * 窄屏内容区顶部让位：悬浮工具栏行（上内边距 6 + 导航键 44 + 下内边距 6）+ 2pt 呼吸间距 = 58pt。
   * 状态栏那一条由壳在最顶上统一让出，这里不再重复。
   */
  narrowHeadH: 58,
  /** 窄屏底部悬浮的周期切换行高度；壳按它让出内容区底部内边距。 */
  periodBarH: 44,
  periodBarRadius: 22,
  /** 底部悬浮的任务返回胶囊高度与圆角（与 Tab Bar / 周期切换共用对齐线）。 */
  taskFloatH: 54,
  taskFloatRadius: 27,
  tabMainH: 62,
  tabMainRadius: 31,
  tabH: 54,
  tabRadius: 27,
  tabIcon: 20,
  tabFont: 10,
  tabKey: 62,
  tabGap: 8,
  /** Tab Bar 的左右边距：就是对齐线，和卡片左边缘同一条竖线。 */
  tabMarginX: GUTTER_NARROW,
  /** Tab Bar 占用的总高度：上内边距 8 + 主胶囊 62 + 下内边距 10 */
  tabBarH: 80,
  rowMinHNarrow: 52,
  rowRadiusNarrow: 16,
  /** 桌面 Sheet 面板宽度（ItemSheet / 课表 / 模型选择 / 专注计划统一）。 */
  sheetWidth: 420,
  sheetRadius: 26,
  msgRadius: 18,
  msgRadiusNarrow: 20,
  msgMaxW: 580,
  composerRadius: 26,
  composerRadiusNarrow: 31,
  composerExpandedRadius: 22,
  composerExpandedRadiusNarrow: 24,
  composerCollapsedH: 52,
  composerInputH: 36,
  composerInputHNarrow: 44,
  composerExpandedInputH: 72,
  composerExpandedInputHNarrow: 76,
  composerBtn: 36,
  composerBtnNarrow: 44,
  /**
   * 窄屏默认折叠态输入条的估算高度：与底部导航栏主胶囊等高（62pt）。
   * 展开后真实高度由 AiDock 的 onLayout 实时回传给 AppShell；这里只给初始布局与
   * 日程浏览跳转器一个一致的起点。
   */
  composerDockHNarrow: 62,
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
  // 手工创建。服务端的缺省来源是 `rein.timetable`，壳新建时会显式覆盖成这个，
  // 否则用户自己建的日程会显示成"来源 课表"。
  "rein.manual": "手动",
  "rein.timetable": "课表",
  "rein.agenda": "日程",
  "rein.fitness": "训练",
  "rein.nutrition": "营养",
  // 番茄钟完成/中止专注时服务端写进日程流的记录。不标成「日程」或「课表」：
  // 用户要能一眼看出这段时间是被番茄钟占用的，而不是自己排的计划。
  "rein.focus": "专注",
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
    case "rein.focus":
      return colors.srcFocus;
    default:
      return colors.accent;
  }
}

/**
 * 给颜色加透明度，用于原型里 color-mix(in srgb, c N%, transparent) 的场合。
 *
 * 同时接受 `#rgb` / `#rrggbb` 与 `rgb()` / `rgba()`：调色板里的中性色（`label2` 等）
 * 本身就是 `rgba(...)` 字符串，只按十六进制解析会算出 `rgba(NaN,…)`，那条样式会被
 * 整条丢弃——四象限第四档的底色就是这么消失的。
 */
export function withAlpha(color: string, alpha: number): string {
  const value = color.trim();
  const functional = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(value);
  if (functional) {
    return `rgba(${functional[1]},${functional[2]},${functional[3]},${alpha})`;
  }
  const raw = value.replace("#", "");
  const hex = raw.length === 3 ? raw.split("").map((part) => part + part).join("") : raw;
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/*
 * 玻璃材质不再由这里给出。
 *
 * 旧的 `glassBlur(radius)` 只回答「模糊开不开」，而 Android 的判断又被写死在
 * 一个按平台的三元表达式里；后来的「画面档位 / 分辨率除数」需要连底色、光泽一起
 * 变，单靠一个布尔已经不够。现在统一走 `./lib/glass`（纯函数）+
 * `./lib/glassRuntime`（信号 / 持久化 / 降级），组件里写：
 *
 *   import { glass } from "../lib/glassRuntime";
 *   <View style={{ ...glass("key"), height: 48 }} />
 *
 * 读取 `glass()` 会顺带订阅 `glassQuality()` / `colorScheme()`，设置页改档位时
 * 所有玻璃表面一起重画。
 */

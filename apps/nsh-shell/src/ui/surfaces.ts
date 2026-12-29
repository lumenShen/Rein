// 通用「表面（Surface）」配方：卡片、面板、抽屉与玻璃浮层。
//
// 这里是全仓**唯一**允许定义卡片 / 输入框 / 抽屉把手样式的地方。
// 新增页面请 import，不要再各写一份 `cardStyle`——历史上 13 个页面各抄一份，
// 内边距从 12 漂到 16、字体栈还出现了两份不一致的字面量。
// 由 `scripts/check-modularity.mjs` 的 R2 规则守门。

import type { ViewStyle } from "nsh";
import { glass } from "../lib/glassRuntime";
import { cardOutline, METRICS, palette } from "../theme";
import { IOS27_METRICS } from "./ios27/metrics.ts";
import { MACOS27_METRICS } from "./macos27/metrics.ts";

/**
 * 原型 `--font-mono`：Windows 落到 Cascadia Mono，其余平台回退系统等宽。
 *
 * 注意全仓只应有这一份字面量：此前 `pages/agenda/shared.tsx` 用的是
 * `"SF Mono, Cascadia Mono, Consolas, monospace"`（没了 `ui-monospace`、多了引号差异），
 * 同一台机器上日程页和设置页的等宽字看起来不一样。
 */
export const MONO_FONT = '"SF Mono", ui-monospace, "Cascadia Mono", "Noto Sans Mono", monospace';

/**
 * `.rein-card`：内容卡片。
 *
 * 桌面是淡填充纸面 + 0.5px 发丝描边；窄窗口换成标准玻璃材质（`glass("panel")`）。
 * 刻意只接受 `narrow` 一个入参：卡片内边距与圆角全部来自 `METRICS`，
 * 不允许调用方再补 `padding` 覆盖。
 */
export function cardStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        padding: METRICS.cardPadNarrow,
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        padding: METRICS.cardPad,
        borderRadius: METRICS.radiusCard,
        backgroundColor: c.panelBg,
        boxShadow: cardOutline(),
      };
}

/**
 * 抽屉 / 面板内部的**内嵌小卡片**：12 内边距、14 圆角、纸面 + 0.5px 发丝描边。
 *
 * 与 {@link cardStyle} 是两级，别混用：
 * - `cardStyle(narrow)` 是**页面级**卡片，内边距走 `METRICS` 两档、窄屏换玻璃；
 * - `insetCard()` 只用于已经处在抽屉/面板内部的次级分组，尺寸固定、不随 `narrow` 变。
 *
 * 此前 `fitness/CalculatorBoard` 与 `run/RunToolsSheet` 各写了一份一模一样的实现。
 */
export function insetCard(options?: { readonly gap?: number }): ViewStyle {
  const c = palette();
  const base: ViewStyle = {
    padding: 12,
    borderRadius: 14,
    backgroundColor: c.panelBg,
    boxShadow: `0 0 0 0.5px ${c.separator}`,
  };
  return options?.gap === undefined ? base : { ...base, gap: options.gap };
}

/**
 * 抽屉的材质：纯色淡灰底 + 层级投影（**不带** `backdropFilter`）。
 *
 * 抽屉是浮层里最"重"的一层：它压在内容之上、需要读得清，所以刻意不做玻璃。
 * 玻璃只给顶栏与底部浮窗（见 `floating()` 的使用方）。
 */
export function sheetSurface(): ViewStyle {
  const c = palette();
  return {
    backgroundColor: c.sheetBg,
    boxShadow: c.sheetShadow,
  };
}

/**
 * 分组表单 / 列表表面配方（替代各页手写的 `groupStyle` / `drawerCard` / `panelCard`）。
 * 窄屏走 iOS 27 内容玻璃卡片（r=16），桌面走 macOS 27 Group Box（r=12 + 发丝描边）。
 */
export function groupedSurfaceStyle(narrow: boolean): ViewStyle {
  const c = palette();
  return narrow
    ? {
        borderRadius: METRICS.cardRadiusNarrow,
        ...glass("panel"),
        boxShadow: c.hairlineShadow,
      }
    : {
        borderRadius: MACOS27_METRICS.groupBoxRadius,
        backgroundColor: c.fill1,
        boxShadow: `0 0 0 0.5px ${c.separator}`,
      };
}

/**
 * 底部 Sheet 顶部把手。
 *
 * `nsh/base` 的 `Sheet.grabber` 默认无尺寸无颜色，必须由应用显式给样式；
 * `nsh` 自绘抽屉的 `DrawerGrabber` 用的是同一组度量。此前
 * `components/ModelPickerSheet` 与 `pages/timetable/TimetableSheets` 各抄了一份。
 */
export function sheetGrabberStyle(): ViewStyle {
  const c = palette();
  return {
    width: IOS27_METRICS.sheetGrabberW,
    height: IOS27_METRICS.sheetGrabberH,
    borderRadius: IOS27_METRICS.sheetGrabberRadius,
    backgroundColor: c.sheetGrabber,
    alignSelf: "center",
    marginTop: 8,
    marginBottom: 4,
  };
}

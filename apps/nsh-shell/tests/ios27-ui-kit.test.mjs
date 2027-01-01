// Apple iOS 27 UI Kit 1:1 规格、纯函数逻辑与全仓去重迁移守门测试。
//
// 验证：
// 1. Sketch `Apple iOS 27 UI Kit.sketch` 精确色彩令牌、11 级 Dynamic Type 排版与全量组件尺寸；
// 2. 日历/时间模型（`dateTimeModel.ts`）与 10×12 色板矩阵（`colorGridData.ts`）纯函数正确性；
// 3. 程序内原有与重复自实现的基础组件已统一迁移到 `src/ui/ios27/`（无残留重复实现）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import {
  IOS27_DARK,
  IOS27_LIGHT,
  IOS27_METRICS,
  IOS27_TYPE,
  ios27Tokens,
} from "../src/ui/ios27/tokens.ts";
import {
  WEEKDAY_LABELS,
  buildCalendarMonth,
  formatMonthHeading,
  formatTimeDisplay,
  parseDateKey,
  stepYearMonth,
} from "../src/ui/ios27/dateTimeModel.ts";
import {
  IOS27_COLOR_GRID,
  IOS27_DEFAULT_SWATCHES,
  hexToRgb,
  rgbToHex,
} from "../src/ui/ios27/colorGridData.ts";

const SRC = resolve(import.meta.dirname, "../src");

function readSrc(rel) {
  return readFileSync(resolve(SRC, rel), "utf8");
}

function listTsxOutsideIos27(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "ios27") continue;
      listTsxOutsideIos27(full, out);
    } else if (entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

/* ───────── 1. Sketch 1:1 设计令牌与尺寸规格 ───────── */

test("IOS27_LIGHT / IOS27_DARK：12 组系统强调色、6 级灰阶与标签/填充/材质令牌与 Sketch 1:1 一致", () => {
  assert.equal(IOS27_LIGHT.system.blue, "#0088ff");
  assert.equal(IOS27_DARK.system.blue, "#0091ff");
  assert.equal(IOS27_LIGHT.system.red, "#ff383c");
  assert.equal(IOS27_DARK.system.red, "#ff4245");
  assert.equal(IOS27_LIGHT.system.green, "#34c759");
  assert.equal(IOS27_DARK.system.green, "#30d158");
  assert.equal(IOS27_LIGHT.system.purple, "#cb30e0");
  assert.equal(IOS27_DARK.system.purple, "#db34f2");
  assert.equal(IOS27_LIGHT.labels.primary, "#000000");
  assert.equal(IOS27_DARK.labels.primary, "#ffffff");
  assert.equal(ios27Tokens(false), IOS27_LIGHT);
  assert.equal(ios27Tokens(true), IOS27_DARK);
  assert.equal(Object.keys(IOS27_LIGHT.system).length, 12);
  assert.equal(Object.keys(IOS27_DARK.system).length, 12);
  assert.equal(Object.keys(IOS27_LIGHT.grays).length, 6);
  assert.equal(Object.keys(IOS27_DARK.grays).length, 6);
});

test("IOS27_TYPE：11 级 Dynamic Type 排版刻度（含 Regular/Bold）与 Sketch 一致", () => {
  assert.deepEqual(IOS27_TYPE.largeTitle, { fontSize: 34, lineHeight: 41, fontWeight: "400", letterSpacing: -0.4 });
  assert.deepEqual(IOS27_TYPE.headline, { fontSize: 17, lineHeight: 22, fontWeight: "600" });
  assert.deepEqual(IOS27_TYPE.body, { fontSize: 17, lineHeight: 22, fontWeight: "400" });
  assert.deepEqual(IOS27_TYPE.subheadline, { fontSize: 15, lineHeight: 20, fontWeight: "400" });
  assert.deepEqual(IOS27_TYPE.footnote, { fontSize: 13, lineHeight: 18, fontWeight: "400" });
  assert.deepEqual(IOS27_TYPE.caption1, { fontSize: 12, lineHeight: 16, fontWeight: "400" });
  assert.deepEqual(IOS27_TYPE.caption2, { fontSize: 11, lineHeight: 13, fontWeight: "400" });
});

test("IOS27_METRICS：全量基础组件精确几何尺寸（1:1 对照 Sketch）", () => {
  // Buttons
  assert.equal(IOS27_METRICS.buttonSmallH, 28);
  assert.equal(IOS27_METRICS.buttonMediumH, 34);
  assert.equal(IOS27_METRICS.buttonLargeH, 50);
  assert.equal(IOS27_METRICS.buttonLargeGlassH, 46);
  // Toggle
  assert.equal(IOS27_METRICS.toggleW, 64);
  assert.equal(IOS27_METRICS.toggleH, 28);
  assert.equal(IOS27_METRICS.toggleKnobW, 38);
  assert.equal(IOS27_METRICS.toggleKnobH, 24);
  assert.equal(IOS27_METRICS.togglePressedKnobW, 59);
  assert.equal(IOS27_METRICS.togglePressedKnobH, 37);
  // Stepper & Slider & Segmented
  assert.equal(IOS27_METRICS.stepperW, 92);
  assert.equal(IOS27_METRICS.stepperH, 32);
  assert.equal(IOS27_METRICS.sliderH, 52);
  assert.equal(IOS27_METRICS.sliderTrackH, 6);
  assert.equal(IOS27_METRICS.sliderKnobW, 37);
  assert.equal(IOS27_METRICS.sliderPressedKnobW, 57);
  assert.equal(IOS27_METRICS.segmentedSmallH, 32);
  assert.equal(IOS27_METRICS.segmentedLargeH, 48);
  // TextField & Search & Progress & PageControl
  assert.equal(IOS27_METRICS.textFieldH, 52);
  assert.equal(IOS27_METRICS.textFieldRadius, 26);
  assert.equal(IOS27_METRICS.searchFieldH, 44);
  assert.equal(IOS27_METRICS.progressBarH, 4);
  assert.equal(IOS27_METRICS.spinnerSmall, 14);
  assert.equal(IOS27_METRICS.spinnerRegular, 20);
  assert.equal(IOS27_METRICS.spinnerLarge, 35);
  assert.equal(IOS27_METRICS.pageControlH, 44);
  // Overlays & Menus & Sheets
  assert.equal(IOS27_METRICS.alertW, 300);
  assert.equal(IOS27_METRICS.alertRadius, 34);
  assert.equal(IOS27_METRICS.alertBtnH, 48);
  assert.equal(IOS27_METRICS.actionSheetW, 260);
  assert.equal(IOS27_METRICS.actionSheetRadius, 34);
  assert.equal(IOS27_METRICS.sheetMediumRadius, 34);
  assert.equal(IOS27_METRICS.sheetLargeTopRadius, 38);
  assert.equal(IOS27_METRICS.sheetCardRadius, 32);
  assert.equal(IOS27_METRICS.sheetGrabberW, 60);
  assert.equal(IOS27_METRICS.sheetGrabberH, 4);
  assert.equal(IOS27_METRICS.popoverRadius, 13);
  assert.equal(IOS27_METRICS.popoverArrowW, 56);
  assert.equal(IOS27_METRICS.popoverArrowH, 13);
  assert.equal(IOS27_METRICS.menuPhoneW, 250);
  assert.equal(IOS27_METRICS.menuPadW, 238);
  assert.equal(IOS27_METRICS.menuRadius, 32);
  assert.equal(IOS27_METRICS.editMenuH, 44);
  // Lists, Pickers, Chrome
  assert.equal(IOS27_METRICS.listGroupRadius, 26);
  assert.equal(IOS27_METRICS.listRowH, 52);
  assert.equal(IOS27_METRICS.listRowLargeH, 68);
  assert.equal(IOS27_METRICS.dateCellSize, 38);
  assert.equal(IOS27_METRICS.dateTimeTriggerH, 36);
  assert.equal(IOS27_METRICS.dateWheelBarRadius, 7);
  assert.equal(IOS27_METRICS.homeIndicatorW, 144);
  assert.equal(IOS27_METRICS.homeIndicatorH, 5);
  assert.equal(IOS27_METRICS.scrollEdgeTopHardH, 112);
  assert.equal(IOS27_METRICS.scrollEdgeTopSoftH, 77);
});

/* ───────── 2. 纯逻辑模块：日历/时间 & 10×12 色板 ───────── */

test("dateTimeModel：月历网格、跨年翻月与 12/24 小时显示正确", () => {
  const weeks = buildCalendarMonth(2026, 2, "2026-02-14", "2026-02-01");
  const cells = weeks.flat();
  const inMonth = cells.filter((cell) => !cell.outside);
  assert.equal(inMonth.length, 28);
  assert.equal(inMonth[0].dateKey, "2026-02-01");
  assert.equal(inMonth[27].dateKey, "2026-02-28");
  assert.equal(cells.find((c) => c.dateKey === "2026-02-14")?.selected, true);
  assert.equal(cells.length % 7, 0);
  assert.equal(WEEKDAY_LABELS.length, 7);

  const leap = buildCalendarMonth(2024, 2, null, "2024-02-01").flat().filter((c) => !c.outside);
  assert.equal(leap.length, 29);

  assert.deepEqual(parseDateKey("2026-12-28"), { year: 2026, month: 12, day: 28 });
  assert.equal(parseDateKey("bad"), null);
  assert.deepEqual(stepYearMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(stepYearMonth(2026, 1, -1), { year: 2025, month: 12 });
  assert.equal(formatMonthHeading(2026, 12), "2026年12月");

  assert.deepEqual(formatTimeDisplay(0, 5, true), { text: "12:05", period: "AM", displayHour: 12 });
  assert.deepEqual(formatTimeDisplay(15, 30, true), { text: "3:30", period: "PM", displayHour: 3 });
  assert.deepEqual(formatTimeDisplay(15, 30, false), { text: "15:30", period: "PM", displayHour: 15 });
});

test("colorGridData：Sketch 10×12 精确色板矩阵与 RGB/Hex 互转", () => {
  assert.equal(IOS27_COLOR_GRID.length, 10);
  for (const row of IOS27_COLOR_GRID) {
    assert.equal(row.length, 12);
    for (const hex of row) {
      assert.match(hex, /^#[0-9a-f]{6}$/u);
    }
  }
  assert.equal(IOS27_COLOR_GRID[0][0], "#fefffe");
  assert.equal(IOS27_COLOR_GRID[0][11], "#000000");
  assert.equal(IOS27_DEFAULT_SWATCHES.length, 9);

  assert.deepEqual(hexToRgb("#0088ff"), { r: 0, g: 136, b: 255 });
  assert.equal(rgbToHex({ r: 0, g: 136, b: 255 }), "#0088ff");
  assert.equal(rgbToHex({ r: 300, g: -10, b: 128 }), "#ff0080");
});

/* ───────── 3. 全量导出与去重迁移守门 ───────── */

test("src/ui/ios27/index.ts：完整导出 Apple iOS 27 UI Kit 全部基础组件家族", () => {
  const barrel = readSrc("ui/ios27/index.ts");
  for (const symbol of [
    "IosButton",
    "IosToggle",
    "IosSegmentedControl",
    "IosSlider",
    "IosStepper",
    "IosLabeledStepper",
    "IosTextField",
    "IosSearchField",
    "IosActivityIndicator",
    "IosProgressBar",
    "IosPageControl",
    "IosAlert",
    "IosActionSheet",
    "IosSheet",
    "IosPopover",
    "IosMenu",
    "IosEditMenu",
    "IosDateTimeTrigger",
    "IosInlineCalendar",
    "IosTimePickerRow",
    "IosCompactDateTimePicker",
    "IosColorPicker",
    "IosActivityView",
    "IosListGroup",
    "IosListHeader",
    "IosListFooter",
    "IosListRow",
    "IosListButton",
    "IosSwipeActionRow",
    "IosEmptyState",
    "IosScrollEdgeEffect",
    "IosBadge",
    "IosHomeIndicator",
    "IosToolbarButtonGroup",
    "IosNavigationBar",
    "IosSidebarHeader",
    "IosSidebarItem",
  ]) {
    assert.ok(barrel.includes(symbol), `ui/ios27/index.ts 缺少导出 ${symbol}`);
  }
});

test("去重迁移守门：程序内不再存在重复自实现的 Switch 与 Dialog", () => {
  const rawSwitches = [];
  const rawDialogs = [];
  for (const file of listTsxOutsideIos27(SRC)) {
    const src = readFileSync(file, "utf8");
    if (src.includes('role="switch"')) rawSwitches.push(relative(SRC, file));
    if (src.includes('role="dialog"')) rawDialogs.push(relative(SRC, file));
  }
  assert.deepEqual(rawSwitches, [], `仍存在未迁移到 IosToggle 的手写开关: ${rawSwitches.join(", ")}`);
  assert.deepEqual(rawDialogs, [], `仍存在未迁移到 IosAlert 的手写弹窗: ${rawDialogs.join(", ")}`);
});

test("去重迁移守门：核心外壳与页面组件全部委托至 Apple iOS 27 UI Kit", () => {
  const delegations = [
    ["ui/controls.tsx", "IosToggle"],
    ["components/AlertDialog.tsx", "IosAlert"],
    ["components/FocusConfirmDialog.tsx", "IosAlert"],
    ["components/CloseGuardDialog.tsx", "IosAlert"],
    ["components/UpdateDialog.tsx", "IosAlert"],
    ["components/FloatingSheet.tsx", "IosSheet"],
    ["components/TabBar.tsx", "IosMenu"],
    ["pages/SessionPage.tsx", "IosMenu"],
    ["pages/session/EditPane.tsx", "IosMenu"],
    ["components/chat/MessageActions.tsx", "IosMenu"],
    ["components/AiDock.tsx", "AttachmentSheet"],
    ["components/chat/AttachmentSheet.tsx", "IosActionSheet"],
    ["components/Toolbar.tsx", "IosSegmentedControl"],
    ["components/Toolbar.tsx", "IosSearchField"],
    ["components/ListPane.tsx", "IosSearchField"],
    ["components/Panels.tsx", "IosSearchField"],
    ["components/Rail.tsx", "IosSidebarItem"],
    ["shell/PageShell.tsx", "IosScrollEdgeEffect"],
    ["pages/session/HeartRateView.tsx", "IosActivityIndicator"],
    ["pages/session/HeartRateView.tsx", "IosProgressBar"],
    ["pages/agenda/ItemSheet/cards.tsx", "IosProgressBar"],
    ["pages/RunPage.tsx", "IosToggle"],
    ["pages/TimetableSettingsPage.tsx", "IosStepper"],
    ["pages/AiSettingsPage/memory.tsx", "IosSegmentedControl"],
    ["pages/AiSettingsPage/memory.tsx", "IosSearchField"],
    ["pages/DemoPlaceholder.tsx", "IosEmptyState"],
  ];
  for (const [path, symbol] of delegations) {
    const src = readSrc(path);
    assert.ok(src.includes(symbol), `${path} 应委托使用 ${symbol}`);
  }
});

test("去重迁移守门：菜单统一委托 IosMenu / IosActionSheet，不再出现第二套实现", () => {
  const rawMenus = [];
  for (const file of listTsxOutsideIos27(SRC)) {
    const src = readFileSync(file, "utf8");
    if (/import\s*\{[^}]*\b(?:Menu|MenuItem|MenuSeparator)\b[^}]*\}\s*from\s*["']nsh\/base["']/u.test(src)) {
      rawMenus.push(`${relative(SRC, file)} (nsh/base Menu)`);
    }
    if (src.includes('role="menu"')) {
      rawMenus.push(`${relative(SRC, file)} (raw role=menu)`);
    }
  }
  assert.deepEqual(
    rawMenus,
    [],
    `仍存在未统一到 IosMenu 的菜单实现：${rawMenus.join(", ")}`,
  );

  // 触发式菜单必须固定定位（fixed）或绝对定位，且通过锚点几何贴近触发键（规范 gap）。
  for (const path of [
    "pages/SessionPage.tsx",
    "pages/session/EditPane.tsx",
    "components/chat/MessageActions.tsx",
  ]) {
    const src = readSrc(path);
    assert.ok(src.includes("resolveMenuAnchor"), `${path} 应通过 resolveMenuAnchor 计算触发键旁的锚点`);
    assert.ok(src.includes("fixed"), `${path} 的 IosMenu 应使用 fixed 脱离文档流`);
  }
  const anchor = readSrc("lib/menuAnchor.ts");
  assert.match(anchor, /MENU_TRIGGER_GAP\s*=\s*\d+/u, "菜单与触发键之间必须有规范 gap");
});

test("Apple 双规范：IosMenu 同时覆盖 iOS 27 与 macOS 27 规格", () => {
  const menu = readSrc("ui/ios27/Menu.tsx") + readSrc("ui/ios27/MenuRow.tsx");
  for (const token of [
    "IOS27_METRICS",
    "MACOS27_METRICS",
    "macos27",
    "menuRadius",
    "menuHoverBg",
    "menuRowRegularH",
    "phone",
    "compact",
    "desktop",
  ]) {
    assert.ok(menu.includes(token), `IosMenu 缺少双规范要素：${token}`);
  }
  const popover = readSrc("ui/ios27/Popover.tsx");
  assert.ok(popover.includes("MACOS27_METRICS.popoverRadius"), "IosPopover 应支持 macOS 27 圆角规格");
  const action = readSrc("ui/ios27/ActionSheet.tsx");
  assert.ok(action.includes("MACOS27_METRICS.alertRadius"), "IosActionSheet 应支持 macOS 27 桌面面板规格");
});

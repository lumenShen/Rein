// Apple macOS 27 UI Kit 1:1 规格、跨端自适应原语与全仓去重守门测试。
//
// 验证：
// 1. Sketch `Apple macOS 27 UI Kit.sketch` 精确明暗色彩/材质令牌、11 级排版、五档控件尺码与浮层度量；
// 2. `src/ui/macos27/`、`src/ui/apple/` 与 `src/ui/controls.tsx`、`src/ui/surfaces.ts` 统一出口完整；
// 3. `src/ui/` 之外彻底消除重复定义的 `buttonStyle` / `inputStyle` / `fieldInputStyle` / `NoticeBanner` /
//    `groupStyle` / `panelCard` / `drawerCard`、原始 `nsh/base` `<Switch>` 与手写伪装开关。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import {
  MACOS27_CONTROL_SIZES,
  MACOS27_DARK,
  MACOS27_LIGHT,
  MACOS27_METRICS,
  MACOS27_TYPE,
  macos27Tokens,
} from "../src/ui/macos27/tokens.ts";

const SRC = resolve(import.meta.dirname, "../src");

function readSrc(rel) {
  return readFileSync(resolve(SRC, rel), "utf8");
}

function listCodeOutsideUi(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir === SRC && entry.name === "ui") continue;
      listCodeOutsideUi(full, out);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

/* ───────── 1. macOS 27 Sketch 1:1 令牌、排版与五档尺码 ───────── */

test("MACOS27_LIGHT / MACOS27_DARK：12 组系统色、12 组鲜艳色、6 级标签与材质令牌与 Sketch 1:1 一致", () => {
  assert.equal(MACOS27_LIGHT.system.blue, "#0088ff");
  assert.equal(MACOS27_DARK.system.blue, "#0091ff");
  assert.equal(MACOS27_LIGHT.system.red, "#ff383c");
  assert.equal(MACOS27_DARK.system.red, "#ff4245");
  assert.equal(MACOS27_LIGHT.system.green, "#34c759");
  assert.equal(MACOS27_DARK.system.green, "#30d158");
  assert.equal(MACOS27_LIGHT.system.purple, "#cb30e0");
  assert.equal(MACOS27_DARK.system.purple, "#db34f2");
  assert.equal(Object.keys(MACOS27_LIGHT.system).length, 12);
  assert.equal(Object.keys(MACOS27_DARK.system).length, 12);
  assert.equal(Object.keys(MACOS27_LIGHT.vibrantSystem).length, 12);
  assert.equal(Object.keys(MACOS27_DARK.vibrantSystem).length, 12);
  assert.equal(MACOS27_LIGHT.materials.focusRingColor, "#0088ff");
  assert.equal(MACOS27_DARK.materials.focusRingColor, "#0091ff");
  assert.equal(macos27Tokens(false), MACOS27_LIGHT);
  assert.equal(macos27Tokens(true), MACOS27_DARK);
});

test("MACOS27_TYPE：11 级桌面排版刻度（Default / Emphasized）与 Sketch 一致", () => {
  assert.deepEqual(MACOS27_TYPE.largeTitle, { fontSize: 26, lineHeight: 32, fontWeight: "400" });
  assert.deepEqual(MACOS27_TYPE.largeTitleEmphasized, { fontSize: 26, lineHeight: 32, fontWeight: "700" });
  assert.deepEqual(MACOS27_TYPE.headline, { fontSize: 13, lineHeight: 16, fontWeight: "700" });
  assert.deepEqual(MACOS27_TYPE.body, { fontSize: 13, lineHeight: 16, fontWeight: "400" });
  assert.deepEqual(MACOS27_TYPE.callout, { fontSize: 12, lineHeight: 15, fontWeight: "400" });
  assert.deepEqual(MACOS27_TYPE.subheadline, { fontSize: 11, lineHeight: 14, fontWeight: "400" });
  assert.deepEqual(MACOS27_TYPE.caption1, { fontSize: 10, lineHeight: 13, fontWeight: "400" });
  assert.equal(Object.keys(MACOS27_TYPE).length, 22);
});

test("MACOS27_CONTROL_SIZES 与 MACOS27_METRICS：五档控件尺码与浮层/侧栏/提示度量与 Sketch 一致", () => {
  // 五档控件高度与同心圆角规则（mini/small/regular 圆角矩形，large/extraLarge 按钮全胶囊）
  assert.equal(MACOS27_CONTROL_SIZES.mini.height, 16);
  assert.equal(MACOS27_CONTROL_SIZES.mini.buttonRadius, 4);
  assert.equal(MACOS27_CONTROL_SIZES.small.height, 20);
  assert.equal(MACOS27_CONTROL_SIZES.small.buttonRadius, 5);
  assert.equal(MACOS27_CONTROL_SIZES.regular.height, 24);
  assert.equal(MACOS27_CONTROL_SIZES.regular.buttonRadius, 6);
  assert.equal(MACOS27_CONTROL_SIZES.large.height, 28);
  assert.equal(MACOS27_CONTROL_SIZES.large.buttonRadius, 14);
  assert.equal(MACOS27_CONTROL_SIZES.large.textFieldRadius, 7);
  assert.equal(MACOS27_CONTROL_SIZES.extraLarge.height, 36);
  assert.equal(MACOS27_CONTROL_SIZES.extraLarge.buttonRadius, 18);
  assert.equal(MACOS27_CONTROL_SIZES.extraLarge.textFieldRadius, 9);

  // Switch / Checkbox / Radio 精确几何
  assert.equal(MACOS27_CONTROL_SIZES.small.switchW, 44);
  assert.equal(MACOS27_CONTROL_SIZES.small.switchH, 20);
  assert.equal(MACOS27_CONTROL_SIZES.regular.switchW, 54);
  assert.equal(MACOS27_CONTROL_SIZES.regular.switchH, 24);
  assert.equal(MACOS27_CONTROL_SIZES.regular.checkboxSize, 16);
  assert.equal(MACOS27_CONTROL_SIZES.regular.checkboxRadius, 5.5);
  assert.equal(MACOS27_CONTROL_SIZES.regular.radioSize, 16);
  assert.equal(MACOS27_CONTROL_SIZES.regular.radioDotSize, 4.8);

  // Alert / Popover / Menu / Tooltip / Sidebar / GroupBox
  assert.equal(MACOS27_METRICS.windowRadius, 26);
  assert.equal(MACOS27_METRICS.alertW, 260);
  assert.equal(MACOS27_METRICS.alertRadius, 26);
  assert.equal(MACOS27_METRICS.alertBtnH, 28);
  assert.equal(MACOS27_METRICS.menuRadius, 12);
  assert.equal(MACOS27_METRICS.menuRowRegularH, 24);
  assert.equal(MACOS27_METRICS.popoverRadius, 20);
  assert.equal(MACOS27_METRICS.tooltipMinH, 19);
  assert.equal(MACOS27_METRICS.tooltipRadius, 6);
  assert.equal(MACOS27_METRICS.tooltipFontSize, 11);
  assert.equal(MACOS27_METRICS.groupBoxRadius, 12);
  assert.equal(MACOS27_METRICS.sidebarMediumRowH, 32);
  assert.equal(MACOS27_METRICS.sidebarRowRadius, 8);
});

/* ───────── 2. 统一出口完整性 ───────── */

test("ui/macos27、ui/apple、ui/controls 与 ui/surfaces 导出完整", () => {
  const macBarrel = readSrc("ui/macos27/index.ts");
  for (const sym of [
    "MACOS27_LIGHT",
    "MACOS27_DARK",
    "MACOS27_TYPE",
    "MACOS27_CONTROL_SIZES",
    "MACOS27_METRICS",
    "macos27",
    "MacCheckbox",
    "MacRadioButton",
    "MacRadioIndicator",
    "MacDisclosureButton",
    "MacPopupButton",
    "MacGroupBox",
  ]) {
    assert.ok(macBarrel.includes(sym), `ui/macos27/index.ts 缺少导出 ${sym}`);
  }

  const appleBarrel = readSrc("ui/apple/index.ts");
  for (const sym of [
    "AppleButton",
    "AppleNoticeBanner",
    "AppleCardHead",
    "AppleCardFootnote",
    "AppleSectionCard",
    "AppleSwitchRow",
    "appleInputStyle",
    "AppleTextField",
    "AppleToggle",
    "AppleStepper",
  ]) {
    assert.ok(appleBarrel.includes(sym), `ui/apple/index.ts 缺少导出 ${sym}`);
  }

  const controls = readSrc("ui/controls.tsx");
  assert.ok(controls.includes('export * from "./ios27"'), "ui/controls.tsx 应汇合导出 ios27");
  assert.ok(controls.includes('export * from "./macos27"'), "ui/controls.tsx 应汇合导出 macos27");
  assert.ok(controls.includes('export * from "./apple"'), "ui/controls.tsx 应汇合导出 apple");

  const surfaces = readSrc("ui/surfaces.ts");
  assert.ok(surfaces.includes("export function groupedSurfaceStyle("), "ui/surfaces.ts 应导出 groupedSurfaceStyle");
});

/* ───────── 3. 全仓去重与非规范自实现清零守门 ───────── */

test("去重守门：src/ui/ 之外禁止重复定义基础控件样式配方或横幅辅助", () => {
  const banned = [
    { name: "function buttonStyle(", re: /\bfunction\s+buttonStyle\s*\(/u },
    { name: "function inputStyle(", re: /\bfunction\s+inputStyle\s*\(/u },
    { name: "function fieldInputStyle(", re: /\bfunction\s+fieldInputStyle\s*\(/u },
    { name: "function NoticeBanner(", re: /\bfunction\s+NoticeBanner\s*\(/u },
    { name: "function groupStyle(", re: /\bfunction\s+groupStyle\s*\(/u },
    { name: "function panelCard(", re: /\bfunction\s+panelCard\s*\(/u },
    { name: "function drawerCard(", re: /\bfunction\s+drawerCard\s*\(/u },
  ];
  const hits = [];
  for (const file of listCodeOutsideUi(SRC)) {
    const src = readFileSync(file, "utf8");
    for (const rule of banned) {
      if (rule.re.test(src)) {
        hits.push(`${relative(SRC, file)} -> ${rule.name}`);
      }
    }
  }
  assert.deepEqual(hits, [], `发现未清理的重复基础控件定义：\n${hits.join("\n")}`);
});

test("规范化守门：src/ui/ 之外禁止裸用 nsh/base Switch 或伪装 role=button 的手写开关", () => {
  const rawSwitchImports = [];
  const disguisedToggles = [];
  for (const file of listCodeOutsideUi(SRC)) {
    const src = readFileSync(file, "utf8");
    if (/import\s*\{[^}]*\bSwitch\b[^}]*\}\s*from\s*["']nsh\/base["']/u.test(src)) {
      rawSwitchImports.push(relative(SRC, file));
    }
    // 伪装开关：在非 radio/checkbox 的 role="button" 上用 accessibilityState={{ checked: ... }}
    const tagRe = /<View\b[^>]*role="button"[^>]*>/gsu;
    let m;
    while ((m = tagRe.exec(src)) !== null) {
      if (/accessibilityState=\{\{[^}]*\bchecked\s*:/u.test(m[0])) {
        disguisedToggles.push(relative(SRC, file));
        break;
      }
    }
  }
  assert.deepEqual(
    rawSwitchImports,
    [],
    `禁止在 src/ui/ 外裸用 nsh/base Switch（应走 AppleToggle/IosToggle）：${rawSwitchImports.join(", ")}`,
  );
  assert.deepEqual(
    disguisedToggles,
    [],
    `禁止用 role="button" + checked 伪装手写开关（应走 AppleToggle/MacCheckbox）：${disguisedToggles.join(", ")}`,
  );
});

test("覆盖率守门：核心桌面与跨端业务页全部委托至统一 Apple Design 规范原语", () => {
  const delegations = [
    ["components/Tooltip.tsx", "MACOS27_METRICS"],
    ["components/Tooltip.tsx", "macos27"],
    ["components/Toolbar.tsx", "MACOS27_CONTROL_SIZES"],
    ["components/AlertDialog.tsx", "narrow={props.narrow}"],
    ["components/AppErrorBoundary.tsx", "AppleButton"],
    ["pages/PluginErrorView.tsx", "AppleButton"],
    ["pages/SettingsPage/serverForm.tsx", "AppleTextField"],
    ["pages/SettingsPage/serverForm.tsx", "IosSegmentedControl"],
    ["pages/SettingsPage/devices.tsx", "IosBadge"],
    ["pages/AiSettingsPage/connectors.tsx", "AppleToggle"],
    ["pages/AiSettingsPage/connectors.tsx", "AppleNoticeBanner"],
    ["pages/AiSettingsPage/providerEditor.tsx", "AppleTextField"],
    ["pages/AiSettingsPage/providerList.tsx", "groupedSurfaceStyle"],
    ["pages/PluginsPage.tsx", "AppleStepper"],
    ["pages/PluginsPage.tsx", "IosSegmentedControl"],
    ["pages/PluginsPage.tsx", "AppleTextField"],
    ["pages/TimetableSettingsPage.tsx", "MacCheckbox"],
    ["pages/TimetableSettingsPage.tsx", "AppleSectionCard"],
    ["pages/TimetableSettingsPage.tsx", "AppleSwitchRow"],
    ["pages/timetable/TimetableSheets/form.tsx", "MacRadioIndicator"],
    ["pages/timetable/TimetableSheets/form.tsx", "AppleTextField"],
    ["pages/timetable/TimetableSheets/editor.tsx", "IosSegmentedControl"],
    ["pages/agenda/ItemSheet/edit.tsx", "IosToggle"],
    ["pages/agenda/ItemSheet/edit.tsx", "AppleStepper"],
    ["pages/agenda/ItemSheet/edit.tsx", "IosSegmentedControl"],
    ["components/chat/ApprovalCard.tsx", "AppleButton"],
    ["components/chat/MessageItem.tsx", "IosBadge"],
    ["components/chat/HistoryParts.tsx", "IosEmptyState"],
    ["components/chat/HistoryParts.tsx", "IosActivityIndicator"],
    ["components/fitness/CalculatorBoard.tsx", "AppleTextField"],
    ["pages/session/EditPane.tsx", "appleInputStyle"],
    ["components/run/RunToolsSheet.tsx", "AppleToggle"],
    ["components/run/RunToolsSheet.tsx", "AppleTextField"],
    ["pages/RunPage.tsx", "IosProgressBar"],
    ["pages/FitnessHome.tsx", "cardStyle"],
  ];
  for (const [path, symbol] of delegations) {
    const src = readSrc(path);
    assert.ok(src.includes(symbol), `${path} 应委托使用 ${symbol}`);
  }
});

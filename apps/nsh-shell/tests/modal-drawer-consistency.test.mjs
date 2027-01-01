// 模态窗口 / 抽屉统一守门：
// 1. 禁止再引入 `nsh/base` 的 Sheet / AlertDialog / Menu 第二套浮层皮肤；
// 2. 所有 Sheet / 抽屉 / 对话框 / 菜单 / 动作表都委托到 iOS 27 + macOS 27 UI Kit 原语；
// 3. 旧的重复产物（SettingsOverlay / DrawerGrabber / sheetGrabberStyle）不再回流。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = join(ROOT, "src");
const APP = join(ROOT, "App.tsx");
const EXT = [".ts", ".tsx"];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (EXT.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function read(rel) {
  return readFileSync(join(SRC, rel), "utf8");
}

test("浮层原语守门：不再使用 nsh/base 的 Sheet / AlertDialog / Menu", () => {
  const offenders = [];
  for (const file of [...walk(SRC), APP]) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/u);
    for (const line of lines) {
      if (!/from\s+["']nsh\/base["']/u.test(line)) continue;
      if (/\b(Sheet|AlertDialog|Menu)\b/u.test(line)) {
        offenders.push(`${relative(ROOT, file)}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, [], `浮层应统一走 Apple UI Kit 原语，禁止回退 nsh/base：\n${offenders.join("\n")}`);
});

test("废旧组件产物已清理", () => {
  assert.equal(existsSync(join(SRC, "components/SettingsOverlay.tsx")), false, "SettingsOverlay 是未使用的重复浮层，应删除");
  const drawer = read("components/Drawer.tsx");
  assert.ok(!drawer.includes("export function DrawerGrabber"), "DrawerGrabber 已无调用方，应删除");
  const surfaces = read("ui/surfaces.ts");
  assert.ok(!surfaces.includes("function sheetGrabberStyle"), "sheetGrabberStyle 已无调用方，应删除");
});

test("每个 Sheet / 抽屉 / 对话框 / 菜单都委托到统一原语", () => {
  const expectations = [
    ["components/FloatingSheet.tsx", ["Overlay", "IosSheet"]],
    ["components/AlertDialog.tsx", ["Overlay", "IosAlert"]],
    ["components/FocusConfirmDialog.tsx", ["IosAlert"]],
    ["components/CloseGuardDialog.tsx", ["IosAlert"]],
    ["components/UpdateDialog.tsx", ["IosAlert"]],
    ["components/chat/AttachmentSheet.tsx", ["IosActionSheet"]],
    ["components/chat/MessageActions.tsx", ["IosMenu", "AlertDialog"]],
    ["components/chat/ModelEditSheet.tsx", ["FloatingSheet"]],
    ["components/chat/BranchTreeDialog.tsx", ["FloatingSheet"]],
    ["components/chat/ProcessDrawer.tsx", ["FloatingSheet"]],
    ["components/ModelPickerSheet.tsx", ["FloatingSheet"]],
    ["components/run/RunToolsSheet.tsx", ["IosSheet", 'placement="bottom"']],
    ["components/FocusPlanSheet.tsx", ["IosSheet", 'props.variant === "column"']],
    ["components/Panels.tsx", ["IosSheet", "IosPopover", 'density="macos"']],
    ["pages/session/HeartRateView.tsx", ["IosSheet", 'placement="bottom"']],
    ["pages/session/ExerciseDetailView.tsx", ["IosSheet", 'placement="bottom"']],
    ["pages/session/ExerciseLibraryView.tsx", ["IosSheet", 'placement="bottom"']],
    ["pages/agenda/ItemSheet/index.tsx", ["FloatingSheet"]],
    ["pages/timetable/TimetableSheets/login.tsx", ["FloatingSheet"]],
    ["pages/timetable/TimetableSheets/detail.tsx", ["FloatingSheet"]],
    ["pages/timetable/TimetableSheets/editor.tsx", ["FloatingSheet"]],
    ["pages/SessionPage.tsx", ["IosMenu"]],
  ];
  for (const [path, tokens] of expectations) {
    const source = read(path);
    for (const token of tokens) {
      assert.ok(source.includes(token), `${path} 应委托 / 使用 ${token}`);
    }
  }
  const app = readFileSync(APP, "utf8");
  assert.ok(app.includes('import { AlertDialog } from "./src/components/AlertDialog"'), "App.tsx 应使用应用内 AlertDialog");
  assert.ok(app.includes("<AlertDialog"), "App.tsx 的删除确认应渲染应用内 AlertDialog");
  assert.ok(!app.includes("AlertDialog.show"), "App.tsx 不应再调用原生 AlertDialog.show");
});

test("浮层原语同时遵守 Apple iOS 27 与 macOS 27 设计规范", () => {
  const sheet = read("ui/ios27/Sheet.tsx");
  const chrome = read("ui/ios27/SheetChrome.tsx");
  for (const token of [
    "IOS27_METRICS",
    "MACOS27_METRICS",
    "materials.sheetOverlay",
    "createDrawerDrag",
  ]) {
    assert.ok(sheet.includes(token), `IosSheet 应接入 ${token}`);
  }
  for (const token of ["IOS27_METRICS", "MACOS27_TYPE", "MACOS27_CONTROL_SIZES", "hitSlop={6}"]) {
    assert.ok(chrome.includes(token), `Sheet 镀铬件应接入 ${token}`);
  }
  assert.ok(read("ui/ios27/Alert.tsx").includes("MACOS27_METRICS"), "IosAlert 桌面应走 macOS 27 度量");
  assert.ok(read("ui/ios27/Menu.tsx").includes("MACOS27_METRICS"), "IosMenu 桌面应走 macOS 27 度量");
  assert.ok(read("ui/ios27/Popover.tsx").includes("MACOS27_METRICS"), "IosPopover 桌面应走 macOS 27 度量");
  const action = read("ui/ios27/ActionSheet.tsx");
  assert.ok(action.includes("MACOS27_METRICS"), "IosActionSheet 桌面应走 macOS 27 度量");
  assert.ok(action.includes("Overlay") && action.includes("onCancel"), "IosActionSheet 应挂根级 Overlay 支持返回 / Escape");
  // 没有根级 Overlay 包装的浮层必须接共享取消通道（桌面 Escape / Android 返回键）。
  for (const path of [
    "ui/ios27/Sheet.tsx",
    "ui/ios27/Alert.tsx",
    "ui/ios27/Menu.tsx",
    "ui/ios27/Popover.tsx",
  ]) {
    assert.ok(read(path).includes("dismissOnBack"), `${path} 应接入 dismissOnBack 取消通道`);
  }
});

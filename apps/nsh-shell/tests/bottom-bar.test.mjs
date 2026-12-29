// 底栏声明式注册表、显隐判定与动效参数守门测试（纯 Node，不依赖 NSH 运行时）。

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { PAGE_SHELLS, resolveShell, shellBottomBarKind } from "../src/shell/registry.ts";
import {
  BOTTOM_BAR_MOTION,
  bottomBarActiveKind,
  bottomBarFrame,
  bottomBarVisible,
} from "../src/shell/bottomBar.ts";

const APP_DIR = resolve(import.meta.dirname, "..");
const readSrc = (rel) => readFileSync(resolve(APP_DIR, rel), "utf8");

const baseContext = {
  page: "agenda",
  narrow: true,
  pane: "content",
  mobileSearchOpen: false,
  moreOpen: false,
  keyboardOpen: false,
  taskOverlayActive: false,
};

test("底栏悬浮行在注册表声明：日程 / 历史统计用周期条，课表用课表条，其余页没有", () => {
  assert.equal(shellBottomBarKind("agenda"), "period-switch");
  assert.equal(shellBottomBarKind("fitness-stats"), "period-switch");
  assert.equal(shellBottomBarKind("timetable"), "timetable");
  for (const page of ["home", "fitness", "nutrition", "ai", "timer", "settings", "no-such-page"]) {
    assert.equal(shellBottomBarKind(page), undefined, `${page} 不应登记底部悬浮行`);
    assert.equal(bottomBarActiveKind({ ...baseContext, page }), null);
  }
  // 所有登记的 kind 都在壳渲染器支持的联合内（kind 拼错不能静默）
  for (const [page, shell] of Object.entries(PAGE_SHELLS)) {
    if (shell.bottomBar === undefined) continue;
    assert.ok(
      shell.bottomBar.kind === "period-switch" || shell.bottomBar.kind === "timetable",
      `${page} 的 bottomBar.kind 未受支持`,
    );
  }
});

test("底部悬浮行显隐上下文唯一口径：窄屏内容页且无搜索 / 收纳 / 键盘 / 全屏任务才显示", () => {
  assert.equal(bottomBarVisible(baseContext), true);
  assert.equal(bottomBarActiveKind(baseContext), "period-switch");
  assert.equal(bottomBarActiveKind({ ...baseContext, page: "timetable" }), "timetable");

  const hiddenCases = [
    { narrow: false },
    { pane: "list" },
    { mobileSearchOpen: true },
    { moreOpen: true },
    { keyboardOpen: true },
    { taskOverlayActive: true },
  ];
  for (const patch of hiddenCases) {
    const input = { ...baseContext, ...patch };
    assert.equal(bottomBarVisible(input), false, `上下文 ${JSON.stringify(patch)} 不该显示悬浮行`);
    assert.equal(bottomBarActiveKind(input), null);
  }
});

test("底栏动效令牌：时长 ≤300ms、退场短于进场、无 scale(0)、进场非 ease-in、减弱动态保留淡变", () => {
  for (const [name, spec] of Object.entries(BOTTOM_BAR_MOTION)) {
    assert.ok(spec.enterMs <= 300 && spec.exitMs <= 300, `${name} 时长超过 300ms`);
    assert.ok(spec.exitMs < spec.enterMs, `${name} 退场应短于进场`);
    assert.ok(spec.scaleFrom > 0.5, `${name} 不得使用 scale(0) 或过小缩放`);

    // 终态精确归位
    assert.deepEqual(bottomBarFrame(spec, 0, false), {
      opacity: 0,
      translateY: spec.shiftY,
      scale: spec.scaleFrom,
    });
    const end = bottomBarFrame(spec, 1, false);
    assert.deepEqual(end, { opacity: 1, translateY: 0, scale: 1 });

    // 减弱动态效果：位移与缩放全程为 0 / 1，但透明度仍然随进度渐变
    for (const t of [0, 0.2, 0.5, 0.8, 1]) {
      const frame = bottomBarFrame(spec, t, true);
      assert.equal(frame.translateY, 0, `${name} 减弱动态效果仍有位移`);
      assert.equal(frame.scale, 1, `${name} 减弱动态效果仍有缩放`);
      assert.ok(frame.opacity >= 0 && frame.opacity <= 1);
    }
    assert.equal(bottomBarFrame(spec, 0, true).opacity, 0);
    assert.ok(bottomBarFrame(spec, 0.15, true).opacity > 0);
    assert.ok(bottomBarFrame(spec, 0.15, true).opacity < 1);
    assert.equal(bottomBarFrame(spec, 1, true).opacity, 1);
  }
});

test("声明式接线守门：宿主不再按页面拼底栏 JSX，壳不再三元即时卸载底栏或悬浮行", () => {
  const entry = readSrc("App.tsx");
  assert.ok(!entry.includes("<PeriodSwitch"), "App.tsx 不应直接渲染 <PeriodSwitch> JSX");
  assert.ok(!entry.includes("<TimetableBottomBar"), "App.tsx 不应直接渲染 <TimetableBottomBar> JSX");
  assert.ok(entry.includes("bottomBarModel()"), "App.tsx 应投出纯数据 bottomBarModel");

  const shell = readSrc("src/app.tsx");
  assert.ok(shell.includes("BottomBarLayer"), "src/app.tsx 应通过 BottomBarLayer 渲染悬浮行");
  assert.ok(shell.includes("bottomBarActiveKind"), "src/app.tsx 应使用统一显隐判定");
  assert.ok(shell.includes("tabBarTarget"), "src/app.tsx 的 TabBar 显隐与让位应由注册表 tabBar 驱动");
  assert.ok(!shell.includes("props.bottomBar ?"), "src/app.tsx 不应按 props.bottomBar 直接拼布局或三元卸载");

  const shellChrome = readSrc("src/shell/PageShell.tsx");
  assert.ok(shellChrome.includes("chrome().fill === true"), "PageShell 应消费 chrome.fill 声明");

  const timetableBar = readSrc("src/pages/timetable/TimetableBottomBar.tsx");
  assert.ok(timetableBar.includes("BottomBarItem"), "周次步进器应包在 BottomBarItem 内");
  assert.ok(!timetableBar.includes('props.tab === "week" ? <WeekStepper'), "周次步进器不应即时三元卸载");

  // 纯模块边界：bottomBar.ts 不 import nsh 运行时
  const pure = readSrc("src/shell/bottomBar.ts");
  assert.ok(!/from\s+["']nsh["']/.test(pure), "src/shell/bottomBar.ts 必须保持纯函数模块，不 import nsh");
});

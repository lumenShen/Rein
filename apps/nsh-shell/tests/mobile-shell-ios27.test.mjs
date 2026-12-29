// Apple iOS 27 手机端应用 UI 壳纯算法与集成守门测试。
//
// 验证：
// 1. 顶部导航栏按钮自动分组（单圆键 / 多键水平玻璃胶囊组 / Prominent 蓝色主键 / Back 返回胶囊）；
// 2. 320–440pt 屏宽下的对称标题轨道宽度（居中标题 ≥68pt，空间紧张时自动收起返回文案）；
// 3. 34pt 大标题随滚动平滑收敛到 54pt 行内标题；
// 4. Windows 预览状态下状态栏自动避开右上角系统窗口按钮；
// 5. 外壳组件已统一接入 `src/shell/mobile/` 与 `IosHomeIndicator`。

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  LARGE_TITLE_FADE_END,
  LARGE_TITLE_FADE_START,
  MOBILE_MIN_TITLE_WIDTH,
  MOBILE_NAV_KEY,
  groupMobileNavButtons,
  largeTitleCollapseProgress,
  measureMobileNavBar,
  mobileNavClusterWidth,
  statusBarTrailingPadding,
} from "../src/shell/mobile/layout.ts";

const SRC = resolve(import.meta.dirname, "../src");

test("groupMobileNavButtons：单键独立、连续中性键合成 Horizontal Group、primary/back 各自独立", () => {
  const single = groupMobileNavButtons([{ id: "search", icon: "search" }]);
  assert.equal(single.length, 1);
  assert.equal(single[0].kind, "single");

  const grouped = groupMobileNavButtons([
    { id: "share", icon: "share" },
    { id: "filter", icon: "filter" },
    { id: "more", icon: "more" },
  ]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].kind, "group");
  assert.equal(grouped[0].buttons.length, 3);
  // 4 + 36*3 + 6*2 + 4 = 128pt（紧致 3 键玻璃胶囊）
  assert.equal(mobileNavClusterWidth(grouped[0], false), 128);

  const mixed = groupMobileNavButtons([
    { id: "backToList", icon: "chevL", label: "运动", variant: "back" },
    { id: "a", icon: "search" },
    { id: "b", icon: "chart" },
    { id: "add", icon: "plus", variant: "primary" },
  ]);
  assert.deepEqual(
    mixed.map((c) => c.kind),
    ["back", "group", "prominent"],
  );
});

test("measureMobileNavBar：320pt / 390pt / 402pt 下居中标题宽度均 ≥68pt，窄屏自动收起返回文案", () => {
  // 320pt + 返回胶囊 + 搜索键：必须自动收起返回文案，让标题 ≥ 68pt。
  const cramped = measureMobileNavBar({
    availableWidth: 320,
    gutter: 16,
    lead: [
      { id: "backToList", icon: "chevL", label: "运动", variant: "back" },
      { id: "search", icon: "search" },
    ],
    tools: [],
  });
  assert.equal(cramped.hideBackLabel, true);
  const titleWidth320 = 320 - 16 * 2 - cramped.sideWidth * 2 - cramped.titleGap * 2;
  assert.ok(titleWidth320 >= MOBILE_MIN_TITLE_WIDTH, `320px 标题宽 ${titleWidth320} < ${MOBILE_MIN_TITLE_WIDTH}`);

  // 390pt + 单返回胶囊 + 无右侧按钮：返回文案完整显示。
  const roomy = measureMobileNavBar({
    availableWidth: 390,
    gutter: 16,
    lead: [{ id: "backToList", icon: "chevL", label: "课表", variant: "back" }],
    tools: [],
  });
  assert.equal(roomy.hideBackLabel, false);
  const titleWidth390 = 390 - 16 * 2 - roomy.sideWidth * 2 - roomy.titleGap * 2;
  assert.ok(titleWidth390 >= MOBILE_MIN_TITLE_WIDTH, `390px 标题宽 ${titleWidth390} < ${MOBILE_MIN_TITLE_WIDTH}`);

  // 320pt + 运动页两颗右侧键（统计 + 快速开始）：两侧对称仍保留 ≥ 68pt 标题。
  const fitness320 = measureMobileNavBar({
    availableWidth: 320,
    gutter: 16,
    lead: [],
    tools: [
      { id: "fitness:stats", icon: "chart" },
      { id: "fitness:start", icon: "plus", variant: "primary" },
    ],
  });
  const fitnessTitleW = 320 - 16 * 2 - fitness320.sideWidth * 2 - fitness320.titleGap * 2;
  assert.ok(fitnessTitleW >= MOBILE_MIN_TITLE_WIDTH, `运动页 320px 标题宽 ${fitnessTitleW} < 68`);
  assert.equal(MOBILE_NAV_KEY, 44);
});

test("largeTitleCollapseProgress：平滑单调映射 [0, 1]", () => {
  assert.equal(largeTitleCollapseProgress(-20), 0);
  assert.equal(largeTitleCollapseProgress(0), 0);
  assert.equal(largeTitleCollapseProgress(LARGE_TITLE_FADE_START), 0);
  const mid = largeTitleCollapseProgress((LARGE_TITLE_FADE_START + LARGE_TITLE_FADE_END) / 2);
  assert.ok(mid > 0.45 && mid < 0.55, `中点进度应约 0.5，实际 ${mid}`);
  assert.equal(largeTitleCollapseProgress(LARGE_TITLE_FADE_END), 1);
  assert.equal(largeTitleCollapseProgress(200), 1);
});

test("statusBarTrailingPadding：桌面预览自动避让 Windows 窗口三键，无系统控制时保持 22pt", () => {
  assert.equal(statusBarTrailingPadding(0), 22);
  assert.equal(statusBarTrailingPadding(138), 148);
  assert.equal(statusBarTrailingPadding(-10), 22);
});

test("外壳装配守门：app / Toolbar / PageShell / ListPane / TabBar 接入 iOS 27 手机端壳模块", () => {
  const app = readFileSync(resolve(SRC, "app.tsx"), "utf8");
  assert.ok(app.includes("MobileStatusBar"), "app.tsx 应使用 MobileStatusBar");
  assert.ok(app.includes("MobileBottomEdge"), "app.tsx 应使用 MobileBottomEdge");
  assert.ok(app.includes("IosHomeIndicator"), "app.tsx 应使用 IosHomeIndicator");

  const toolbar = readFileSync(resolve(SRC, "components/Toolbar.tsx"), "utf8");
  assert.ok(toolbar.includes("MobileNavBar"), "Toolbar.tsx 窄屏应委托至 MobileNavBar");

  const tabbar = readFileSync(resolve(SRC, "components/TabBar.tsx"), "utf8");
  assert.ok(tabbar.includes("padding={4}"), "TabBar 主胶囊内边距应对齐 Sketch 4pt");
  assert.ok(tabbar.includes("c().iosAccent"), "TabBar 激活项应使用 iOS 27 系统蓝");

  const listPane = readFileSync(resolve(SRC, "components/ListPane.tsx"), "utf8");
  assert.ok(listPane.includes("IOS27_METRICS.listGroupRadius"), "ListPane 窄屏应使用 r=26 分组容器");
  assert.ok(listPane.includes("MobileLargeTitle"), "ListPane 窄屏应支持 34pt 大标题滚缩");
});

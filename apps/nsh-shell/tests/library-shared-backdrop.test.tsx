// 动作库整屏浮层在 Android 窄屏高画质下的共享背景采图契约：
// - 打开动作库前：外壳挂载 `glass-capture-top` / `glass-capture-bottom`；
// - 打开动作库后：外壳 provider 挂起（不再为不可见页面白拍背景），动作库自己挂载
//   `library-capture-top` 与 `library-capture-bottom`，且全部 5 颗悬浮玻璃控件的矩形
//   严格落在对应 provider 范围内（零越界被跳过）；
// - 关闭动作库后：动作库 provider 卸载，外壳 provider 自动恢复。

import { open, expect, test } from "nsh/test";

interface BoxRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function expectContained(child: BoxRect | null, provider: BoxRect | null, name: string): void {
  expect(provider, `${name}: provider layout`).not.toBeNull();
  expect(child, `${name}: consumer layout`).not.toBeNull();
  const c = child as BoxRect;
  const p = provider as BoxRect;
  expect(c.width, `${name}: width > 0`).toBeGreaterThan(0);
  expect(c.height, `${name}: height > 0`).toBeGreaterThan(0);
  expect(c.x, `${name}: left >= provider.left`).toBeGreaterThanOrEqual(p.x - 0.5);
  expect(c.y, `${name}: top >= provider.top`).toBeGreaterThanOrEqual(p.y - 0.5);
  expect(c.x + c.width, `${name}: right <= provider.right`).toBeLessThanOrEqual(p.x + p.width + 0.5);
  expect(c.y + c.height, `${name}: bottom <= provider.bottom`).toBeLessThanOrEqual(p.y + p.height + 0.5);
}

test("Android 窄屏高画质：动作库挂起壳层 provider 并用自有顶/底 provider 覆盖全部 5 颗玻璃控件", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
    storage: {
      "rein.glass.v1": JSON.stringify({ quality: "high", divisor: 4 }),
    },
  });
  await app.press("运动");
  await app.waitFor("text:本周运动");

  // 动作库打开前：外壳顶/底 provider 正常挂载。
  expect(app.shows("id:glass-capture-top")).toBe(true);
  expect(app.shows("id:glass-capture-bottom")).toBe(true);

  await app.press("label:开始训练");
  await app.waitFor("text:自选动作");
  await app.waitFor("id:library-capture-top");
  await app.waitFor("id:library-capture-bottom");

  // 动作库挂载期间：外壳 provider 已挂起，避免对被盖住的壳做无效截帧。
  expect(app.shows("id:glass-capture-top")).toBe(false);
  expect(app.shows("id:glass-capture-bottom")).toBe(false);

  // 顶部 2 颗玻璃控件（关闭圆键、搜索胶囊）严格落在 `library-capture-top` 内。
  const topProvider = app.layout("id:library-capture-top");
  expectContained(app.layout("id:library-close"), topProvider, "library-close");
  expectContained(app.layout("id:library-search"), topProvider, "library-search");

  // 底部 3 颗玻璃控件（已选摘要胶囊、主按钮、右下角器械分组跳转条）严格落在 `library-capture-bottom` 内。
  const bottomProvider = app.layout("id:library-capture-bottom");
  expectContained(app.layout("id:library-preview"), bottomProvider, "library-preview");
  expectContained(app.layout("id:library-primary"), bottomProvider, "library-primary");
  expectContained(app.layout("id:library-jump"), bottomProvider, "library-jump");

  // 关闭动作库后：动作库 provider 卸载，外壳 provider 自动恢复。
  await app.press("id:library-close");
  await app.waitFor("text:本周运动");
  expect(app.shows("id:library-capture-top")).toBe(false);
  expect(app.shows("id:library-capture-bottom")).toBe(false);
  expect(app.shows("id:glass-capture-top")).toBe(true);
  expect(app.shows("id:glass-capture-bottom")).toBe(true);
});

test("Android 窄屏高画质：日程浏览页跳转器用独立 provider 共享采图，且不与壳底采图条重叠", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: {},
    storage: {
      "rein.glass.v1": JSON.stringify({ quality: "high", divisor: 4 }),
    },
  });
  await app.press("浏览");
  await app.waitFor("id:agenda-browse-list");
  await app.waitFor("id:agenda-browse-capture-jumper");

  const jumperProvider = app.layout("id:agenda-browse-capture-jumper");
  const jumper = app.layout("id:agenda-browse-jumper");
  expectContained(app.layout("label:按周跳转"), jumperProvider, "browse-jumper-week");
  expectContained(app.layout("label:回到今天"), jumperProvider, "browse-jumper-today");

  // 壳底采图条必须紧贴底部浮层之上，不能向上越界压进浏览页跳转器的 TextureView
  //（否则 Backdrop.requiresHardwareView 会让壳底采图退回慢速 HardwareRenderer）。
  const shellBottom = app.layout("id:glass-capture-bottom");
  expect(shellBottom).not.toBeNull();
  expect(jumper).not.toBeNull();
  expect(shellBottom!.y).toBeGreaterThanOrEqual(jumper!.y + jumper!.height - 0.5);
  expectContained(app.layout("id:tabbar-main"), shellBottom, "tabbar-main");
  expectContained(app.layout("id:tabbar-home"), shellBottom, "tabbar-home");
  expectContained(app.layout("id:bottom-bar-slot"), shellBottom, "bottom-bar-slot");
});

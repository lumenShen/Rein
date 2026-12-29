// 主页从「宿主特例」改成路由出口（`routes.tsx` 的 `case "home"`）之后的最小验收：
// 它必须和别的页面一样拿到标题栏 + 主内容区，而不是被 `children()` 里的特例单独渲染。
//
// 背景：以前 `children()` 里先写 `if (page === "home") return <HomePlaceholder/>`，
// 再是一张十七项白名单；新增页面忘了进白名单就落到演示占位页。现在两处都由注册表的
// `chrome.render` 回答，主页也走路由。
//
// 主页在桌面没有独立的导航项（入口是窄屏底栏那颗常驻圆键），所以只在窄屏验收。

import { open, expect, test } from "nsh/test";

test("窄屏：底栏主页键进入后，标题栏写「主页」且占位说明可见", async () => {
  const app = await open("../App.tsx", { platform: "ios", width: 390, height: 844, network: {} });
  await app.wait(400);

  await app.press("主页");
  await app.waitFor("占位页：导航位置先留在这里，内容还没做。");
  // 标题栏来自页面壳（注册表 title → navLabel），占位卡标题已换为下拉提示 HintTitle：
  // 「主页」只出现一次且来自壳标题。
  const titles = app.texts().filter((text) => text === "主页");
  expect(titles.length).toBe(1);
  // 主页没有清单投影：不出现返回胶囊。
  expect(app.layout("id:tb-backToList") === null).toBe(true);
});

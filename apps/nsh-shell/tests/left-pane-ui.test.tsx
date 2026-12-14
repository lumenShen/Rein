// 桌面端左二栏：每一页显示**自己的**列表，日程的「浏览」列只属于日程。
//
// 回归（用户截图那次）：插件页的左二栏是日程日历——`App` 里那条三元式最后一段是
// 「其它一律日程浏览」。插件的清单明明在 `demoList` 里投影好了（名字 + id + 插槽数 +
// 活跃徽标），界面上一条也看不到，用户连「换一个插件」都点不到。

import { open, expect, test } from "nsh/test";

async function openDesktopAt(label: string) {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(300);
  await app.press(label);
  await app.wait(400);
  return app;
}

test("插件页的左二栏是插件清单，不是日程日历", async () => {
  const app = await openDesktopAt("插件");
  const texts = app.texts();

  // 清单头：标题「插件」+ 计数「5 / 5」（全部 / 活跃 / 未激活 之下的可见条数）。
  expect(texts).toContain("5 / 5");
  // 清单行：`<id> · <已挂载>/<总插槽> 插槽`。
  expect(texts.some((text) => /^rein\.\w+ · \d+\/\d+ 插槽$/.test(text))).toBe(true);

  // 以前这里出现的是日程的浏览列（标题「浏览」+ 日期跳转器）。
  expect(texts.filter((text) => text === "浏览").length).toBe(0);
});

test("设置页的左二栏是设置项清单", async () => {
  const app = await openDesktopAt("设置");
  const texts = app.texts();

  // 清单行的小字（只在左二栏出现，主内容区写的是真实数据）。
  expect(texts).toContain("身份信息、已登录设备与撤销管理");
  expect(texts).toContain("每流独立 seq / cursor");
  expect(texts.filter((text) => text === "浏览").length).toBe(0);
});

test("运动页的左二栏是两个二级入口", async () => {
  const app = await openDesktopAt("运动");
  const texts = app.texts();

  expect(texts).toContain("查看全部记录");
  expect(texts).toContain("历史统计");
  expect(texts.filter((text) => text === "浏览").length).toBe(0);
});

test("日程页的左二栏仍然是浏览列", async () => {
  const app = await openDesktopAt("日程");
  const texts = app.texts();

  // 桌面端工具栏只给日 / 周 / 月 / 四象限，「浏览」只可能来自左二栏。
  expect(texts).toContain("浏览");
  expect(texts).toContain("今天");
});

test("AI 控制中心不占左二栏", async () => {
  const app = await openDesktopAt("AI");
  await app.press("AI 设置");
  await app.wait(400);
  const texts = app.texts();

  // 页面自己就是三个分区页签，再占一列只会把内容挤窄。
  expect(texts).toContain("模型与服务商");
  expect(texts.filter((text) => text === "浏览").length).toBe(0);
});

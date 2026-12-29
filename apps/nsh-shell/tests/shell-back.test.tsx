// 返回键的端到端验收：宽屏标题栏的「返回」与窄屏的返回胶囊是**同一个入口**
// （工具栏动作 id `backToList` → `planShellBack` → 页面层级栈），逐级返回。
//
// 这一条以前是两条硬编码（ai-settings → ai、timetable-settings → timetable）加一段
// 「用浏览历史猜上一页」，新增二级页就得回来改。现在返回目标来自
// `src/shell/registry.ts` 的 `parent`：纯逻辑由 `tests/page-stack.test.mjs` 守，
// 这里守「点下去真的回得去」。
//
// 断言尽量用 testID（`tb-<按钮 id>`）：标题文案与按钮文案会互相撞名
// （「课表设置」既是标题也是齿轮键的无障碍名），按文本断言会误判。

import { open, expect, test } from "nsh/test";

type App = Awaited<ReturnType<typeof open>>;

/** 点返回键，并确认回到了上一页（二级页独有的标题与按钮都消失了）。 */
async function pressBack(app: App, goneTitle: string, backSelector: string): Promise<void> {
  expect(app.layout("id:tb-backToList") === null).toBe(false);
  await app.press("id:tb-backToList");
  await app.wait(300);
  expect(app.texts()).not.toContain(goneTitle);
  expect(app.shows(backSelector)).toBe(true);
}

test("窄屏：AI → AI 控制中心 → 返回胶囊回到 AI", async () => {
  const app = await open("../App.tsx", { platform: "ios", width: 390, height: 844, network: {} });
  await app.wait(400);

  await app.press("AI");
  await app.waitFor("id:ai-proactive-shell");
  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  await app.press("id:model-selector-trigger");
  await app.waitFor("管理模型配置");
  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  // 控制中心自己不画返回按钮：标题与返回都在标题栏里。
  expect(app.shows("label:返回对话")).toBe(false);
  await pressBack(app, "AI 控制中心", "id:ai-proactive-shell");
});

test("窄屏：课表 → 课表设置 → 返回胶囊回到课表", async () => {
  const app = await open("../App.tsx", { platform: "ios", width: 390, height: 844, network: {} });
  await app.wait(400);

  await app.press("更多");
  await app.waitFor("课表");
  await app.press("课表");
  await app.waitFor("导入学期课表与考试安排");

  await app.press("id:tb-timetable:settings");
  await app.wait(300);
  // 二级页上没有课表页的齿轮键了。
  expect(app.shows("id:tb-timetable:settings")).toBe(false);
  expect(app.texts()).toContain("时间校准");
  await pressBack(app, "时间校准", "id:tb-timetable:settings");
});

test("宽屏：二级页标题栏左侧就是返回键（不再由页面自绘）", async () => {
  const app = await open("../App.tsx", { platform: "windows", width: 1280, height: 820, network: {} });
  await app.wait(500);

  await app.press("AI");
  await app.waitFor("id:ai-proactive-shell");
  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  await app.press("id:model-selector-trigger");
  await app.waitFor("管理模型配置");
  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  await pressBack(app, "AI 控制中心", "id:ai-proactive-shell");
});

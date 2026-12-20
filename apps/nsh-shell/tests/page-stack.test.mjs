// 页面层级栈：mainPage → settingPage → modelSettingPage 的逐级返回。
//
// 这条不变量以前没人守：返回键靠「浏览历史里上一条」反推父页，而历史里混着同一页的
// 列表屏 / 详情屏、详情浮层与 replace——退回去的常常是一个用户看不见的状态。
// 现在层级单独记（`src/shell/pageStack.ts`），历史只负责 URL 与深链。

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPageStack,
  currentEntry,
  pageBelow,
  planShellBack,
  popPage,
  pushPage,
  replacePage,
  resetPageStack,
  stackDepth,
  syncPageStack,
} from "../src/shell/pageStack.ts";

const ai = { page: "ai", path: "/ai" };
const aiSettings = { page: "ai-settings", path: "/ai/settings" };
const timetable = { page: "timetable", path: "/timetable" };
const timetableSettings = { page: "timetable-settings", path: "/timetable/settings" };

test("一级页 → 二级页：压栈，返回回到一级页", () => {
  let stack = createPageStack(ai);
  stack = syncPageStack(stack, aiSettings);
  assert.equal(stackDepth(stack), 2);
  assert.deepEqual(currentEntry(stack), aiSettings);
  assert.deepEqual(planShellBack("ai-settings", stack), { kind: "hierarchy", page: "ai" });
});

test("逐级返回：每退一层，栈就短一层；回到根之后没有返回键", () => {
  let stack = createPageStack({ page: "settings", path: "/settings" });
  stack = syncPageStack(stack, { page: "settings", path: "/settings/sections/account" });
  stack = syncPageStack(stack, aiSettings); // 模拟「设置 → 某个二级页」
  assert.equal(stackDepth(stack), 2, "同一页换形态不该再压一层");

  // 返回一层：栈里目标更靠下 → 截断到它。
  stack = syncPageStack(stack, { page: "settings", path: "/settings" });
  assert.equal(stackDepth(stack), 1);
  assert.deepEqual(currentEntry(stack), { page: "settings", path: "/settings" });
  // 设置页是根屏（回清单屏，不是回父页）。
  assert.deepEqual(planShellBack("settings", stack), { kind: "pane" });
});

test("切一级页签会重置层级：上一棵页树不留在返回路径里", () => {
  let stack = createPageStack(ai);
  stack = syncPageStack(stack, aiSettings);
  stack = syncPageStack(stack, timetable);
  assert.equal(stackDepth(stack), 1, "切一级页签应重置成新的根");
  assert.deepEqual(currentEntry(stack), timetable);
  assert.equal(planShellBack("timetable", stack), null, "课表根屏没有返回键");
});

test("深链直达二级页：历史里没有上一页，返回仍能回父页", () => {
  const stack = createPageStack(timetableSettings);
  assert.deepEqual(planShellBack("timetable-settings", stack), { kind: "hierarchy", page: "timetable" });
});

test("同一页换形态只同步 URL，不叠层", () => {
  let stack = createPageStack(ai);
  stack = syncPageStack(stack, { page: "ai", path: "/ai?session=1" });
  assert.equal(stackDepth(stack), 1);
  assert.equal(currentEntry(stack).path, "/ai?session=1");
});

test("pushPage 不重复压同一层；popPage 在根上不弹空", () => {
  let stack = createPageStack(ai);
  assert.equal(pushPage(stack, ai), stack, "同页同路径不重复压栈");

  const root = createPageStack(ai);
  const popped = popPage(root);
  assert.equal(popped.popped, null);
  assert.equal(stackDepth(popped.stack), 1);

  const two = pushPage(root, aiSettings);
  const one = popPage(two);
  assert.deepEqual(one.popped, aiSettings);
  assert.equal(stackDepth(one.stack), 1);
});

test("replacePage / resetPageStack / pageBelow", () => {
  let stack = createPageStack(ai);
  stack = pushPage(stack, aiSettings);
  stack = replacePage(stack, { page: "ai-settings", path: "/ai/settings?tab=memory" });
  assert.equal(stackDepth(stack), 2);
  assert.equal(currentEntry(stack).path, "/ai/settings?tab=memory");

  assert.deepEqual(pageBelow(stack, "ai-settings"), ai);
  assert.equal(pageBelow(createPageStack(ai), "ai"), null);

  const reset = resetPageStack(timetable);
  assert.equal(stackDepth(reset), 1);
  assert.deepEqual(currentEntry(reset), timetable);
});

test("返回计划：统计页回清单屏，未登记的页面回本页根路由", () => {
  const stats = createPageStack({ page: "fitness-stats", path: "/fitness/stats" });
  assert.deepEqual(planShellBack("fitness-stats", stats), { kind: "pane" });

  const unknown = createPageStack({ page: "no-such-page", path: "/no-such-page" });
  assert.deepEqual(planShellBack("no-such-page", unknown), { kind: "root" });
});

test("三层：AI → AI 控制中心 → 服务商详情，连按两次逐级返回", () => {
  const aiRoot = { page: "ai", path: "/ai" };
  const settings = { page: "ai-settings", path: "/ai/settings" };
  const provider = { page: "ai-provider", path: "/ai/settings/providers/openai" };

  let stack = createPageStack(aiRoot);
  stack = syncPageStack(stack, settings);
  stack = syncPageStack(stack, provider);
  assert.equal(stackDepth(stack), 3, "三层页面应该压三层");

  // 第一次返回：详情 → AI 控制中心
  assert.deepEqual(planShellBack("ai-provider", stack), { kind: "hierarchy", page: "ai-settings" });
  stack = syncPageStack(stack, settings);
  assert.equal(stackDepth(stack), 2, "返回后栈要跟着截断");

  // 第二次返回：AI 控制中心 → AI
  assert.deepEqual(planShellBack("ai-settings", stack), { kind: "hierarchy", page: "ai" });
  stack = syncPageStack(stack, aiRoot);
  assert.equal(stackDepth(stack), 1);

  // 第三层页面深链直达（历史里没有上一层）：靠注册表声明的父页。
  const cold = createPageStack(provider);
  assert.deepEqual(planShellBack("ai-provider", cold), { kind: "hierarchy", page: "ai-settings" });
});


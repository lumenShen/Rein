// 菜单 / 选项浮层逐一验收：手机（Android 390×844）与桌面（Windows 900×700）两条路径。

import { expect, open, test } from "nsh/test";

async function openPhone() {
  return open("./menu-surfaces-fixture.tsx", {
    platform: "android",
    width: 390,
    height: 844,
  });
}

async function openDesktop() {
  return open("./menu-surfaces-fixture.tsx", {
    platform: "windows",
    width: 900,
    height: 700,
  });
}

test("手机：消息长按菜单、附件动作表、本地菜单与气泡逐一打开/选择/关闭", async () => {
  const app = await openPhone();
  await app.waitFor("id:menu-fixture-status");

  const trigger = app.layout("id:msg-trigger")!;
  const statusBefore = app.layout("id:menu-fixture-status")!;

  // 1) 消息长按菜单（IosMenu fixed）：贴近触发键、保留 gap、不挤占文档流。
  await app.longPress("id:msg-trigger");
  await app.waitFor("id:message-actions-menu");
  await app.wait(280);
  const msgMenu = app.layout("id:message-actions-menu")!;
  expect(app.texts()).toContain("查看过程");
  expect(app.texts()).toContain("复制");
  expect(app.texts()).toContain("编辑");
  expect(app.texts()).toContain("重新生成");
  expect(app.texts()).toContain("删除");
  expect(app.layout("id:menu-fixture-status")!.y).toBe(statusBefore.y);
  const belowGap = msgMenu.y - (trigger.y + trigger.height);
  const aboveGap = trigger.y - (msgMenu.y + msgMenu.height);
  const msgGap = Math.abs(belowGap) < Math.abs(aboveGap) ? belowGap : aboveGap;
  expect(msgGap).toBeGreaterThanOrEqual(4);
  expect(msgGap).toBeLessThanOrEqual(12);

  // 编辑 → 关闭菜单并打开编辑 Sheet（FloatingSheet/IosSheet）。
  await app.press("label:编辑");
  await app.waitFor("text:编辑消息");
  await app.waitUntil(() => app.layout("id:message-actions-menu") === null);
  await app.press("label:关闭编辑消息");
  await app.waitUntil(() => app.layout("text:编辑消息") === null);

  // 删除 → 删除确认 Sheet。
  await app.longPress("id:msg-trigger");
  await app.waitFor("id:message-actions-menu");
  await app.press("label:删除");
  await app.waitFor("text:删除这条消息？");
  await app.press("label:取消");
  await app.waitUntil(() => app.layout("text:删除这条消息？") === null);

  // 2) 附件来源（IosActionSheet）：图标 + 描述选项、选择后回落、取消键读屏名。
  await app.press("id:open-attach");
  await app.waitFor("id:attachment-sheet");
  expect(app.texts()).toContain("上传文件");
  expect(app.texts()).toContain("图片");
  expect(app.texts()).toContain("拍摄");
  await app.press("label:图片");
  await app.waitUntil(() => app.texts().join(" ").includes("ATTACH=image"));
  await app.waitUntil(() => app.layout("id:attachment-sheet") === null);

  await app.press("id:open-attach");
  await app.waitFor("id:attachment-sheet");
  await app.press("label:关闭添加附件");
  await app.waitUntil(() => app.layout("id:attachment-sheet") === null);
  // Android 返回键同样能关闭动作表（根级 Overlay）。
  await app.press("id:open-attach");
  await app.waitFor("id:attachment-sheet");
  await app.back();
  await app.waitUntil(() => app.layout("id:attachment-sheet") === null);

  // 3) 本地 IosMenu（phone）：图标 / 选中勾 / 禁用项 / 破坏性项 / 底部说明。
  await app.press("id:open-local-menu");
  await app.waitFor("id:local-menu");
  expect(app.texts()).toContain("操作");
  expect(app.texts()).toContain("置顶");
  expect(app.texts()).toContain("禁用项");
  expect(app.texts()).toContain("底部说明");
  await app.press("id:local-pin");
  await app.waitUntil(() => app.texts().join(" ").includes("LOCAL=pin"));
  await app.waitUntil(() => app.layout("id:local-menu") === null);

  // 4) IosPopover（iOS 规格）：打开显示内容，点遮罩收起。
  await app.press("id:open-popover");
  await app.waitFor("text:气泡内容");
  expect(app.layout("id:fixture-popover") !== null).toBe(true);
  await app.press("id:fixture-popover-backdrop", { position: { x: 4, y: 4 } });
  await app.waitUntil(() => app.layout("id:fixture-popover") === null);
});

test("桌面：右键菜单走 macOS 27 菜单规格，悬停高亮、破坏性项、底部说明与 macOS 气泡", async () => {
  const app = await openDesktop();
  await app.waitFor("id:menu-fixture-status");

  // 1) 右键消息 → 桌面密度 IosMenu（macOS 27）：244pt 宽、r=12、24pt 行。
  await app.rightClick("id:msg-trigger");
  await app.waitFor("id:message-actions-menu");
  await app.wait(280);
  const msgMenu = app.layout("id:message-actions-menu")!;
  expect(msgMenu.width).toBe(244);
  expect(app.texts()).toContain("复制");
  await app.press("label:复制");
  await app.waitUntil(() => app.layout("id:message-actions-menu") === null);

  // 2) 附件动作表桌面版（居中对话框形态）。
  await app.press("id:open-attach");
  await app.waitFor("id:attachment-sheet");
  expect(app.texts()).toContain("上传文件");
  await app.press("label:拍摄");
  await app.waitUntil(() => app.texts().join(" ").includes("ATTACH=camera"));
  await app.waitUntil(() => app.layout("id:attachment-sheet") === null);

  // 3) 本地桌面 IosMenu：悬停蓝底高亮（macOS menuHoverBg）、禁用项不可点、删除项可用。
  await app.press("id:open-local-menu");
  await app.waitFor("id:local-menu");
  expect(app.layout("id:local-menu")!.width).toBe(244);
  await app.hover("id:local-pin");
  expect((app.viewStyle("id:local-pin")?.backgroundColor ?? "").toLowerCase().startsWith("#0069f9")).toBe(true);
  let disabledBlocked = false;
  try {
    await app.press("id:local-disabled");
  } catch {
    disabledBlocked = true;
  }
  expect(disabledBlocked).toBe(true);
  await app.press("id:local-delete");
  await app.waitUntil(() => app.texts().join(" ").includes("LOCAL=delete"));
  await app.waitUntil(() => app.layout("id:local-menu") === null);

  // 4) 桌面 Inspector 气泡（macOS 27 规格）：r=20，点遮罩 / Escape 收起。
  await app.press("id:open-popover");
  await app.waitFor("text:气泡内容");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.layout("id:fixture-popover") === null);
  await app.press("id:open-popover");
  await app.waitFor("text:气泡内容");
  await app.press("id:fixture-popover-backdrop", { position: { x: 4, y: 4 } });
  await app.waitUntil(() => app.layout("id:fixture-popover") === null);

  // 5) 桌面消息菜单 Escape 关闭。
  await app.longPress("id:msg-trigger");
  await app.waitFor("id:message-actions-menu");
  await app.keyboard.press("escape");
  await app.waitUntil(() => app.layout("id:message-actions-menu") === null);
});

// 统一后的 Sheet / 对话框 / 检查器逐一打开验收（手机 iOS 27 形态 + 桌面 macOS 27 形态）。

import { expect, open, test } from "nsh/test";

async function openPhone() {
  return open("./modal-sheets-fixture.tsx", { platform: "android", width: 390, height: 844 });
}

async function openDesktop() {
  return open("./modal-sheets-fixture.tsx", { platform: "windows", width: 1000, height: 760 });
}

test("手机：统一工作表 / 模型编辑 / 查看过程 / 检查器 / 表上确认框逐一验收", async () => {
  const app = await openPhone();
  await app.waitFor("id:fixture-status");

  // 1) FloatingSheet（IosSheet 窄屏）：标题 / 副题 / 正文 / footer 完整可见，不裁切。
  await app.press("id:open-sheet");
  await app.waitFor("text:统一工作表");
  expect(app.texts()).toContain("FloatingSheet / IosSheet 验收");
  expect(app.texts()).toContain("工作表正文");
  const body = app.layout("text:工作表正文");
  const footer = app.layout("id:sheet-footer-text");
  expect(body !== null && !body.clipped).toBe(true);
  expect(footer !== null && !footer.clipped).toBe(true);
  expect((footer?.y ?? 999) + (footer?.height ?? 0)).toBeLessThanOrEqual(844);
  // Android 返回键关闭 FloatingSheet（根级 Overlay）。
  await app.back();
  await app.waitUntil(() => app.layout("text:统一工作表") === null);

  // 2) ModelEditSheet：编辑显示名并保存（primaryAction 生效）。
  await app.press("id:open-model");
  await app.waitFor("text:配置模型");
  expect(app.texts()).toContain("模型 ID");
  expect(app.texts()).toContain("deepseek-v4.1-flash");
  await app.clear("label:显示名称");
  await app.type("label:显示名称", "我的主力模型");
  await app.press("label:保存");
  await app.waitUntil(() => app.texts().join(" ").includes("SAVED=我的主力模型"));
  await app.waitUntil(() => app.layout("text:配置模型") === null);

  // 3) ProcessDrawer（查看过程）：轮次副题与过程条目可见，关闭回落。
  await app.press("id:open-process");
  await app.waitFor("text:查看过程");
  expect(app.texts().some((t) => t.includes("第 1 轮 · 帮我整理今天的安排"))).toBe(true);
  expect(app.texts()).toContain("思考了 2 秒");
  const processBody = app.layout("text:思考了 2 秒");
  expect(processBody !== null && !processBody.clipped).toBe(true);
  await app.press("label:关闭查看过程");
  await app.waitUntil(() => app.layout("text:查看过程") === null);

  // 4) Inspector（窄屏 IosSheet）：标题 / 副题 / 内容可见；Android 返回键可关闭。
  await app.press("id:open-inspector");
  await app.waitFor("text:AI 设置");
  expect(app.texts()).toContain("长记忆");
  expect(app.texts()).toContain("跨端续接");
  await app.back();
  await app.waitUntil(() => app.layout("text:AI 设置") === null);

  // 5) AlertDialog 压在 FloatingSheet 之上：取消后 Sheet 仍在，再关 Sheet。
  await app.press("id:open-alert-over-sheet");
  await app.waitFor("text:删除这条日程？");
  expect(app.texts()).toContain("统一工作表");
  await app.press("label:取消");
  await app.waitUntil(() => app.layout("text:删除这条日程？") === null);
  expect(app.texts().some((t) => t.includes("ALERT=closed") && t.includes("SHEET=open"))).toBe(true);
  await app.press("label:关闭统一工作表");
  await app.waitUntil(() => app.layout("text:统一工作表") === null);
});

test("桌面：macOS 27 居中卡片 / 弹窗 / 检查器气泡逐一验收", async () => {
  const app = await openDesktop();
  await app.waitFor("id:fixture-status");

  // 1) 桌面 FloatingSheet：居中卡片（macOS 27 规格），宽度不超过 420，footer 可见。
  await app.press("id:open-sheet");
  await app.waitFor("text:统一工作表");
  const panel = app.layout("id:floating-sheet-panel");
  expect(panel !== null).toBe(true);
  expect(panel!.width).toBeLessThanOrEqual(420);
  expect(panel!.width).toBeGreaterThan(300);
  const footer = app.layout("id:sheet-footer-text");
  const deskBody = app.layout("text:工作表正文");
  expect(footer !== null && !footer.clipped).toBe(true);
  expect(deskBody !== null && !deskBody.clipped).toBe(true);
  await app.press("label:关闭统一工作表");
  await app.waitUntil(() => app.layout("text:统一工作表") === null);

  // 2) 桌面 ModelEditSheet：宽 520 卡片，保存回写。
  await app.press("id:open-model");
  await app.waitFor("text:配置模型");
  const modelPanel = app.layout("id:model-edit-sheet-panel");
  expect(modelPanel !== null && modelPanel.width <= 520).toBe(true);
  await app.press("label:保存");
  await app.waitUntil(() => app.texts().join(" ").includes("SAVED=DeepSeek V4"));
  await app.waitUntil(() => app.layout("text:配置模型") === null);

  // 3) 桌面 ProcessDrawer：居中卡片，过程条目可见。
  await app.press("id:open-process");
  await app.waitFor("text:查看过程");
  expect(app.texts()).toContain("思考了 2 秒");
  const deskProcessBody = app.layout("text:思考了 2 秒");
  expect(deskProcessBody !== null && !deskProcessBody.clipped).toBe(true);
  await app.press("label:关闭查看过程");
  await app.waitUntil(() => app.layout("text:查看过程") === null);

  // 4) 桌面 Inspector：macOS 27 气泡（IosPopover density=macos），右下方显示。
  await app.press("id:open-inspector");
  await app.waitFor("id:inspector-popover");
  expect(app.texts()).toContain("AI 设置");
  expect(app.texts()).toContain("长记忆");
  const pop = app.layout("id:inspector-popover");
  expect(pop !== null && !pop.clipped).toBe(true);
  await app.press("label:关闭");
  await app.waitUntil(() => app.layout("id:inspector-popover") === null);

  // 5) 桌面 AlertDialog 压在 Sheet 之上：确认键可点。
  await app.press("id:open-alert-over-sheet");
  await app.waitFor("text:删除这条日程？");
  await app.press("label:删除");
  await app.waitUntil(() => app.texts().join(" ").includes("SAVED=deleted"));
  await app.waitUntil(() => app.layout("text:删除这条日程？") === null);
  expect(app.texts()).toContain("统一工作表");
  await app.press("label:关闭统一工作表");
  await app.waitUntil(() => app.layout("text:统一工作表") === null);
});

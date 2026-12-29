// 持久舞台（主动服务 ↔ 全部历史 ↔ 单会话 ChatPage）端到端流程验收：
// - 首页输入发送 → 新建会话 → 切到全部历史层并渲染用户气泡与 AI 流式回复；
// - 历史层顶栏进入当前会话单会话 ChatPage（不离开舞台、AiDock 常驻）→ 打开分支结构弹窗 → 返回历史层。

import { open, expect, test } from "nsh/test";
import type { StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";

function makeNetwork() {
  const now = Date.now();
  const messages: Array<Record<string, unknown>> = [
    {
      message_id: "m_u1",
      conversation_id: "conv_e2e",
      role: "user",
      text: "历史预置问题",
      seq: 1,
      created_at: now - 5 * 60_000,
      state: "final",
      parts: [{ kind: "text", text: "历史预置问题" }],
    },
    {
      message_id: "m_a1",
      conversation_id: "conv_e2e",
      role: "assistant",
      text: "历史预置回答",
      seq: 2,
      created_at: now - 5 * 60_000 + 2000,
      state: "final",
      parts: [{ kind: "text", text: "历史预置回答" }],
    },
  ];
  let convCounter = 0;
  let msgSeq = 2;

  return {
    [`GET ${BASE}/v1/agenda`]: () => ({ body: { items: [], cursor: 0, has_more: false } }),
    [`GET ${BASE}/v1/conversations`]: () => ({
      body: {
        conversations: convCounter > 0
          ? [{ conversation_id: "conv_e2e", title: "历史预置问题", created_at: now - 600_000, updated_at: now, last_message_preview: "历史预置回答" }]
          : [],
        cursor: 0,
        has_more: false,
      },
    }),
    [`POST ${BASE}/v1/conversations`]: () => {
      convCounter += 1;
      return { body: { conversation_id: "conv_e2e" } };
    },
    [`GET ${BASE}/v1/conversations/conv_e2e/messages?*`]: () => ({
      body: { messages, cursor: msgSeq, has_more: false },
    }),
    [`GET ${BASE}/v1/conversations/conv_e2e/messages`]: () => ({
      body: { messages, cursor: msgSeq, has_more: false },
    }),
    [`POST ${BASE}/v1/runs`]: (req: StubRequest) => {
      const body = (typeof req.body === "string" ? JSON.parse(req.body) : {}) as { prompt?: string };
      const prompt = typeof body.prompt === "string" ? body.prompt : "追问";
      msgSeq += 1;
      messages.push({
        message_id: `m_u${msgSeq}`,
        conversation_id: "conv_e2e",
        role: "user",
        text: prompt,
        seq: msgSeq,
        created_at: now,
        state: "final",
        parts: [{ kind: "text", text: prompt }],
      });
      return { body: { run_id: "run_e2e" } };
    },
    [`GET ${BASE}/v1/runs/run_e2e/approvals`]: () => ({ body: { approvals: [] } }),
    [`GET ${BASE}/v1/runs/run_e2e?*`]: () => ({
      body: {
        run_id: "run_e2e",
        status: "completed",
        cursor: 1,
        events: [{ seq: 1, kind: "run.completed", payload: { text: "这是 AI 的舞台回复" } }],
      },
    }),
    [`GET ${BASE}/v1/runs/run_e2e`]: () => ({
      body: {
        run_id: "run_e2e",
        status: "completed",
        cursor: 1,
        events: [{ seq: 1, kind: "run.completed", payload: { text: "这是 AI 的舞台回复" } }],
      },
    }),
    [`GET ${BASE}/v1/approvals`]: () => ({ body: { approvals: [] } }),
    [`GET ${BASE}/v1/approvals?*`]: () => ({ body: { approvals: [] } }),
    [`GET ${BASE}/v1/devices`]: () => ({ body: { devices: [] } }),
    [`GET ${BASE}/v1/providers`]: () => ({
      body: {
        configured: true,
        providers: [
          {
            id: "opencode",
            name: "OpenCode",
            base_url: "https://opencode.ai/inference/go/openai/v1",
            enabled: true,
            has_key: true,
            models: [{ id: "deepseek-v4.1-flash", display_name: "DeepSeek V4 Flash", max_tokens: 1_048_576, supports_tools: true, capabilities: ["fc"] }],
          },
        ],
        active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
        warnings: [],
        config_path: "C:/data/providers.json",
      },
    }),
    [`GET ${BASE}/v1/memories`]: () => ({ body: { memories: [], config_path: "C:/data/memory.jsonl", corrupt_lines: 0 } }),
    [`GET ${BASE}/v1/approvals/standing`]: () => ({ body: { standing: [], tools: [] } }),
    [`GET ${BASE}/v1/profile`]: () => ({ body: { profile: "", config_path: "C:/data/profile.json", updated_at_ms: 0 } }),
    [`GET ${BASE}/v1/ai/connectors`]: () => ({ body: { connectors: [], config_path: "C:/data/connectors.json" } }),
  } satisfies Record<string, (request: StubRequest) => StubResponse>;
}

test("舞台端到端：输入框发送进入历史层、进入单会话与分支树、返回与层切换", async () => {
  const app = await open("../App.tsx", {
    platform: "android",
    width: 390,
    height: 844,
    network: makeNetwork(),
  });
  await app.wait(700);

  // 预置会话进入历史层（底栏 AI 历史入口或直接点击底部 AI tab）
  await app.press("id:tabbar-main >> AI");
  await app.wait(400);
  expect(app.layout("id:ai-proactive-shell") !== null).toBe(true);

  // 通过分段/历史入口：先从历史页查看。切到历史层走 shell 顶栏历史按钮（若有）或直接验证首页发送链路。
  await app.press("id:composer-editor");
  await app.waitFor("id:ai-dock-collapse");
  await app.type("id:composer-editor", "舞台端到端消息");
  await app.press("id:ai-dock-send");

  // 发送成功后进入全部历史层（AiProactiveShell 持久存在，不整页重挂）
  await app.waitFor("id:history-new-session", { timeout: 8000 });
  await app.wait(1200);
  const textsAfterSend = app.texts();
  expect(textsAfterSend.some((t) => t.includes("舞台端到端消息"))).toBe(true);
  expect(textsAfterSend.some((t) => t.includes("这是 AI 的舞台回复"))).toBe(true);
  // 发送后草稿清空
  expect(app.texts()).not.toContain("发送失败");

  // 历史层顶栏进入当前会话单会话 ChatPage
  await app.waitFor("id:history-open-bound-chat", { timeout: 5000 });
  await app.press("id:history-open-bound-chat");
  await app.waitFor("id:chat-page-back", { timeout: 5000 });
  await app.wait(300);

  // 打开分支结构弹窗并关闭
  await app.press("id:chat-branch-tree-open");
  await app.wait(500);
  expect(app.texts().some((t) => t.includes("点击任意消息可切换到该支线"))).toBe(true);
  await app.press("关闭");
  await app.wait(400);

  // 返回历史层（舞台未卸载，AiDock 常驻）
  await app.press("id:chat-page-back");
  await app.waitUntil(() => app.layout("id:chat-page-back") === null, { timeout: 5000 });
  expect(app.layout("id:ai-proactive-shell") !== null).toBe(true);
  expect(app.layout("id:composer-editor") !== null).toBe(true);
});

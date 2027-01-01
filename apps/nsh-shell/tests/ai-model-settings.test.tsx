// AI 模型配置三页（管理服务商 / 新增来源 / 选用模型）的端到端 UI 验收（本机模式）：
// - 选用模型：摘要策略、摘要模型、记忆模型区块与本地模型工作表；
// - 新增来源：选择供应商、新增自定义模型、保存后回到管理服务商列表；
// - 模型配置抽屉：在服务商编辑页里打开并保存模型级设置。

import { open, expect, test } from "nsh/test";
import type { App, StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";

async function openSettings(): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {},
  });
  await app.wait(500);
  await app.press("AI");
  await app.wait(400);
  await app.press("AI 设置");
  await app.waitFor("AI 控制中心");
  return app;
}

test("选用模型页：摘要策略与记忆模型区块可用，本地模型工作表可打开", async () => {
  const app = await openSettings();
  await app.press("选用模型");
  await app.waitFor("思考摘要模型配置");

  const texts = app.texts();
  expect(texts).toContain("摘要策略");
  expect(texts).toContain("结束后常驻显示摘要行");
  expect(texts).toContain("记忆模型");
  expect(texts).toContain("本地内置");
  expect(texts).toContain("在线服务商");

  // 切到「仅结束时完整摘要」：摘要模型区出现。
  await app.press("仅结束时完整摘要");
  await app.waitFor("摘要模型");
  expect(app.texts()).toContain("跟随聊天模型");
  expect(app.texts()).toContain("固定默认");

  // 打开本地记忆模型工作表。
  await app.press("本地记忆模型");
  await app.waitFor("离线导入");
  expect(app.texts()).toContain("本地记忆模型");
});

test("新增来源：选择供应商预设、新增自定义模型并保存回管理服务商列表", async () => {
  const app = await openSettings();
  await app.press("添加服务商");
  await app.waitFor("新增来源");
  expect(app.texts()).toContain("添加模型");
  expect(app.texts()).toContain("拉取模型");

  // 选择内置预设（DeepSeek）自动填 Base URL。
  await app.press("选择供应商");
  await app.waitFor("供应商预设");
  await app.press("DeepSeek");
  await app.waitUntil(() => app.layout("text:供应商预设") === null);

  await app.type("label:服务商别名", "本地测试模型");
  await app.clear("label:Base URL");
  await app.type("label:Base URL", "http://127.0.0.1:11434/v1");

  // 新增自定义模型 → 配置模型抽屉。
  await app.press("新增自定义模型");
  await app.waitFor("Model ID");
  await app.type("label:Model ID", "qwen2.5:14b");
  await app.press("label:保存");
  await app.waitUntil(() => app.layout("text:Model ID") === null);
  await app.waitFor("qwen2.5:14b");

  await app.press("label:保存服务商");
  await app.waitFor("本地测试模型");
  const texts = app.texts();
  expect(texts).toContain("本地测试模型");
  expect(texts).toContain("1 个模型");
  expect(texts.some((text) => text.includes("1 个可用"))).toBe(true);

  // 点进服务商编辑页：模型列表仍在，打开模型配置抽屉。
  await app.press("服务商 本地测试模型");
  await app.waitFor("测试连接");
  await app.press("配置模型 qwen2.5:14b");
  await app.waitFor("支持思考");
  await app.press("多模态支持 视觉");
  await app.press("label:保存");
  await app.waitUntil(() => app.layout("text:支持思考") === null);
});

test("在线模式：保存服务商携带模型级设置，思考摘要配置走 /v1/ai/process-settings", async () => {
  let savedBody: Record<string, unknown> | null = null;
  let processBody: Record<string, unknown> | null = null;
  let processSaved = false;
  const providers = () => ({
    configured: savedBody !== null,
    providers:
      savedBody === null
        ? []
        : [
            {
              id: "deepseek",
              name: "在线 DeepSeek",
              base_url: "https://api.deepseek.com/v1",
              enabled: true,
              has_key: true,
              api_key: "sk-t••••••6789",
              api_format: "chat",
              preset_id: "deepseek",
              context_window: 131072,
              custom_headers: [],
              models: [
                {
                  id: "deepseek-chat",
                  display_name: "deepseek-chat",
                  deployment: null,
                  max_tokens: 131072,
                  supports_tools: true,
                  capabilities: ["fc"],
                },
              ],
            },
          ],
    active:
      savedBody === null
        ? null
        : { provider: "deepseek", model: "deepseek-chat", requested_missing: null },
    warnings: [],
    config_path: "C:/data/providers.json",
  });
  const processView = () => ({
    summary_model_config_id: null,
    summary_model: null,
    thinking_summary_strategy: processSaved ? "end_only" : "realtime",
    thinking_summary_interval_ms: 3000,
    thinking_summary_window_ms: 8000,
    min_summary_show_ms: 300,
    hide_summary_immediately_on_round_end: false,
    keep_summary_bar_after_round_end: true,
  });
  const network: Record<string, (request: StubRequest) => StubResponse> = {
    [`GET ${BASE}/v1/agenda`]: () => ({ body: { items: [], cursor: 0, has_more: false } }),
    [`GET ${BASE}/v1/conversations`]: () => ({
      body: { conversations: [], cursor: 0, has_more: false },
    }),
    [`GET ${BASE}/v1/providers`]: () => ({ body: providers() }),
    [`POST ${BASE}/v1/providers`]: (request: StubRequest) => {
      savedBody = JSON.parse(String(request.body ?? "{}")) as Record<string, unknown>;
      return { body: providers() };
    },
    [`GET ${BASE}/v1/ai/process-settings`]: () => ({ body: processView() }),
    [`PUT ${BASE}/v1/ai/process-settings`]: (request: StubRequest) => {
      processBody = JSON.parse(String(request.body ?? "{}")) as Record<string, unknown>;
      processSaved = processBody.thinking_summary_strategy === "end_only";
      return { body: { ...processView(), ...processBody } };
    },
    [`GET ${BASE}/v1/memories`]: () => ({
      body: { memories: [], config_path: "C:/data/memory.jsonl", corrupt_lines: 0 },
    }),
    [`GET ${BASE}/v1/approvals/standing`]: () => ({ body: { standing: [], tools: [] } }),
    [`GET ${BASE}/v1/profile`]: () => ({
      body: { profile: "", config_path: "C:/data/profile.json", updated_at_ms: 0 },
    }),
    [`GET ${BASE}/v1/ai/connectors`]: () => ({
      body: { connectors: [], config_path: "C:/data/connectors.json" },
    }),
  };

  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network,
  });
  await app.wait(500);
  await app.press("AI");
  await app.wait(400);
  await app.press("AI 设置");
  await app.waitFor("AI 控制中心");

  // 选用模型 → 修改摘要策略：PUT /v1/ai/process-settings 携带 snake_case 字段。
  await app.press("选用模型");
  await app.waitFor("思考摘要模型配置");
  await app.press("仅结束时完整摘要");
  await app.waitUntil(() => processBody !== null);
  expect(processBody!.thinking_summary_strategy).toBe("end_only");

  // 新增来源 → 保存服务商：请求体带 preset_id / model_settings / custom_headers。
  await app.press("模型与服务商");
  await app.press("添加服务商");
  await app.waitFor("新增来源");
  await app.press("选择供应商");
  await app.press("DeepSeek");
  await app.type("label:服务商别名", "在线 DeepSeek");
  await app.type("label:API Key", "sk-test-12345678901234567890");
  await app.press("新增自定义模型");
  await app.waitFor("Model ID");
  await app.type("label:Model ID", "deepseek-chat");
  await app.press("label:保存");
  await app.waitUntil(() => app.layout("text:Model ID") === null);
  await app.press("label:保存服务商");
  await app.waitUntil(() => savedBody !== null);

  expect(savedBody!.preset_id).toBe("deepseek");
  expect(savedBody!.context_window).toBe(131072);
  const settings = savedBody!.model_settings as Record<string, Record<string, unknown>>;
  expect(settings["deepseek-chat"]).toBeTruthy();
  expect(settings["deepseek-chat"].enabled).toBe(true);
  expect(Array.isArray(settings["deepseek-chat"].input_types)).toBe(true);
  expect(String(savedBody!.model_list)).toContain("+deepseek-chat");
});

// AI 页「模型入口」的验收：输入条模型芯片 → 模型选择 Sheet → 切换。
//
// 顶部模型徽章与内联详情已收进输入条：用户改完配置最需要的仍是「我现在用的是什么」，
// 但入口改在用户正在打字的输入条里（与 DSH Go 的模型芯片一致），完整清单放到 Sheet。
//
// 用 `network` 桩而不是真服务端：这里要验的是"拿到数据后渲染成什么样"。

import { open, expect, test } from "nsh/test";
import type { App, StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";

interface Model {
  id: string;
  display_name: string;
  deployment: string | null;
  max_tokens: number | null;
  supports_tools: boolean;
  capabilities: string[];
}

interface Provider {
  id: string;
  name: string;
  base_url: string;
  enabled: boolean;
  has_key: boolean;
  api_key: string;
  models: Model[];
}

interface Memory {
  memory_id: string;
  kind: string;
  content: string;
  source: string;
  confidence: number;
  created_at: number;
}

interface ProviderState {
  configured: boolean;
  providers: Provider[];
  active: { provider: string; model: string; requested_missing: string | null } | null;
  warnings: string[];
  config_path: string;
  switchedTo: string | null;
}

function createState(): ProviderState {
  return {
    configured: true,
    providers: [
      {
        id: "opencode",
        name: "OpenCode",
        base_url: "https://opencode.ai/inference/go/openai/v1",
        enabled: true,
        has_key: true,
        api_key: "oc_s••••••qNQ2",
        models: [
          {
            id: "deepseek-v4.1-flash",
            display_name: "DeepSeek V4 Flash（快）",
            deployment: null,
            max_tokens: 1_048_576,
            supports_tools: true,
            capabilities: ["fc", "vision", "reasoning"],
          },
          {
            id: "deepseek-v4.1-pro",
            display_name: "DeepSeek V4 Pro",
            deployment: null,
            max_tokens: 131_072,
            supports_tools: true,
            capabilities: ["fc", "reasoning"],
          },
        ],
      },
    ],
    active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
    warnings: [],
    config_path: "C:/data/providers.json",
    switchedTo: null,
  };
}

function view(state: ProviderState) {
  return {
    configured: state.configured,
    providers: state.providers,
    active: state.active,
    warnings: state.warnings,
    config_path: state.config_path,
  };
}

function host(
  state: ProviderState,
  memories: Memory[],
): Record<string, (request: StubRequest) => StubResponse> {
  return {
    // 连上服务器 = 能读出日程。缺了这个桩，壳会判定「服务器不可达」并回落到本机模式。
    [`GET ${BASE}/v1/agenda`]: () => ({
      body: { items: [], cursor: 0, has_more: false },
    }),
    [`GET ${BASE}/v1/conversations`]: () => ({
      body: {
        conversations: [
          { conversation_id: "conv_1", title: "模型验收", created_at: 1_797_000_000_000 },
        ],
        cursor: 0,
        has_more: false,
      },
    }),
    [`GET ${BASE}/v1/conversations/*/messages*`]: () => ({
      body: {
        messages: [
          {
            message_id: "msg_1",
            conversation_id: "conv_1",
            role: "user",
            text: "你好",
            parts: [{ kind: "text", text: "你好" }],
            state: "final",
            seq: 1,
            created_at: 1_797_000_000_000,
          },
        ],
        cursor: 1,
        has_more: false,
      },
    }),
    [`GET ${BASE}/v1/providers`]: () => ({ body: view(state) }),
    [`POST ${BASE}/v1/providers/active`]: (request: StubRequest) => {
      const payload = (request.body ? JSON.parse(String(request.body)) : {}) as {
        model?: string;
      };
      const next = payload.model ?? "";
      const provider = state.providers.find((item) =>
        item.models.some((model) => model.id === next),
      );
      state.active = {
        provider: provider?.id ?? "",
        model: next,
        requested_missing: null,
      };
      state.switchedTo = next;
      return { body: view(state) };
    },
    [`GET ${BASE}/v1/memories`]: () => ({
      body: {
        memories,
        config_path: "C:/data/memory.jsonl",
        corrupt_lines: 0,
      },
    }),
  };
}

async function boot(state: ProviderState, memories: Memory[]): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: host(state, memories),
  });
  await app.wait(600);
  // 直接进 AI 页：导航是文本按钮。
  await app.press("AI");
  await app.wait(600);
  return app;
}

function memories(): Memory[] {
  return [
    {
      memory_id: "mem_1",
      kind: "semantic",
      content: "用户叫李雷",
      source: "user_explicit",
      confidence: 0.95,
      created_at: 1_797_000_000_000,
    },
    {
      memory_id: "mem_2",
      kind: "semantic",
      content: "用户晚上九点后不工作",
      source: "model_candidate",
      confidence: 0.5,
      created_at: 1_797_000_001_000,
    },
  ];
}

test("输入条显示当前模型，点开选择 Sheet 能看全清单并切换", async () => {
  const state = createState();
  const app = await boot(state, memories());
  await app.waitFor("DeepSeek V4 Flash（快）");

  expect(app.texts()).toContain("DeepSeek V4 Flash（快）");

  await app.press("id:model-selector-trigger");
  await app.waitFor("id:model-card-deepseek-v4.1-pro");
  const sheetTexts = app.texts();
  expect(sheetTexts).toContain("OpenCode");
  expect(sheetTexts).toContain("DeepSeek V4 Pro");
  // 模型卡带 ≥1M 上下文档位胶囊（AI-Bulter formatContextTierPill）。
  expect(sheetTexts.some((text) => text.includes("1M"))).toBe(true);

  await app.press("id:model-card-deepseek-v4.1-pro");
  await app.waitUntil(() => state.switchedTo === "deepseek-v4.1-pro");
  expect(state.switchedTo).toBe("deepseek-v4.1-pro");
});

test("记忆入口显示条数，展开后能看到内容与来源", async () => {
  const app = await boot(createState(), memories());
  await app.waitFor("id:model-selector-trigger");
  await app.press("id:model-selector-trigger");
  await app.waitFor("管理模型配置");
  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  await app.press("记忆与画像");
  await app.waitFor("用户叫李雷");

  const texts = app.texts();
  expect(texts).toContain("用户叫李雷");
  expect(texts).toContain("用户晚上九点后不工作");
  // 来源必须标出来：用户有权知道哪句是他说的、哪句是 AI 归纳的。
  expect(texts).toContain("你指定的 · 置信度 95%");
  expect(texts).toContain("AI 总结的 · 置信度 50%");
});

test("没有配置模型时入口写「配置模型」，Sheet 里引导去添加", async () => {
  const state = createState();
  state.configured = false;
  state.providers = [];
  state.active = null;
  const app = await boot(state, []);
  await app.waitFor("id:model-selector-trigger");
  await app.press("id:model-selector-trigger");
  await app.waitFor("还没有配置模型服务商");
  expect(app.texts()).toContain("管理模型配置");

  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  expect(app.texts()).toContain("还没有配置模型");
});

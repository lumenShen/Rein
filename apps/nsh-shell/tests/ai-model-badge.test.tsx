// AI 页「我现在用的是什么模型 / 它记得什么」的验收。
//
// 这两块是准测 A（自证）的落点：用户改完配置最需要的不是"再发一句试试"，而是
// **直接看到系统现在用的是谁、它记住了什么**。所以断言的不是组件存在，而是文本内容。
//
// 用 `network` 桩而不是真服务端：这里要验的是"拿到数据后渲染成什么样"，
// 后者由服务端的集成测试覆盖。

import { open, expect, test } from "nsh/test";
import type { App, StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";

interface Memory {
  memory_id: string;
  kind: string;
  content: string;
  source: string;
  confidence: number;
  created_at: number;
}

function host(memories: Memory[]): Record<string, (request: StubRequest) => StubResponse> {
  return {
    // 连上服务器 = 能读出日程。缺了这个桩，壳会判定「服务器不可达」并回落到本机模式，
    // 而本机模式没有服务商配置接口（那条链是服务端职责）——这组用例要验的正是服务端那条链。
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
    // 服务商：一个支持工具、1M 上下文的模型。徽章应当原样显示这三个信息。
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
            api_key: "oc_s••••••qNQ2",
            models: [
              {
                id: "deepseek-v4.1-flash",
                display_name: "DeepSeek V4 Flash（快）",
                deployment: null,
                max_tokens: 1048576,
                supports_tools: true,
                capabilities: ["fc", "vision"],
              },
            ],
          },
        ],
        active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
        warnings: [],
        config_path: "C:/data/providers.json",
      },
    }),
    [`GET ${BASE}/v1/memories`]: () => ({
      body: {
        memories,
        config_path: "C:/data/memory.jsonl",
        corrupt_lines: 0,
      },
    }),
  };
}

async function boot(memories: Memory[]): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: host(memories),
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

test("AI 页显示当前模型：名字、可用工具、上下文", async () => {
  const app = await boot(memories());
  await app.waitFor("DeepSeek V4 Flash（快）");

  const texts = app.texts();
  expect(texts).toContain("DeepSeek V4 Flash（快）");
  expect(texts).toContain("· 可用工具");
  expect(texts).toContain("· 1M 上下文");
});

test("点详情展开服务商与模型清单", async () => {
  const app = await boot(memories());
  await app.waitFor("DeepSeek V4 Flash（快）");

  await app.press("详情");
  await app.waitFor("服务商");

  const texts = app.texts();
  expect(texts).toContain("OpenCode");
  expect(texts).toContain("https://opencode.ai/inference/go/openai/v1");
  // 密钥只以打码形式出现。
  expect(texts).toContain("密钥 oc_s••••••qNQ2");
  // 配置文件位置要能看见——用户想手改时不用猜。
  expect(texts).toContain("C:/data/providers.json");
});

test("记忆入口显示条数，展开后能看到内容与来源", async () => {
  const app = await boot(memories());
  await app.waitFor("🧠 记忆 2");

  await app.press("查看");
  await app.waitFor("用户叫李雷");

  const texts = app.texts();
  expect(texts).toContain("用户叫李雷");
  expect(texts).toContain("用户晚上九点后不工作");
  // 来源必须标出来：用户有权知道哪句是他说的、哪句是 AI 归纳的。
  expect(texts).toContain("你指定的 · 置信度 95%");
  expect(texts).toContain("AI 总结的 · 置信度 50%");
});

test("没有配置模型时不说「出错」，而是说「还没配」", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: {
      ...host([]),
      [`GET ${BASE}/v1/providers`]: () => ({
        body: {
          configured: false,
          providers: [],
          active: null,
          warnings: [],
          config_path: "C:/data/providers.json",
        },
      }),
    },
  });
  await app.wait(600);
  await app.press("AI");
  await app.wait(600);
  // `waitFor` 是整串匹配，不是子串匹配。
  await app.waitFor("还没有配置模型 · 点这里看怎么配");

  expect(app.texts()).toContain("还没有配置模型 · 点这里看怎么配");
});

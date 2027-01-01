// AI 控制中心（/ai/settings）的端到端 UI 验收：
// - 模型与服务商：当前生效模型、渠道列表 → 详情子页里的连接测试与编辑入口、真实 warnings；
// - 记忆与每日 Reflect：手动记一条、手动触发 Reflect（正常写入 / 当天已跑过）；
// - 自动放行权限：列出已放行工具并支持一键撤销，同时展示服务端已注册工具清单。

import { open, expect, test } from "nsh/test";
import type { App, StubRequest, StubResponse } from "nsh/test";

const BASE = "http://127.0.0.1:8080";

interface TestState {
  providers: Array<{
    id: string;
    name: string;
    base_url: string;
    enabled: boolean;
    has_key: boolean;
    api_key: string;
    models: Array<{
      id: string;
      display_name: string;
      deployment: string | null;
      max_tokens: number | null;
      supports_tools: boolean;
      capabilities: string[];
    }>;
  }>;
  active: { provider: string; model: string; requested_missing: string | null } | null;
  warnings: string[];
  memories: Array<{
    memory_id: string;
    kind: string;
    content: string;
    source: string;
    confidence: number;
    created_at: number;
  }>;
  standing: Array<{
    tool: string;
    title: string;
    risk: string;
    created_at_ms: number;
  }>;
  reflectCalledWithForce: boolean[];
}

function createState(): TestState {
  return {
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
            capabilities: ["fc", "reasoning"],
          },
        ],
      },
    ],
    active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
    warnings: ["「bogus<9999」的 < 没有闭合，已忽略"],
    memories: [
      {
        memory_id: "mem_1",
        kind: "semantic",
        content: "用户叫李雷",
        source: "user_explicit",
        confidence: 0.95,
        created_at: 1_797_000_000_000,
      },
    ],
    standing: [
      {
        tool: "notes.save",
        title: "把用户让你记下的内容写进笔记",
        risk: "writes_own_data",
        created_at_ms: 1_797_000_000_000,
      },
    ],
    reflectCalledWithForce: [],
  };
}

function host(state: TestState): Record<string, (request: StubRequest) => StubResponse> {
  const providersBody = () => ({
    configured: state.providers.length > 0,
    providers: state.providers,
    active: state.active,
    warnings: state.warnings,
    config_path: "C:/data/providers.json",
  });
  return {
    // 连上服务器 = 能读出日程。缺了这个桩，壳会判定「服务器不可达」并回落到本机模式，
    // 而本机模式没有服务商配置接口（那条链是服务端职责）——这组用例要验的正是服务端那条链。
    [`GET ${BASE}/v1/agenda`]: () => ({
      body: { items: [], cursor: 0, has_more: false },
    }),
    [`GET ${BASE}/v1/conversations`]: () => ({
      body: { conversations: [], cursor: 0, has_more: false },
    }),
    [`GET ${BASE}/v1/providers`]: () => ({ body: providersBody() }),
    [`GET ${BASE}/v1/profile`]: () => ({
      body: {
        profile: "称呼：李雷\n职业：后端工程师",
        config_path: "C:/data/profile.json",
        updated_at_ms: 1_797_000_000_000,
      },
    }),
    [`PUT ${BASE}/v1/profile`]: (req) => {
      const parsed = (req.body ? JSON.parse(String(req.body)) : {}) as { profile?: string };
      return {
        body: {
          profile: parsed.profile ?? "",
          config_path: "C:/data/profile.json",
          updated_at_ms: 1_797_000_030_000,
        },
      };
    },
    [`GET ${BASE}/v1/ai/connectors`]: () => ({
      body: {
        connectors: [
          {
            id: "rein.time",
            name: "时间",
            description: "读取当前时间与日期。",
            icon: "timer",
            is_loop: false,
            source: "library",
            installed: true,
            enabled: true,
            default_installed: true,
            tools: [
              { name: "time.now", summary: "获取当前时间", risk: "read_only", needs_approval: false, registered: true },
            ],
          },
          {
            id: "rein.goal",
            name: "目标循环",
            description: "自动一轮接一轮推进目标，没有轮次上限。",
            icon: "repeat",
            is_loop: true,
            source: "library",
            installed: true,
            enabled: true,
            default_installed: true,
            tools: [
              { name: "goal", summary: "报告目标结果", risk: "read_only", needs_approval: false, registered: true },
            ],
          },
          {
            id: "rein.profile",
            name: "用户画像",
            description: "让 AI 把长期事实写进画像。",
            icon: "user",
            is_loop: false,
            source: "library",
            installed: false,
            enabled: false,
            default_installed: false,
            tools: [
              { name: "profile.remember", summary: "写入画像", risk: "writes_own_data", needs_approval: true, registered: true },
            ],
          },
        ],
        config_path: "C:/data/connectors.json",
      },
    }),
    [`PATCH ${BASE}/v1/ai/connectors/*`]: (req) => {
      const id = decodeURIComponent(req.url.split("/").pop() ?? "");
      const parsed = (req.body ? JSON.parse(String(req.body)) : {}) as {
        installed?: boolean;
        enabled?: boolean;
      };
      return {
        body: {
          connector: {
            id,
            name: "用户画像",
            description: "让 AI 把长期事实写进画像。",
            icon: "user",
            is_loop: false,
            source: "library",
            installed: parsed.installed ?? true,
            enabled: parsed.enabled ?? true,
            default_installed: false,
            tools: [
              { name: "profile.remember", summary: "写入画像", risk: "writes_own_data", needs_approval: true, registered: true },
            ],
          },
        },
      };
    },
    [`POST ${BASE}/v1/providers/test`]: () => ({
      body: { ok: true, status: 200, model_count: 37, message: "连接成功，这把密钥可以看到 37 个模型" },
    }),
    [`GET ${BASE}/v1/memories`]: () => ({
      body: {
        memories: state.memories,
        config_path: "C:/data/memory.jsonl",
        corrupt_lines: 0,
      },
    }),
    [`GET ${BASE}/v1/memories/embedding`]: () => ({
      body: {
        source: "local",
        active_backend: "local_hash_fallback",
        state: "not_loaded",
        model: "multilingual-e5-small",
        dim: 384,
        cache_dir: "C:/data/models/fastembed",
        cache_ready: false,
        phase: "idle",
        files_done: 0,
        files_total: 5,
        downloaded_bytes: 0,
        total_bytes: 0,
        overall_downloaded_bytes: 0,
        overall_total_bytes: 0,
        overall_percent: 0,
        current_file: null,
        error: null,
        provider_id: null,
        provider_name: null,
        local_state: "not_loaded",
        local_model: "multilingual-e5-small",
        local_dim: 384,
        local_error: null,
        total_memory_count: state.memories.length,
        cached_vectors: 0,
      },
    }),
    [`POST ${BASE}/v1/memories`]: (req) => {
      const parsed = (req.body ? JSON.parse(String(req.body)) : {}) as { content?: string };
      const id = `mem_${state.memories.length + 1}`;
      state.memories.push({
        memory_id: id,
        kind: "semantic",
        content: parsed.content ?? "",
        source: "user_explicit",
        confidence: 0.95,
        created_at: 1_797_000_010_000,
      });
      return { status: 201, body: { memory_id: id } };
    },
    [`POST ${BASE}/v1/reflect*`]: (req) => {
      const force = req.url.includes("force=true");
      state.reflectCalledWithForce.push(force);
      if (!force && state.reflectCalledWithForce.length > 1) {
        return {
          body: {
            skipped: 0,
            material_count: 0,
            memory_ids: [],
            already_ran_today: true,
            written: 1,
          },
        };
      }
      state.memories.push({
        memory_id: `mem_reflect_${state.reflectCalledWithForce.length}`,
        kind: "semantic",
        content: "用户每天早上跑步",
        source: "model_candidate",
        confidence: 0.5,
        created_at: 1_797_000_020_000,
      });
      return {
        body: {
          skipped: 0,
          material_count: 3,
          memory_ids: [`mem_reflect_${state.reflectCalledWithForce.length}`],
          already_ran_today: false,
        },
      };
    },
    [`GET ${BASE}/v1/approvals/standing`]: () => ({
      body: {
        standing: state.standing,
        tools: [
          { name: "time.now", summary: "获取当前时间", risk: "read_only" },
          { name: "notes.save", summary: "把用户让你记下的内容写进笔记", risk: "writes_own_data" },
          { name: "agenda.add_item", summary: "向日程中添加新安排", risk: "writes_own_data" },
        ],
      },
    }),
    [`DELETE ${BASE}/v1/approvals/standing/*`]: () => {
      state.standing = [];
      return { body: { tool: "notes.save", revoked: true } };
    },
  };
}

async function openControlCenter(state: TestState): Promise<App> {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 820,
    network: host(state),
  });
  await app.wait(500);
  await app.press("AI");
  await app.wait(500);
  // 经常驻输入条的模型选择 Sheet 点「管理模型配置」进入控制中心。
  await app.waitFor("id:model-selector-trigger");
  await app.press("id:model-selector-trigger");
  await app.waitFor("管理模型配置");
  await app.press("管理模型配置");
  await app.waitFor("AI 控制中心");
  return app;
}

test("AI 控制中心展示当前模型与渠道摘要，点进详情能测试连接", async () => {
  const state = createState();
  const app = await openControlCenter(state);

  const texts = app.texts();
  expect(texts).toContain("当前生效模型");
  expect(texts.some((text) => text.includes("OpenCode"))).toBe(true);
  // 准则 C：被忽略的配置警告原文必须出现在界面上。
  expect(texts).toContain("• 「bogus<9999」的 < 没有闭合，已忽略");

  // 渠道列表保持只读摘要；连接、密钥、模型清单与测试都收进详情子页。
  await app.press("服务商 OpenCode");
  await app.waitFor("测试连接");
  const detail = app.texts();
  expect(detail).toContain("https://opencode.ai/inference/go/openai/v1");
  expect(detail).toContain("oc_s••••••qNQ2");

  await app.press("测试连接");
  await app.waitFor("连接成功，这把密钥可以看到 37 个模型");
  expect(app.texts()).toContain("连接成功，这把密钥可以看到 37 个模型");
});

test("AI 控制中心支持手动触发每日 Reflect 并刷新记忆列表", async () => {
  const state = createState();
  const app = await openControlCenter(state);

  await app.press("记忆与画像");
  await app.waitFor("每日记忆总结（Reflect）");
  expect(app.texts()).toContain("记忆向量模型");
  expect(app.texts()).toContain("用户叫李雷");

  await app.press("立即总结今天");
  await app.waitFor("用户每天早上跑步");
  expect(app.texts()).toContain("扫描了 3 条今日素材，新写入 1 条记忆。");
});

test("AI 控制中心列出已放行工具并支持一键撤销", async () => {
  const state = createState();
  const app = await openControlCenter(state);

  await app.press("自动放行");
  await app.waitFor("把用户让你记下的内容写进笔记");
  expect(app.texts()).toContain("AI 可用工具清单（3）");

  await app.press("撤销放行");
  await app.waitFor("已撤销「notes.save」的自动放行，下次调用将重新询问");
  expect(app.texts()).toContain("已设「以后都不用问」的工具（0）");
});

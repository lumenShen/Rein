// AI 模型配置纯逻辑与本机持久化验收：
// - 模型设置推断 / 模型清单序列化 / 拉取合并；
// - 本机服务商模型级设置、停用模型、默认模型回退、明文 Key 显式读取；
// - 聊天过程配置（思考摘要策略）读写与归一化。

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const modelConfig = await import("../src/lib/modelConfig.ts");
const presets = await import("../src/lib/modelPresets.ts");
const { LocalStore } = await import("../src/host/local/store.ts");
const { LocalHostApi } = await import("../src/host/local/host.ts");
const { providerHeaders } = await import("../src/host/local/ai/providerRegistry.ts");

function memoryStorage() {
  const map = new Map();
  return {
    map,
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, value);
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

test("模型名推断：上下文容量、视觉与思考方言", () => {
  const ds = modelConfig.inferModelDefaults("deepseek-reasoner");
  assert.equal(ds.supportsReasoning, true);
  assert.equal(ds.reasoningDialect, "deepseek");
  assert.equal(ds.contextWindow, 131072);
  assert.equal(ds.inputTypes.includes("image"), false);

  const gpt = modelConfig.inferModelDefaults("gpt-4o-128k");
  assert.equal(gpt.contextWindow, 128 * 1024);
  assert.equal(gpt.inputTypes.includes("image"), true);

  const claude = modelConfig.inferModelDefaults("claude-sonnet-4");
  assert.equal(claude.contextWindow, 200000);
  assert.equal(claude.inputTypes.includes("image"), true);
});

test("模型清单序列化保留上下文、能力与新模型的工具调用", () => {
  const settings = {
    "m-new": modelConfig.normalizeModelSetting({
      supportsReasoning: true,
      reasoningDialect: "openai",
      reasoningLevels: ["low", "high"],
      inputTypes: ["text", "image"],
      contextWindow: 200000,
    }),
  };
  const list = modelConfig.serializeModelListFromSettings(
    ["m-new"],
    settings,
    [],
    65536,
  );
  assert.equal(list, "-all,+m-new<200000:fc:vision:reasoning>");
});

test("拉取模型合并：保留自定义模型并只同步勾选项", () => {
  const merged = modelConfig.mergePulledModels({
    currentModels: ["custom-keep", "old-unchecked", "old-checked"],
    currentSettings: {
      "custom-keep": modelConfig.normalizeModelSetting({ enabled: false }),
    },
    fetchedIds: ["old-unchecked", "old-checked", "deepseek-reasoner"],
    selectedIds: ["old-checked", "deepseek-reasoner"],
    presetDialect: "deepseek",
  });
  assert.deepEqual(merged.models, ["old-checked", "deepseek-reasoner", "custom-keep"]);
  assert.equal(merged.settings["custom-keep"].enabled, false);
  assert.equal(merged.settings["old-checked"] !== undefined, true);
  assert.equal(merged.settings["deepseek-reasoner"].contextWindow, 131072);
  assert.equal(merged.settings["deepseek-reasoner"].supportsReasoning, true);
});

test("预设识别：显式 presetId 优先，其次 Base URL", () => {
  assert.equal(
    presets.resolveProviderPreset({ presetId: "amr_link", baseUrl: "" }).id,
    "amr_link",
  );
  assert.equal(
    presets.resolveProviderPreset({ baseUrl: "https://api.deepseek.com/v1/" }).id,
    "deepseek",
  );
  assert.equal(presets.resolveProviderPreset({ baseUrl: "https://example.com/v1" }).id, "custom");
  assert.equal(
    presets.suggestProviderId("deepseek", "DeepSeek", ["deepseek"]),
    "deepseek-2",
  );
});

test("本机服务商：模型级设置、停用模型、Key 显式读取与过程配置持久化", async () => {
  const storage = memoryStorage();
  const store = new LocalStore(storage, () => 1_800_000_000_000);
  const api = new LocalHostApi(store, () => 1_800_000_000_000, async () => {
    throw new Error("no network");
  });

  const saved = await api.upsertProvider({
    id: "deepseek",
    name: "DeepSeek 官方",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "sk-test-1234567890abcd",
    modelList: "-all,+deepseek-chat<131072:fc>,+deepseek-reasoner<131072:fc:reasoning>",
    presetId: "deepseek",
    contextWindow: 131072,
    maxTokens: 8192,
    temperature: 0.4,
    customHeaders: [
      { key: "X-Enabled", value: "1", enabled: true },
      { key: "X-Disabled", value: "2", enabled: false },
    ],
    modelSettings: {
      "deepseek-chat": {
        supportsReasoning: false,
        reasoningDialect: "none",
        enabled: true,
        contextWindow: 65536,
        maxOutputTokens: 4096,
        inputTypes: ["text"],
        reasoningLevels: [],
        temperature: 0.2,
      },
      "deepseek-reasoner": {
        supportsReasoning: true,
        reasoningDialect: "deepseek",
        reasoningEffort: "high",
        enabled: false,
        inputTypes: ["text", "image"],
        reasoningLevels: ["high", "max"],
        reasoningParamName: "reasoning_effort",
      },
    },
  });

  const provider = saved.providers[0];
  assert.equal(provider.preset_id, "deepseek");
  assert.equal(provider.context_window, 131072);
  assert.equal(provider.temperature, 0.4);
  assert.equal(provider.custom_headers.find((h) => h.key === "X-Disabled").enabled, false);

  const chat = provider.models.find((model) => model.id === "deepseek-chat");
  assert.equal(chat.enabled, true);
  assert.equal(chat.supports_reasoning, false);
  assert.equal(chat.context_window, 65536);
  assert.equal(chat.max_output_tokens, 4096);
  assert.equal(chat.temperature, 0.2);

  const reasoner = provider.models.find((model) => model.id === "deepseek-reasoner");
  assert.equal(reasoner.enabled, false);
  assert.equal(reasoner.supports_reasoning, true);
  assert.equal(reasoner.reasoning_dialect, "deepseek");
  assert.deepEqual(reasoner.reasoning_levels, ["high", "max"]);
  assert.equal(reasoner.reasoning_param_name, "reasoning_effort");

  // 停用的模型不参与默认回退：当前生效模型应是启用的 deepseek-chat。
  assert.equal(saved.active.provider, "deepseek");
  assert.equal(saved.active.model, "deepseek-chat");

  // 显示 Key：仅在显式调用时返回明文。
  assert.equal(await api.revealProviderKey("deepseek"), "sk-test-1234567890abcd");
  assert.equal(await api.revealProviderKey("missing"), null);

  // 停用的请求头不随请求发送。
  const headerSnapshot = await store.coreSnapshot();
  const storedProvider = headerSnapshot.providers.providers[0];
  const headers = providerHeaders(storedProvider);
  assert.equal(headers["X-Enabled"], "1");
  assert.equal(headers["X-Disabled"], undefined);

  // 不传 modelSettings 的旧调用方更新其他字段时保留模型级设置。
  const updated = await api.upsertProvider({
    id: "deepseek",
    name: "DeepSeek 改名",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "",
    modelList: "-all,+deepseek-chat<65536:fc>,+deepseek-reasoner<131072:fc:reasoning>",
  });
  assert.equal(updated.providers[0].name, "DeepSeek 改名");
  assert.equal(
    updated.providers[0].models.find((model) => model.id === "deepseek-chat").context_window,
    65536,
  );
  assert.equal(updated.providers[0].has_key, true, "旧调用方留空 Key 时保留原密钥");

  // 聊天过程配置：缺省默认 + 合并保存 + 非法值收敛。
  const initial = await api.getProcessSettings();
  assert.equal(initial.thinking_summary_strategy, "realtime");
  assert.equal(initial.keep_summary_bar_after_round_end, true);
  const savedProcess = await api.saveProcessSettings({
    thinking_summary_strategy: "end_only",
    summary_model_config_id: "deepseek",
    summary_model: "deepseek-chat",
    keep_summary_bar_after_round_end: false,
    thinking_summary_interval_ms: 10,
  });
  assert.equal(savedProcess.thinking_summary_strategy, "end_only");
  assert.equal(savedProcess.summary_model, "deepseek-chat");
  assert.equal(savedProcess.keep_summary_bar_after_round_end, false);
  assert.equal(savedProcess.thinking_summary_interval_ms, 2000);
  const reloaded = await api.getProcessSettings();
  assert.equal(reloaded.summary_model_config_id, "deepseek");
  assert.equal(reloaded.thinking_summary_strategy, "end_only");
});

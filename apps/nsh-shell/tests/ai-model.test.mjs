// 模型视图文案的纯函数测试：token 缩写、能力标签、首字母与可用数量。
//
// 这些文案同时出现在输入条的模型芯片、模型选择 Sheet 与控制中心渠道详情里；
// 只在这里验一次，三个地方就不会各写一套。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || specifier.endsWith(".ts")) throw error;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const {
  activeModelPair,
  capabilityLabel,
  formatTokenCount,
  modelMeta,
  providerCountLabel,
  providerInitial,
  providerIsUsable,
} = await import("../src/lib/aiModel.ts");

const provider = (overrides = {}) => ({
  id: "opencode",
  name: "OpenCode",
  base_url: "https://opencode.ai/zen/go/v1",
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
  ],
  ...overrides,
});

test("token 缩写与能力标签", () => {
  assert.equal(formatTokenCount(1_048_576), "1M");
  assert.equal(formatTokenCount(128_000), "128K");
  assert.equal(formatTokenCount(512), "512");
  assert.equal(formatTokenCount(null), "");
  assert.equal(capabilityLabel("vision"), "视觉");
  assert.equal(capabilityLabel("reasoning"), "深度思考");
  assert.equal(capabilityLabel("somethingNew"), "somethingNew");
});

test("服务商首字母与可用口径", () => {
  assert.equal(providerInitial({ id: "oc", name: "oc" }), "O");
  assert.equal(providerInitial({ id: "deepseek", name: "" }), "D");
  assert.equal(providerInitial({ id: "", name: "" }), "?");
  assert.equal(providerIsUsable(provider()), true);
  assert.equal(providerIsUsable(provider({ enabled: false })), false);
  assert.equal(providerIsUsable(provider({ has_key: false })), false);
  assert.equal(providerIsUsable(provider({ models: [] })), false);
});

test("模型摘要把 id、上下文、能力排成一行，且不重复工具", () => {
  assert.equal(
    modelMeta(provider().models[0]),
    "deepseek-v4.1-flash · 1M 上下文 · 工具 · 视觉 · 深度思考",
  );
  assert.equal(
    modelMeta({
      id: "m",
      display_name: "M",
      deployment: null,
      max_tokens: null,
      supports_tools: false,
      capabilities: [],
    }),
    "m",
  );
});

test("服务商数量与当前生效模型", () => {
  const view = {
    configured: true,
    providers: [
      provider(),
      provider({ id: "local", name: "本地模型", has_key: false, models: [] }),
    ],
    active: { provider: "opencode", model: "deepseek-v4.1-flash", requested_missing: null },
    warnings: [],
    config_path: "/tmp/providers.json",
  };
  assert.equal(providerCountLabel(view), "2 个服务商 · 1 个可用");
  assert.equal(activeModelPair(view).provider?.id, "opencode");
  assert.equal(activeModelPair(view).model?.id, "deepseek-v4.1-flash");
  assert.equal(activeModelPair(undefined).provider, undefined);
  assert.equal(
    providerCountLabel({ ...view, active: null, providers: [] }),
    "0 个服务商 · 0 个可用",
  );
});

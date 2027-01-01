// AI 模型配置的纯逻辑（移植自 AI-Bulter `shared/lib/model_setting.ts`、
// `shared/lib/model_reasoning_options.ts`、`api/model_config_api.ts` 与
// `features/settings/provider_editor_page.tsx` 的模型合并逻辑）。
//
// 数据源适配 Rein 的 `ProvidersResponse`（服务端 `/v1/providers` 与本地引擎同一份形状），
// 不 import nsh，可由 `node --test` 直接断言。

import type { ProviderModelView, ProviderView, ProvidersResponse } from "../host/http";
import {
  findHighestLevel,
  findReasoningLevelLabel,
  formatContextTierPill,
  formatContextWindowLabel,
  MODEL_REASONING_LEVEL_OPTIONS,
  type ProviderConfigLike,
} from "./modelSelectorModel.ts";

export {
  findHighestLevel,
  findReasoningLevelLabel,
  formatContextTierPill,
  formatContextWindowLabel,
  MODEL_REASONING_LEVEL_OPTIONS,
};

export type ModelInputType = "text" | "image" | "video" | "audio" | "pdf";
export type ModelCapability = "structuredOutput" | "nativeSearch" | "systemMessage";
export type ModelReasoningDialect = "none" | "openai" | "deepseek" | "anthropic" | "gemini";
export type ModelApiFormat = "chat" | "responses";

export const DEFAULT_CONTEXT_WINDOW = 65536;
export const MIN_CONTEXT_WINDOW = 1024;

/** 与 AI-Bulter `createDefaultModelSetting` 同语义：安全值、不发送思考、仅文本。 */
export interface ModelSetting {
  readonly supportsReasoning: boolean;
  readonly reasoningDialect: ModelReasoningDialect;
  readonly reasoningEffort: string | null;
  readonly enabled: boolean;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly inputTypes: readonly ModelInputType[];
  readonly capabilities: readonly ModelCapability[];
  readonly reasoningLevels: readonly string[];
  readonly temperature: number | null;
  readonly maxTokens: number | null;
  readonly reasoningParamName: string | null;
}

export const MODEL_INPUT_TYPE_OPTIONS: readonly {
  readonly value: ModelInputType;
  readonly label: string;
}[] = [
  { value: "text", label: "文本" },
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
  { value: "audio", label: "语音" },
  { value: "pdf", label: "PDF" },
];

export const MODEL_CAPABILITY_OPTIONS: readonly {
  readonly value: ModelCapability;
  readonly label: string;
}[] = [
  { value: "structuredOutput", label: "结构化输出" },
  { value: "nativeSearch", label: "原生联网搜索" },
  { value: "systemMessage", label: "对话中系统消息" },
];

export const MODEL_REASONING_DIALECTS: readonly ModelReasoningDialect[] = [
  "none",
  "openai",
  "deepseek",
  "anthropic",
  "gemini",
];

/** 推理参数方言选项；与 AI-Bulter `REASONING_DIALECT_OPTIONS` 同文案。 */
export const REASONING_DIALECT_OPTIONS: readonly {
  readonly value: ModelReasoningDialect;
  readonly label: string;
  readonly hint: string;
}[] = [
  { value: "none", label: "不发送", hint: "不追加任何思考字段，兼容大多数网关。" },
  {
    value: "openai",
    label: "OpenAI",
    hint: "把选中的档位原样写入 reasoning_effort 字段（如 low / xhigh）。",
  },
  {
    value: "deepseek",
    label: "DeepSeek",
    hint: "发送 thinking.type = enabled；档位不影响该字段的取值。",
  },
  {
    value: "anthropic",
    label: "Anthropic",
    hint: "发送 thinking.type = enabled 与 thinking.budget_tokens，预算按档位换算并受 max_tokens 限制。",
  },
  {
    value: "gemini",
    label: "Gemini",
    hint: "发送 thinkingConfig.thinkingBudget，预算按档位换算（1024–32768）。",
  },
];

export const MODEL_API_FORMAT_OPTIONS: readonly {
  readonly value: ModelApiFormat;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    value: "chat",
    label: "Chat Completions（/chat/completions）",
    hint: "OpenAI 兼容聊天补全接口，兼容性最好。",
  },
  {
    value: "responses",
    label: "Responses（/responses）",
    hint: "OpenAI Responses 接口，支持 reasoning.effort 与扁平工具项。",
  },
];

export function normalizeReasoningDialect(
  value: string | null | undefined,
  fallback: ModelReasoningDialect = "none",
): ModelReasoningDialect {
  const dialect = (value ?? "").trim().toLowerCase();
  return MODEL_REASONING_DIALECTS.includes(dialect as ModelReasoningDialect)
    ? (dialect as ModelReasoningDialect)
    : fallback;
}

export function createDefaultModelSetting(): ModelSetting {
  return {
    supportsReasoning: false,
    reasoningDialect: "none",
    reasoningEffort: null,
    enabled: true,
    contextWindow: null,
    maxOutputTokens: null,
    inputTypes: ["text"],
    capabilities: [],
    reasoningLevels: [],
    temperature: null,
    maxTokens: null,
    reasoningParamName: null,
  };
}

/** 把可能缺字段的旧数据补全成完整 `ModelSetting`。 */
export function normalizeModelSetting(
  setting: Partial<ModelSetting> | undefined,
): ModelSetting {
  const defaults = createDefaultModelSetting();
  if (!setting) return defaults;
  return {
    supportsReasoning: setting.supportsReasoning !== false && setting.supportsReasoning !== undefined
      ? true
      : defaults.supportsReasoning,
    reasoningDialect: normalizeReasoningDialect(setting.reasoningDialect, defaults.reasoningDialect),
    reasoningEffort:
      setting.supportsReasoning === false ? null : (setting.reasoningEffort ?? null),
    enabled: setting.enabled !== false,
    contextWindow: setting.contextWindow ?? null,
    maxOutputTokens: setting.maxOutputTokens ?? null,
    inputTypes: setting.inputTypes ?? defaults.inputTypes,
    capabilities: setting.capabilities ?? [],
    reasoningLevels: setting.reasoningLevels ?? [],
    temperature: setting.temperature ?? null,
    maxTokens: setting.maxTokens ?? null,
    reasoningParamName: setting.reasoningParamName ?? null,
  };
}

export function findModelSetting(
  settings: Readonly<Record<string, ModelSetting>> | undefined,
  model: string,
): ModelSetting {
  return normalizeModelSetting(settings?.[model]);
}

export function isReasoningEnabled(setting: ModelSetting): boolean {
  return (
    setting.supportsReasoning &&
    (setting.reasoningDialect !== "none" || setting.reasoningLevels.length > 0)
  );
}

/* ───────────────────── 模型命名推断（AI-Bulter 5 层决策的前端兜底） ───────────────────── */

const NAME_CAPACITY_PATTERN = /(\d+(?:\.\d+)?)([km])(?![a-z])/i;

const CONTEXT_ANCHORS: readonly { readonly pattern: RegExp; readonly contextWindow: number; readonly label: string }[] = [
  { pattern: /gpt-4\.1/i, contextWindow: 1_047_576, label: "gpt-4.1" },
  { pattern: /gpt-4o/i, contextWindow: 128_000, label: "gpt-4o" },
  { pattern: /gpt-3\.5/i, contextWindow: 16_385, label: "gpt-3.5" },
  { pattern: /gpt-4/i, contextWindow: 128_000, label: "gpt-4" },
  { pattern: /claude/i, contextWindow: 200_000, label: "claude" },
  { pattern: /gemini/i, contextWindow: 1_048_576, label: "gemini" },
  { pattern: /deepseek/i, contextWindow: 131_072, label: "deepseek" },
  { pattern: /kimi|moonshot/i, contextWindow: 131_072, label: "kimi" },
  { pattern: /qwen|qwq/i, contextWindow: 131_072, label: "qwen" },
  { pattern: /glm/i, contextWindow: 131_072, label: "glm" },
  { pattern: /llama/i, contextWindow: 131_072, label: "llama" },
];

const IMAGE_PATTERNS: readonly RegExp[] = [
  /(?:^|[/_-])gpt-4o(?:$|[/_-])/i,
  /(?:^|[/_-])gpt-4\.1(?:$|[/_-])/i,
  /omni/i,
  /vision/i,
  /(?:^|[/_-])vl(?:$|[/_-])/i,
  /claude/i,
  /gemini/i,
];

const VIDEO_PATTERNS: readonly RegExp[] = [/video/i, /(?:^|[/_-])(veo|sora|kling)(?:$|[/_-])/i];

const AUDIO_PATTERNS: readonly RegExp[] = [
  /audio/i,
  /omni/i,
  /whisper/i,
  /(?:^|[/_-])(tts|speech|realtime)(?:$|[/_-])/i,
];

const REASONING_PATTERNS: readonly RegExp[] = [
  /(^|[^a-z])(r1|r2|o1|o3|o4)([^a-z]|$)/i,
  /reasoner/i,
  /thinking/i,
  /qwq/i,
  /qwen3/i,
  /glm-4\.5/i,
  /deepseek-v4/i,
  /deepseek-r/i,
  /deepseek-v3\.(?:1|2)/i,
];

export interface InferredModelDefaults {
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly inputTypes: readonly ModelInputType[];
  readonly supportsReasoning: boolean;
  readonly reasoningDialect: ModelReasoningDialect;
  readonly reasoningLevels: readonly string[];
  readonly hints: readonly string[];
}

/** 根据模型名猜测上下文、输入类型与思考能力；调用方必须允许用户覆盖。 */
export function inferModelDefaults(modelId: string): InferredModelDefaults {
  const name = modelId.trim().toLowerCase();
  const hints: string[] = [];
  let contextWindow: number | null = null;

  const capacity = NAME_CAPACITY_PATTERN.exec(name);
  if (capacity) {
    const amount = Number(capacity[1]);
    const unit = capacity[2].toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      contextWindow = Math.round(amount * (unit === "m" ? 1024 * 1024 : 1024));
      hints.push(`名称含 ${capacity[0]}，按 ${unit.toUpperCase()} 换算`);
    }
  }
  if (contextWindow === null) {
    for (const anchor of CONTEXT_ANCHORS) {
      if (anchor.pattern.test(name)) {
        contextWindow = anchor.contextWindow;
        hints.push(`名称匹配 ${anchor.label}`);
        break;
      }
    }
  }

  const inputTypes: ModelInputType[] = ["text"];
  if (IMAGE_PATTERNS.some((pattern) => pattern.test(name))) {
    inputTypes.push("image");
    hints.push("名称疑似支持图片输入");
  }
  if (VIDEO_PATTERNS.some((pattern) => pattern.test(name))) {
    inputTypes.push("video");
    hints.push("名称疑似支持视频输入");
  }
  if (AUDIO_PATTERNS.some((pattern) => pattern.test(name))) {
    inputTypes.push("audio");
    hints.push("名称疑似支持语音输入");
  }

  const supportsReasoning = REASONING_PATTERNS.some((pattern) => pattern.test(name));
  const dialect: ModelReasoningDialect = !supportsReasoning
    ? "none"
    : name.includes("deepseek")
      ? "deepseek"
      : name.includes("claude")
        ? "anthropic"
        : name.includes("gemini")
          ? "gemini"
          : "openai";
  if (supportsReasoning) {
    hints.push("名称疑似支持深度思考");
  }
  const reasoningLevels =
    supportsReasoning && dialect === "deepseek" ? ["high", "max"] : supportsReasoning ? ["low", "medium", "high"] : [];

  return {
    contextWindow,
    maxOutputTokens: null,
    inputTypes,
    supportsReasoning,
    reasoningDialect: dialect,
    reasoningLevels,
    hints,
  };
}

/* ───────────────────── ProviderView → ModelSetting ───────────────────── */

function inputTypesFromLegacyCapabilities(capabilities: readonly string[] | undefined): ModelInputType[] {
  const caps = (capabilities ?? []).map((item) => item.toLowerCase());
  const types: ModelInputType[] = ["text"];
  if (caps.some((cap) => cap === "vision" || cap === "image")) types.push("image");
  if (caps.some((cap) => cap === "video")) types.push("video");
  if (caps.some((cap) => cap === "audio")) types.push("audio");
  if (caps.some((cap) => cap === "file" || cap === "pdf")) types.push("pdf");
  return types;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter((item): item is string => typeof item === "string");
}

/**
 * 把服务商模型视图转成 `ModelSetting`。
 *
 * 服务端返回了扩展字段时以字段为准（包括显式空数组）；旧数据或旧服务端没有扩展字段时
 * 按名称与能力标签推断兜底，与 AI-Bulter 的 5 层决策降级路径一致。
 */
export function modelSettingFromProviderModel(
  model: ProviderModelView,
  providerContextWindow?: number | null,
): ModelSetting {
  const inferred = inferModelDefaults(model.id);
  const raw = model as ProviderModelView & {
    readonly context_window?: number | null;
    readonly max_output_tokens?: number | null;
    readonly input_types?: readonly string[];
    readonly reasoning_levels?: readonly string[];
    readonly supports_reasoning?: boolean;
    readonly reasoning_dialect?: string;
    readonly reasoning_effort?: string | null;
    readonly reasoning_param_name?: string | null;
    readonly temperature?: number | null;
  };

  const explicitInputs = stringArray(raw.input_types);
  const inputTypes: readonly ModelInputType[] =
    explicitInputs !== null
      ? normalizeInputTypes(explicitInputs)
      : inputTypesFromLegacyCapabilities(model.capabilities);

  const supportsReasoning =
    typeof raw.supports_reasoning === "boolean"
      ? raw.supports_reasoning
      : model.capabilities?.some((cap) => cap.toLowerCase().includes("reason")) === true ||
        inferred.supportsReasoning;
  const dialect = normalizeReasoningDialect(
    raw.reasoning_dialect,
    supportsReasoning ? inferred.reasoningDialect : "none",
  );
  const explicitLevels = stringArray(raw.reasoning_levels);
  const reasoningLevels =
    explicitLevels !== null
      ? explicitLevels
      : supportsReasoning
        ? inferred.reasoningLevels
        : [];

  return {
    supportsReasoning,
    reasoningDialect: supportsReasoning ? dialect : "none",
    reasoningEffort: supportsReasoning ? (raw.reasoning_effort ?? null) : null,
    enabled: model.enabled !== false,
    contextWindow: raw.context_window ?? model.max_tokens ?? providerContextWindow ?? null,
    maxOutputTokens: raw.max_output_tokens ?? null,
    inputTypes,
    capabilities: [],
    reasoningLevels,
    temperature: raw.temperature ?? null,
    maxTokens: null,
    reasoningParamName: raw.reasoning_param_name ?? null,
  };
}

export function normalizeInputTypes(values: readonly string[]): ModelInputType[] {
  const known: readonly string[] = ["text", "image", "video", "audio", "pdf"];
  const filtered: ModelInputType[] = [];
  for (const wanted of known) {
    if (values.some((value) => value.trim().toLowerCase() === wanted)) {
      filtered.push(wanted as ModelInputType);
    }
  }
  return filtered.includes("text") ? filtered : ["text", ...filtered];
}

/** 整个服务商下所有模型的设置表（缺失条目按推断补全）。 */
export function modelSettingsFromProvider(
  provider: Pick<ProviderView, "models" | "context_window">,
): Record<string, ModelSetting> {
  const out: Record<string, ModelSetting> = {};
  for (const model of provider.models) {
    out[model.id] = modelSettingFromProviderModel(model, provider.context_window ?? null);
  }
  return out;
}

/**
 * 把模型列表与设置序列化成 LobeHub 语法（服务端 `model_list` 字段）。
 *
 * - 保留旧模型的显示名、部署名与语言能力（fc / search / image_output）；
 * - 上下文窗口写进尖括号第一位（旧客户端与旧服务端仍能读取）；
 * - 视觉 / 视频 / 文件 / 深度思考能力随设置同步，保证选择器与卡片文案一致。
 */
export function serializeModelListFromSettings(
  modelIds: readonly string[],
  settings: Readonly<Record<string, ModelSetting>>,
  existingModels: readonly ProviderModelView[] = [],
  providerContextWindow?: number | null,
): string {
  const entries: string[] = [];
  for (const id of modelIds) {
    const trimmed = id.trim();
    if (trimmed.length === 0) continue;
    const existing = existingModels.find((model) => model.id === trimmed);
    const setting = normalizeModelSetting(settings[trimmed]);
    const deployment = existing?.deployment ? `->${existing.deployment}` : "";
    const display =
      existing && existing.display_name && existing.display_name !== trimmed
        ? `=${existing.display_name}`
        : "";
    const meta: string[] = [];
    const context =
      setting.contextWindow ??
      existing?.context_window ??
      existing?.max_tokens ??
      providerContextWindow ??
      null;
    if (context !== null && context > 0) meta.push(String(context));

    const legacyCaps = new Set(existing?.capabilities ?? []);
    if (existing === undefined) legacyCaps.add("fc");
    legacyCaps.delete("vision");
    legacyCaps.delete("video");
    legacyCaps.delete("file");
    legacyCaps.delete("reasoning");
    if (setting.inputTypes.includes("image")) legacyCaps.add("vision");
    if (setting.inputTypes.includes("video")) legacyCaps.add("video");
    if (setting.inputTypes.includes("pdf")) legacyCaps.add("file");
    if (setting.supportsReasoning) legacyCaps.add("reasoning");
    for (const cap of legacyCaps) meta.push(cap);

    const metaPart = meta.length > 0 ? `<${meta.join(":")}>` : "";
    entries.push(`+${trimmed}${deployment}${display}${metaPart}`);
  }
  return entries.length > 0 ? `-all,${entries.join(",")}` : "";
}

/* ───────────────────── 拉取模型后的合并（AvailableModelsSheet） ───────────────────── */

export interface PulledModelInfo {
  readonly id: string;
  readonly context_window: number | null;
  readonly supports_tools: boolean;
}

/**
 * 把从上游 `/models` 拉取的候选模型合并进编辑器状态（对齐 AI-Bulter `handlePullSave`）：
 * - 未出现在 `/models` 返回里的自定义模型一律保留；
 * - 已出现且被勾选的保留、取消勾选的移除；
 * - 新增模型按名称推断预填设置（上下文窗口 / 输入类型 / 思考能力 / 方言）。
 */
export function mergePulledModels(input: {
  readonly currentModels: readonly string[];
  readonly currentSettings: Readonly<Record<string, ModelSetting>>;
  readonly fetchedIds: readonly string[];
  readonly selectedIds: readonly string[];
  readonly resolvedSettings?: Readonly<Record<string, Partial<ModelSetting>>>;
  readonly presetDialect?: string;
}): { readonly models: string[]; readonly settings: Record<string, ModelSetting> } {
  const fetched = new Set(input.fetchedIds);
  const selected = new Set(input.selectedIds);
  const keptCustom = input.currentModels.filter((id) => !fetched.has(id));
  const keptFetched = input.currentModels.filter((id) => fetched.has(id) && selected.has(id));
  const newlyAdded = input.selectedIds.filter((id) => !input.currentModels.includes(id));
  const models = Array.from(new Set([...keptFetched, ...newlyAdded, ...keptCustom]));

  const settings: Record<string, ModelSetting> = {};
  const presetDialect = normalizeReasoningDialect(input.presetDialect, "none");
  for (const id of models) {
    const previous = input.currentSettings[id];
    if (previous !== undefined) {
      settings[id] = normalizeModelSetting(previous);
      continue;
    }
    const inferred = inferModelDefaults(id);
    const resolved = input.resolvedSettings?.[id];
    const supportsReasoning = resolved?.supportsReasoning ?? inferred.supportsReasoning;
    const dialect = normalizeReasoningDialect(
      resolved?.reasoningDialect ?? (supportsReasoning ? inferred.reasoningDialect : presetDialect),
      supportsReasoning ? inferred.reasoningDialect : presetDialect,
    );
    settings[id] = normalizeModelSetting({
      ...createDefaultModelSetting(),
      ...resolved,
      contextWindow: resolved?.contextWindow ?? inferred.contextWindow,
      maxOutputTokens: resolved?.maxOutputTokens ?? null,
      inputTypes: normalizeInputTypes(resolved?.inputTypes ?? inferred.inputTypes),
      supportsReasoning,
      reasoningDialect: supportsReasoning ? dialect : "none",
      reasoningLevels: resolved?.reasoningLevels ?? (supportsReasoning ? inferred.reasoningLevels : []),
    });
  }
  return { models, settings };
}

/** 读取当前服务商的「默认模型」：优先第一个启用模型且支持工具的，再退回第一个启用模型。 */
export function defaultModelOfProvider(provider: Pick<ProviderView, "models">): string | null {
  const enabled = provider.models.filter((model) => model.enabled !== false);
  const pool = enabled.length > 0 ? enabled : provider.models;
  if (pool.length === 0) return null;
  return (pool.find((model) => model.supports_tools) ?? pool[0]).id;
}

/** 把 `/v1/providers` 响应映射成模型选择器需要的轻量服务商数组。 */
export function providerConfigsFromResponse(
  view: ProvidersResponse | undefined,
): ProviderConfigLike[] {
  if (!view) return [];
  const defaultId = view.active?.provider ?? "";
  return view.providers.map((provider) => ({
    id: provider.id,
    name: provider.name,
    base_url: provider.base_url,
    enabled: provider.enabled,
    isDefault: provider.id === defaultId,
    has_key: provider.has_key,
    is_local: provider.is_local,
    contextWindow: provider.context_window ?? null,
    models: provider.models,
  }));
}

/** 用编辑器里的草稿设置构造一份模型视图，供 `ModelCardContent` 渲染能力徽章。 */
export function previewModelFromSetting(
  id: string,
  setting: ModelSetting,
  existing?: ProviderModelView,
  providerContextWindow?: number | null,
): ProviderModelView {
  return {
    id,
    display_name: existing?.display_name || id,
    deployment: existing?.deployment ?? null,
    max_tokens: setting.contextWindow ?? existing?.max_tokens ?? providerContextWindow ?? null,
    supports_tools: existing?.supports_tools ?? true,
    capabilities: existing?.capabilities ?? [],
    enabled: setting.enabled,
    supports_reasoning: setting.supportsReasoning,
    reasoning_dialect: setting.reasoningDialect,
    reasoning_effort: setting.reasoningEffort,
    reasoning_levels: [...setting.reasoningLevels],
    reasoning_param_name: setting.reasoningParamName,
    input_types: [...setting.inputTypes],
    context_window: setting.contextWindow,
    max_output_tokens: setting.maxOutputTokens,
    temperature: setting.temperature,
  };
}

/** 预设的分组显示顺序：云端预设在前，自定义与本地入口随后。 */
export function isLikelyEmbeddingModel(modelId: string): boolean {
  return /embed|bge|e5|gte|jina|m3e|nomic|snowflake|voyage|text-embedding/i.test(modelId);
}

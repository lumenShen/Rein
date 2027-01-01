// 模型选择器纯模型与偏好规则（1:1 对齐 AI-Bulter `model_selector.tsx` 与
// `shared/lib/model_setting.ts` / `model_effort_preference.ts`）。
// 数据源适配 Rein `ProvidersResponse`（`ProviderView` / `ProviderModelView`）。
// 不 import `nsh`，可由 `node --test` 直接断言。

export const STORAGE_KEY_MODEL_EFFORTS = "ai-bulter:model-reasoning-efforts";
export const STORAGE_KEY_NEW_SESSION_MODEL = "ai-bulter:new-session-model-preference";

export interface ProviderModelLike {
  readonly id: string;
  readonly display_name?: string | null;
  readonly max_tokens?: number | null;
  readonly supports_tools?: boolean;
  readonly capabilities?: readonly string[];
  readonly enabled?: boolean;
  readonly reasoning_levels?: readonly string[];
  readonly reasoning_dialect?: string;
  readonly reasoning_effort?: string | null;
  readonly reasoning_param_name?: string | null;
  readonly supports_reasoning?: boolean;
  readonly input_types?: readonly string[];
  readonly context_window?: number | null;
  readonly max_output_tokens?: number | null;
  readonly temperature?: number | null;
}

export interface ProviderConfigLike {
  readonly id: string;
  readonly name: string;
  readonly base_url?: string;
  readonly enabled?: boolean;
  readonly isDefault?: boolean;
  readonly has_key?: boolean;
  readonly is_local?: boolean;
  readonly contextWindow?: number | null;
  readonly models: readonly ProviderModelLike[];
}

export interface ModelSettingLike {
  readonly supportsReasoning: boolean;
  readonly reasoningDialect: string;
  readonly reasoningEffort: string | null;
  readonly enabled: boolean;
  readonly contextWindow: number | null;
  readonly inputTypes: readonly string[];
  readonly reasoningLevels: readonly string[];
}

export const MODEL_REASONING_LEVEL_OPTIONS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const SHORT_LABELS: Readonly<Record<string, string>> = {
  none: "不发送",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
};

export function findReasoningLevelLabel(level: string): string {
  return SHORT_LABELS[level] ?? level;
}

export function findHighestLevel(levels: readonly string[]): string | null {
  const real = levels.filter((level) => level.trim() !== "" && level !== "none");
  if (real.length === 0) return null;
  const custom = real.filter(
    (level) => !(MODEL_REASONING_LEVEL_OPTIONS as readonly string[]).includes(level),
  );
  if (custom.length > 0) return custom[custom.length - 1];
  return real.reduce((highest, level) =>
    MODEL_REASONING_LEVEL_OPTIONS.indexOf(level as (typeof MODEL_REASONING_LEVEL_OPTIONS)[number]) >
    MODEL_REASONING_LEVEL_OPTIONS.indexOf(highest as (typeof MODEL_REASONING_LEVEL_OPTIONS)[number])
      ? level
      : highest,
  );
}

export function isOffLevel(level: string | null | undefined): boolean {
  return level === null || level === undefined || level === "off" || level === "none" || level.trim() === "";
}

function inferReasoningDialect(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes("deepseek")) return "deepseek";
  if (lower.includes("claude")) return "anthropic";
  if (lower.includes("gemini")) return "gemini";
  if (lower.includes("gpt") || lower.includes("o1") || lower.includes("o3") || lower.includes("qwen")) {
    return "openai";
  }
  return "openai";
}

export function inferModelHasReasoning(model: ProviderModelLike): boolean {
  if (model.supports_reasoning !== undefined) return model.supports_reasoning;
  const caps = (model.capabilities ?? []).map((c) => c.toLowerCase());
  if (caps.some((c) => c.includes("reason") || c.includes("think"))) return true;
  const id = model.id.toLowerCase();
  return /(^|[^a-z])(r1|r2|o1|o3|o4)([^a-z]|$)|reasoner|thinking|qwq|qwen3|glm-4\.5|doubao.*thinking/.test(id) ||
    id.includes("deepseek-v4") ||
    id.includes("deepseek-r") ||
    id.includes("deepseek-v3.2") ||
    id.includes("deepseek-v3.1");
}

export function findModelSetting(config: ProviderConfigLike, modelId: string): ModelSettingLike {
  const model = config.models.find((item) => item.id === modelId);
  const id = model?.id ?? modelId;
  const supportsReasoning = model ? inferModelHasReasoning(model) : false;
  const dialect = model?.reasoning_dialect ?? (supportsReasoning ? inferReasoningDialect(id) : "none");
  const caps = (model?.capabilities ?? []).map((c) => c.toLowerCase());
  const explicitInputTypes = model?.input_types;
  const inputTypes: readonly string[] =
    explicitInputTypes !== undefined
      ? explicitInputTypes.length > 0
        ? explicitInputTypes
        : ["text"]
      : caps.includes("vision") || caps.includes("image")
        ? ["text", "image"]
        : ["text"];
  const levels =
    model?.reasoning_levels ??
    (supportsReasoning
      ? dialect === "deepseek"
        ? ["high", "max"]
        : ["low", "medium", "high"]
      : []);
  return {
    supportsReasoning,
    reasoningDialect: supportsReasoning ? dialect : "none",
    reasoningEffort: supportsReasoning ? (model?.reasoning_effort ?? null) : null,
    enabled: model?.enabled !== false,
    contextWindow: model?.context_window ?? model?.max_tokens ?? config.contextWindow ?? null,
    inputTypes,
    reasoningLevels: levels,
  };
}

export function isReasoningEnabled(setting: ModelSettingLike): boolean {
  return (
    setting.supportsReasoning &&
    (setting.reasoningDialect !== "none" || setting.reasoningLevels.length > 0)
  );
}

export function hasVisionSupport(config: ProviderConfigLike, modelId: string): boolean {
  const model = config.models.find((item) => item.id === modelId);
  const caps = (model?.capabilities ?? []).map((c) => c.toLowerCase());
  if (caps.some((c) => c.includes("vision") || c.includes("image") || c.includes("multimodal"))) {
    return true;
  }
  const setting = findModelSetting(config, modelId);
  if (setting.inputTypes.includes("image") || setting.inputTypes.includes("video")) return true;
  return /(vl|vision|4o|gemini|claude-3|claude-sonnet|claude-opus|qwen.*vl)/i.test(modelId);
}

export function hasVideoSupport(modelId: string, config: ProviderConfigLike): boolean {
  const model = config.models.find((item) => item.id === modelId);
  if ((model?.input_types ?? []).includes("video")) return true;
  return (model?.capabilities ?? []).some((c) => c.toLowerCase().includes("video"));
}

export function hasAudioSupport(modelId: string, config: ProviderConfigLike): boolean {
  const model = config.models.find((item) => item.id === modelId);
  if ((model?.input_types ?? []).includes("audio")) return true;
  return (model?.capabilities ?? []).some((c) => {
    const lower = c.toLowerCase();
    return lower.includes("audio") || lower.includes("voice");
  });
}

export function findEffectiveEffort(
  config: ProviderConfigLike | null,
  modelId: string | null,
  overrideEffort: string | null,
): string | null {
  if (!config || !modelId) return null;
  const setting = findModelSetting(config, modelId);
  if (!isReasoningEnabled(setting)) return null;
  const effort = overrideEffort ?? setting.reasoningEffort;
  if (!isOffLevel(effort)) return effort;
  if (setting.reasoningDialect === "deepseek") {
    return findHighestLevel(setting.reasoningLevels);
  }
  return null;
}

export function formatContextWindowLabel(contextWindow: number | null | undefined): string {
  if (contextWindow === null || contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return "";
  }
  if (contextWindow >= 1_000_000) {
    const millions = contextWindow / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (contextWindow >= 1_000) {
    const thousands = contextWindow / 1_000;
    return `${Number.isInteger(thousands) ? thousands : thousands.toFixed(0)}K`;
  }
  return String(contextWindow);
}

export function formatContextTierPill(contextWindow: number | null | undefined): string {
  if (contextWindow === null || contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return "";
  }
  if (contextWindow >= 2_000_000) return "≥2M";
  if (contextWindow >= 1_000_000) return "≥1M";
  if (contextWindow >= 512_000) return "≥512K";
  if (contextWindow >= 256_000) return "≥256K";
  if (contextWindow >= 128_000) return "≥128K";
  return formatContextWindowLabel(contextWindow);
}

export function modelEffortKey(configId: string | null, model: string | null): string | null {
  if (!configId || !model) return null;
  return `${configId}::${model}`;
}

export function parseModelEffortMap(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function serializeModelEffortMap(map: Record<string, string>): string {
  return JSON.stringify(map);
}

export function modelSupportsRememberedEffort(
  config: ProviderConfigLike,
  modelId: string,
  remembered: string | null,
): boolean {
  if (remembered === null) return false;
  const setting = findModelSetting(config, modelId);
  return isReasoningEnabled(setting) && setting.reasoningLevels.includes(remembered);
}

/** 估算文本像素宽度（中文按 fontSize、ASCII 按 0.56*fontSize）。 */
export function estimateLabelWidth(text: string, fontSize = 12.5): number {
  let width = 0;
  for (const ch of text) {
    width += (ch.codePointAt(0) ?? 0) > 0x2e80 ? fontSize : fontSize * 0.56;
  }
  return Math.ceil(width);
}

export type ModelTriggerTier = 1 | 2 | 3;

/**
 * 三级触发器宽度选择：
 * tier1 = 厂商·模型 + 强度；tier2 = 模型 + 强度；tier3 = 仅模型。
 * `availableWidth <= 0`（未测量）时默认 tier1。
 */
export function pickModelTriggerTier(input: {
  readonly availableWidth: number;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly effortLabel: string | null;
}): ModelTriggerTier {
  const effort = input.effortLabel ? input.effortLabel : null;
  const tier1Text = `${input.providerLabel}·${input.modelLabel}`;
  // 触发器内边距 20 + 左侧图标 20 + 间距 12 + chevron 14 = 66；强度胶囊文字宽 + 14 padding + 6 gap
  const chrome = 66;
  const effortExtra = (label: string | null) =>
    label ? estimateLabelWidth(label, 11) + 20 : 0;
  if (input.availableWidth <= 0) return 1;
  if (
    chrome + estimateLabelWidth(tier1Text, 12.5) + effortExtra(effort) <=
    input.availableWidth - 4
  ) {
    return 1;
  }
  if (
    chrome + estimateLabelWidth(input.modelLabel, 12.5) + effortExtra(effort) <=
    input.availableWidth - 4
  ) {
    return 2;
  }
  return 3;
}

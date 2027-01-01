// 本机服务商注册表：草稿校验、模型级设置、视图构建与连通性测试。

import {
  type ProviderModelView,
  type ProvidersResponse,
  type ProviderView,
} from "../../http.ts";
import { allowsKeylessBaseUrl } from "../../../lib/aiModel.ts";
import type {
  LocalProvidersDoc,
  StoredLocalModelSetting,
  StoredLocalProvider,
} from "../store.ts";
import { MODEL_PROVIDER_PRESETS, resolveProviderPreset } from "../../../lib/modelPresets.ts";
import { parseModelList, type ModelListOutcome, type ParsedModelSpec } from "./providerModelList.ts";

/* ───────────────────── 服务商注册表与校验 ───────────────────── */

export function maskApiKey(raw: string): string {
  const chars = [...raw];
  if (chars.length === 0) return "";
  if (chars.length < 12) return "•".repeat(chars.length);
  return `${chars.slice(0, 4).join("")}••••••${chars.slice(-4).join("")}`;
}

export function isLocalEndpoint(baseUrl: string): boolean {
  return allowsKeylessBaseUrl(baseUrl);
}

const VALID_API_FORMATS = new Set(["chat", "responses"]);
const VALID_REASONING_DIALECTS = new Set(["none", "openai", "deepseek", "anthropic", "gemini"]);

export interface LocalModelSettingDraft {
  readonly supportsReasoning?: boolean;
  readonly reasoningDialect?: string;
  readonly reasoningEffort?: string | null;
  readonly enabled?: boolean;
  readonly contextWindow?: number | null;
  readonly maxOutputTokens?: number | null;
  readonly inputTypes?: readonly string[];
  readonly capabilities?: readonly string[];
  readonly reasoningLevels?: readonly string[];
  readonly temperature?: number | null;
  readonly maxTokens?: number | null;
  readonly reasoningParamName?: string | null;
}

const VALID_INPUT_TYPES = new Set(["text", "image", "video", "audio", "pdf"]);
const VALID_MODEL_CAPABILITIES = new Set(["structuredOutput", "nativeSearch", "systemMessage"]);
const BUILTIN_REASONING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"];

function normalizeLocalModelSetting(
  input: LocalModelSettingDraft,
): StoredLocalModelSetting | { readonly error: string } {
  const dialect = (input.reasoningDialect ?? "none").trim().toLowerCase() || "none";
  if (!VALID_REASONING_DIALECTS.has(dialect)) {
    return { error: `不支持的推理参数格式：${dialect}` };
  }
  const supportsReasoning = input.supportsReasoning === true;
  const contextWindow = input.contextWindow ?? null;
  if (contextWindow !== null && (!Number.isInteger(contextWindow) || contextWindow <= 0)) {
    return { error: "模型的上下文窗口需为正整数" };
  }
  const maxOutputTokens = input.maxOutputTokens ?? null;
  if (maxOutputTokens !== null && (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0)) {
    return { error: "模型的最大输出 token 需为正整数" };
  }
  const maxTokens = input.maxTokens ?? null;
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
    return { error: "模型的最大输出 token 需为正整数" };
  }
  const temperature = input.temperature ?? null;
  if (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    return { error: "模型的 temperature 需在 0 到 2 之间" };
  }
  const inputTypes = Array.from(
    new Set(
      (input.inputTypes ?? []).map((item) => item.trim()).filter((item) => VALID_INPUT_TYPES.has(item)),
    ),
  );
  const capabilities = Array.from(
    new Set(
      (input.capabilities ?? [])
        .map((item) => item.trim())
        .filter((item) => VALID_MODEL_CAPABILITIES.has(item)),
    ),
  );
  const reasoningLevels = Array.from(
    new Set((input.reasoningLevels ?? []).map((item) => item.trim()).filter((item) => item.length > 0)),
  );
  const effortRaw = (input.reasoningEffort ?? "").trim().toLowerCase();
  const effortAllowed =
    effortRaw.length > 0 &&
    (effortRaw === "off" ||
      effortRaw === "none" ||
      reasoningLevels.includes(effortRaw) ||
      (reasoningLevels.length === 0 && BUILTIN_REASONING_LEVELS.includes(effortRaw)));
  if (supportsReasoning && effortRaw.length > 0 && !effortAllowed) {
    return { error: `默认思考强度 ${effortRaw} 未在思考档位中列出` };
  }
  const reasoningEffort = supportsReasoning && effortAllowed ? effortRaw : null;
  const paramName = (input.reasoningParamName ?? "").trim();
  return {
    supports_reasoning: supportsReasoning,
    reasoning_dialect: dialect,
    reasoning_effort: reasoningEffort,
    enabled: input.enabled !== false,
    context_window: contextWindow,
    max_output_tokens: maxOutputTokens,
    input_types: inputTypes,
    capabilities,
    reasoning_levels: reasoningLevels,
    temperature,
    max_tokens: maxTokens,
    reasoning_param_name: paramName.length > 0 ? paramName : null,
  };
}

export function validateProviderDraft(draft: {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelList: string;
  readonly enabled?: boolean;
  readonly apiFormat?: string;
  readonly reasoningDialect?: string;
  readonly reasoningEffort?: string;
  readonly customHeaders?: readonly { readonly key: string; readonly value: string; readonly enabled?: boolean }[];
  readonly presetId?: string | null;
  readonly contextWindow?: number | null;
  readonly maxTokens?: number | null;
  readonly temperature?: number | null;
  readonly modelSettings?: Readonly<Record<string, LocalModelSettingDraft>> | null;
}): { ok: true; value: StoredLocalProvider } | { ok: false; error: string } {
  const id = draft.id.trim().toLowerCase();
  if (id.length === 0) {
    return { ok: false, error: "服务商标识不能为空" };
  }
  if (!/^[a-z0-9_-]+$/.test(id)) {
    return { ok: false, error: `服务商标识 \`${id}\` 只能用英文小写字母、数字、\`-\`、\`_\`` };
  }
  const baseUrl = draft.baseUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(baseUrl)) {
    return { ok: false, error: "服务商地址必须以 http:// 或 https:// 开头" };
  }
  if (baseUrl.endsWith("/chat/completions") || baseUrl.endsWith("/responses")) {
    return {
      ok: false,
      error: "服务商地址不要带 /chat/completions 或 /responses：这里要填到 /v1 这一层（例如 https://host/v1）",
    };
  }
  const apiFormat = (draft.apiFormat ?? "chat").trim().toLowerCase() || "chat";
  if (!VALID_API_FORMATS.has(apiFormat)) {
    return { ok: false, error: `不支持的 API 协议格式：${apiFormat}（可选 chat 或 responses）` };
  }
  const dialect = (draft.reasoningDialect ?? "none").trim().toLowerCase() || "none";
  const reasoningDialect = VALID_REASONING_DIALECTS.has(dialect) ? dialect : "none";
  const effort = (draft.reasoningEffort ?? "off").trim().toLowerCase() || "off";
  const name = draft.name.trim() || id;
  const customHeaders = (draft.customHeaders ?? [])
    .map((header) => ({
      key: header.key.trim(),
      value: header.value,
      enabled: header.enabled !== false,
    }))
    .filter((header) => header.key.length > 0);

  let modelSettings: Record<string, StoredLocalModelSetting> | undefined;
  if (draft.modelSettings !== undefined && draft.modelSettings !== null) {
    modelSettings = {};
    for (const [modelId, raw] of Object.entries(draft.modelSettings)) {
      const normalized = normalizeLocalModelSetting(raw);
      if ("error" in normalized) {
        return { ok: false, error: `模型 ${modelId}：${normalized.error}` };
      }
      modelSettings[modelId] = normalized;
    }
  }
  if (
    draft.contextWindow !== undefined &&
    draft.contextWindow !== null &&
    (!Number.isInteger(draft.contextWindow) || draft.contextWindow <= 0)
  ) {
    return { ok: false, error: "context_window 必须为正整数" };
  }
  if (draft.maxTokens !== undefined && draft.maxTokens !== null && (!Number.isInteger(draft.maxTokens) || draft.maxTokens <= 0)) {
    return { ok: false, error: "max_tokens 必须为正整数" };
  }
  if (
    draft.temperature !== undefined &&
    draft.temperature !== null &&
    (!Number.isFinite(draft.temperature) || draft.temperature < 0 || draft.temperature > 2)
  ) {
    return { ok: false, error: "temperature 需在 0 到 2 之间" };
  }
  return {
    ok: true,
    value: {
      id,
      name,
      base_url: baseUrl,
      api_key: draft.apiKey.trim(),
      model_list: draft.modelList.trim(),
      enabled: draft.enabled ?? true,
      api_format: apiFormat,
      reasoning_dialect: reasoningDialect,
      reasoning_effort: effort,
      custom_headers: customHeaders,
      ...(draft.presetId !== undefined ? { preset_id: draft.presetId } : {}),
      ...(draft.contextWindow !== undefined && draft.contextWindow !== null
        ? { context_window: draft.contextWindow }
        : {}),
      ...(draft.maxTokens !== undefined ? { max_tokens: draft.maxTokens } : {}),
      ...(draft.temperature !== undefined && draft.temperature !== null
        ? { temperature: draft.temperature }
        : {}),
      ...(modelSettings !== undefined ? { model_settings: modelSettings } : {}),
    },
  };
}

interface ResolvedActiveModel {
  readonly provider: StoredLocalProvider;
  readonly model: ParsedModelSpec | null;
  readonly requestedMissing: string | null;
}

function parseProviderModels(stored: StoredLocalProvider): ModelListOutcome {
  return parseModelList(stored.model_list, []);
}

function isModelEnabled(stored: StoredLocalProvider, modelId: string): boolean {
  return stored.model_settings?.[modelId]?.enabled !== false;
}

/** 参与对话的模型：被停用的模型不在默认选择与「指定失效」判定里出现。 */
function enabledModelsOf(stored: StoredLocalProvider): ParsedModelSpec[] {
  return parseProviderModels(stored).models.filter((model) => isModelEnabled(stored, model.id));
}

function defaultModelOf(models: readonly ParsedModelSpec[]): ParsedModelSpec | null {
  return models.find((m) => m.capabilities.includes("fc")) ?? models[0] ?? null;
}

export function resolveActiveProvider(doc: LocalProvidersDoc): ResolvedActiveModel | null {
  const enabled = doc.providers.filter((p) => p.enabled);
  if (enabled.length === 0) return null;

  const requestedProviderId = doc.active_provider?.trim() || null;
  const explicitProvider = requestedProviderId
    ? enabled.find((p) => p.id === requestedProviderId)
    : undefined;

  const requested = doc.active_model?.trim() || null;
  if (requested !== null) {
    // 指定了服务商归属时先看该服务商；否则按模型名在已启用服务商中匹配（支持跨服务商切换）。
    if (explicitProvider) {
      const found = enabledModelsOf(explicitProvider).find((m) => m.id === requested);
      if (found) {
        return { provider: explicitProvider, model: found, requestedMissing: null };
      }
    }
    for (const provider of enabled) {
      const found = enabledModelsOf(provider).find((m) => m.id === requested);
      if (found) {
        return { provider, model: found, requestedMissing: null };
      }
    }
    const fallback = explicitProvider ?? enabled[0];
    return {
      provider: fallback,
      model: defaultModelOf(enabledModelsOf(fallback)),
      requestedMissing: requested,
    };
  }

  const first = explicitProvider ?? enabled[0];
  return {
    provider: first,
    model: defaultModelOf(enabledModelsOf(first)),
    requestedMissing: null,
  };
}

function enrichModelView(
  stored: StoredLocalProvider,
  model: ParsedModelSpec,
): ProviderModelView {
  const base: ProviderModelView = {
    id: model.id,
    display_name: model.display_name,
    deployment: model.deployment,
    max_tokens: model.max_tokens,
    supports_tools: model.capabilities.includes("fc"),
    capabilities: [...model.capabilities],
  };
  const setting = stored.model_settings?.[model.id];
  if (setting === undefined) return base;
  return {
    ...base,
    enabled: setting.enabled !== false,
    supports_reasoning: setting.supports_reasoning === true,
    reasoning_dialect: setting.reasoning_dialect ?? "none",
    reasoning_effort: setting.reasoning_effort ?? null,
    reasoning_levels: [...(setting.reasoning_levels ?? [])],
    reasoning_param_name: setting.reasoning_param_name ?? null,
    input_types: [...(setting.input_types ?? [])],
    context_window: setting.context_window ?? model.max_tokens ?? stored.context_window ?? null,
    max_output_tokens: setting.max_output_tokens ?? null,
    temperature: setting.temperature ?? stored.temperature ?? null,
  };
}

export function buildProvidersResponse(doc: LocalProvidersDoc): ProvidersResponse {
  const warnings: string[] = [];
  const providers: ProviderView[] = doc.providers.map((stored) => {
    const outcome = parseProviderModels(stored);
    warnings.push(...outcome.warnings);
    const models: ProviderModelView[] = outcome.models.map((m) => enrichModelView(stored, m));
    const baseUrl = stored.base_url;
    return {
      id: stored.id,
      name: stored.name || stored.id,
      base_url: baseUrl,
      enabled: stored.enabled,
      is_local: allowsKeylessBaseUrl(baseUrl),
      has_key: stored.api_key.trim().length > 0,
      api_key: maskApiKey(stored.api_key),
      api_format: stored.api_format === "responses" ? "responses" : "chat",
      reasoning_dialect: stored.reasoning_dialect ?? "none",
      reasoning_effort: stored.reasoning_effort ?? "off",
      preset_id: stored.preset_id ?? resolveProviderPreset({ baseUrl }).id,
      context_window: stored.context_window ?? 65536,
      max_tokens: stored.max_tokens ?? null,
      temperature: stored.temperature ?? 0.7,
      custom_headers: (stored.custom_headers ?? []).map((header) => ({
        key: header.key,
        value: header.value,
        enabled: header.enabled !== false,
      })),
      models,
    };
  });

  const resolved = resolveActiveProvider(doc);
  const active = resolved
    ? {
        provider: resolved.provider.id,
        model: resolved.model?.id ?? "",
        requested_missing: resolved.requestedMissing,
      }
    : null;

  return {
    configured: providers.length > 0,
    providers,
    active,
    warnings,
    config_path: "本机存储（rein.local.v1）",
    presets: MODEL_PROVIDER_PRESETS.map((preset) => ({
      id: preset.id,
      label: preset.label,
      base_url: preset.baseUrl,
      model: preset.model,
      context_window: preset.contextWindow,
      reasoning_dialect: preset.reasoningDialect,
      reasoning_effort: preset.reasoningEffort,
      api_format: preset.apiFormat,
      local: preset.local,
    })),
  };
}

export function providerHeaders(provider: StoredLocalProvider): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (provider.api_key.trim().length > 0) {
    headers.authorization = `Bearer ${provider.api_key.trim()}`;
  }
  if (provider.base_url.includes("opencode.ai")) {
    headers["x-opencode-session"] = "rein-local";
  }
  for (const header of provider.custom_headers ?? []) {
    if (header.enabled === false) continue;
    const key = header.key.trim();
    if (key.length === 0) continue;
    const existing = Object.keys(headers).find((name) => name.toLowerCase() === key.toLowerCase());
    if (existing) delete headers[existing];
    headers[key] = header.value;
  }
  return headers;
}

/** 从上游 `GET {base}/models` 拉取模型列表（本地免 Key 可用）。 */
export async function listLocalProviderModels(
  baseUrl: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch = fetch,
): Promise<{ id: string; context_window: number | null; supports_tools: boolean }[]> {
  const response = await fetchFn(`${baseUrl.trim().replace(/\/+$/, "")}/models`, {
    method: "GET",
    headers,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}：${text.slice(0, 180)}`);
  }
  interface RawRemoteModel {
    id?: unknown;
    name?: unknown;
    context_length?: unknown;
    context_window?: unknown;
  }
  const parsed = JSON.parse(text) as {
    data?: RawRemoteModel[];
    models?: RawRemoteModel[];
  };
  const rawList: RawRemoteModel[] = Array.isArray(parsed.data)
    ? parsed.data
    : Array.isArray(parsed.models)
      ? parsed.models
      : [];
  const seen = new Set<string>();
  const out: { id: string; context_window: number | null; supports_tools: boolean }[] = [];
  for (const item of rawList) {
    const rawId = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
    const id = rawId.trim();
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    const ctx = item.context_length ?? item.context_window;
    out.push({
      id,
      context_window: typeof ctx === "number" && Number.isFinite(ctx) && ctx > 0 ? ctx : null,
      supports_tools: true,
    });
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

export async function testLocalProvider(
  doc: LocalProvidersDoc,
  id: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: number; model_count?: number; message: string }> {
  const provider = doc.providers.find((p) => p.id === id);
  if (!provider) {
    return { ok: false, message: `没有标识为 \`${id}\` 的服务商` };
  }
  if (provider.api_key.trim().length === 0 && !isLocalEndpoint(provider.base_url)) {
    return { ok: false, message: "还没有填 API Key：请先填写密钥再测试" };
  }
  try {
    const response = await fetchFn(`${provider.base_url}/models`, {
      method: "GET",
      headers: providerHeaders(provider),
    });
    const text = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: `HTTP ${response.status}：${text.slice(0, 180)}`,
      };
    }
    let count: number | undefined;
    try {
      const parsed = JSON.parse(text) as { data?: unknown[]; models?: unknown[] };
      if (Array.isArray(parsed.data)) count = parsed.data.length;
      else if (Array.isArray(parsed.models)) count = parsed.models.length;
    } catch {
      // 非标准 JSON 也视为连通
    }
    return {
      ok: true,
      status: response.status,
      model_count: count,
      message:
        count !== undefined
          ? `连接成功，该服务商当前可见 ${count} 个模型`
          : "连接成功",
    };
  } catch (error) {
    return {
      ok: false,
      message: `无法连接 ${provider.base_url}：${String(error)}`,
    };
  }
}

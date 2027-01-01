// 「model」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  ChatProcessSettingsView,
  MemoriesResponse,
  MemoryEmbeddingConfigInput,
  MemoryEmbeddingStatusView,
  MemoryEmbeddingTestResult,
  MemoryEntryView,
  MemorySearchResponse,
  ProfileResponse,
  ProviderCustomHeader,
  ProviderModelView,
  ProviderPresetView,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  RemoteProviderModel,
} from "../types.ts";
import { expectArray, finiteNumber, isRecord } from "../helpers.ts";
import { allowsKeylessBaseUrl } from "../../../lib/aiModel.ts";
import { normalizeProcessSettings } from "../../../lib/processSettings.ts";

/** 单个模型的覆盖设置（前端 camelCase；HTTP 层转成服务端 snake_case）。 */
export interface ProviderModelSettingDraft {
  supportsReasoning?: boolean;
  reasoningDialect?: string;
  reasoningEffort?: string | null;
  enabled?: boolean;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  inputTypes?: readonly string[];
  capabilities?: readonly string[];
  reasoningLevels?: readonly string[];
  temperature?: number | null;
  maxTokens?: number | null;
  reasoningParamName?: string | null;
}

export interface ProviderDraftInput {
  id: string;
  name: string;
  baseUrl: string;
  /** 留空表示不改动已有的密钥（本地模型可一直留空）。 */
  apiKey: string;
  modelList: string;
  enabled?: boolean;
  apiFormat?: string;
  reasoningDialect?: string;
  reasoningEffort?: string;
  customHeaders?: readonly ProviderCustomHeader[];
  /** 供应商预设 id（`openai` / `deepseek` / `custom` …）。 */
  presetId?: string | null;
  /** 供应商级默认上下文窗口。 */
  contextWindow?: number | null;
  /** 供应商级默认最大输出 token。 */
  maxTokens?: number | null;
  /** 供应商级默认采样温度。 */
  temperature?: number | null;
  /** 模型级覆盖设置（缺省不传表示保持原值）。 */
  modelSettings?: Readonly<Record<string, ProviderModelSettingDraft>> | null;
}

function serializeModelSettings(
  settings: Readonly<Record<string, ProviderModelSettingDraft>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [modelId, setting] of Object.entries(settings)) {
    out[modelId] = {
      supports_reasoning: setting.supportsReasoning === true,
      reasoning_dialect: setting.reasoningDialect ?? "none",
      reasoning_effort: setting.reasoningEffort ?? null,
      enabled: setting.enabled !== false,
      context_window: setting.contextWindow ?? null,
      max_output_tokens: setting.maxOutputTokens ?? null,
      input_types: [...(setting.inputTypes ?? [])],
      capabilities: [...(setting.capabilities ?? [])],
      reasoning_levels: [...(setting.reasoningLevels ?? [])],
      temperature: setting.temperature ?? null,
      max_tokens: setting.maxTokens ?? null,
      reasoning_param_name: setting.reasoningParamName ?? null,
    };
  }
  return out;
}

function normalizeStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

function optionalFiniteNumber(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeCustomHeaders(raw: unknown): ProviderCustomHeader[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.key === "string")
    .map((item) => ({
      key: String(item.key),
      value: String(item.value ?? ""),
      enabled: item.enabled !== false,
    }));
}

function normalizeModelView(model: Record<string, unknown>): ProviderModelView {
  const view: ProviderModelView = {
    ...(model as unknown as ProviderModelView),
    id: String(model.id),
    display_name: typeof model.display_name === "string" ? model.display_name : String(model.id),
    deployment: typeof model.deployment === "string" ? model.deployment : null,
    max_tokens:
      typeof model.max_tokens === "number" && Number.isFinite(model.max_tokens)
        ? model.max_tokens
        : null,
    supports_tools: model.supports_tools === true,
    capabilities: normalizeStringList(model.capabilities) ?? [],
  };
  if (typeof model.enabled === "boolean") view.enabled = model.enabled;
  if (typeof model.supports_reasoning === "boolean") view.supports_reasoning = model.supports_reasoning;
  if (typeof model.reasoning_dialect === "string") view.reasoning_dialect = model.reasoning_dialect;
  if (model.reasoning_effort === null || typeof model.reasoning_effort === "string") {
    view.reasoning_effort = model.reasoning_effort as string | null;
  }
  const levels = normalizeStringList(model.reasoning_levels);
  if (levels !== undefined) view.reasoning_levels = levels;
  if (model.reasoning_param_name === null || typeof model.reasoning_param_name === "string") {
    view.reasoning_param_name = model.reasoning_param_name as string | null;
  }
  const inputTypes = normalizeStringList(model.input_types);
  if (inputTypes !== undefined) view.input_types = inputTypes;
  const contextWindow = optionalFiniteNumber(model.context_window);
  if (contextWindow !== undefined) view.context_window = contextWindow;
  const maxOutputTokens = optionalFiniteNumber(model.max_output_tokens);
  if (maxOutputTokens !== undefined) view.max_output_tokens = maxOutputTokens;
  const temperature = optionalFiniteNumber(model.temperature);
  if (temperature !== undefined) view.temperature = temperature;
  return view;
}

export interface ModelMethods {
  upsertProvider(draft: ProviderDraftInput): Promise<ProvidersResponse> ;
  deleteProvider(id: string): Promise<ProvidersResponse> ;
  setActiveModel(model: string, provider?: string): Promise<ProvidersResponse> ;
  testProvider(id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }>;
  fetchProviderModels(input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }): Promise<RemoteProviderModel[]>;
  /** 显式读取某个服务商的明文 API Key（仅「显示 Key」按钮调用）。 */
  revealProviderKey(id: string): Promise<string | null>;
  getProcessSettings(): Promise<ChatProcessSettingsView>;
  saveProcessSettings(
    settings: Partial<ChatProcessSettingsView>,
  ): Promise<ChatProcessSettingsView>;
  listMemories(): Promise<MemoriesResponse> ;
  createMemory(content: string): Promise<{ memory_id: string }> ;
  searchMemories(
    query: string,
    options?: { mode?: "tool" | "preinject"; limit?: number },
  ): Promise<MemorySearchResponse>;
  getMemoryEmbeddingStatus(): Promise<MemoryEmbeddingStatusView>;
  saveMemoryEmbeddingConfig(
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingStatusView>;
  loadLocalMemoryEmbedding(): Promise<MemoryEmbeddingStatusView>;
  importLocalMemoryEmbedding(path: string): Promise<{
    ok: boolean;
    files: string[];
    status: MemoryEmbeddingStatusView;
  }>;
  testMemoryEmbedding(
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingTestResult>;
  rebuildMemoryEmbeddings(): Promise<{
    ok: boolean;
    rebuilt: number;
    status: MemoryEmbeddingStatusView;
  }>;
  getProfile(): Promise<ProfileResponse> ;
  saveProfile(profile: string): Promise<ProfileResponse> ;
  deleteMemory(memoryId: string): Promise<void> ;
  runReflect(force?: boolean): Promise<ReflectResponse>;
  getProviders(): Promise<ProvidersResponse> ;
}

export { normalizeProcessSettings } from "../../../lib/processSettings.ts";

export const modelMethods = {
  async upsertProvider(this: HttpHostApi, draft: ProviderDraftInput): Promise<ProvidersResponse> {
    return this.request<ProvidersResponse>("POST", "/v1/providers", {
      id: draft.id,
      name: draft.name,
      base_url: draft.baseUrl,
      api_key: draft.apiKey,
      model_list: draft.modelList,
      enabled: draft.enabled ?? true,
      api_format: draft.apiFormat ?? "chat",
      reasoning_dialect: draft.reasoningDialect ?? "none",
      reasoning_effort: draft.reasoningEffort ?? "off",
      custom_headers: (draft.customHeaders ?? [])
        .filter((header) => header.key.trim().length > 0)
        .map((header) => ({
          key: header.key.trim(),
          value: header.value,
          enabled: header.enabled !== false,
        })),
      ...(draft.presetId !== undefined ? { preset_id: draft.presetId } : {}),
      ...(draft.contextWindow !== undefined ? { context_window: draft.contextWindow } : {}),
      ...(draft.maxTokens !== undefined ? { max_tokens: draft.maxTokens } : {}),
      ...(draft.temperature !== undefined ? { temperature: draft.temperature } : {}),
      ...(draft.modelSettings !== undefined && draft.modelSettings !== null
        ? { model_settings: serializeModelSettings(draft.modelSettings) }
        : {}),
    });
  },

  async fetchProviderModels(this: HttpHostApi, input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }): Promise<RemoteProviderModel[]> {
    const raw: unknown = await this.request<unknown>(
      "POST",
      "/v1/providers/models",
      {
        ...(input.id ? { id: input.id } : {}),
        ...(input.baseUrl ? { base_url: input.baseUrl } : {}),
        ...(input.apiKey ? { api_key: input.apiKey } : {}),
        custom_headers: (input.customHeaders ?? [])
          .filter((header) => header.key.trim().length > 0)
          .map((header) => ({
            key: header.key.trim(),
            value: header.value,
            enabled: header.enabled !== false,
          })),
      },
      undefined,
      Math.max(this.requestTimeoutMs, 45_000),
    );
    if (!isRecord(raw) || !Array.isArray(raw.models)) {
      throw new Error(isRecord(raw) && typeof raw.message === "string" ? raw.message : "拉取模型列表失败");
    }
    return raw.models
      .filter(isRecord)
      .filter((item) => typeof item.id === "string" && item.id.length > 0)
      .map((item) => ({
        id: String(item.id),
        context_window:
          typeof item.context_window === "number" && Number.isFinite(item.context_window)
            ? item.context_window
            : null,
        supports_tools: item.supports_tools !== false,
      }));
  },

  async deleteProvider(this: HttpHostApi, id: string): Promise<ProvidersResponse> {
    return this.request<ProvidersResponse>(
      "DELETE",
      `/v1/providers/${encodeURIComponent(id)}`,
    );
  },

  async setActiveModel(this: HttpHostApi, model: string, provider?: string): Promise<ProvidersResponse> {
    return this.request<ProvidersResponse>("POST", "/v1/providers/active", {
      model,
      ...(provider && provider.trim().length > 0 ? { provider: provider.trim() } : {}),
    });
  },

  async testProvider(this: HttpHostApi, id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }> {
    // 连通性测试要等上游模型服务响应，允许比普通请求更久。
    return this.request("POST", "/v1/providers/test", { id }, undefined, Math.max(this.requestTimeoutMs, 45_000));
  },

  async revealProviderKey(this: HttpHostApi, id: string): Promise<string | null> {
    const raw: unknown = await this.request<unknown>("POST", "/v1/providers/reveal", { id });
    if (!isRecord(raw)) return null;
    return typeof raw.api_key === "string" && raw.api_key.length > 0 ? raw.api_key : null;
  },

  async getProcessSettings(this: HttpHostApi): Promise<ChatProcessSettingsView> {
    const raw: unknown = await this.request<unknown>("GET", "/v1/ai/process-settings");
    return normalizeProcessSettings(raw);
  },

  async saveProcessSettings(
    this: HttpHostApi,
    settings: Partial<ChatProcessSettingsView>,
  ): Promise<ChatProcessSettingsView> {
    const raw: unknown = await this.request<unknown>("PUT", "/v1/ai/process-settings", settings);
    return normalizeProcessSettings(raw);
  },

  async listMemories(this: HttpHostApi): Promise<MemoriesResponse> {
    const raw: unknown = await this.request<MemoriesResponse>("GET", "/v1/memories");
    const body = isRecord(raw) ? raw : {};
    const memories = expectArray(raw, "memories", "/v1/memories").filter(
      (entry): entry is MemoryEntryView =>
        isRecord(entry) && typeof entry.memory_id === "string" && typeof entry.content === "string",
    );
    return {
      ...(body as unknown as MemoriesResponse),
      memories,
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      corrupt_lines: finiteNumber(body.corrupt_lines, 0),
    };
  },

  async createMemory(this: HttpHostApi, content: string): Promise<{ memory_id: string }> {
    return this.request("POST", "/v1/memories", { content });
  },

  async searchMemories(
    this: HttpHostApi,
    query: string,
    options?: { mode?: "tool" | "preinject"; limit?: number },
  ): Promise<MemorySearchResponse> {
    return this.request<MemorySearchResponse>("POST", "/v1/memories/search", {
      query,
      mode: options?.mode ?? "tool",
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
    });
  },

  async getMemoryEmbeddingStatus(this: HttpHostApi): Promise<MemoryEmbeddingStatusView> {
    return this.request<MemoryEmbeddingStatusView>("GET", "/v1/memories/embedding");
  },

  async saveMemoryEmbeddingConfig(
    this: HttpHostApi,
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingStatusView> {
    return this.request<MemoryEmbeddingStatusView>("PUT", "/v1/memories/embedding", {
      source: input.source,
      provider_id: input.provider_id ?? null,
      model: input.model ?? null,
    });
  },

  async loadLocalMemoryEmbedding(this: HttpHostApi): Promise<MemoryEmbeddingStatusView> {
    // 首次下载 multilingual-e5-small（~120MB ONNX）耗时较长，放宽请求超时。
    return this.request<MemoryEmbeddingStatusView>(
      "POST",
      "/v1/memories/embedding/load",
      {},
      undefined,
      Math.max(this.requestTimeoutMs, 600_000),
    );
  },

  async importLocalMemoryEmbedding(
    this: HttpHostApi,
    path: string,
  ): Promise<{ ok: boolean; files: string[]; status: MemoryEmbeddingStatusView }> {
    return this.request(
      "POST",
      "/v1/memories/embedding/import",
      { path },
      undefined,
      Math.max(this.requestTimeoutMs, 120_000),
    );
  },

  async testMemoryEmbedding(
    this: HttpHostApi,
    input: MemoryEmbeddingConfigInput,
  ): Promise<MemoryEmbeddingTestResult> {
    return this.request<MemoryEmbeddingTestResult>(
      "POST",
      "/v1/memories/embedding/test",
      {
        source: input.source,
        provider_id: input.provider_id ?? null,
        model: input.model ?? null,
      },
      undefined,
      Math.max(this.requestTimeoutMs, 60_000),
    );
  },

  async rebuildMemoryEmbeddings(
    this: HttpHostApi,
  ): Promise<{ ok: boolean; rebuilt: number; status: MemoryEmbeddingStatusView }> {
    return this.request(
      "POST",
      "/v1/memories/embedding/rebuild",
      {},
      undefined,
      Math.max(this.requestTimeoutMs, 120_000),
    );
  },

  async getProfile(this: HttpHostApi): Promise<ProfileResponse> {
    const raw: unknown = await this.request<ProfileResponse>("GET", "/v1/profile");
    const body = isRecord(raw) ? raw : {};
    return {
      profile: typeof body.profile === "string" ? body.profile : "",
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      updated_at_ms: finiteNumber(body.updated_at_ms, 0),
    };
  },

  async saveProfile(this: HttpHostApi, profile: string): Promise<ProfileResponse> {
    return this.request<ProfileResponse>("PUT", "/v1/profile", { profile });
  },

  async deleteMemory(this: HttpHostApi, memoryId: string): Promise<void> {
    await this.request<unknown>(
      "DELETE",
      `/v1/memories/${encodeURIComponent(memoryId)}`,
    );
  },

  async runReflect(this: HttpHostApi, force = false): Promise<ReflectResponse> {
    // reflect 可能要调用模型，给足时间；超时仍然会落到 NETWORK 而不是无限等待。
    return this.request<ReflectResponse>(
      "POST",
      force ? "/v1/reflect?force=true" : "/v1/reflect",
      {},
      undefined,
      Math.max(this.requestTimeoutMs, 60_000),
    );
  },

  async getProviders(this: HttpHostApi): Promise<ProvidersResponse> {
    const path = "/v1/providers";
    const raw: unknown = await this.request<ProvidersResponse>("GET", path);
    const body = isRecord(raw) ? raw : {};
    const providers: ProviderView[] = expectArray(raw, "providers", path)
      .filter(isRecord)
      .filter((provider) => typeof provider.id === "string" && provider.id.length > 0)
      .map((provider) => {
        const id = String(provider.id);
        const models: ProviderModelView[] = (Array.isArray(provider.models) ? provider.models : [])
          .filter(isRecord)
          .filter((model) => typeof model.id === "string" && model.id.length > 0)
          .map((model) => normalizeModelView(model));
        const baseUrl = typeof provider.base_url === "string" ? provider.base_url : "";
        const apiFormat = provider.api_format === "responses" ? "responses" : "chat";
        const contextWindow =
          typeof provider.context_window === "number" && Number.isFinite(provider.context_window)
            ? provider.context_window
            : undefined;
        const maxTokens = optionalFiniteNumber(provider.max_tokens);
        const temperature = optionalFiniteNumber(provider.temperature);
        return {
          ...(provider as unknown as ProviderView),
          id,
          name: typeof provider.name === "string" ? provider.name : id,
          base_url: baseUrl,
          enabled: provider.enabled === true,
          is_local:
            typeof provider.is_local === "boolean" ? provider.is_local : allowsKeylessBaseUrl(baseUrl),
          has_key: provider.has_key === true,
          api_key: typeof provider.api_key === "string" ? provider.api_key : "",
          api_format: apiFormat,
          reasoning_dialect:
            typeof provider.reasoning_dialect === "string" ? provider.reasoning_dialect : "none",
          reasoning_effort:
            typeof provider.reasoning_effort === "string" ? provider.reasoning_effort : "off",
          custom_headers: normalizeCustomHeaders(provider.custom_headers),
          ...(typeof provider.preset_id === "string" || provider.preset_id === null
            ? { preset_id: provider.preset_id as string | null }
            : {}),
          ...(contextWindow !== undefined ? { context_window: contextWindow } : {}),
          ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
          ...(typeof temperature === "number" ? { temperature } : {}),
          models,
        };
      });
    const activeRaw = isRecord(body.active) ? body.active : null;
    const active =
      activeRaw !== null &&
      typeof activeRaw.provider === "string" &&
      typeof activeRaw.model === "string"
        ? {
            provider: activeRaw.provider,
            model: activeRaw.model,
            requested_missing:
              typeof activeRaw.requested_missing === "string" ? activeRaw.requested_missing : null,
          }
        : null;
    const presets = Array.isArray(body.presets)
      ? (body.presets.filter(
          (entry) => isRecord(entry) && typeof entry.id === "string",
        ) as unknown as ProviderPresetView[])
      : undefined;
    return {
      configured: body.configured === true,
      providers,
      active,
      warnings: Array.isArray(body.warnings)
        ? body.warnings.filter((entry): entry is string => typeof entry === "string")
        : [],
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      ...(presets ? { presets } : {}),
    };
  }
};

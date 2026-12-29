// 「model」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  MemoriesResponse,
  MemoryEntryView,
  ProfileResponse,
  ProviderCustomHeader,
  ProviderModelView,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  RemoteProviderModel,
} from "../types.ts";
import { expectArray, finiteNumber, isRecord } from "../helpers.ts";
import { allowsKeylessBaseUrl } from "../../../lib/aiModel.ts";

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
  listMemories(): Promise<MemoriesResponse> ;
  createMemory(content: string): Promise<{ memory_id: string }> ;
  getProfile(): Promise<ProfileResponse> ;
  saveProfile(profile: string): Promise<ProfileResponse> ;
  deleteMemory(memoryId: string): Promise<void> ;
  runReflect(force?: boolean): Promise<ReflectResponse>;
  getProviders(): Promise<ProvidersResponse> ;
}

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
        .map((header) => ({ key: header.key.trim(), value: header.value })),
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
          .map((header) => ({ key: header.key.trim(), value: header.value })),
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
          .map((model) => ({
            ...(model as unknown as ProviderModelView),
            id: String(model.id),
            display_name: typeof model.display_name === "string" ? model.display_name : String(model.id),
            deployment: typeof model.deployment === "string" ? model.deployment : null,
            max_tokens: typeof model.max_tokens === "number" && Number.isFinite(model.max_tokens) ? model.max_tokens : null,
            supports_tools: model.supports_tools === true,
            capabilities: Array.isArray(model.capabilities)
              ? model.capabilities.filter((item): item is string => typeof item === "string")
              : [],
          }));
        const baseUrl = typeof provider.base_url === "string" ? provider.base_url : "";
        const apiFormat = provider.api_format === "responses" ? "responses" : "chat";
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
          custom_headers: Array.isArray(provider.custom_headers)
            ? provider.custom_headers.filter(
                (item): item is ProviderCustomHeader => isRecord(item) && typeof item.key === "string",
              ).map((item) => ({ key: item.key, value: String(item.value ?? "") }))
            : [],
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
    return {
      configured: body.configured === true,
      providers,
      active,
      warnings: Array.isArray(body.warnings)
        ? body.warnings.filter((entry): entry is string => typeof entry === "string")
        : [],
      config_path: typeof body.config_path === "string" ? body.config_path : "",
    };
  }
};

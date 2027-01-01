// 「providers」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，首参补 `this: LocalAiEngine`。

import type { LocalAiEngine } from "../../ai.ts";
import type {
  ChatProcessSettingsView,
  ProviderCustomHeader,
  ProvidersResponse,
  RemoteProviderModel,
} from "../../../http.ts";
import { HostApiError } from "../../../http.ts";
import type { ProviderDraftInput } from "../../../http/methods/model.ts";
import type { StoredLocalModelSetting, StoredLocalProvider } from "../../store.ts";
import {
  buildProvidersResponse,
  listLocalProviderModels,
  parseModelList,
  providerHeaders,
  testLocalProvider,
  validateProviderDraft,
} from "../model.ts";
import { allowsKeylessBaseUrl } from "../../../../lib/aiModel.ts";
import { normalizeProcessSettings } from "../../../../lib/processSettings.ts";

export interface ProviderMethods {
  getProviders(): Promise<ProvidersResponse> ;
  upsertProvider(draft: ProviderDraftInput): Promise<ProvidersResponse> ;
  deleteProvider(id: string): Promise<ProvidersResponse> ;
  setActiveModel(model: string, provider?: string): Promise<ProvidersResponse> ;
  testProvider(id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }> ;
  fetchProviderModels(input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }): Promise<RemoteProviderModel[]>;
  revealProviderKey(id: string): Promise<string | null>;
  getProcessSettings(): Promise<ChatProcessSettingsView>;
  saveProcessSettings(
    settings: Partial<ChatProcessSettingsView>,
  ): Promise<ChatProcessSettingsView>;
}

function filterSettingsToModelList(
  settings: Readonly<Record<string, StoredLocalModelSetting>> | undefined,
  modelList: string,
): Record<string, StoredLocalModelSetting> | undefined {
  if (settings === undefined) return undefined;
  const validIds = new Set(parseModelList(modelList, []).models.map((model) => model.id));
  const out: Record<string, StoredLocalModelSetting> = {};
  for (const [id, setting] of Object.entries(settings)) {
    if (validIds.has(id)) out[id] = setting;
  }
  return out;
}

export const providerMethods = {
  async getProviders(this: LocalAiEngine): Promise<ProvidersResponse> {
    const snapshot = await this.store.coreSnapshot();
    return buildProvidersResponse(snapshot.providers);
  },

  async upsertProvider(this: LocalAiEngine, draft: ProviderDraftInput): Promise<ProvidersResponse> {
    const checked = validateProviderDraft(draft);
    if (!checked.ok) {
      throw new HostApiError("INVALID_REQUEST", 400, checked.error);
    }
    const entry = checked.value;
    const now = this.nowMs();
    const updated = await this.store.mutate((doc) => {
      const existing = doc.providers.providers.find((p) => p.id === entry.id);
      const modelSettingsSource =
        draft.modelSettings !== undefined && draft.modelSettings !== null
          ? filterSettingsToModelList(entry.model_settings, entry.model_list)
          : filterSettingsToModelList(existing?.model_settings, entry.model_list);
      const merged: StoredLocalProvider = existing
        ? {
            ...existing,
            ...entry,
            api_key: entry.api_key.length > 0 ? entry.api_key : existing.api_key,
            preset_id:
              draft.presetId === undefined ? existing.preset_id : entry.preset_id,
            context_window:
              draft.contextWindow === undefined ? existing.context_window : entry.context_window,
            max_tokens: draft.maxTokens === undefined ? existing.max_tokens : entry.max_tokens,
            temperature: draft.temperature === undefined ? existing.temperature : entry.temperature,
            ...(modelSettingsSource !== undefined ? { model_settings: modelSettingsSource } : {}),
          }
        : {
            ...entry,
            ...(modelSettingsSource !== undefined ? { model_settings: modelSettingsSource } : {}),
          };
      const nextList = existing
        ? doc.providers.providers.map((p) => (p.id === entry.id ? merged : p))
        : [...doc.providers.providers, merged];
      return {
        ...doc,
        providers: { ...doc.providers, providers: nextList },
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
    return buildProvidersResponse(updated.providers);
  },

  async deleteProvider(this: LocalAiEngine, id: string): Promise<ProvidersResponse> {
    const now = this.nowMs();
    const updated = await this.store.mutate((doc) => ({
      ...doc,
      providers: {
        ...doc.providers,
        providers: doc.providers.providers.filter((p) => p.id !== id),
      },
      seq: doc.seq + 1,
      updated_at: now,
    }));
    return buildProvidersResponse(updated.providers);
  },

  async setActiveModel(this: LocalAiEngine, model: string, provider?: string): Promise<ProvidersResponse> {
    const now = this.nowMs();
    const trimmed = model.trim();
    const explicitProvider = provider?.trim() ?? "";
    const updated = await this.store.mutate((doc) => ({
      ...doc,
      providers: {
        ...doc.providers,
        active_model: trimmed.length > 0 ? trimmed : null,
        active_provider:
          explicitProvider.length > 0
            ? explicitProvider
            : null,
      },
      seq: doc.seq + 1,
      updated_at: now,
    }));
    return buildProvidersResponse(updated.providers);
  },

  async testProvider(this: LocalAiEngine, id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }> {
    const snapshot = await this.store.coreSnapshot();
    return await testLocalProvider(snapshot.providers, id, this.fetchFn);
  },

  async fetchProviderModels(this: LocalAiEngine, input: {
    id?: string;
    baseUrl?: string;
    apiKey?: string;
    customHeaders?: readonly ProviderCustomHeader[];
  }): Promise<RemoteProviderModel[]> {
    const snapshot = await this.store.coreSnapshot();
    const inputId = input.id?.trim() ?? "";
    const savedById = inputId.length > 0
      ? snapshot.providers.providers.find((p) => p.id === inputId)
      : undefined;
    const baseUrl = (input.baseUrl?.trim() || savedById?.base_url || "").replace(/\/+$/, "");
    if (!baseUrl) throw new HostApiError("INVALID_REQUEST", 400, "缺少 base_url 或有效的服务商 id");

    const matchedByUrl = !savedById
      ? snapshot.providers.providers.find(
          (p) => p.base_url.replace(/\/+$/, "") === baseUrl,
        )
      : undefined;
    const saved = savedById ?? matchedByUrl;
    const apiKey = input.apiKey?.trim() || saved?.api_key.trim() || "";
    if (!apiKey && !allowsKeylessBaseUrl(baseUrl)) {
      throw new HostApiError(
        "INVALID_REQUEST",
        400,
        "云端服务商拉取模型前请先填写 API Key（本机/局域网模型可免密）",
      );
    }
    // 表单里刚填的自定义请求头优先于已保存条目（与 HTTP 服务端同语义）。
    const draftHeaders = input.customHeaders
      ?.map((header) => ({
        key: header.key.trim(),
        value: header.value,
        enabled: header.enabled !== false,
      }))
      .filter((header) => header.key.length > 0);
    const mergedHeaders = [...(saved?.custom_headers ?? [])];
    for (const header of draftHeaders ?? []) {
      const index = mergedHeaders.findIndex(
        (item) => item.key.trim().toLowerCase() === header.key.toLowerCase(),
      );
      if (index >= 0) {
        mergedHeaders[index] = {
          ...mergedHeaders[index],
          value: header.value,
          enabled: header.enabled,
        };
      } else {
        mergedHeaders.push(header);
      }
    }
    const headers = providerHeaders({
      id: saved?.id ?? "draft",
      name: saved?.name ?? "draft",
      base_url: baseUrl,
      api_key: apiKey,
      model_list: "",
      enabled: true,
      custom_headers: mergedHeaders,
    });
    return await listLocalProviderModels(baseUrl, headers, this.fetchFn);
  },

  async revealProviderKey(this: LocalAiEngine, id: string): Promise<string | null> {
    const snapshot = await this.store.coreSnapshot();
    const provider = snapshot.providers.providers.find((p) => p.id === id.trim());
    if (!provider) return null;
    const key = provider.api_key.trim();
    return key.length > 0 ? key : null;
  },

  async getProcessSettings(this: LocalAiEngine): Promise<ChatProcessSettingsView> {
    const snapshot = await this.store.coreSnapshot();
    return normalizeProcessSettings(snapshot.chat_process_settings);
  },

  async saveProcessSettings(
    this: LocalAiEngine,
    settings: Partial<ChatProcessSettingsView>,
  ): Promise<ChatProcessSettingsView> {
    const snapshot = await this.store.coreSnapshot();
    const normalized = normalizeProcessSettings({
      ...snapshot.chat_process_settings,
      ...settings,
    });
    const now = this.nowMs();
    await this.store.mutate((doc) => ({
      ...doc,
      chat_process_settings: normalized,
      seq: doc.seq + 1,
      updated_at: now,
    }));
    return normalized;
  },
};

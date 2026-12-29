// 「providers」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，首参补 `this: LocalAiEngine`。

import type { LocalAiEngine } from "../../ai.ts";
import type { ProvidersResponse, RemoteProviderModel } from "../../../http.ts";
import { HostApiError } from "../../../http.ts";
import type { ProviderDraftInput } from "../../../http/methods/model.ts";
import type { StoredLocalProvider } from "../../store.ts";
import {
  buildProvidersResponse,
  listLocalProviderModels,
  providerHeaders,
  testLocalProvider,
  validateProviderDraft,
} from "../model.ts";
import { allowsKeylessBaseUrl } from "../../../../lib/aiModel.ts";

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
  }): Promise<RemoteProviderModel[]>;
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
      const merged: StoredLocalProvider = existing
        ? {
            ...entry,
            api_key: entry.api_key.length > 0 ? entry.api_key : existing.api_key,
          }
        : entry;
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
    const headers = providerHeaders({
      id: saved?.id ?? "draft",
      name: saved?.name ?? "draft",
      base_url: baseUrl,
      api_key: apiKey,
      model_list: "",
      enabled: true,
      custom_headers: saved?.custom_headers,
    });
    return await listLocalProviderModels(baseUrl, headers, this.fetchFn);
  }
};

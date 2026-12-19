// 「providers」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，方法体未改动；
// 首参补 `this: LocalAiEngine` 是因为对象字面量的方法默认没有 this 类型。

import type { LocalAiEngine } from "../../ai.ts";
import type { ProvidersResponse } from "../../../http.ts";
import { HostApiError } from "../../../http.ts";
import type { StoredLocalProvider } from "../../store.ts";
import { buildProvidersResponse, testLocalProvider, validateProviderDraft } from "../model.ts";

export interface ProviderMethods {
  getProviders(): Promise<ProvidersResponse> ;
  upsertProvider(draft: {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    modelList: string;
  }): Promise<ProvidersResponse> ;
  deleteProvider(id: string): Promise<ProvidersResponse> ;
  setActiveModel(model: string): Promise<ProvidersResponse> ;
  testProvider(id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }> ;
}

export const providerMethods = {
  async getProviders(this: LocalAiEngine): Promise<ProvidersResponse> {
    const snapshot = await this.store.coreSnapshot();
    return buildProvidersResponse(snapshot.providers);
  },

  async upsertProvider(this: LocalAiEngine, draft: {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    modelList: string;
  }): Promise<ProvidersResponse> {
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

  async setActiveModel(this: LocalAiEngine, model: string): Promise<ProvidersResponse> {
    const now = this.nowMs();
    const trimmed = model.trim();
    const updated = await this.store.mutate((doc) => ({
      ...doc,
      providers: {
        ...doc.providers,
        active_model: trimmed.length > 0 ? trimmed : null,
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
  }
};

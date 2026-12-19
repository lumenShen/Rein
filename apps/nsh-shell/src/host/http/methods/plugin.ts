// 「plugin」域的方法实现（挂在 HttpHostApi.prototype 上）。
//
// 从 http.ts 的 HttpHostApi 类体搬出。方法体一个字没改，
// 只是首参补了 `this: HttpHostApi`——对象字面量里的方法默认没有 this 类型。
//
// 相关的状态（baseUrl / headers / query / accountId / request …）都在 HttpHostApi 上，
// 已从 private 改为 public 以便这里访问。

import type { HttpHostApi } from "../../http.ts";
import type {
  HostApiTestResponseDto,
  InstallPluginRequestDto,
  PatchPluginRequestDto,
  PluginListResponseDto,
  PluginViewDto,
} from "../types.ts";
import { expectArray, finiteNumber, isRecord } from "../helpers.ts";

export interface PluginMethods {
  listPlugins(platform?: "web" | "windows" | "android"): Promise<PluginListResponseDto> ;
  patchPlugin(
    pluginId: string,
    patch: PatchPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> ;
  installPlugin(
    input: InstallPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> ;
  uninstallPlugin(pluginId: string): Promise<{ uninstalled: boolean; plugin_id: string }> ;
  testPluginHostApi(
    pluginId: string,
    api: string,
    platform?: "web" | "windows" | "android",
  ): Promise<HostApiTestResponseDto> ;
}

export const pluginMethods = {
  async listPlugins(this: HttpHostApi, platform?: "web" | "windows" | "android"): Promise<PluginListResponseDto> {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : "";
    const path = `/v1/plugins${query}`;
    const raw: unknown = await this.request<PluginListResponseDto>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as PluginListResponseDto),
      // 单个插件的字段清洗由 `lib/plugins.ts` 的 sanitize 负责（避免 host 层依赖 UI 模型）。
      plugins: expectArray(raw, "plugins", path).filter(isRecord) as unknown as PluginViewDto[],
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      host_api_version: finiteNumber(body.host_api_version, 1),
      app_version: typeof body.app_version === "string" ? body.app_version : "",
      platform: typeof body.platform === "string" ? body.platform : platform ?? "windows",
    };
  },

  async patchPlugin(this: HttpHostApi, 
    pluginId: string,
    patch: PatchPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : "";
    return this.request<{ plugin: PluginViewDto }>(
      "PATCH",
      `/v1/plugins/${encodeURIComponent(pluginId)}${query}`,
      patch,
    );
  },

  async installPlugin(this: HttpHostApi, 
    input: InstallPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : "";
    return this.request<{ plugin: PluginViewDto }>("POST", `/v1/plugins${query}`, input);
  },

  async uninstallPlugin(this: HttpHostApi, pluginId: string): Promise<{ uninstalled: boolean; plugin_id: string }> {
    return this.request<{ uninstalled: boolean; plugin_id: string }>(
      "DELETE",
      `/v1/plugins/${encodeURIComponent(pluginId)}`,
    );
  },

  async testPluginHostApi(this: HttpHostApi, 
    pluginId: string,
    api: string,
    platform?: "web" | "windows" | "android",
  ): Promise<HostApiTestResponseDto> {
    return this.request<HostApiTestResponseDto>(
      "POST",
      `/v1/plugins/${encodeURIComponent(pluginId)}/host-api-test`,
      { api, platform },
    );
  }
};

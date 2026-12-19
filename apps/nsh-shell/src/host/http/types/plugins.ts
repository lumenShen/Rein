// 服务端 DTO 类型（按域拆分，由 ../types.ts 统一转出）。
//
// 这些是「服务端说 JSON 长什么样」的唯一事实来源：解码、校验、投影都以它们为准，
// 不要在页面里另写一份形状。

import type { HostApiSummaryDto } from "./ai.ts";

export interface PluginConfigOptionDto {
  value: string;
  label: string;
}


export interface PluginConfigFieldDto {
  key: string;
  label: string;
  description: string;
  kind: "boolean" | "select" | "number" | "string";
  default_value: unknown;
  options?: PluginConfigOptionDto[];
  min?: number;
  max?: number;
  unit?: string;
}


export interface PluginCapabilityDto {
  id: string;
  label: string;
  risk: "read" | "write" | "sensitive_read" | "high_risk_write";
  granted: boolean;
}


export interface PluginSlotDto {
  id: string;
  kind:
    | "nav_entry"
    | "agenda_projection"
    | "agenda_detail_slot"
    | "shell_dock"
    | "overlay_immersive"
    | "sync_stream"
    | "host_api";
  label: string;
  target: string;
  description: string;
  mounted: boolean;
  status_reason: string;
  config_key?: string | null;
  route?: string | null;
}


export interface PluginViewDto {
  id: string;
  name: string;
  description: string;
  icon: string;
  version: string;
  builtin: boolean;
  host_api: number;
  min_app_version: string;
  platforms: string[];
  entry: string;
  routes: string[];
  sync_streams: string[];
  states: {
    installed: boolean;
    enabled: boolean;
    entitled: boolean;
    supported: boolean;
  };
  active: boolean;
  blockers: string[];
  capabilities: PluginCapabilityDto[];
  slots: PluginSlotDto[];
  config_schema: PluginConfigFieldDto[];
  config: Record<string, unknown>;
  host_apis: HostApiSummaryDto[];
}


export interface PluginListResponseDto {
  plugins: PluginViewDto[];
  config_path: string;
  host_api_version: number;
  app_version: string;
  platform: string;
}


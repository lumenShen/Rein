// 未知输入 → 插件视图的解析与校验。
//
// 服务端、本地存储与插件包都可能给出残缺或恶意的形状，这里逐字段收敛，
// 任何一项不合格都整条丢弃（返回 null），不退化成半截对象。

import type {
  HostApiSummaryDto,
  InstallPluginRequestDto,
  PatchPluginRequestDto,
  PluginCapabilityDto,
  PluginConfigFieldDto,
  PluginSlotDto,
  PluginViewDto,
} from "../../host/http";
import type { ManagedPlugin } from "./types";
import { recomputePluginView } from "./view";
import { safePluginIcon } from "./visibility";

const SLOT_KINDS: readonly string[] = [
  "nav_entry",
  "agenda_projection",
  "agenda_detail_slot",
  "shell_dock",
  "overlay_immersive",
  "sync_stream",
  "host_api",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asEntries(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== null)
    : [];
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];
}

/**
 * 把服务端或本机存储里读到的插件对象清洗成完整合法的 `ManagedPlugin`。
 *
 * 插件列表可能来自老版本服务端、被手改过的本机快照或只返回了一半字段的代理。
 * 视图层大量直接访问 `plugin.capabilities.some(...)`、`plugin.config.xxx`、
 * `plugin.config_schema.map(...)`；任何一项缺失都会让整棵导航/日程树抛错。
 * 这里逐项补默认值并丢弃无 id 的坏条目；`active` / `slots` / `host_apis` 一律重算，
 * 不信任外部传入的派生字段。
 */
export function sanitizeManagedPlugin(raw: unknown): ManagedPlugin | null {
  const r = asRecord(raw);
  if (r === null) return null;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  if (id.length === 0) return null;

  const statesRaw = asRecord(r.states) ?? {};
  const states = {
    installed: statesRaw.installed === true,
    enabled: statesRaw.enabled === true,
    entitled: statesRaw.entitled === true,
    supported: statesRaw.supported === true,
  };

  const config: Record<string, unknown> = {};
  const configRaw = asRecord(r.config);
  if (configRaw !== null) {
    for (const [key, value] of Object.entries(configRaw)) {
      if (
        typeof value === "boolean" ||
        typeof value === "number" ||
        typeof value === "string" ||
        value === null
      ) {
        config[key] = value;
      }
    }
  }

  const capabilities: PluginCapabilityDto[] = asEntries(r.capabilities)
    .filter((entry) => typeof entry.id === "string" && entry.id.length > 0)
    .map((entry) => {
      const idText = String(entry.id);
      const risk =
        entry.risk === "write" ||
        entry.risk === "sensitive_read" ||
        entry.risk === "high_risk_write"
          ? entry.risk
          : "read";
      return {
        id: idText,
        label: asString(entry.label, idText),
        risk,
        granted: entry.granted === true,
      };
    });

  const slots: PluginSlotDto[] = asEntries(r.slots)
    .filter(
      (entry) =>
        typeof entry.id === "string" &&
        entry.id.length > 0 &&
        typeof entry.kind === "string" &&
        SLOT_KINDS.includes(entry.kind),
    )
    .map((entry) => ({
      id: String(entry.id),
      kind: entry.kind as PluginSlotDto["kind"],
      label: asString(entry.label, ""),
      target: asString(entry.target, ""),
      description: asString(entry.description, ""),
      mounted: entry.mounted === true,
      status_reason: asString(entry.status_reason, ""),
      config_key: asNullableString(entry.config_key),
      route: asNullableString(entry.route),
    }));

  const config_schema: PluginConfigFieldDto[] = asEntries(r.config_schema)
    .filter((entry) => typeof entry.key === "string" && entry.key.length > 0)
    .map((entry) => {
      const key = String(entry.key);
      const kind =
        entry.kind === "boolean" ||
        entry.kind === "select" ||
        entry.kind === "number" ||
        entry.kind === "string"
          ? entry.kind
          : "string";
      const field: PluginConfigFieldDto = {
        key,
        label: asString(entry.label, key),
        description: asString(entry.description, ""),
        kind,
        default_value: entry.default_value ?? null,
      };
      if (Array.isArray(entry.options)) {
        field.options = asEntries(entry.options)
          .filter((option) => typeof option.value === "string")
          .map((option) => ({
            value: String(option.value),
            label: asString(option.label, String(option.value)),
          }));
      }
      if (typeof entry.min === "number" && Number.isFinite(entry.min)) field.min = entry.min;
      if (typeof entry.max === "number" && Number.isFinite(entry.max)) field.max = entry.max;
      if (typeof entry.unit === "string") field.unit = entry.unit;
      return field;
    });

  const base: ManagedPlugin = {
    id,
    name: asString(r.name, id).trim() || id,
    description: asString(r.description, ""),
    icon: safePluginIcon(typeof r.icon === "string" ? r.icon : undefined),
    version: asString(r.version, "0.0.0"),
    builtin: r.builtin === true,
    host_api:
      typeof r.host_api === "number" && Number.isFinite(r.host_api) ? r.host_api : 1,
    min_app_version: asString(r.min_app_version, ""),
    platforms: asStringList(r.platforms),
    entry: asString(r.entry, ""),
    routes: asStringList(r.routes),
    sync_streams: asStringList(r.sync_streams),
    states,
    active: false,
    blockers: [],
    capabilities,
    slots,
    config_schema,
    config,
    host_apis: [],
  };
  return recomputePluginView(base);
}

/** 批量清洗插件列表；忽略非数组输入与无 id 的坏条目，id 重复时只保留第一条。 */
export function sanitizeManagedPlugins(raw: unknown): ManagedPlugin[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ManagedPlugin[] = [];
  for (const item of raw) {
    const plugin = sanitizeManagedPlugin(item);
    if (plugin === null || seen.has(plugin.id)) continue;
    seen.add(plugin.id);
    out.push(plugin);
  }
  return out;
}

/** 离线 / 演示模式下的本地状态更新（与服务端 `PATCH /v1/plugins/{id}` 语义一致）。 */

// 离线 / 演示模式下的本地写路径：改开关、改能力、安装自定义插件。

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

export function applyLocalPluginPatch(
  plugins: readonly ManagedPlugin[],
  pluginId: string,
  patch: PatchPluginRequestDto,
): readonly ManagedPlugin[] {
  return plugins.map((plugin) => {
    if (plugin.id !== pluginId) return plugin;
    const nextStates = {
      ...plugin.states,
      enabled: patch.enabled ?? plugin.states.enabled,
      entitled: patch.entitled ?? plugin.states.entitled,
    };
    const nextCapabilities: PluginCapabilityDto[] = plugin.capabilities.map((cap) => {
      if (patch.revoke_all_capabilities) {
        return { ...cap, granted: false };
      }
      if (patch.capabilities && cap.id in patch.capabilities) {
        return { ...cap, granted: Boolean(patch.capabilities[cap.id]) };
      }
      return cap;
    });
    const nextConfig = {
      ...plugin.config,
      ...(patch.config ?? {}),
    };
    return recomputePluginView({
      ...plugin,
      states: nextStates,
      capabilities: nextCapabilities,
      config: nextConfig,
    });
  });
}

/** 离线 / 演示模式下的自定义插件安装。 */
export function installLocalPlugin(
  plugins: readonly ManagedPlugin[],
  input: InstallPluginRequestDto,
): { ok: true; plugins: readonly ManagedPlugin[]; installed: ManagedPlugin } | { ok: false; error: string } {
  const m = input.manifest;
  const id = typeof m.id === "string" ? m.id.trim() : "";
  if (!id || !id.includes(".")) {
    return { ok: false, error: "清单 id 必须为 namespace.name 格式（如 rein.habits）" };
  }
  if (plugins.some((p) => p.id === id && p.builtin)) {
    return { ok: false, error: `插件 ${id} 是内置插件，不能重复安装` };
  }
  const version = typeof m.version === "string" ? m.version : "1.0.0";
  const hostApi = typeof m.host_api === "number" ? m.host_api : 1;
  const minApp = typeof m.min_app_version === "string" ? m.min_app_version : "2.0.0";
  const entry = typeof m.entry === "string" ? m.entry : "ui/App.tsx";
  const platforms = Array.isArray(m.platforms) ? m.platforms.map(String) : ["web", "windows", "android"];
  const rawCaps = Array.isArray(m.capabilities) ? m.capabilities.map(String) : [];
  const rawRoutes = Array.isArray(m.routes)
    ? m.routes
        .map((r) => (typeof r === "object" && r !== null && "path" in r ? String((r as { path: unknown }).path) : ""))
        .filter(Boolean)
    : [];
  const syncStreams = Array.isArray(m.sync_streams) ? m.sync_streams.map(String) : [];

  const name = input.name?.trim() || id.split(".").pop() || id;
  const description = input.description?.trim() || `通过清单安装的扩展插件（${id}）`;
  const icon = input.icon?.trim() || "plugin";

  const configSchema: PluginConfigFieldDto[] = [];
  const config: Record<string, unknown> = {};
  const slots: PluginSlotDto[] = [];

  if (rawRoutes.length > 0) {
    configSchema.push({
      key: "show_in_nav",
      label: "在导航栏显示入口",
      description: "开启后将该扩展插件挂载到侧栏与移动端底部导航栏",
      kind: "boolean",
      default_value: true,
    });
    config.show_in_nav = true;
    slots.push({
      id: `${id}:nav`,
      kind: "nav_entry",
      label: "导航入口槽位",
      target: `侧栏 / Tab Bar · ${rawRoutes[0]}`,
      description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口",
      mounted: true,
      status_reason: `已挂载到侧栏与底部导航（${rawRoutes[0]}）`,
      config_key: "show_in_nav",
      route: rawRoutes[0],
    });
  }
  if (rawCaps.includes("agenda.project")) {
    configSchema.push({
      key: "show_in_agenda",
      label: "投影到日程时间轴",
      description: "允许该插件产生的条目出现在日程日/周/月/四象限视图中",
      kind: "boolean",
      default_value: true,
    });
    config.show_in_agenda = true;
    slots.push({
      id: `${id}:agenda-projection`,
      kind: "agenda_projection",
      label: "日程时间轴投影槽位",
      target: "日程页 · /agenda",
      description: "将插件产生的事件/习惯/记录投影到统一日程时间轴",
      mounted: true,
      status_reason: "已挂载到日程日/周/月/四象限时间轴",
      config_key: "show_in_agenda",
      route: "/agenda",
    });
  }
  if (syncStreams.length > 0) {
    slots.push({
      id: `${id}:sync`,
      kind: "sync_stream",
      label: "独立同步流槽位",
      target: `Stream · ${syncStreams.join(", ")}`,
      description: "声明插件私有的事件/文档同步频道，按账号独立维护游标",
      mounted: true,
      status_reason: `已订阅同步流：${syncStreams.join(", ")}`,
      config_key: null,
      route: null,
    });
  }

  const created = recomputePluginView({
    id,
    name,
    description,
    icon,
    version,
    builtin: false,
    host_api: hostApi,
    min_app_version: minApp,
    platforms,
    entry,
    routes: rawRoutes,
    sync_streams: syncStreams,
    states: { installed: true, enabled: true, entitled: true, supported: hostApi === 1 },
    active: hostApi === 1,
    blockers: [],
    capabilities: rawCaps.map((cap) => ({
      id: cap,
      label: cap.endsWith(".read") ? "只读数据访问" : "写入/扩展能力",
      risk: cap.endsWith(".read") ? "read" : "write",
      granted: true,
    })),
    slots,
    config_schema: configSchema,
    config,
    host_apis: [],
  });

  const rest = plugins.filter((p) => p.id !== id);
  return { ok: true, plugins: [...rest, created], installed: created };
}

/** 内置 5 个官方插件的默认视图（服务端未连接时的离线兜底，与服务端默认值逐字对齐）。 */

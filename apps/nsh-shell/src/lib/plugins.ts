// 插件管理纯逻辑层：类型、内置目录兜底、扩展模板、插槽与可见性投影。
//
// 不 import 任何 NSH 模块，供 App.tsx、demo 投影与 node:test 单元测试共用。

import type { IconName } from "../icons";
import type { ShellNavItem } from "../nav";
import type {
  HostApiSummaryDto,
  InstallPluginRequestDto,
  PatchPluginRequestDto,
  PluginCapabilityDto,
  PluginConfigFieldDto,
  PluginSlotDto,
  PluginViewDto,
} from "../host/http";

export type ManagedPlugin = PluginViewDto;

export interface PluginExtensionTemplate {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon: IconName;
  readonly manifest: Record<string, unknown>;
}

/** 可一键安装的官方扩展模板，用于演示与验证插件的可拓展能力。 */
export const PLUGIN_EXTENSION_TEMPLATES: readonly PluginExtensionTemplate[] = [
  {
    id: "rein.habits",
    name: "习惯打卡",
    description: "每日微习惯追踪、连续打卡天数统计，并支持向日程全天栏投影打卡条目。",
    icon: "calendar",
    manifest: {
      id: "rein.habits",
      version: "1.0.0",
      host_api: 1,
      min_app_version: "2.0.0",
      entry: "ui/App.tsx",
      platforms: ["web", "windows", "android"],
      capabilities: ["agenda.project", "plugin.data.read", "plugin.data.write"],
      routes: [{ path: "/habits", platforms: ["web", "windows", "android"] }],
      sync_streams: ["habits"],
      migration_version: 1,
    },
  },
  {
    id: "rein.reading",
    name: "读书笔记",
    description: "阅读进度、书摘卡片与每日阅读计划，可通过独立同步流跨设备同步。",
    icon: "grid",
    manifest: {
      id: "rein.reading",
      version: "1.0.0",
      host_api: 1,
      min_app_version: "2.0.0",
      entry: "ui/App.tsx",
      platforms: ["web", "windows", "android"],
      capabilities: ["agenda.project", "plugin.data.read", "plugin.data.write", "notification.schedule"],
      routes: [{ path: "/reading", platforms: ["web", "windows", "android"] }],
      sync_streams: ["reading"],
      migration_version: 1,
    },
  },
  {
    id: "rein.finance",
    name: "预算与账本",
    description: "轻量日常记账与周期账单提醒，支持挂载独立侧栏入口与日程到期提醒。",
    icon: "plugin",
    manifest: {
      id: "rein.finance",
      version: "1.0.0",
      host_api: 1,
      min_app_version: "2.0.0",
      entry: "ui/App.tsx",
      platforms: ["web", "windows", "android"],
      capabilities: ["agenda.project", "plugin.data.read", "plugin.data.write"],
      routes: [{ path: "/finance", platforms: ["web", "windows", "android"] }],
      sync_streams: ["finance"],
      migration_version: 1,
    },
  },
];

const CORE_PLUGIN_TO_PAGE: Readonly<Record<string, string>> = {
  "rein.fitness": "fitness",
  "rein.nutrition": "nutrition",
  "rein.focus": "timer",
  "rein.ai-chat": "ai",
  "rein.timetable": "timetable",
};

const CORE_PAGE_TO_PLUGIN: Readonly<Record<string, string>> = {
  fitness: "rein.fitness",
  "fitness-all": "rein.fitness",
  "fitness-stats": "rein.fitness",
  nutrition: "rein.nutrition",
  timer: "rein.focus",
  ai: "rein.ai-chat",
  "ai-settings": "rein.ai-chat",
  timetable: "rein.timetable",
  "timetable-settings": "rein.timetable",
};

const KNOWN_ICONS: ReadonlySet<string> = new Set([
  "calendar",
  "chat",
  "timer",
  "plugin",
  "gear",
  "grid",
  "bowl",
  "dumbbell",
  "search",
  "history",
  "plus",
  "play",
  "pause",
  "skip",
  "reset",
  "chevL",
  "chevR",
  "chevD",
  "close",
  "more",
  "stop",
  "user",
  "sync",
  "lock",
  "palette",
  "collapse",
]);

export function safePluginIcon(raw: string | undefined): IconName {
  if (raw && KNOWN_ICONS.has(raw)) {
    return raw as IconName;
  }
  return "plugin";
}

/** 根据插件 ID 返回壳内导航页 ID（内置核心走原页面，其余走 `plugin:<id>`）。 */
export function pluginNavPageId(plugin: Pick<ManagedPlugin, "id">): string {
  return CORE_PLUGIN_TO_PAGE[plugin.id] ?? `plugin:${plugin.id}`;
}

/** 反向查找导航页 ID 归属的插件 ID；非插件页面（agenda / plugins / settings）返回 null。 */
export function pluginIdForNavPage(pageId: string): string | null {
  if (pageId.startsWith("plugin:")) {
    return pageId.slice("plugin:".length);
  }
  return CORE_PAGE_TO_PLUGIN[pageId] ?? null;
}

/** 判断某插件的某个槽位当前是否处于已挂载状态。 */
export function isPluginSlotMounted(
  plugin: ManagedPlugin,
  kind: PluginSlotDto["kind"],
): boolean {
  return plugin.slots.some((slot) => slot.kind === kind && slot.mounted);
}

/** 判断某个核心工作区导航项（fitness / nutrition / timer / ai）当前是否应显示。 */
export function isCoreNavItemVisible(
  itemId: string,
  plugins: readonly ManagedPlugin[],
): boolean {
  const pluginId = CORE_PAGE_TO_PLUGIN[itemId];
  if (!pluginId) return true;
  const plugin = plugins.find((p) => p.id === pluginId);
  if (!plugin) return true;
  if (!plugin.active) return false;
  return plugin.config.show_in_nav !== false;
}

/** 返回需要动态挂载到导航栏的额外插件入口（如开启导航的课表、或用户安装的扩展插件）。 */
export function extraPluginNavItems(plugins: readonly ManagedPlugin[]): readonly ShellNavItem[] {
  const items: ShellNavItem[] = [];
  for (const plugin of plugins) {
    if (plugin.id in CORE_PLUGIN_TO_PAGE) continue;
    if (!plugin.active) continue;
    if (plugin.routes.length === 0) continue;
    if (plugin.config.show_in_nav === false) continue;
    const shortLabel = plugin.name.length > 2 ? plugin.name.slice(0, 2) : plugin.name;
    items.push({
      id: pluginNavPageId(plugin),
      label: plugin.name,
      shortLabel,
      icon: safePluginIcon(plugin.icon),
    });
  }
  return items;
}

/** 判断全局底部常驻 AI 输入栏是否应显示。 */
export function isAiDockVisible(plugins: readonly ManagedPlugin[]): boolean {
  const ai = plugins.find((p) => p.id === "rein.ai-chat");
  if (!ai) return true;
  if (!ai.active) return false;
  const hasChat = ai.capabilities.some((c) => c.id === "ai.chat" && c.granted);
  if (!hasChat) return false;
  return ai.config.show_dock !== false;
}

/** 按插件激活状态与 `show_in_agenda` 配置过滤日程条目（核心手动日程始终保留）。 */
export function filterAgendaItemsByPlugins<T extends { readonly source: string }>(
  items: readonly T[],
  plugins: readonly ManagedPlugin[],
): readonly T[] {
  if (plugins.length === 0) return items;
  const hiddenSources = new Set<string>();
  for (const plugin of plugins) {
    const declaresProject = plugin.capabilities.some((c) => c.id === "agenda.project");
    if (!declaresProject) continue;
    const hasProjectCap = plugin.capabilities.some(
      (c) => c.id === "agenda.project" && c.granted,
    );
    const showInAgenda = plugin.config.show_in_agenda !== false;
    if (!plugin.active || !hasProjectCap || !showInAgenda) {
      hiddenSources.add(plugin.id);
    }
  }
  if (hiddenSources.size === 0) return items;
  return items.filter((item) => !hiddenSources.has(item.source));
}

/** 从路由路径（如 `/fitness`、`/timetable`、`/habits`）跳到壳内 pageId。 */
export function pageIdForPluginRoute(
  route: string,
  plugins: readonly ManagedPlugin[],
): string | null {
  if (route === "/agenda") return "agenda";
  if (route === "/fitness") return "fitness";
  if (route === "/nutrition") return "nutrition";
  if (route === "/timer") return "timer";
  if (route === "/ai") return "ai";
  if (route === "/timetable" || route.startsWith("/timetable/")) return "timetable";
  const matched = plugins.find((p) => p.routes.includes(route));
  return matched ? pluginNavPageId(matched) : null;
}

const HOST_API_CATALOG: readonly Omit<HostApiSummaryDto, "authorized">[] = [
  { name: "agenda.query", capability: "agenda.read", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "agenda.project", capability: "agenda.project", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "agenda.write", capability: "agenda.write", version: 1, timeout_ms: 5000, max_payload_bytes: 131072 },
  { name: "notification.request", capability: "notification.schedule", version: 1, timeout_ms: 1000, max_payload_bytes: 131072 },
  { name: "plugin.data_read", capability: "plugin.data.read", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "plugin.data_write", capability: "plugin.data.write", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
  { name: "fitness.add_workout", capability: "fitness.write", version: 1, timeout_ms: 5000, max_payload_bytes: 131072 },
  { name: "timetable.query", capability: "timetable.read", version: 1, timeout_ms: 3000, max_payload_bytes: 131072 },
];

function recomputePluginView(plugin: ManagedPlugin): ManagedPlugin {
  const { installed, enabled, entitled, supported } = plugin.states;
  const active = installed && enabled && entitled && supported;
  const blockers: string[] = [];
  if (!installed) blockers.push("插件包未安装");
  if (!enabled) blockers.push("用户已停用该插件");
  if (!entitled) blockers.push("当前账号未授予该插件授权");
  if (!supported) blockers.push("当前运行平台不受支持");

  const grantedSet = new Set(plugin.capabilities.filter((c) => c.granted).map((c) => c.id));
  const slots: PluginSlotDto[] = plugin.slots.map((slot) => {
    if (slot.kind === "nav_entry") {
      const showNav = plugin.config.show_in_nav !== false;
      const mounted = active && showNav;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "插件未激活，入口已从侧栏与底栏卸载"
          : !showNav
            ? "已在插件配置中关闭导航入口显示"
            : `已挂载到侧栏与底部导航（${slot.route ?? ""}）`,
      };
    }
    if (slot.kind === "agenda_projection") {
      const hasCap = grantedSet.has("agenda.project");
      const showAgenda = plugin.config.show_in_agenda !== false;
      const mounted = active && hasCap && showAgenda;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "插件未激活，日程投影已暂停"
          : !hasCap
            ? "未授予 agenda.project 能力，投影已拦截"
            : !showAgenda
              ? "已在配置中关闭日程时间轴投影"
              : "已挂载到日程日/周/月/四象限时间轴",
      };
    }
    if (slot.kind === "agenda_detail_slot") {
      const hasCap = grantedSet.has("agenda.project");
      const mounted = active && hasCap;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "插件未激活"
          : !hasCap
            ? "缺少 agenda.project 能力"
            : "已挂载到日程详情面板",
      };
    }
    if (slot.kind === "shell_dock") {
      const hasChat = grantedSet.has("ai.chat");
      const showDock = plugin.config.show_dock !== false;
      const mounted = active && hasChat && showDock;
      return {
        ...slot,
        mounted,
        status_reason: !active
          ? "AI 插件未激活，底部输入栏已隐藏"
          : !hasChat
            ? "未授予 ai.chat 能力"
            : !showDock
              ? "已在配置中隐藏底部常驻输入栏"
              : "已挂载到应用壳底部",
      };
    }
    return {
      ...slot,
      mounted: active,
      status_reason: active ? "已就绪" : "插件未激活",
    };
  });

  const host_apis: HostApiSummaryDto[] = HOST_API_CATALOG.map((api) => ({
    ...api,
    authorized: active && grantedSet.has(api.capability),
  }));

  return {
    ...plugin,
    active,
    blockers,
    slots,
    host_apis,
  };
}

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
export function defaultManagedPlugins(): readonly ManagedPlugin[] {
  const raw: ManagedPlugin[] = [
    {
      id: "rein.fitness",
      name: "运动",
      description: "力量训练课程、肌肉热力图、心率采集与 GPS 跑步追踪，并自动投影到日程时间轴。",
      icon: "dumbbell",
      version: "2.0.0",
      builtin: true,
      host_api: 1,
      min_app_version: "2.0.0",
      platforms: ["web", "windows", "android"],
      entry: "ui/App.tsx",
      routes: ["/fitness"],
      sync_streams: ["fitness"],
      states: { installed: true, enabled: true, entitled: true, supported: true },
      active: true,
      blockers: [],
      capabilities: [
        { id: "agenda.project", label: "向日程时间轴投影条目", risk: "write", granted: true },
        { id: "fitness.read", label: "读取训练与跑步记录", risk: "read", granted: true },
        { id: "fitness.write", label: "写入训练与跑步记录", risk: "write", granted: true },
        { id: "notification.schedule", label: "发送系统提醒与通知", risk: "high_risk_write", granted: true },
      ],
      slots: [
        {
          id: "rein.fitness:nav",
          kind: "nav_entry",
          label: "导航入口槽位",
          target: "侧栏 / Tab Bar · /fitness",
          description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口",
          mounted: true,
          status_reason: "已挂载到侧栏与底部导航（/fitness）",
          config_key: "show_in_nav",
          route: "/fitness",
        },
        {
          id: "rein.fitness:agenda-projection",
          kind: "agenda_projection",
          label: "日程时间轴投影槽位",
          target: "日程页 · /agenda",
          description: "将插件产生的事件/习惯/记录投影到统一日程时间轴",
          mounted: true,
          status_reason: "已挂载到日程日/周/月/四象限时间轴",
          config_key: "show_in_agenda",
          route: "/agenda",
        },
        {
          id: "rein.fitness:agenda-detail",
          kind: "agenda_detail_slot",
          label: "日程详情扩展插槽",
          target: "ItemSheet · detail.fields / links",
          description: "在日程详情面板中渲染插件专属字段卡片与快捷跳转按钮",
          mounted: true,
          status_reason: "已挂载到日程详情面板",
          config_key: null,
          route: "/agenda",
        },
        {
          id: "rein.fitness:overlay",
          kind: "overlay_immersive",
          label: "沉浸训练与跑步浮层槽位",
          target: "AppShell · overlay (Session / Run)",
          description: "在壳根部全屏挂载力量训练状态机、心率曲线与跑步 GPS 地图",
          mounted: true,
          status_reason: "已就绪，可随时从运动页拉起沉浸浮层",
          config_key: null,
          route: "/fitness",
        },
        {
          id: "rein.fitness:sync",
          kind: "sync_stream",
          label: "独立同步流槽位",
          target: "Stream · fitness",
          description: "声明插件私有的事件/文档同步频道，按账号独立维护游标",
          mounted: true,
          status_reason: "已订阅同步流：fitness",
          config_key: null,
          route: null,
        },
      ],
      config_schema: [
        { key: "show_in_nav", label: "在导航栏显示「运动」入口", description: "关闭后将从侧栏与底栏隐藏入口，但仍保留历史数据", kind: "boolean", default_value: true },
        { key: "show_in_agenda", label: "在日程时间轴显示运动记录", description: "控制 rein.fitness 产生的训练/跑步条目是否显示在日程页", kind: "boolean", default_value: true },
        { key: "default_rest_sec", label: "默认组间休息时长", description: "力量训练完成一组后的默认倒计时休息秒数", kind: "number", default_value: 90, min: 15, max: 300, unit: "秒" },
        { key: "weight_unit", label: "负重显示单位", description: "用于训练处方与组记录的默认重量单位", kind: "select", default_value: "kg", options: [{ value: "kg", label: "千克 (kg)" }, { value: "lb", label: "磅 (lb)" }] },
      ],
      config: { show_in_nav: true, show_in_agenda: true, default_rest_sec: 90, weight_unit: "kg" },
      host_apis: [],
    },
    {
      id: "rein.nutrition",
      name: "营养",
      description: "餐次记录、饮水习惯打卡与营养回顾，以统一条目投影到日程流。",
      icon: "bowl",
      version: "2.0.0",
      builtin: true,
      host_api: 1,
      min_app_version: "2.0.0",
      platforms: ["web", "windows", "android"],
      entry: "ui/App.tsx",
      routes: ["/nutrition"],
      sync_streams: ["nutrition"],
      states: { installed: true, enabled: true, entitled: true, supported: true },
      active: true,
      blockers: [],
      capabilities: [
        { id: "agenda.project", label: "向日程时间轴投影条目", risk: "write", granted: true },
        { id: "nutrition.read", label: "读取餐次与饮水记录", risk: "read", granted: true },
        { id: "nutrition.write", label: "写入餐次与饮水记录", risk: "write", granted: true },
      ],
      slots: [
        {
          id: "rein.nutrition:nav",
          kind: "nav_entry",
          label: "导航入口槽位",
          target: "侧栏 / Tab Bar · /nutrition",
          description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口",
          mounted: true,
          status_reason: "已挂载到侧栏与底部导航（/nutrition）",
          config_key: "show_in_nav",
          route: "/nutrition",
        },
        {
          id: "rein.nutrition:agenda-projection",
          kind: "agenda_projection",
          label: "日程时间轴投影槽位",
          target: "日程页 · /agenda",
          description: "将插件产生的事件/习惯/记录投影到统一日程时间轴",
          mounted: true,
          status_reason: "已挂载到日程日/周/月/四象限时间轴",
          config_key: "show_in_agenda",
          route: "/agenda",
        },
        {
          id: "rein.nutrition:agenda-detail",
          kind: "agenda_detail_slot",
          label: "日程详情扩展插槽",
          target: "ItemSheet · detail.fields / links",
          description: "在日程详情面板中渲染插件专属字段卡片与快捷跳转按钮",
          mounted: true,
          status_reason: "已挂载到日程详情面板",
          config_key: null,
          route: "/agenda",
        },
        {
          id: "rein.nutrition:sync",
          kind: "sync_stream",
          label: "独立同步流槽位",
          target: "Stream · nutrition",
          description: "声明插件私有的事件/文档同步频道，按账号独立维护游标",
          mounted: true,
          status_reason: "已订阅同步流：nutrition",
          config_key: null,
          route: null,
        },
      ],
      config_schema: [
        { key: "show_in_nav", label: "在导航栏显示「营养」入口", description: "控制侧栏与移动端底部 Tab Bar 是否挂载营养页面", kind: "boolean", default_value: true },
        { key: "show_in_agenda", label: "在日程时间轴显示餐次与饮水", description: "控制 rein.nutrition 的条目是否参与日程展示", kind: "boolean", default_value: true },
        { key: "daily_water_cups", label: "每日饮水目标", description: "全天饮水打卡习惯的默认目标杯数", kind: "number", default_value: 8, min: 1, max: 20, unit: "杯" },
      ],
      config: { show_in_nav: true, show_in_agenda: true, daily_water_cups: 8 },
      host_apis: [],
    },
    {
      id: "rein.focus",
      name: "番茄钟",
      description: "跨设备锚点同步的番茄钟、智能专注排程、两级沉浸层与专注记录投影。",
      icon: "timer",
      version: "2.0.0",
      builtin: true,
      host_api: 1,
      min_app_version: "2.0.0",
      platforms: ["web", "windows", "android"],
      entry: "ui/App.tsx",
      routes: ["/timer"],
      sync_streams: ["timer"],
      states: { installed: true, enabled: true, entitled: true, supported: true },
      active: true,
      blockers: [],
      capabilities: [
        { id: "agenda.project", label: "向日程时间轴投影条目", risk: "write", granted: true },
        { id: "agenda.read", label: "读取日程时间轴", risk: "sensitive_read", granted: true },
        { id: "focus.read", label: "读取专注与番茄钟状态", risk: "read", granted: true },
        { id: "focus.write", label: "控制番茄钟并写入专注记录", risk: "write", granted: true },
      ],
      slots: [
        {
          id: "rein.focus:nav",
          kind: "nav_entry",
          label: "导航入口槽位",
          target: "侧栏 / Tab Bar · /timer",
          description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口",
          mounted: true,
          status_reason: "已挂载到侧栏与底部导航（/timer）",
          config_key: "show_in_nav",
          route: "/timer",
        },
        {
          id: "rein.focus:agenda-projection",
          kind: "agenda_projection",
          label: "日程时间轴投影槽位",
          target: "日程页 · /agenda",
          description: "将插件产生的事件/习惯/记录投影到统一日程时间轴",
          mounted: true,
          status_reason: "已挂载到日程日/周/月/四象限时间轴",
          config_key: "show_in_agenda",
          route: "/agenda",
        },
        {
          id: "rein.focus:overlay",
          kind: "overlay_immersive",
          label: "专注悬浮条与沉浸层槽位",
          target: "AppShell · floatingTask / overlay (TaskFloatWindow / FocusImmersive)",
          description: "在跨页面切走时保持专注倒计时浮条，支持两级沉浸模式",
          mounted: true,
          status_reason: "已就绪，计时运行后自动挂载悬浮条",
          config_key: null,
          route: "/timer",
        },
        {
          id: "rein.focus:sync",
          kind: "sync_stream",
          label: "独立同步流槽位",
          target: "Stream · timer",
          description: "声明插件私有的事件/文档同步频道，按账号独立维护游标",
          mounted: true,
          status_reason: "已订阅同步流：timer",
          config_key: null,
          route: null,
        },
      ],
      config_schema: [
        { key: "show_in_nav", label: "在导航栏显示「番茄钟」入口", description: "控制侧栏与底栏是否显示番茄钟入口", kind: "boolean", default_value: true },
        { key: "show_in_agenda", label: "在日程时间轴显示专注记录", description: "控制已完成的专注块是否投影到日程时间轴", kind: "boolean", default_value: true },
        { key: "default_focus_min", label: "默认专注时长", description: "快速开始一颗番茄时的默认分钟数", kind: "number", default_value: 25, min: 5, max: 90, unit: "分钟" },
        { key: "auto_start_break", label: "专注结束后自动进入休息", description: "倒计时归零后自动衔接短休息/长休息阶段", kind: "boolean", default_value: false },
      ],
      config: { show_in_nav: true, show_in_agenda: true, default_focus_min: 25, auto_start_break: false },
      host_apis: [],
    },
    {
      id: "rein.ai-chat",
      name: "AI 助手",
      description: "多服务商流式对话、工具审批、长期记忆与每日 Reflect，提供全局底部常驻输入槽位。",
      icon: "chat",
      version: "2.0.0",
      builtin: true,
      host_api: 1,
      min_app_version: "2.0.0",
      platforms: ["web", "windows", "android"],
      entry: "ui/App.tsx",
      routes: ["/ai"],
      sync_streams: ["ai_chat"],
      states: { installed: true, enabled: true, entitled: true, supported: true },
      active: true,
      blockers: [],
      capabilities: [
        { id: "ai.chat", label: "发起 AI 对话与流式生成", risk: "write", granted: true },
        { id: "ai.memory.read", label: "检索账号长期记忆", risk: "sensitive_read", granted: true },
      ],
      slots: [
        {
          id: "rein.ai-chat:nav",
          kind: "nav_entry",
          label: "导航入口槽位",
          target: "侧栏 / Tab Bar · /ai",
          description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口",
          mounted: true,
          status_reason: "已挂载到侧栏与底部导航（/ai）",
          config_key: "show_in_nav",
          route: "/ai",
        },
        {
          id: "rein.ai-chat:dock",
          kind: "shell_dock",
          label: "底部常驻 AI 输入槽位",
          target: "AppShell · AiDock",
          description: "在各个页面底部悬浮常驻 AI 输入框，支持随时唤起对话",
          mounted: true,
          status_reason: "已挂载到应用壳底部",
          config_key: "show_dock",
          route: "/ai",
        },
        {
          id: "rein.ai-chat:sync",
          kind: "sync_stream",
          label: "独立同步流槽位",
          target: "Stream · ai_chat",
          description: "声明插件私有的事件/文档同步频道，按账号独立维护游标",
          mounted: true,
          status_reason: "已订阅同步流：ai_chat",
          config_key: null,
          route: null,
        },
      ],
      config_schema: [
        { key: "show_in_nav", label: "在导航栏显示「AI」入口", description: "控制侧栏与底栏是否挂载 AI 对话页", kind: "boolean", default_value: true },
        { key: "show_dock", label: "显示全局底部常驻 AI 输入栏", description: "在日程/运动/番茄钟等页面底部悬浮快捷输入栏", kind: "boolean", default_value: true },
        { key: "allow_agenda_tools", label: "允许 AI 读取/建议日程", description: "决定 AI 助手是否可以向日程工具发起调用请求", kind: "boolean", default_value: true },
      ],
      config: { show_in_nav: true, show_dock: true, allow_agenda_tools: true },
      host_apis: [],
    },
    {
      id: "rein.timetable",
      name: "课表",
      description: "高校教务适配同步（内置桂林电子科技大学、广西科技大学）、周课表、考试倒计时与课程/考试自动日程投影。",
      icon: "grid",
      version: "2.0.0",
      builtin: true,
      host_api: 1,
      min_app_version: "2.0.0",
      platforms: ["web", "windows", "android"],
      entry: "ui/App.tsx",
      routes: ["/timetable"],
      sync_streams: ["timetable"],
      states: { installed: true, enabled: true, entitled: true, supported: true },
      active: true,
      blockers: [],
      capabilities: [
        { id: "agenda.project", label: "向日程时间轴投影条目", risk: "write", granted: true },
        { id: "timetable.read", label: "读取课表与课程安排", risk: "read", granted: true },
        { id: "timetable.write", label: "写入/同步课表数据", risk: "write", granted: true },
      ],
      slots: [
        {
          id: "rein.timetable:nav",
          kind: "nav_entry",
          label: "导航入口槽位",
          target: "侧栏 / Tab Bar · /timetable",
          description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口",
          mounted: true,
          status_reason: "已挂载到侧栏与底部导航（/timetable）",
          config_key: "show_in_nav",
          route: "/timetable",
        },
        {
          id: "rein.timetable:agenda-projection",
          kind: "agenda_projection",
          label: "日程时间轴投影槽位",
          target: "日程页 · /agenda",
          description: "将插件产生的事件/习惯/记录投影到统一日程时间轴",
          mounted: true,
          status_reason: "已挂载到日程日/周/月/四象限时间轴",
          config_key: "show_in_agenda",
          route: "/agenda",
        },
        {
          id: "rein.timetable:agenda-detail",
          kind: "agenda_detail_slot",
          label: "日程详情扩展插槽",
          target: "ItemSheet · detail.fields / links",
          description: "在日程详情面板中渲染插件专属字段卡片与快捷跳转按钮",
          mounted: true,
          status_reason: "已挂载到日程详情面板",
          config_key: null,
          route: "/agenda",
        },
        {
          id: "rein.timetable:sync",
          kind: "sync_stream",
          label: "独立同步流槽位",
          target: "Stream · timetable",
          description: "声明插件私有的事件/文档同步频道，按账号独立维护游标",
          mounted: true,
          status_reason: "已订阅同步流：timetable",
          config_key: null,
          route: null,
        },
      ],
      config_schema: [
        { key: "show_in_nav", label: "在导航栏显示「课表」入口", description: "控制侧栏与移动端底栏是否挂载独立的课表页面", kind: "boolean", default_value: true },
        { key: "show_in_agenda", label: "在日程时间轴显示课程与考试", description: "控制课表课程与考试是否投影到日程页日/周/月视图", kind: "boolean", default_value: true },
        { key: "week_mode", label: "单双周显示策略", description: "控制课表视图与投影中的单双周课程筛选方式", kind: "select", default_value: "all", options: [{ value: "all", label: "全部周次" }, { value: "odd", label: "仅单周" }, { value: "even", label: "仅双周" }] },
      ],
      config: { show_in_nav: true, show_in_agenda: true, week_mode: "all" },
      host_apis: [],
    },
  ];
  return raw.map(recomputePluginView);
}

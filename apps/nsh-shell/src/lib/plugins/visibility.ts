// 可见性投影：插件四态如何影响导航、插槽、日程条目与 AI 停靠区。
//
// 这里只做「读该不该显示」，不判定四态本身（那是 rein-plugin-host 的职责）。

import type {
  HostApiSummaryDto,
  InstallPluginRequestDto,
  PatchPluginRequestDto,
  PluginCapabilityDto,
  PluginConfigFieldDto,
  PluginSlotDto,
  PluginViewDto,
} from "../../host/http";
import type { IconName } from "../../icons";
import type { ShellNavItem } from "../../nav";
import { CORE_PAGE_TO_PLUGIN, CORE_PLUGIN_TO_PAGE, KNOWN_ICONS } from "./constants";
import type { ManagedPlugin } from "./types";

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


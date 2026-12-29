// 壳级路由表：路径与页面参数的纯映射，不依赖 NSH，也不持有业务状态。

export type ShellRouteName =
  | "home"
  | "agenda"
  | "fitness"
  | "fitness-all"
  | "fitness-stats"
  | "nutrition"
  | "agenda-item"
  | "ai"
  | "ai-history"
  | "ai-settings"
  /** 二级页：AI 控制中心里的「模型服务商」详情（`/ai/settings/providers/:id`）。 */
  | "ai-provider"
  | "timer"
  | "timer-preset"
  | "timetable"
  | "timetable-settings"
  | "plugins"
  | "plugin"
  | "plugin-view"
  | "settings"
  | "setting"
  | "demo"
  | "not-found";

export interface ShellRouteLocation {
  readonly name: ShellRouteName;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
}

const ROOT_PATHS: Readonly<Record<string, string>> = {
  home: "/home",
  agenda: "/agenda",
  fitness: "/fitness",
  "fitness-all": "/fitness/all",
  "fitness-stats": "/fitness/stats",
  nutrition: "/nutrition",
  ai: "/ai",
  "ai-history": "/ai/history",
  "ai-settings": "/ai/settings",
  timer: "/timer",
  timetable: "/timetable",
  "timetable-settings": "/timetable/settings",
  plugins: "/plugins",
  settings: "/settings",
  "demo-timetable": "/demo-timetable",
  "demo-nutrition": "/demo-nutrition",
};

function route(
  name: ShellRouteName,
  path: string,
  params: Readonly<Record<string, string>> = {},
): ShellRouteLocation {
  return { name, path, params };
}

function decodeSegment(value: string): string | undefined {
  try {
    const decoded = decodeURIComponent(value);
    return decoded && !decoded.includes("/") ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/** 同时接受应用内路径和 rein:// 深链；查询串与 hash 不参与页面匹配。 */
export function routePathFromUrl(input: string): string {
  const value = input.trim();
  if (!value) return "/agenda";
  if (value.startsWith("/")) return value.split(/[?#]/, 1)[0] || "/agenda";
  try {
    const url = new URL(value);
    if (url.protocol !== "rein:" && url.protocol !== "http:" && url.protocol !== "https:") {
      return value;
    }
    return url.pathname || "/agenda";
  } catch {
    return value;
  }
}

export function parseRoute(input: string): ShellRouteLocation {
  const rawPath = routePathFromUrl(input);
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;
  if (path === "/") return route("agenda", "/agenda");
  if (path === "/home") return route("home", path);
  if (path === "/agenda") return route("agenda", "/agenda");
  // `/fitness/stats`、`/fitness/all` 必须在 `/fitness` 之前匹配，否则二级页永远进不去。
  if (path === "/fitness/stats") return route("fitness-stats", path);
  if (path === "/fitness/all") return route("fitness-all", path);
  if (path === "/fitness") return route("fitness", path);
  if (path === "/nutrition") return route("nutrition", path);
  if (path === "/ai/history") return route("ai-history", path);
  if (path === "/ai/settings") return route("ai-settings", path);
  if (path === "/ai") return route("ai", path);
  if (path === "/timer") return route("timer", path);
  // `/timetable/settings` 必须排在 `/timetable` 系列之前：它也是课表的二级页，
  // 但页面 id 自己的（左二栏与工具栏标题都靠它区分）。
  if (path === "/timetable/settings") return route("timetable-settings", path);
  if (path === "/timetable") return route("timetable", path);
  if (path === "/timetable/exams") return route("timetable", path, { tab: "exams" });
  if (path === "/timetable/courses") return route("timetable", path, { tab: "courses" });
  if (path === "/plugins") return route("plugins", path);
  if (path === "/settings") return route("settings", path);
  if (path === "/demo-timetable" || path === "/demo-nutrition") {
    return route("demo", path, { page: path.slice(1) });
  }

  const segments = path.split("/").filter(Boolean);
  const patterns: readonly (readonly [string, string, ShellRouteName, string])[] = [
    ["agenda", "items", "agenda-item", "itemId"],
    ["timer", "presets", "timer-preset", "presetId"],
    ["settings", "sections", "setting", "sectionId"],
  ];
  for (const [root, child, name, key] of patterns) {
    if (segments.length === 3 && segments[0] === root && segments[1] === child) {
      const value = decodeSegment(segments[2]);
      if (value) return route(name, path, { [key]: value });
    }
  }
  if (segments.length === 3 && segments[0] === "timetable" && segments[1] === "course") {
    const courseId = decodeSegment(segments[2]);
    if (courseId) return route("timetable", path, { courseId });
  }
  // `/ai/settings/providers/:providerId`：AI 控制中心下的二级页，必须是独立页面 id，
  // 否则标题栏与返回键无法把它和「AI 控制中心」区分开（详情会被当成同一页的形态）。
  if (
    segments.length === 4 &&
    segments[0] === "ai" &&
    segments[1] === "settings" &&
    segments[2] === "providers"
  ) {
    const providerId = decodeSegment(segments[3]);
    if (providerId) return route("ai-provider", path, { providerId });
  }
  if (segments.length === 2 && segments[0] === "plugins") {
    const pluginId = decodeSegment(segments[1]);
    if (pluginId) return route("plugin", path, { pluginId });
  }
  if (segments.length === 2 && segments[0] === "plugin-view") {
    const pluginId = decodeSegment(segments[1]);
    if (pluginId) return route("plugin-view", path, { pluginId });
  }
  return route("not-found", path);
}

export function rootPath(page: string): string {
  if (page.startsWith("plugin:")) {
    return `/plugin-view/${encodeURIComponent(page.slice("plugin:".length))}`;
  }
  return ROOT_PATHS[page] ?? `/${encodeURIComponent(page)}`;
}

export function detailPath(page: string, id: string): string {
  const value = encodeURIComponent(id);
  if (page === "agenda") return `/agenda/items/${value}`;
  if (page === "timer") return `/timer/presets/${value}`;
  if (page === "plugins") return `/plugins/${value}`;
  if (page === "ai-settings") return `/ai/settings/providers/${value}`;
  if (page === "settings") return `/settings/sections/${value}`;
  return rootPath(page);
}

export function pageForRoute(location: ShellRouteLocation): string {
  switch (location.name) {
    case "home":
      return "home";
    case "agenda":
    case "agenda-item":
      return "agenda";
    case "fitness":
      return "fitness";
    case "fitness-all":
      return "fitness-all";
    case "fitness-stats":
      return "fitness-stats";
    case "nutrition":
      return "nutrition";
    case "ai":
      return "ai";
    case "ai-history":
      return "ai-history";
    case "ai-settings":
      return "ai-settings";
    case "ai-provider":
      return "ai-provider";
    case "timer":
    case "timer-preset":
      return "timer";
    case "timetable":
      return "timetable";
    case "timetable-settings":
      return "timetable-settings";
    case "plugins":
    case "plugin":
      return "plugins";
    case "plugin-view":
      return `plugin:${location.params.pluginId}`;
    case "settings":
    case "setting":
      return "settings";
    case "demo":
      return location.params.page;
    case "not-found":
      return "not-found";
  }
}

export function routeHasDetail(location: ShellRouteLocation): boolean {
  return ["agenda-item", "timer-preset", "plugin", "setting"].includes(location.name);
}
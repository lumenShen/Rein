// 插件域的内置常量：核心插件 ↔ 页面的双向映射、可用图标白名单。

export const CORE_PLUGIN_TO_PAGE: Readonly<Record<string, string>> = {
  "rein.fitness": "fitness",
  "rein.nutrition": "nutrition",
  "rein.focus": "timer",
  "rein.ai-chat": "ai",
  "rein.timetable": "timetable",
};

export const CORE_PAGE_TO_PLUGIN: Readonly<Record<string, string>> = {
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

export const KNOWN_ICONS: ReadonlySet<string> = new Set([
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


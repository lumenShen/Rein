// 可一键安装的官方扩展模板（纯数据）。
//
// 用于演示与验证「不写代码也能装插件」这条路径。

import type { PluginExtensionTemplate } from "./types";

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


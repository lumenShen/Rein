// 摘要行为图标解析（1:1 对齐 AI-Bulter `features/chat/summary_icons.tsx` 的映射表）。
import type { IconName } from "../icons";

const CUSTOM_ICON_MAP: Readonly<Record<string, IconName>> = {
  brain: "brain",
  "file-edit": "edit",
  wrench: "tool",
  tool: "tool",
  plug: "plug",
  "message-circle": "chat",
  bubble: "chat",
  calendar: "calendar",
  clock: "timer",
  search: "search",
  database: "database",
  sparkles: "sparkles",
  "layout-grid": "grid",
  grid: "grid",
};

const BEHAVIOR_DEFAULT_ICON_MAP: Readonly<Record<string, IconName>> = {
  思考: "brain",
  读与写: "edit",
  用其他工具: "tool",
  使用连接器: "plug",
  输出文本: "chat",
};

export function resolveSummaryIconName(
  behavior: string,
  icon?: string | null,
): IconName {
  if (icon && CUSTOM_ICON_MAP[icon]) return CUSTOM_ICON_MAP[icon];
  return BEHAVIOR_DEFAULT_ICON_MAP[behavior] ?? "sparkles";
}

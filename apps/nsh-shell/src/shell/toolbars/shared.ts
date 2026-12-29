// 标题按钮区的公共小件：每页 builder 共用的常量与纯函数。
//
// 这里的每个值都曾是 `src/toolbar.ts` 里的模块级常量，挪出来只是为了
// 让每页 builder 能复用同一份，不改变任何行为。

import type { ShellPageId, ToolbarButtonView } from "../../view";
import type { ToolbarInput } from "../types";

/** 每页搜索框占位文案（与 `shell-ui-spec §2.2` 的表格一致）。 */
export const SEARCH_PLACEHOLDER: Record<ShellPageId, string> = {
  home: "",
  agenda: "搜索日程",
  fitness: "搜索训练",
  "fitness-all": "搜索训练",
  "fitness-stats": "搜索统计",
  nutrition: "搜索餐次",
  ai: "搜索会话",
  "ai-history": "搜索全部历史",
  "ai-settings": "搜索 AI 设置",
  "ai-provider": "搜索模型",
  timer: "搜索预设",
  timetable: "搜索课表",
  "timetable-settings": "搜索课表设置",
  plugins: "搜索插件",
  settings: "搜索设置",
};

/** 某一页的搜索占位文案；未登记的页面（插件明细、演示页）为空串。 */
export function placeholderFor(page: string): string {
  return SEARCH_PLACEHOLDER[page as ShellPageId] ?? "";
}

/** 番茄钟的主键随状态变化：开始 / 暂停 / 继续。 */
export function timerPrimary(status: ToolbarInput["timerStatus"]): ToolbarButtonView {
  if (status === "running") return { id: "timer:pause", icon: "pause", label: "暂停", variant: "primary" };
  if (status === "paused") return { id: "timer:resume", icon: "play", label: "继续", variant: "primary" };
  return { id: "timer:start", icon: "play", label: "开始专注", variant: "primary" };
}

/**
 * 窄屏详情屏左侧的搜索圆键。
 *
 * 底栏那颗键已经换成「主页」，二级清单页（全部记录 / 历史统计 / 设置 / 插件）否则
 * 在手机上就再也搜不到东西了 —— 它们的清单屏自己吃 `query`。
 */
export function narrowSearchKey(placeholder: string): ToolbarButtonView {
  return { id: "toggleMobileSearch", icon: "search", ariaLabel: placeholder, title: placeholder };
}

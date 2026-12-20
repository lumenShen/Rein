// AI 页的标题按钮区：左上「AI 设置」进控制中心，右上「历史」开关历史搜索。
//
// 顶部只有这两个入口，没有会话切换 —— 会话是单一超长流（shell-ui-spec §5）。

import type { PageToolbar } from "../types";

export const aiToolbar: PageToolbar = {
  wide: (input) => ({
    title: "AI",
    lead: [{ id: "aiSettings", icon: "gear", label: "设置", ariaLabel: "AI 设置", title: "AI 设置" }],
    tools: [
      {
        id: "aiHistory",
        icon: "history",
        label: "历史",
        pressed: input.aiHistoryOpen,
        ariaLabel: "历史记录搜索",
        title: "历史记录搜索",
      },
    ],
  }),

  /* 窄屏只换右侧：左侧「AI 设置」齿轮沿用宽屏那份（手机上同样要能进控制中心）。 */
  narrow: (input) => ({
    tools: [
      { id: "aiHistory", icon: "history", pressed: input.aiHistoryOpen, ariaLabel: "历史记录搜索" },
    ],
  }),
};

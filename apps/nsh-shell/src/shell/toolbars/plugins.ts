// 插件页的标题按钮区：左侧筛选分段（全部 / 活跃 / 未激活），右侧搜索与安装。
//
// 标题带版本号（`插件名 · v1.2.3`）：插件是外部清单，用户需要一眼看出装的是哪一版。

import type { PageToolbar } from "../types";

export const pluginsToolbar: PageToolbar = {
  wide: (input, { placeholder }) => ({
    title: input.pluginTitleLabel,
    leadSegments: {
      ariaLabel: "筛选",
      items: [
        { id: "pluginFilter:all", label: "全部", pressed: input.pluginFilter === "all" },
        { id: "pluginFilter:active", label: "活跃", pressed: input.pluginFilter === "active" },
        { id: "pluginFilter:inactive", label: "未激活", pressed: input.pluginFilter === "inactive" },
      ],
    },
    search: { placeholder, value: input.searchQuery },
    tools: [
      {
        id: "installPlugin",
        icon: "plus",
        label: "安装插件",
        variant: "primary",
        title: "安装扩展模板或注册自定义插件清单",
      },
    ],
  }),

  /* 窄屏：筛选收进清单屏自己的分段，标题栏只留安装键。 */
  narrow: () => ({
    lead: [],
    tools: [
      {
        id: "installPlugin",
        icon: "plus",
        variant: "primary",
        ariaLabel: "安装插件",
        title: "安装扩展模板或注册自定义插件清单",
      },
    ],
  }),
};

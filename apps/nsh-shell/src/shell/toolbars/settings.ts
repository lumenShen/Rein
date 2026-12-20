// 设置页的标题按钮区：标题是当前选中分区的名字，右侧搜索设置项。
//
// 桌面端左二栏就是设置分区清单；窄屏在清单屏与详情屏之间推送（所以这一页
// 需要一个返回胶囊 —— 由 `chrome.back === "capsule"` 统一给出）。

import type { PageToolbar } from "../types";

export const settingsToolbar: PageToolbar = {
  wide: (input, { placeholder }) => ({
    // 标题栏写页面名（「设置」），当前分区由内容区的分区胶囊与左二栏的选中态表示。
    // 以前这里写的是选中分区的名字，于是窄屏进了详情屏之后「我在哪一页」就没有线索了。
    title: input.navLabel,
    search: { placeholder, value: input.searchQuery },
  }),

  narrow: () => ({ tools: [] }),
};

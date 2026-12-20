// 主页（占位）的标题按钮区：只留标题。
//
// 没有搜索、没有动作 —— 给它一份设置页的搜索条会让人以为这里有内容可查。

import type { PageToolbar } from "../types";

export const homeToolbar: PageToolbar = {
  wide: (input) => ({ title: input.navLabel }),
  narrow: () => ({ tools: [] }),
};

// 二级页的标题按钮区：只有标题（窄屏详情屏的返回胶囊由壳统一插在最左）。
//
// 「全部记录 / 历史统计 / 营养 / AI 控制中心 / 课表设置 / 插件明细 / 演示占位页」
// 都走这一份：它们没有自己的工具栏动作，标题就是导航项名字。

import type { PageToolbar } from "../types";

export const subPageToolbar: PageToolbar = {
  wide: (input) => ({ title: input.navLabel }),
  narrow: (input) => ({ title: input.navLabel }),
};

// 运动页的标题按钮区：宽屏三颗文字键，窄屏收成「历史统计 + 快速开始」两颗粒键。
//
// 运动主页是一级标签页：窄屏右侧放统计与快速开始，不挂返回胶囊。

import type { PageToolbar } from "../types";

export const fitnessToolbar: PageToolbar = {
  wide: (input) => ({
    title: input.navLabel,
    tools: [
      {
        id: "fitness:start",
        icon: "plus",
        label: "开始训练",
        ariaLabel: "快速开始训练",
        variant: "primary",
        title: "自选动作开始力量训练",
      },
      {
        id: "fitness:run",
        icon: "activity",
        label: "去跑步",
        ariaLabel: "开始户外跑步",
        title: "开始户外跑步记录",
      },
      {
        id: "fitness:newCourse",
        icon: "book",
        label: "新建课程",
        ariaLabel: "创建课程模板",
        title: "新建训练课程模板",
      },
    ],
  }),

  narrow: (input) => ({
    lead: [],
    title: input.navLabel,
    tools: [
      {
        id: "fitness:stats",
        icon: "chart",
        ariaLabel: "打开训练统计",
        title: "历史统计",
      },
      {
        id: "fitness:start",
        icon: "plus",
        variant: "primary",
        ariaLabel: "快速开始训练",
        title: "开始训练",
      },
    ],
  }),
};

// 日程页的标题按钮区：前一天 / 今天 / 后一天 + 视角分段 + 搜索 + 新建。
//
// 宽屏被内容列挤窄时（`agendaCompact`），前后翻页与视角切换交给页内的 PeriodSwitch，
// 标题栏只留标题与新建 —— 否则五个控件会把日期标题挤没。

import type { PageToolbar } from "../types";

export const agendaToolbar: PageToolbar = {
  wide: (input, { placeholder }) => {
    const prevLabel =
      input.agendaView === "week"
        ? "上一周"
        : input.agendaView === "month"
          ? "上个月"
          : "前一天";
    const nextLabel =
      input.agendaView === "week"
        ? "下一周"
        : input.agendaView === "month"
          ? "下个月"
          : "后一天";
    const tools = [
      {
        id: "newAgenda",
        icon: "plus" as const,
        label: "新建日程",
        variant: "primary" as const,
        title: "新建一条日程（写入服务端）",
      },
    ];
    if (input.agendaCompact) {
      /* 中等宽度：页内 PeriodSwitch 承担前后翻页与视角切换。 */
      return { lead: [], title: input.dateLabel, tools };
    }
    return {
      lead: [
        { id: "prevPeriod", icon: "chevL", ariaLabel: prevLabel, title: prevLabel },
        { id: "today", label: "今天" },
        { id: "nextPeriod", icon: "chevR", ariaLabel: nextLabel, title: nextLabel },
      ],
      title: input.dateLabel,
      toolSegments: {
        ariaLabel: "日程视角",
        items: [
          { id: "scale:day", label: "日", pressed: input.agendaView === "day" },
          { id: "scale:week", label: "周", pressed: input.agendaView === "week" },
          { id: "scale:month", label: "月", pressed: input.agendaView === "month" },
          { id: "scale:quadrant", label: "四象限", pressed: input.agendaView === "quadrant" },
        ],
      },
      search: { placeholder, value: input.searchQuery },
      tools,
    };
  },

  /* 手机端：搜索在左，新建在右，两颗粒键分列日期两侧。 */
  narrow: (_input, { placeholder }) => ({
    lead: [{ id: "toggleMobileSearch", icon: "search", ariaLabel: placeholder, title: "搜索日程" }],
    // 窄屏只画图标，所以必须给无障碍名：否则读屏与自动化都认不出这颗加号。
    tools: [
      {
        id: "newAgenda",
        icon: "plus",
        variant: "primary",
        ariaLabel: "新建日程",
        title: "新建一条日程（写入服务端）",
      },
    ],
  }),
};

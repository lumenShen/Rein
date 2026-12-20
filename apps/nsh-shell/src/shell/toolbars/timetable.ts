// 课表的标题按钮区：周次翻页 + 三个视图分段 + 设置齿轮 + 同步 / 登录与新建。
//
// 未登录教务时右侧是「教务登录」主键；登录后换成「同步 + 新建」，
// 因为登录之后用户要做的事就只剩刷新与手动补一条。

import type { PageToolbar } from "../types";

export const timetableToolbar: PageToolbar = {
  wide: (input) => {
    const tab = input.timetableTab ?? "week";
    const examBadge =
      input.timetableExamCount && input.timetableExamCount > 0
        ? `考试 ${input.timetableExamCount}`
        : "考试";
    return {
      lead:
        tab === "week"
          ? [
              { id: "timetable:prevWeek", icon: "chevL", ariaLabel: "上一周", title: "上一周" },
              { id: "timetable:currentWeek", label: "本周", title: "回到当前教学周" },
              { id: "timetable:nextWeek", icon: "chevR", ariaLabel: "下一周", title: "下一周" },
            ]
          : [],
      title: input.timetableTitle ?? "课表",
      toolSegments: {
        ariaLabel: "课表视图",
        items: [
          { id: "timetableTab:week", label: "周课表", pressed: tab === "week" },
          { id: "timetableTab:exams", label: examBadge, pressed: tab === "exams" },
          { id: "timetableTab:courses", label: "课程", pressed: tab === "courses" },
        ],
      },
      tools: [
        {
          id: "timetable:settings",
          icon: "gear",
          ariaLabel: "课表设置",
          title: "课表设置（时间校准 / 账号 / 自动同步）",
        },
        ...(input.timetableConnected
          ? [
              {
                id: "timetable:sync",
                icon: "sync" as const,
                label: input.timetableSyncing ? "同步中" : "同步",
                disabled: input.timetableSyncing === true,
                title: "从教务系统刷新课程与考试",
              },
              {
                id: "timetable:add",
                icon: "plus" as const,
                ariaLabel: "手动添加课程或考试",
                title: "手动添加课程或考试",
              },
            ]
          : [
              {
                id: "timetable:login",
                icon: "user" as const,
                label: "教务登录",
                variant: "primary" as const,
                title: "登录学校教务系统自动同步课程与考试",
              },
              {
                id: "timetable:add",
                icon: "plus" as const,
                ariaLabel: "手动添加课程或考试",
                title: "手动添加课程或考试",
              },
            ]),
      ],
    };
  },

  /* 窄屏：左侧一颗齿轮（课表设置），右侧同步 + 新建。键统一 38pt（METRICS.narrowKey）。 */
  narrow: (input) => ({
    lead: [
      {
        id: "timetable:settings",
        icon: "gear",
        ariaLabel: "课表设置",
        title: "课表设置",
      },
    ],
    title: "课表",
    tools: input.timetableConnected
      ? [
          {
            id: "timetable:sync",
            icon: "sync",
            disabled: input.timetableSyncing === true,
            ariaLabel: "同步课表与考试",
            title: "同步课表与考试",
          },
          {
            id: "timetable:add",
            icon: "plus",
            variant: "primary",
            ariaLabel: "添加课程或考试",
            title: "添加课程或考试",
          },
        ]
      : [
          {
            id: "timetable:login",
            icon: "user",
            variant: "primary",
            ariaLabel: "教务登录",
            title: "教务登录",
          },
          {
            id: "timetable:add",
            icon: "plus",
            ariaLabel: "添加课程或考试",
            title: "添加课程或考试",
          },
        ],
  }),
};

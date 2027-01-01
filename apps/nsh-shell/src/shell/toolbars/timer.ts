// 番茄钟的标题按钮区：页面标题 + 提示音 / 专注模式 / 收起 + 跳过 + 重置。
//
// 标题与这些动作都走标准页面壳：窄屏左侧放提示音与专注模式入口，右侧在运行时提供收起
// （空闲时为重置），标题居中不被工具栏挤掉；宽屏把信息胶囊与动作摊开。主操作仍在页面
// 主卡里，标题栏不重复放第二颗「开始专注」，保持唯一主 CTA。

import type { PageToolbar } from "../types";

export const timerToolbar: PageToolbar = {
  wide: (input) => {
    const active = input.timerStatus !== "idle";
    const soundOn = input.timerSoundOn !== false;
    return {
      title: input.navLabel,
      pills: [{ label: "锚点同步" }],
      tools: [
        {
          id: "timer:sound",
          icon: soundOn ? "volume" : "mute",
          label: "提示音",
          pressed: soundOn,
          ariaLabel: soundOn ? "关闭提示音" : "开启提示音",
          title: soundOn ? "关闭提示音" : "开启提示音",
        },
        {
          id: "timer:immersive",
          icon: "grid",
          label: "专注模式",
          ariaLabel: "进入专注模式",
          disabled: !active,
          title: active ? "进入专注模式" : "开始专注后可进入专注模式",
        },
        ...(active
          ? [
              {
                id: "timer:collapse",
                icon: "chevD" as const,
                label: "收起",
                ariaLabel: "收起",
                title: "收起番茄钟到后台",
              },
            ]
          : []),
        {
          id: "timer:skip",
          icon: "skip",
          label: "跳过",
          disabled: !active,
          title: "跳过阶段",
        },
        {
          id: "timer:reset",
          icon: "reset",
          label: "重置",
          disabled: !active,
          title: "重置",
        },
      ],
    };
  },

  narrow: (input) => {
    const active = input.timerStatus !== "idle";
    const soundOn = input.timerSoundOn !== false;
    return {
      title: input.navLabel,
      lead: [
        {
          id: "timer:sound",
          icon: soundOn ? "volume" : "mute",
          ariaLabel: soundOn ? "关闭提示音" : "开启提示音",
          pressed: soundOn,
          title: soundOn ? "关闭提示音" : "开启提示音",
        },
        {
          id: "timer:immersive",
          icon: "grid",
          ariaLabel: "进入专注模式",
          disabled: !active,
          title: active ? "进入专注模式" : "开始专注后可进入专注模式",
        },
      ],
      tools: [
        active
          ? { id: "timer:collapse", icon: "chevD", ariaLabel: "收起", title: "收起番茄钟到后台" }
          : { id: "timer:reset", icon: "reset", disabled: true, ariaLabel: "重置" },
      ],
    };
  },
};

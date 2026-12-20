// 番茄钟的标题按钮区：信息胶囊 + 开始 / 暂停 / 继续 + 跳过 + 重置。
//
// 番茄钟不画标题栏（沉浸式整页排版），这份视图只在演示标签条与测试脚手架里被用到；
// 保留窄屏覆盖是为了两边拿到同一份规则。

import type { PageToolbar } from "../types";
import { timerPrimary } from "./shared.ts";

export const timerToolbar: PageToolbar = {
  wide: (input) => ({
    title: input.timerModeLabel,
    pills: [{ label: "锚点同步" }],
    tools: [
      timerPrimary(input.timerStatus),
      {
        id: "timer:skip",
        icon: "skip",
        label: "跳过",
        disabled: input.timerStatus === "idle",
        title: "跳过阶段",
      },
      {
        id: "timer:reset",
        icon: "reset",
        label: "重置",
        disabled: input.timerStatus === "idle",
        title: "重置",
      },
    ],
  }),

  narrow: (input) => ({
    tools: [
      { ...timerPrimary(input.timerStatus), label: undefined },
      { id: "timer:reset", icon: "reset", disabled: input.timerStatus === "idle", ariaLabel: "重置" },
    ],
  }),
};

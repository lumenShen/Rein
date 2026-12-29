// AI 页的 props 投影。
//
// 单独成文件是为了与日程/番茄钟/设置形成「四个页面各一个投影」的对称结构，
// 缺一个就要在别处找。

import type { DemoPlugin, DemoState } from "./types";
export interface DemoAiPreviewProps {
  readonly messages: DemoState["messages"];
  readonly disabledHint?: string;
  readonly emptyHint: string;
  readonly narrow: boolean;
}
/**
 * 插件的「四态」是否全部满足：已安装 / 已启用 / 已授权 / 当前端受支持。
 */
export function isPluginActive(plugin: DemoPlugin): boolean {
  return plugin.installed && plugin.enabled && plugin.entitled && plugin.supported;
}

/**
 * AI 插件是否处于「四态全满」的活跃状态。
 *
 * 四态（已安装 / 已启用 / 已授权 / 当前端受支持）任一不满足，
 * 常驻输入框就要隐藏——半可用状态比不可用更让人困惑。
 */
export function aiPluginActive(state: DemoState): boolean {
  // AI 是壳的**内置能力**，不依赖「哪些来源产出过日程条目」。
  //
  // 原来这里从 `state.plugins` 里找 `rein.ai-chat` —— 那是演示数据时代的写法。
  // 换成真实来源聚合后，一个没有任何日程的新账号会让 AI 输入框整个消失，
  // 而 AI 本来就不该受日程数据影响。找不到条目时按「可用」处理。
  const plugin = state.plugins.find((item) => item.id === "rein.ai-chat");
  return plugin === undefined ? true : isPluginActive(plugin);
}

export function demoAiProps(state: DemoState, narrow: boolean): DemoAiPreviewProps {
  const active = aiPluginActive(state);
  return {
    messages: state.messages.map((message) =>
      message.id === state.highlightId ? { ...message, highlighted: true } : message,
    ),
    disabledHint: active
      ? undefined
      : "AI 插件未激活：需要同时满足已安装、已启用、已授权、当前端受支持四项。",
    emptyHint: "还没有消息。直接在下面说一句。",
    narrow,
  };
}

// AI 页的标题按钮区：标准标题栏承载三层的标题与动作。
//
// - 主页面（home）：左上「AI 设置」进控制中心，右上「历史」进入全部历史层；
// - 全部历史（history）：左侧返回 AI，右侧「当前会话与分支」（有绑定会话时）+ 新建会话；
// - 单会话（chat）：左侧返回上一层，右侧「分支结构」。
//
// 标题与按钮全部由标准页面壳绘制，持久舞台只负责内容与切层动画。

import type { PageToolbar, ToolbarDraft, ToolbarInput } from "../types";
import type { ToolbarButtonView } from "../../view";

const AI_SETTINGS_BUTTON: ToolbarButtonView = {
  id: "aiSettings",
  icon: "gear",
  label: "设置",
  ariaLabel: "AI 设置",
  title: "AI 设置",
};

function aiMode(input: ToolbarInput): "home" | "history" | "chat" {
  if (input.ai?.mode) return input.ai.mode;
  return input.page === "ai-history" ? "history" : "home";
}

function chatTitle(input: ToolbarInput): string {
  const title = input.ai?.chatTitle?.trim() ?? "";
  return title.length > 0 ? title : "对话";
}

function historyTools(input: ToolbarInput, narrow: boolean): readonly ToolbarButtonView[] {
  const tools: ToolbarButtonView[] = [];
  if (input.ai?.hasBoundConversation === true) {
    tools.push({
      id: "history-open-bound-chat",
      testID: "history-open-bound-chat",
      icon: "gitBranch",
      ariaLabel: "当前会话与分支",
      title: "打开当前会话与分支结构",
    });
  }
  tools.push({
    id: "history-new-session",
    testID: "history-new-session",
    icon: "edit",
    ...(narrow ? {} : { label: "新建会话" }),
    ariaLabel: "新建会话",
    title: "新建会话",
  });
  return tools;
}

function chatBackButton(narrow: boolean): ToolbarButtonView {
  return {
    id: "chat-page-back",
    testID: "chat-page-back",
    icon: "chevL",
    ...(narrow ? {} : { label: "返回" }),
    ariaLabel: "返回",
    title: "返回",
  };
}

function chatBranchButton(narrow: boolean): ToolbarButtonView {
  return {
    id: "chat-branch-tree-open",
    testID: "chat-branch-tree-open",
    icon: "gitBranch",
    ...(narrow ? {} : { label: "分支结构" }),
    ariaLabel: "分支结构",
    title: "分支结构",
  };
}

function draftFor(input: ToolbarInput, narrow: boolean, base?: ToolbarDraft): ToolbarDraft {
  const mode = aiMode(input);
  if (mode === "chat") {
    const title = chatTitle(input);
    return {
      title,
      lead: [chatBackButton(narrow)],
      tools: [chatBranchButton(narrow)],
    };
  }
  if (mode === "history") {
    const title = base?.title ?? input.navLabel;
    const lead = narrow ? base?.lead ?? [] : [];
    return { title, lead, tools: historyTools(input, narrow) };
  }
  return {
    title: input.navLabel,
    lead: narrow ? base?.lead ?? [AI_SETTINGS_BUTTON] : [AI_SETTINGS_BUTTON],
    tools: [
      {
        id: "aiHistory",
        icon: "history",
        ...(narrow ? {} : { label: "历史" }),
        pressed: input.aiHistoryOpen,
        ariaLabel: "历史记录搜索",
        title: "历史记录搜索",
      },
    ],
  };
}

export const aiToolbar: PageToolbar = {
  wide: (input) => draftFor(input, false),
  narrow: (input) => draftFor(input, true),
};

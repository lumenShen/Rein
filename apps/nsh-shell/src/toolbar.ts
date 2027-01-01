// 标题按钮区的编排层（原 417 行 if 链的收口处）。
//
// 分工：
// - **每页要什么**（左键 / 右键 / 分段 / 搜索 / 胶囊）写在 `src/shell/toolbars/`，
//   由 `src/shell/registry.ts` 按页面 id 登记；
// - **共用策略**在这里统一套一次：清单屏只留标题、窄屏收掉搜索与分段、
//   返回胶囊按注册表的 `chrome.back` 插在最左。
//
// 以前这两件事混在一个函数里：桌面分支与窄屏分支各写一遍 `page === "..."`，
// 返回胶囊生成写了两份（清单页一份、详情页一份），新增一页要同时改三处。
//
// 规则与 `apps/nsh-shell/prototype/shell.html` 的 renderToolbar 一致，
// 规范见 docs/design/shell-ui-spec.md §2.2 与 §2.6。

import { resolveShell, shellBackLabel } from "./shell/registry.ts";
import { narrowSearchKey, placeholderFor } from "./shell/toolbars/shared.ts";
import type { ToolbarBuildContext, ToolbarDraft, ToolbarInput } from "./shell/types";
import type { ToolbarButtonView, ToolbarView } from "./view";

export type { ToolbarInput } from "./shell/types";

/**
 * 每视图工具栏。
 *
 * 返回结构与 `ToolbarView` 完全一致（窄屏下没有 `search` / 分段 / 胶囊），
 * 调用方（`src/app.tsx` 的 `PageShell`）不感知页面差异。
 */
export function buildToolbarView(input: ToolbarInput): ToolbarView {
  const shell = resolveShell(input.page);
  const placeholder = placeholderFor(input.page);
  const context: ToolbarBuildContext = { placeholder };
  /** 窄屏清单屏：标题栏只留标题（清单自己带标题与搜索框）。 */
  const listMode = input.narrow && input.pane === "list";
  /**
   * 详情屏左上角的返回胶囊：由注册表决定这一页有没有可回的地方。
   * 单会话模式自带「返回上一层」键（来自主页回主页、来自历史回历史），不再叠加路由返回。
   */
  const aiChatBack = input.page === "ai" || input.page === "ai-history"
    ? input.ai?.mode === "chat"
    : false;
  const wantsBack = input.narrow && !listMode && shell.chrome.back !== "none" && !aiChatBack;
  const backButton = (): ToolbarButtonView => ({
    id: "backToList",
    icon: "chevL",
    label: input.backLabel ?? shellBackLabel(input.page, input.navLabel),
    variant: "back",
  });

  // 展开搜索条时整行让给输入框：只留搜索本身，左边不挂返回胶囊
  // （390px 宽度下胶囊 + 输入框 + 关闭键放不下，且搜索条自带关闭键）。
  if (input.narrow && input.mobileSearchOpen) {
    return {
      lead: [],
      title: "",
      search: { placeholder, value: input.searchQuery, open: true },
      tools: [],
    };
  }

  if (listMode) return { lead: [], title: input.navLabel, tools: [] };

  const base = shell.toolbar.wide(input, context);
  const draft: ToolbarDraft = input.narrow
    ? { ...base, ...(shell.toolbar.narrow?.(input, context) ?? {}) }
    : base;

  const lead: ToolbarButtonView[] = [];
  if (wantsBack) lead.push(backButton());
  // 宽屏二级页：标题栏左侧就是「返回上一页」（AI 控制中心 → AI、课表设置 → 课表）。
  // 以前这一步由页面自己在内容区画一颗按钮，每页的字号 / 内边距都不一样。
  else if (!input.narrow && shell.chrome.back === "hierarchy" && !aiChatBack) lead.push(backButton());
  lead.push(...(draft.lead ?? []));
  // 二级清单页（全部记录 / 历史统计）自己吃 query：详情屏左侧补一颗搜索键，
  // 否则手机上就再也搜不到东西了（底栏那颗键已经换成「主页」）。
  if (input.narrow && shell.chrome.narrowSearchKey) lead.push(narrowSearchKey(placeholder));

  if (input.narrow) {
    /* 窄屏共用策略：搜索条、分段控件与信息胶囊一律收起，动作键由各页覆盖。 */
    return { lead, title: draft.title, tools: draft.tools ?? [] };
  }

  return {
    lead,
    title: draft.title,
    leadSegments: draft.leadSegments,
    toolSegments: draft.toolSegments,
    search: draft.search,
    tools: draft.tools ?? [],
    pills: draft.pills,
  };
}

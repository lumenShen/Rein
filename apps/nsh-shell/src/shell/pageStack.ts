// 页面层级栈：`mainPage → settingPage → modelSettingPage` 的逐级返回靠它。
//
// 为什么不用浏览历史当返回栈：历史里混着「同一页的两种形态」（窄屏列表屏 / 详情屏）、
// 详情浮层（`/agenda/items/:id`）与两次导航之间的 replace。把它当层级用，返回键就会
// 退回一个用户看不见的状态——所以层级单独记，历史只负责 URL 与深链。
//
// 本文件是纯函数 + 纯数据（不 import nsh），`tests/page-stack.test.mjs` 直接单测。

import { isSubPage, resolveShell } from "./registry.ts";

export interface PageStackEntry {
  readonly page: string;
  readonly path: string;
}

export interface PageStack {
  readonly entries: readonly PageStackEntry[];
}

/** 返回计划：`pane` = 回本页清单屏，`hierarchy` = 回父页，`root` = 回本页根路由。 */
export type ShellBackPlan =
  | { readonly kind: "pane" }
  | { readonly kind: "hierarchy"; readonly page: string }
  | { readonly kind: "root" };

export function createPageStack(initial: PageStackEntry): PageStack {
  return { entries: [initial] };
}

/** 栈顶；空栈时 `null`。 */
export function currentEntry(stack: PageStack): PageStackEntry | null {
  return stack.entries.length === 0 ? null : stack.entries[stack.entries.length - 1];
}

/** 层级深度：1 表示还在根页。 */
export function stackDepth(stack: PageStack): number {
  return stack.entries.length;
}

/** 压入一层；与栈顶同页同路径时不重复压。 */
export function pushPage(stack: PageStack, entry: PageStackEntry): PageStack {
  const top = currentEntry(stack);
  if (top && top.page === entry.page && top.path === entry.path) return stack;
  return { entries: [...stack.entries, entry] };
}

/** 替换栈顶（URL 变了但页面级层级没变，例如深链进详情）。 */
export function replacePage(stack: PageStack, entry: PageStackEntry): PageStack {
  if (stack.entries.length === 0) return { entries: [entry] };
  return { entries: [...stack.entries.slice(0, -1), entry] };
}

/** 重置成新的根：切一级页签时调用，上一棵页树不该留在返回路径里。 */
export function resetPageStack(entry: PageStackEntry): PageStack {
  return { entries: [entry] };
}

/** 弹出栈顶。已经在根时 `popped` 为 `null`、栈原样返回。 */
export function popPage(stack: PageStack): { readonly stack: PageStack; readonly popped: PageStackEntry | null } {
  if (stack.entries.length <= 1) return { stack, popped: null };
  return { stack: { entries: stack.entries.slice(0, -1) }, popped: currentEntry(stack) };
}

/** 栈里 `page` 下面最近的、与它**不同**的页面。 */
export function pageBelow(stack: PageStack, page: string): PageStackEntry | null {
  for (let index = stack.entries.length - 1; index >= 0; index -= 1) {
    const entry = stack.entries[index];
    if (entry.page !== page) return entry;
  }
  return null;
}

/**
 * 把栈对齐到一次路由变化。
 *
 * - 目标就是栈顶页面：只同步 URL（同一页换形态，例如深链进详情）；
 * - 目标在栈里更靠下：截断到它（走的是「返回」，包括系统返回与历史后退）；
 * - 目标是二级页：压栈；
 * - 其余（一级页签）：重置成新的根。
 */
export function syncPageStack(stack: PageStack, entry: PageStackEntry): PageStack {
  const top = currentEntry(stack);
  if (top && top.page === entry.page) {
    return top.path === entry.path ? stack : replacePage(stack, entry);
  }
  const seen = stack.entries.findIndex((item) => item.page === entry.page);
  if (seen >= 0) return { entries: [...stack.entries.slice(0, seen), entry] };
  if (isSubPage(entry.page)) return pushPage(stack, entry);
  return resetPageStack(entry);
}

/**
 * 返回键该去哪。
 *
 * 顺序：注册表声明（`null` = 这一页没有返回键）→ 层级栈里的上一页 → 父页 → 本页根。
 */
export function planShellBack(page: string, stack: PageStack): ShellBackPlan | null {
  const chrome = resolveShell(page).chrome;
  if (chrome.back === "none") return null;
  if (chrome.back === "pane") return { kind: "pane" };

  const below = pageBelow(stack, page);
  if (below) return { kind: "hierarchy", page: below.page };

  const parent = resolveShell(page).parent;
  if (parent !== undefined) return { kind: "hierarchy", page: parent };

  // 二级页的父页被删掉（或页面 id 改过）时的兜底：回本页根路由，
  // 不要猜一个可能不存在的页面。
  return { kind: "root" };
}

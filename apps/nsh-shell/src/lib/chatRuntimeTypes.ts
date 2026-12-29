// chatRuntime 共享类型与纯函数（从 chatRuntime.ts 拆出，独立成模块便于维护）。

import type { ConversationNode } from "./chatDomain.ts";
import type { BackendMessageLike } from "./conversationTree.ts";

export const STORAGE_KEY_TREE = "rein.ai.tree.v1";
export const MAX_BATCH_PROMOTE = 20;

export interface RuntimeConversationRow {
  readonly conversation_id: string;
  readonly title: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly last_message_preview?: string;
}

export interface RuntimeApprovalRequest {
  readonly request_id: string;
  readonly tool: string;
  readonly title: string;
  readonly risk: string;
}

export interface RuntimeApiLike {
  listConversations(limit?: number): Promise<{
    conversations: readonly RuntimeConversationRow[];
    has_more: boolean;
  }>;
  createConversation(title?: string): Promise<string>;
  listMessages(
    conversationId: string,
    afterSeq: number,
    limit?: number,
  ): Promise<{
    messages: readonly BackendMessageLike[];
    cursor: number;
    has_more: boolean;
  }>;
  createRun(conversationId: string, prompt: string): Promise<{ run_id: string }>;
  cancelRun(runId: string): Promise<unknown>;
  steerRun(runId: string, text: string): Promise<unknown>;
  decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<unknown>;
}

export interface RunStreamCallbacks {
  onChunk(chunk: string): void;
  onReplace(text: string): void;
  onStepStarted(step: { title: string; tool: string }): void;
  onStepCompleted(step: { tool: string; ok: boolean; summary: string }): void;
  onApproval?: (request: RuntimeApprovalRequest) => void;
}

export type RunStreamFn = (
  api: RuntimeApiLike,
  runId: string,
  onChunk: (chunk: string) => void,
  onReplace: (text: string) => void,
  onStepStarted: (step: { title: string; tool: string }) => void,
  onStepCompleted: (step: { tool: string; ok: boolean; summary: string }) => void,
) => Promise<{ status: "completed" | "interrupted"; text: string | null; reason: string | null }>;

export interface RuntimeStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface RuntimeAdapters {
  getApi(): RuntimeApiLike | null;
  runStream: RunStreamFn;
  storage?: RuntimeStorageLike;
  now?: () => number;
  onConversationsChanged?: (rows: readonly RuntimeConversationRow[]) => void;
  onToast?: (message: string, kind?: "info" | "error") => void;
  onAgendaMutated?: () => void;
  /** Run 轮询期间检查待审批请求（对齐 `aiApproval` 来源）。 */
  pollPendingApproval?: (runId: string) => Promise<RuntimeApprovalRequest | null>;
}

export interface ActiveRunControl {
  runId: string | null;
  assistantNodeId: string;
  cancelled: boolean;
  steeredOnce: boolean;
}

export interface PersistedShape {
  version: 1;
  activeByConv: Record<string, string | null>;
  localNodesByConv: Record<string, ConversationNode[]>;
  deletedIdsByConv: Record<string, string[]>;
}

export interface ConversationSnapshot {
  readonly nodes: readonly ConversationNode[];
  readonly activeNodeId: string | null;
}

export function normalizeLastActivity(row: RuntimeConversationRow | undefined, nodes?: readonly ConversationNode[]): number {
  let max = 0;
  if (row) {
    max = row.updated_at > 0 && row.updated_at < 100_000_000_000 ? row.updated_at * 1000 : row.updated_at;
  }
  if (nodes && nodes.length > 0) {
    for (const node of nodes) if (node.createdAt > max) max = node.createdAt;
  }
  return max;
}

/** 拼上下文 prompt：线性直连时直接用用户原文；切过分支/编辑后附上近期活跃分支上下文。 */
export function buildBranchAwarePrompt(
  allNodes: readonly ConversationNode[],
  parentId: string | null,
  currentUserText: string,
): string {
  if (!parentId) return currentUserText;
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const chain: ConversationNode[] = [];
  let cursor: string | null = parentId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = nodeMap.get(cursor);
    if (!node) break;
    chain.push(node);
    cursor = node.parentId ?? null;
  }
  chain.reverse();
  // 若链条只有一条主路径且最后一条 user 与原文相同，直接原文（不污染正常对话 prompt）
  const lastUser = [...chain].reverse().find((n) => n.role === "user");
  if (lastUser && lastUser.content.trim() === currentUserText.trim() && chain.length <= 2) {
    return currentUserText;
  }
  const recent = chain.slice(-10);
  const lines: string[] = ["以下是我们当前分支的对话上下文，请接着最后一条用户消息回答："];
  for (const item of recent) {
    if (item.role === "user" || item.role === "assistant") {
      const text = item.content.trim();
      if (text) lines.push(`${item.role === "user" ? "用户" : "助手"}：${text}`);
    }
  }
  return `${lines.join("\n")}\n\n用户：${currentUserText || "请阅读附件"}`;
}

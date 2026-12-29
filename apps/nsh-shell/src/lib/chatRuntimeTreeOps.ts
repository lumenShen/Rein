// 分支树编辑、删除、激活与重新生成（从 chatRuntime.ts 拆出，方法体保持原语义）。

import type { ChatSessionRuntime } from "./chatRuntime.ts";
import type { ChatModelSelection, ConversationNode } from "./chatDomain.ts";
import {
  collectSubtreeIds,
  deleteNodeSubtree,
  editNodeCopySubtree,
  regenerateSiblingNode,
  resolveActivationLeafId,
} from "./conversationTree.ts";
import { resolveActivationLeafId as resolveLeaf } from "./branch.ts";
import { buildBranchAwarePrompt } from "./chatRuntimeTypes.ts";

export async function editNodeImpl(rt: ChatSessionRuntime, conversationId: string, nodeId: string, content: string): Promise<boolean> {
const nodes = rt.getNodes(conversationId);
const result = editNodeCopySubtree(nodes, nodeId, content);
if (!result) return false;
rt.replaceNodes(conversationId, result.nodes);
rt.activeByConv.set(conversationId, result.activeNodeId);
rt.schedulePersist();
rt.emit();
rt.toast("已保存为新支线，可在顶部「分支结构」查看原支线与复制出的内容");
return true;
}

export async function deleteNodeImpl(rt: ChatSessionRuntime, conversationId: string, nodeId: string): Promise<boolean> {
const nodes = rt.getNodes(conversationId);
const removedIds = collectSubtreeIds(nodes, nodeId);
const result = deleteNodeSubtree(nodes, rt.getActiveNodeId(conversationId), nodeId);
if (!result.changed) return false;
rt.replaceNodes(conversationId, result.nodes);
rt.activeByConv.set(conversationId, result.activeNodeId);
const tombstones = rt.deletedByConv.get(conversationId) ?? new Set<string>();
for (const id of removedIds) tombstones.add(id);
rt.deletedByConv.set(conversationId, tombstones);
// 队列里 parent 在被删子树内的待发送项一并移除
const queue = rt.queuedByConv.get(conversationId);
if (queue && queue.length > 0) {
  rt.queuedByConv.set(
    conversationId,
    queue.filter((q) => !removedIds.includes(q.promotedNodeId ?? "")),
  );
}
rt.schedulePersist();
rt.emit();
rt.toast("已删除该消息及其后续内容");
return true;
}

export async function activateNodeImpl(rt: ChatSessionRuntime, conversationId: string, nodeId: string): Promise<boolean> {
const nodes = rt.getNodes(conversationId);
const leafId = resolveLeaf(nodes, nodeId) ?? resolveActivationLeafId(nodes, nodeId);
if (!leafId) return false;
rt.activeByConv.set(conversationId, leafId);
rt.schedulePersist();
rt.emit();
return true;
}

export async function regenerateImpl(rt: ChatSessionRuntime,
  conversationId: string,
  assistantNodeId: string,
  selection?: ChatModelSelection,): Promise<boolean> {
if (rt.isGenerating(conversationId)) {
  rt.toast("生成中暂不可重新生成", "error");
  return false;
}
const nodes = rt.getNodes(conversationId);
const result = regenerateSiblingNode(nodes, assistantNodeId);
if (!result) return false;
rt.replaceNodes(conversationId, result.nodes);
rt.activeByConv.set(conversationId, result.node.id);
rt.schedulePersist();
rt.emit();
const branchPrompt = buildBranchAwarePrompt(
  result.nodes,
  result.node.parentId,
  rt.parentUserPrompt(result.nodes, result.node.parentId),
);
return rt.runAssistantForNode(conversationId, result.node.id, branchPrompt, selection ?? rt.getSelection(conversationId));
}

export function parentUserPromptImpl(rt: ChatSessionRuntime, nodes: readonly ConversationNode[], parentId: string | null): string {
const map = new Map(nodes.map((n) => [n.id, n]));
let cursor = parentId;
const seen = new Set<string>();
while (cursor && !seen.has(cursor)) {
  seen.add(cursor);
  const n = map.get(cursor);
  if (!n) break;
  if (n.role === "user") return n.content;
  cursor = n.parentId ?? null;
}
return "";
}


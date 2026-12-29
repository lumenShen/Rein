// 插话队列、steer 与工具审批（从 chatRuntime.ts 拆出，方法体保持原语义）。

import type { ChatSessionRuntime } from "./chatRuntime.ts";
import type { ChatModelSelection, ConversationAttachment, QueuedChatMessage, ToolApprovalDecision } from "./chatDomain.ts";
import { generateNodeId } from "./conversationTree.ts";
import { buildPromptWithAttachments } from "./attachmentDisplay.ts";
import { MAX_BATCH_PROMOTE } from "./chatRuntimeTypes.ts";

export async function decideApprovalImpl(rt: ChatSessionRuntime, conversationId: string, decision: ToolApprovalDecision): Promise<boolean> {
const api = rt.adapters.getApi();
const control = rt.activeRuns.get(conversationId);
const request = rt.getPendingApproval(conversationId);
if (!api || !control?.runId || !request || rt.isApprovalBusy(conversationId)) return false;
rt.approvalBusyByConv.set(conversationId, true);
// 乐观清除（409 已处理/超时同样视为清除）
rt.pendingApprovalByConv.set(conversationId, null);
rt.emit();
try {
  await api.decideApproval(
    control.runId,
    request.requestId,
    decision === "allow_once" ? "once" : decision === "always_allow" ? "always" : "deny",
  );
  return true;
} catch {
  return true;
} finally {
  rt.approvalBusyByConv.set(conversationId, false);
  rt.emit();
}
}

export function enqueueMessageImpl(rt: ChatSessionRuntime,
  conversationId: string,
  text: string,
  attachments: readonly ConversationAttachment[],
  selection: ChatModelSelection,): string {
const id = generateNodeId("pq");
const item: QueuedChatMessage = {
  id,
  conversationId,
  content: text.trim() || "请阅读以下附件内容。",
  promptText: buildPromptWithAttachments(text.trim(), attachments),
  attachments: [...attachments],
  selection,
  createdAt: rt.now(),
  promoting: false,
  promotedNodeId: null,
};
const list = rt.queuedByConv.get(conversationId) ?? [];
rt.queuedByConv.set(conversationId, [...list, item]);
rt.emit();
return id;
}

export function cancelQueuedItemImpl(rt: ChatSessionRuntime, conversationId: string, itemId: string): void {
const list = rt.queuedByConv.get(conversationId) ?? [];
rt.queuedByConv.set(conversationId, list.filter((item) => item.id !== itemId));
rt.emit();
}

export function requestSteerOnceImpl(rt: ChatSessionRuntime, conversationId: string): void {
const api = rt.adapters.getApi();
const control = rt.activeRuns.get(conversationId);
if (!api || !control || control.steeredOnce) return;
const queue = rt.queuedByConv.get(conversationId) ?? [];
const first = queue.find((item) => !item.promoting);
if (!first) return;
control.steeredOnce = true;
void api.steerRun(control.runId ?? "", first.content).catch(() => undefined);
}

export function pumpQueueImpl(rt: ChatSessionRuntime, conversationId: string): void {
if (rt.isGenerating(conversationId) || rt.pumpingConvs.has(conversationId)) return;
const all = rt.queuedByConv.get(conversationId) ?? [];
const pending = all.filter((item) => !item.promotedNodeId && !item.promoting);
if (pending.length === 0) return;
const batch = pending.slice(0, MAX_BATCH_PROMOTE);
const batchIds = new Set(batch.map((item) => item.id));
rt.pumpingConvs.add(conversationId);
rt.queuedByConv.set(
  conversationId,
  all.map((item) => (batchIds.has(item.id) ? { ...item, promoting: true } : item)),
);
rt.emit();

// 使用标准发送路径落正式 user/assistant 节点（批次内容合并为一条用户气泡）
void rt.runPromotedBatch(conversationId, batch, batchIds);
}

export async function runPromotedBatchImpl(rt: ChatSessionRuntime,
  conversationId: string,
  batch: readonly QueuedChatMessage[],
  batchIds: ReadonlySet<string>,): Promise<void> {
const combinedDisplay = batch.map((item) => item.content).join("\n\n");
const combinedAttachments = batch.flatMap((item) => item.attachments);
const selection = batch[0].selection;
let ok = false;
try {
  ok = await rt.sendInConversation(conversationId, combinedDisplay, combinedAttachments, selection);
} finally {
  rt.pumpingConvs.delete(conversationId);
}
if (ok) {
  const current = rt.queuedByConv.get(conversationId) ?? [];
  rt.queuedByConv.set(
    conversationId,
    current.filter((item) => !batchIds.has(item.id)),
  );
  rt.emit();
  // 当前批已释放单飞锁，立即续泵下一批（`sendInConversation` 内的续泵会被锁跳过）
  void Promise.resolve().then(() => rt.pumpQueue(conversationId));
} else {
  const current = rt.queuedByConv.get(conversationId) ?? [];
  rt.queuedByConv.set(
    conversationId,
    current.map((item) => (batchIds.has(item.id) ? { ...item, promoting: false } : item)),
  );
  rt.emit();
  if (rt.pumpTimer !== null) clearTimeout(rt.pumpTimer);
  rt.pumpTimer = setTimeout(() => {
    rt.pumpTimer = null;
    rt.pumpQueue(conversationId);
  }, 800);
}
}

export async function stopGenerationImpl(rt: ChatSessionRuntime, conversationId: string | null): Promise<void> {
if (!conversationId) return;
const api = rt.adapters.getApi();
// 清空当前会话待发送队列
rt.queuedByConv.set(conversationId, []);
const control = rt.activeRuns.get(conversationId);
if (control) {
  control.cancelled = true;
  if (control.runId && api) {
    await api.cancelRun(control.runId).catch(() => undefined);
  }
}
const nodes = rt.getNodes(conversationId).map((node) =>
  node.status === "streaming"
    ? { ...node, status: "interrupted" as const, updatedAt: rt.now() }
    : node,
);
rt.replaceNodes(conversationId, nodes);
rt.activeRuns.delete(conversationId);
rt.pendingApprovalByConv.set(conversationId, null);
rt.emit();
}


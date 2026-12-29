// 会话发送与话题延续（从 chatRuntime.ts 拆出，方法体保持原语义）。

import type { ChatSessionRuntime } from "./chatRuntime.ts";
import type { ChatModelSelection, ConversationAttachment } from "./chatDomain.ts";
import { appendChildNode } from "./conversationTree.ts";
import { isWithinTopicContinuityWindow } from "./topicContinuity.ts";
import { buildPromptWithAttachments } from "./attachmentDisplay.ts";
import { buildBranchAwarePrompt, type RuntimeConversationRow } from "./chatRuntimeTypes.ts";

export async function submitFromShellImpl(rt: ChatSessionRuntime,
  text: string,
  attachments: readonly ConversationAttachment[],
  selection: ChatModelSelection,
  hooks: {
    readonly onEnterHistory: (conversationId: string) => void;
    readonly onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void;
    readonly onStartPendingFlight?: (conversationId: string, pendingId: string, content: string, attachments: readonly ConversationAttachment[]) => void;
    readonly onCancelFlight?: () => void;
  },): Promise<{ ok: boolean; conversationId: string | null }> {
const trimmed = text.trim();
if (!trimmed && attachments.length === 0) return { ok: false, conversationId: null };
const api = rt.adapters.getApi();
if (!api) {
  rt.toast("未配置宿主地址，无法发送", "error");
  return { ok: false, conversationId: null };
}

const now = rt.now();
const forceNew = rt.newSessionRequested;
const bound = rt.boundConversationId;
const targetQueueConv =
  rt.chatPageConversationId ??
  (bound && (rt.isGenerating(bound) || isWithinTopicContinuityWindow(rt.lastMessageAt(bound), now)) ? bound : null);

// 目标会话正在生成：转入待发送队列，不另起并发 Run
const busyConv = targetQueueConv && rt.isGenerating(targetQueueConv) ? targetQueueConv : null;
if (busyConv) {
  const pendingId = rt.enqueueMessage(busyConv, trimmed, attachments, selection);
  hooks.onStartPendingFlight?.(busyConv, pendingId, trimmed, attachments);
  hooks.onCancelFlight?.();
  rt.requestSteerOnce(busyConv);
  rt.emit();
  return { ok: true, conversationId: busyConv };
}

// 1. 历史层绑定会话且窗口内：继续
if (bound && !forceNew) {
  const lastActivity = rt.lastMessageAt(bound);
  if (lastActivity === 0 || isWithinTopicContinuityWindow(lastActivity, now)) {
    await rt.loadConversation(bound);
    rt.activeByConv.set(bound, rt.getActiveNodeId(bound) ?? rt.activeByConv.get(bound) ?? null);
    hooks.onEnterHistory(bound);
    const ok = await rt.sendInConversation(bound, trimmed, attachments, selection, hooks.onStartFlight);
    return { ok, conversationId: bound };
  }
} else if (!bound && !forceNew) {
  // 2. 首页 / 未绑定历史：复用最近可延续会话
  const continuable = rt.resolveContinuableConversation(now);
  if (continuable) {
    const convId = continuable.conversation_id;
    await rt.loadConversation(convId);
    rt.bindConversation(convId, continuable.title ?? rt.getTitle(convId));
    hooks.onEnterHistory(convId);
    if (rt.isGenerating(convId)) {
      const pendingId = rt.enqueueMessage(convId, trimmed, attachments, selection);
      hooks.onStartPendingFlight?.(convId, pendingId, trimmed, attachments);
      hooks.onCancelFlight?.();
      rt.requestSteerOnce(convId);
      return { ok: true, conversationId: convId };
    }
    const ok = await rt.sendInConversation(convId, trimmed, attachments, selection, hooks.onStartFlight);
    return { ok, conversationId: convId };
  }
}

// 3. 新建非临时会话
const newId = await rt.createConversationNow();
if (!newId) {
  rt.toast("无法创建新会话，请稍后重试", "error");
  return { ok: false, conversationId: null };
}
rt.newSessionRequested = false;
rt.bindConversation(newId, rt.getTitle(newId));
hooks.onEnterHistory(newId);
const ok = await rt.sendInConversation(newId, trimmed, attachments, selection, hooks.onStartFlight);
if (!ok) {
  // 保留会话 id 供重试；输入框由调用方恢复
}
return { ok, conversationId: newId };
}

export async function createConversationNowImpl(rt: ChatSessionRuntime,): Promise<string | null> {
const api = rt.adapters.getApi();
if (!api) return null;
let id: string;
try {
  id = await api.createConversation("AI 对话");
} catch (error) {
  rt.toast(`创建会话失败：${String(error)}`, "error");
  return null;
}
const now = rt.now();
const row: RuntimeConversationRow = {
  conversation_id: id,
  title: "新对话",
  created_at: now,
  updated_at: now,
};
rt.conversations = [row, ...rt.conversations.filter((r) => r.conversation_id !== id)];
rt.nodesByConv.set(id, []);
rt.activeByConv.set(id, null);
rt.loadedConvs.add(id);
rt.adapters.onConversationsChanged?.(rt.conversations);
rt.emit();
return id;
}

export async function sendInChatPageImpl(rt: ChatSessionRuntime,
  conversationId: string | null,
  text: string,
  attachments: readonly ConversationAttachment[],
  selection: ChatModelSelection,
  hooks?: {
    readonly onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void;
    readonly onStartPendingFlight?: (conversationId: string, pendingId: string, content: string, attachments: readonly ConversationAttachment[]) => void;
  },): Promise<boolean> {
const trimmed = text.trim();
if (!trimmed && attachments.length === 0) return false;
let convId = conversationId;
if (!convId) {
  convId = await rt.createConversationNow();
  if (!convId) return false;
  rt.openChatPage(convId);
}
if (rt.isGenerating(convId)) {
  const pendingId = rt.enqueueMessage(convId, trimmed, attachments, selection);
  hooks?.onStartPendingFlight?.(convId, pendingId, trimmed, attachments);
  rt.requestSteerOnce(convId);
  return true;
}
return rt.sendInConversation(convId, trimmed, attachments, selection, hooks?.onStartFlight);
}

export async function sendInConversationImpl(rt: ChatSessionRuntime,
  conversationId: string,
  text: string,
  attachments: readonly ConversationAttachment[],
  selection: ChatModelSelection,
  onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void,): Promise<boolean> {
const nodesBefore = rt.getNodes(conversationId);
const activeBefore = rt.getActiveNodeId(conversationId);
const baselineIds = new Set(nodesBefore.map((n) => n.id));
const displayContent = text.trim() || (attachments.length > 0 ? "请阅读以下附件内容。" : "");
const userRes = appendChildNode(nodesBefore, {
  conversationId,
  parentId: activeBefore,
  role: "user",
  content: displayContent,
  status: "complete",
  attachments: [...attachments],
  now: rt.now(),
});
let nextNodes = userRes.nodes;
const assistantRes = appendChildNode(nextNodes, {
  conversationId,
  parentId: userRes.node.id,
  role: "assistant",
  content: "",
  status: "streaming",
  now: rt.now(),
});
nextNodes = assistantRes.nodes;
rt.replaceNodes(conversationId, nextNodes);
rt.activeByConv.set(conversationId, assistantRes.node.id);
rt.touchConversationRow(conversationId, userRes.node.createdAt, displayContent);
rt.emit();

// 启动消息飞行（纯附件时正文用展示文案，认领侧走合成正文特例）
onStartFlight?.(conversationId, text.trim(), attachments, baselineIds);

const promptBase = buildBranchAwarePrompt(nextNodes, userRes.node.parentId, text.trim());
const prompt = buildPromptWithAttachments(
  promptBase === text.trim() ? text.trim() : `${promptBase}\n\n用户补充：${text.trim()}`,
  attachments,
);
return rt.runAssistantForNode(conversationId, assistantRes.node.id, prompt, selection, {
  userNodeId: userRes.node.id,
  userContent: displayContent,
  userAttachments: attachments,
  baselineIds,
});
}

export function touchConversationRowImpl(rt: ChatSessionRuntime, conversationId: string, at: number, preview: string): void {
const existing = rt.conversations.find((r) => r.conversation_id === conversationId);
const row: RuntimeConversationRow = {
  conversation_id: conversationId,
  title: existing?.title && existing.title !== "新对话" ? existing.title : (preview.trim().slice(0, 24) || existing?.title || "新对话"),
  created_at: existing?.created_at ?? at,
  updated_at: at,
  last_message_preview: preview.slice(0, 80),
};
rt.conversations = [row, ...rt.conversations.filter((r) => r.conversation_id !== conversationId)];
rt.adapters.onConversationsChanged?.(rt.conversations);
}


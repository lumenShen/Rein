// 分支树本地持久化与后端消息分页合并加载（从 chatRuntime.ts 拆出）。

import type { ChatSessionRuntime } from "./chatRuntime.ts";
import type { ConversationNode } from "./chatDomain.ts";
import { fetchAllMessagesPages, mergeBackendMessages, type BackendMessageLike } from "./conversationTree.ts";
import { STORAGE_KEY_TREE, type PersistedShape } from "./chatRuntimeTypes.ts";

export async function hydrateImpl(rt: ChatSessionRuntime): Promise<void> {
if (!rt.adapters.storage) return;
try {
  const raw = await rt.adapters.storage.getItem(STORAGE_KEY_TREE);
  if (!raw) return;
  const parsed = JSON.parse(raw) as Partial<PersistedShape>;
  if (!parsed || parsed.version !== 1) return;
  for (const [convId, activeId] of Object.entries(parsed.activeByConv ?? {})) {
    rt.activeByConv.set(convId, activeId);
  }
  for (const [convId, ids] of Object.entries(parsed.deletedIdsByConv ?? {})) {
    rt.deletedByConv.set(convId, new Set(ids));
  }
  for (const [convId, localNodes] of Object.entries(parsed.localNodesByConv ?? {})) {
    const backendIds = new Set<string>();
    // 本地节点先暂存，待 mergeBackend 时与后端合并；未被后端覆盖的会保留
    void backendIds;
    const prev = rt.nodesByConv.get(convId) ?? [];
    rt.nodesByConv.set(convId, mergeLocalIntoGraphLocal(prev, localNodes));
  }
  rt.emit();
} catch {
  // 存储损坏忽略，下次写入自愈
}
}

export function schedulePersistImpl(rt: ChatSessionRuntime): void {
if (!rt.adapters.storage) return;
if (rt.persistTimer !== null) clearTimeout(rt.persistTimer);
rt.persistTimer = setTimeout(() => {
  rt.persistTimer = null;
  const localNodesByConv: Record<string, ConversationNode[]> = {};
  for (const [convId, nodes] of rt.nodesByConv) {
    // 持久化所有带本地分支标记的节点（origin 非 generated 或 id 非后端形态）+ 附件预览
    const local = nodes.filter(
      (n) =>
        n.origin !== "generated" ||
        n.attachments.some((a) => a.previewUrl || a.text) ||
        n.id.startsWith("u_") ||
        n.id.startsWith("a_") ||
        n.id.startsWith("edit_") ||
        n.id.startsWith("copy_") ||
        n.id.startsWith("regen_"),
    );
    if (local.length > 0) localNodesByConv[convId] = local;
  }
  const activeByConv: Record<string, string | null> = {};
  for (const [k, v] of rt.activeByConv) activeByConv[k] = v;
  const deletedIdsByConv: Record<string, string[]> = {};
  for (const [k, set] of rt.deletedByConv) if (set.size > 0) deletedIdsByConv[k] = [...set];
  const payload: PersistedShape = {
    version: 1,
    activeByConv,
    localNodesByConv,
    deletedIdsByConv,
  };
  void rt.adapters.storage!.setItem(STORAGE_KEY_TREE, JSON.stringify(payload)).catch(() => undefined);
}, 120);
}

export async function loadConversationImpl(rt: ChatSessionRuntime, conversationId: string, options?: { readonly force?: boolean }): Promise<boolean> {
const api = rt.adapters.getApi();
if (!api) return false;
if (rt.loadedConvs.has(conversationId) && !options?.force) return true;
const inflight = rt.loadingPromises.get(conversationId);
if (inflight) {
  await inflight;
  return true;
}
const task = (async () => {
  try {
    const messages = await fetchAllMessagesPages<BackendMessageLike>(
      (afterSeq, limit) => api.listMessages(conversationId, afterSeq, limit),
      { pageSize: 200 },
    );
    const existing = rt.nodesByConv.get(conversationId) ?? [];
    const merged = mergeBackendMessages(conversationId, messages, {
      existingNodes: existing,
      activeNodeId: rt.activeByConv.get(conversationId),
      deletedIds: rt.deletedByConv.get(conversationId),
    });
    rt.nodesByConv.set(conversationId, [...merged.nodes]);
    rt.activeByConv.set(conversationId, merged.activeNodeId);
    rt.loadedConvs.add(conversationId);
    rt.emit();
  } catch (error) {
    rt.toast(`加载会话失败：${String(error)}`, "error");
  } finally {
    rt.loadingPromises.delete(conversationId);
  }
})();
rt.loadingPromises.set(conversationId, task);
await task;
return rt.loadedConvs.has(conversationId);
}

function mergeLocalIntoGraphLocal(
  existing: readonly ConversationNode[],
  localNodes: readonly ConversationNode[],
): ConversationNode[] {
  const map = new Map(existing.map((n) => [n.id, n]));
  for (const node of localNodes) {
    const prev = map.get(node.id);
    map.set(node.id, prev && node.origin === "generated" ? prev : node);
  }
  return [...map.values()];
}

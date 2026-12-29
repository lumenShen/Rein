// 会话分支树纯逻辑（1:1 对齐 AI-Bulter Rust `session/conversation_tree.rs`
// 与 `branch_tree_dialog.tsx` 的 `flattenTree`），外加与 Rein 线性后端消息的对账适配。
//
// 不 import `nsh`，可由 `node --test` 直接断言。

import {
  buildActivePath,
  collectSubtreeIds,
  findLatestLeaf,
  resolveActivationLeafId,
} from "./branch.ts";
import type {
  ConversationAttachment,
  ConversationNode,
  MessageBlock,
  NodeOrigin,
  NodeStatus,
  SummaryItem,
  ToolCallView,
} from "./chatDomain.ts";

export interface FlattenTreeRow {
  readonly node: ConversationNode;
  readonly depth: number;
}

/** 把节点树摊平成带缩进深度的行；父节点找不到的孤儿节点按根处理；DFS 防环。 */
export function flattenTree(nodes: readonly ConversationNode[]): FlattenTreeRow[] {
  const nodeIndex = new Map(nodes.map((node) => [node.id, node]));
  const childrenOf = new Map<string | null, ConversationNode[]>();
  for (const node of nodes) {
    const parentId = node.parentId && nodeIndex.has(node.parentId) ? node.parentId : null;
    const bucket = childrenOf.get(parentId);
    if (bucket) bucket.push(node);
    else childrenOf.set(parentId, [node]);
  }
  for (const bucket of childrenOf.values()) {
    bucket.sort((left, right) => left.seq - right.seq || left.createdAt - right.createdAt);
  }
  const rows: FlattenTreeRow[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number): void => {
    for (const node of childrenOf.get(parentId) ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      rows.push({ node, depth });
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

export function siblingMaxSeq(
  nodes: readonly ConversationNode[],
  parentId: string | null,
): number {
  let max = 0;
  for (const node of nodes) {
    if ((node.parentId ?? null) === parentId && node.seq > max) {
      max = node.seq;
    }
  }
  return max;
}

let idCounter = 0;
export function generateNodeId(prefix = "node"): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function cloneAttachments(items: readonly ConversationAttachment[]): ConversationAttachment[] {
  return items.map((item) => ({ ...item, images: item.images ? [...item.images] : undefined }));
}

export interface TreeMutationResult {
  readonly nodes: ConversationNode[];
  readonly activeNodeId: string | null;
  readonly changed: boolean;
}

/**
 * 编辑任意节点（Rust `edit_node_copy_subtree`）：
 * - 新根 origin="edited_copy"、同 parentId、seq=兄弟最大 seq+1、copiedFromNodeId=原 id、
 *   清空 reasoning/toolCalls/blocks/processItems/errorMessage、保留 attachments；
 * - 后代递归深拷贝 origin="copied"（保留各自 seq 与内容）；
 * - active 停在新根，**不自动触发 AI 流**（由调用方决定是否发送/重生成）。
 */
export function editNodeCopySubtree(
  nodes: readonly ConversationNode[],
  nodeId: string,
  newContent: string,
  options?: { readonly now?: number; readonly makeId?: (prefix: string) => string },
): TreeMutationResult | null {
  const original = nodes.find((node) => node.id === nodeId);
  if (!original) return null;
  const now = options?.now ?? Date.now();
  const makeId = options?.makeId ?? ((prefix: string) => generateNodeId(prefix));
  const parentId = original.parentId ?? null;
  const rootId = makeId("edit");
  const newRoot: ConversationNode = {
    id: rootId,
    conversationId: original.conversationId,
    parentId,
    role: original.role,
    content: newContent,
    reasoningContent: "",
    status: "complete",
    errorMessage: null,
    origin: "edited_copy",
    copiedFromNodeId: original.id,
    toolCalls: [],
    blocks: [],
    processItems: [],
    attachments: cloneAttachments(original.attachments),
    createdAt: now,
    updatedAt: now,
    seq: siblingMaxSeq(nodes, parentId) + 1,
  };
  const created: ConversationNode[] = [newRoot];

  const copyDescendants = (originalParentId: string, newParentId: string, depth: number): void => {
    if (depth > 1000) throw new Error("会话树层级过深，无法复制");
    const children = nodes
      .filter((node) => (node.parentId ?? null) === originalParentId)
      .sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt);
    for (const child of children) {
      const nextId = makeId("copy");
      created.push({
        id: nextId,
        conversationId: child.conversationId,
        parentId: newParentId,
        role: child.role,
        content: child.content,
        reasoningContent: child.reasoningContent,
        status: child.status,
        errorMessage: child.errorMessage,
        steered: child.steered,
        origin: "copied",
        copiedFromNodeId: child.id,
        toolCalls: child.toolCalls.map((call) => ({ ...call })),
        blocks: child.blocks ? (child.blocks.map((b) => ({ ...b })) as MessageBlock[]) : [],
        processItems: child.processItems ? child.processItems.map((item) => ({ ...item })) : [],
        attachments: cloneAttachments(child.attachments),
        createdAt: now,
        updatedAt: now,
        seq: child.seq,
      });
      copyDescendants(child.id, nextId, depth + 1);
    }
  };
  copyDescendants(original.id, rootId, 0);
  return { nodes: [...nodes, ...created], activeNodeId: rootId, changed: true };
}

/**
 * 重新生成（Rust `regenerate_sibling`）：同 parentId 新建 assistant/streaming/regenerated 兄弟，
 * 设为 active；只有助手消息可重新生成。
 */
export function regenerateSiblingNode(
  nodes: readonly ConversationNode[],
  assistantNodeId: string,
  options?: { readonly now?: number; readonly id?: string },
): (TreeMutationResult & { readonly node: ConversationNode }) | null {
  const original = nodes.find((node) => node.id === assistantNodeId);
  if (!original || original.role !== "assistant") return null;
  const now = options?.now ?? Date.now();
  const node: ConversationNode = {
    id: options?.id ?? generateNodeId("regen"),
    conversationId: original.conversationId,
    parentId: original.parentId ?? null,
    role: "assistant",
    content: "",
    reasoningContent: "",
    status: "streaming",
    errorMessage: null,
    origin: "regenerated",
    copiedFromNodeId: null,
    toolCalls: [],
    blocks: [],
    processItems: [],
    attachments: [],
    createdAt: now,
    updatedAt: now,
    seq: siblingMaxSeq(nodes, original.parentId ?? null) + 1,
  };
  return {
    nodes: [...nodes, node],
    node,
    activeNodeId: node.id,
    changed: true,
  };
}

/** 删除节点及其整棵子树；若 active 在子树内回退到被删节点的 parentId。 */
export function deleteNodeSubtree(
  nodes: readonly ConversationNode[],
  activeNodeId: string | null,
  nodeId: string,
): TreeMutationResult {
  const target = nodes.find((node) => node.id === nodeId);
  if (!target) return { nodes: [...nodes], activeNodeId, changed: false };
  const removed = new Set(collectSubtreeIds(nodes, nodeId));
  const remaining = nodes.filter((node) => !removed.has(node.id));
  const nextActive =
    activeNodeId !== null && removed.has(activeNodeId)
      ? (target.parentId ?? null)
      : activeNodeId;
  return { nodes: remaining, activeNodeId: nextActive, changed: true };
}

/** 在指定父节点下追加子节点（本地新建轮次/分支用），并设为 active。 */
export function appendChildNode(
  nodes: readonly ConversationNode[],
  input: {
    readonly conversationId: string;
    readonly parentId: string | null;
    readonly role: ConversationNode["role"];
    readonly content: string;
    readonly status?: NodeStatus;
    readonly origin?: NodeOrigin;
    readonly attachments?: ConversationAttachment[];
    readonly id?: string;
    readonly now?: number;
    readonly seq?: number;
  },
): { readonly nodes: ConversationNode[]; readonly node: ConversationNode } {
  const now = input.now ?? Date.now();
  const node: ConversationNode = {
    id: input.id ?? generateNodeId(input.role === "user" ? "u" : "a"),
    conversationId: input.conversationId,
    parentId: input.parentId,
    role: input.role,
    content: input.content,
    reasoningContent: "",
    status: input.status ?? "complete",
    errorMessage: null,
    origin: input.origin ?? "generated",
    copiedFromNodeId: null,
    toolCalls: [],
    blocks: [],
    processItems: [],
    attachments: cloneAttachments(input.attachments ?? []),
    createdAt: now,
    updatedAt: now,
    seq: input.seq ?? siblingMaxSeq(nodes, input.parentId) + 1,
  };
  return { nodes: [...nodes, node], node };
}

export interface BackendPartLike {
  readonly kind: string;
  readonly text?: string;
  readonly title?: string;
  readonly tool?: string;
  readonly status?: string;
  readonly grant_id?: string;
  readonly name?: string;
  readonly state?: string;
  readonly card?: { kind: string; title: string; body: string; route?: string };
  readonly attachment?: { kind: string; name: string; size: number };
}

export interface BackendMessageLike {
  readonly message_id: string;
  readonly conversation_id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  readonly parts?: readonly BackendPartLike[];
  readonly state?: "streaming" | "final" | "failed" | "stopped";
  readonly seq: number;
  readonly created_at: number;
}

function normalizeCreatedAt(value: number): number {
  // 秒级时间戳归一到毫秒
  return value > 0 && value < 100_000_000_000 ? Math.round(value * 1000) : value;
}

export function mapBackendMessageToNode(
  message: BackendMessageLike,
  parentId: string | null,
): ConversationNode {
  const now = normalizeCreatedAt(message.created_at);
  const parts = message.parts ?? [];
  const status: NodeStatus =
    message.state === "streaming"
      ? "streaming"
      : message.state === "failed"
        ? "error"
        : message.state === "stopped"
          ? "interrupted"
          : "complete";

  const toolCalls: ToolCallView[] = [];
  const processItems: SummaryItem[] = [];
  const featureBlocks: MessageBlock[] = [];
  const attachments: ConversationAttachment[] = [];
  const textParts: string[] = [];

  parts.forEach((part, index) => {
    if (part.kind === "text" && typeof part.text === "string") {
      textParts.push(part.text);
    } else if (part.kind === "step") {
      const tool = part.tool ?? part.title ?? "tool";
      const callStatus =
        part.status === "running"
          ? "running"
          : part.status === "failed"
            ? "error"
            : "success";
      const serverId = tool.toLowerCase().includes("memory")
        ? "builtin-memory"
        : /(agenda|schedule|calendar)/i.test(tool)
          ? "builtin-schedule"
          : "builtin-tool";
      const call: ToolCallView = {
        id: `${message.message_id}_step_${index}`,
        serverId,
        toolName: tool,
        modelName: tool,
        argumentsJson: "",
        intent: part.title ?? null,
        status: callStatus,
        resultPreview: part.status === "failed" ? "执行失败" : null,
        errorMessage: part.status === "failed" ? "工具执行失败" : null,
        startedAt: now + index,
        finishedAt: part.status === "running" ? null : now + index,
      };
      toolCalls.push(call);
      processItems.push({
        id: `proc_${call.id}`,
        roundId: message.message_id,
        text: part.title || tool,
        behavior: "用其他工具",
        icon: "wrench",
        source: "toolCalling",
        detail: {
          toolCalling: {
            toolCallId: call.id,
            name: tool,
            serverId: call.serverId,
            intent: part.title ?? null,
            status: part.status === "failed" ? "failed" : part.status === "running" ? "running" : "success",
          },
        },
        createdAt: now + index,
      });
    } else if (part.kind === "card" && part.card) {
      featureBlocks.push({
        kind: "feature_card",
        id: `${message.message_id}_card_${index}`,
        cardType: part.card.kind || "feature",
        title: part.card.title,
        body: part.card.body,
        itemIds: [],
        createdAt: now + index,
      });
    } else if (part.kind === "attachment" && part.attachment) {
      attachments.push({
        name: part.attachment.name,
        text: "",
        kind: part.attachment.kind === "image" ? "image" : "file",
      });
    }
  });

  const content = message.text.length > 0 ? message.text : textParts.join("\n");
  const blocks: MessageBlock[] = [];
  if (content.trim().length > 0 && message.role === "assistant") {
    blocks.push({ kind: "text", id: `text_${message.message_id}`, content, createdAt: now });
  }
  blocks.push(...featureBlocks);

  return {
    id: message.message_id,
    conversationId: message.conversation_id || "",
    parentId,
    role: message.role,
    content,
    reasoningContent: "",
    status,
    errorMessage: status === "error" ? content || "生成失败" : null,
    origin: "generated",
    copiedFromNodeId: null,
    toolCalls,
    blocks: blocks.length > 0 ? blocks : undefined,
    processItems: processItems.length > 0 ? processItems : undefined,
    attachments,
    createdAt: now,
    updatedAt: now,
    seq: message.seq,
  };
}

export interface MergeBackendOptions {
  readonly existingNodes?: readonly ConversationNode[];
  readonly activeNodeId?: string | null;
  readonly deletedIds?: Iterable<string>;
}

/**
 * 将后端线性 `seq` 消息与壳侧分支树对账：
 * - 已存在的节点保留其本地分支 parentId（除非父节点已被删除）与附件预览；
 * - 新出现的后端消息按线性关系挂接（user 挂上一节点后，assistant 挂最近一条 user）；
 * - 本地分支节点（非后端 message_id）保留；`deletedIds` 中的后端节点被墓碑屏蔽；
 * - 所有消息分页由调用方传全量。
 */
export function mergeBackendMessages(
  conversationId: string,
  messages: readonly BackendMessageLike[],
  options?: MergeBackendOptions,
): { readonly nodes: ConversationNode[]; readonly activeNodeId: string | null } {
  const deleted = new Set(options?.deletedIds ?? []);
  const existing = options?.existingNodes ?? [];
  const existingById = new Map(existing.map((node) => [node.id, node]));
  const sorted = [...messages]
    .filter((message) => !deleted.has(message.message_id))
    .sort((a, b) => a.seq - b.seq || a.created_at - b.created_at);

  const backendIds = new Set(sorted.map((message) => message.message_id));
  const linearParentById = new Map<string, string | null>();
  let prevId: string | null = null;
  let lastUserId: string | null = null;
  for (const message of sorted) {
    const parent = message.role === "user"
      ? prevId
      : message.role === "assistant"
        ? (lastUserId ?? prevId)
        : prevId;
    linearParentById.set(message.message_id, parent);
    prevId = message.message_id;
    if (message.role === "user") lastUserId = message.message_id;
  }

  const nodeIds = new Set<string>();
  const merged: ConversationNode[] = [];
  for (const message of sorted) {
    const mapped = mapBackendMessageToNode(message, linearParentById.get(message.message_id) ?? null);
    mapped.conversationId = message.conversation_id || conversationId;
    const prev = existingById.get(message.message_id);
    if (prev) {
      const desiredParent = prev.parentId !== null ? prev.parentId : linearParentById.get(message.message_id) ?? null;
      const mergedNode: ConversationNode = {
        ...mapped,
        parentId: desiredParent,
        // 保留本地已有的富预览图（后端 attachment part 不存 previewUrl）
        attachments: prev.attachments.length > 0 && mapped.attachments.length === 0
          ? prev.attachments
          : prev.attachments.length > mapped.attachments.length && prev.attachments.every((a) => mapped.attachments.some((m) => m.name === a.name))
            ? prev.attachments
            : mapped.attachments.length > 0
              ? mapped.attachments.map((a, i) => ({ ...a, previewUrl: a.previewUrl ?? prev.attachments[i]?.previewUrl ?? null, text: prev.attachments[i]?.text ?? "" }))
              : prev.attachments,
        origin: prev.origin === "generated" ? "generated" : prev.origin,
        copiedFromNodeId: prev.copiedFromNodeId,
        processItems: (prev.processItems?.length ?? 0) > (mapped.processItems?.length ?? 0) ? prev.processItems : mapped.processItems,
        reasoningContent: prev.reasoningContent || mapped.reasoningContent,
      };
      merged.push(mergedNode);
    } else {
      merged.push(mapped);
    }
    nodeIds.add(message.message_id);
  }

  // 本地分支节点（后端没有对应 message_id）且未删除
  for (const node of existing) {
    if (backendIds.has(node.id) || deleted.has(node.id) || nodeIds.has(node.id)) continue;
    merged.push(node);
    nodeIds.add(node.id);
  }

  // 修正指向已删除节点的 parentId
  const reparented = merged.map((node) =>
    node.parentId !== null && !nodeIds.has(node.parentId)
      ? { ...node, parentId: linearParentById.get(node.id) ?? null }
      : node,
  );

  let activeId = options?.activeNodeId !== undefined ? options.activeNodeId : undefined;
  if (activeId !== null && activeId !== undefined && !nodeIds.has(activeId)) {
    activeId = null;
  }
  if (activeId === undefined) activeId = null;
  if (activeId === null && reparented.length > 0) {
    const roots = reparented.filter((node) => node.parentId === null);
    const root = roots[0] ?? reparented[0];
    activeId = findLatestLeaf(reparented, root.id)?.id ?? reparented[reparented.length - 1].id;
  }
  return { nodes: reparented, activeNodeId: activeId };
}

/** 循环拉取直到 `has_more === false`（分页游标为 `afterSeq`），绝不提前截断最新消息。 */
export async function fetchAllMessagesPages<T>(
  fetchPage: (afterSeq: number, limit: number) => Promise<{
    readonly messages: readonly T[];
    readonly cursor: number;
    readonly has_more: boolean;
  }>,
  options?: { readonly pageSize?: number; readonly maxPages?: number },
): Promise<T[]> {
  const pageSize = options?.pageSize ?? 200;
  const maxPages = options?.maxPages ?? 10_000;
  const out: T[] = [];
  let afterSeq = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await fetchPage(afterSeq, pageSize);
    out.push(...result.messages);
    if (!result.has_more || result.messages.length === 0) break;
    if (result.cursor <= afterSeq) break;
    afterSeq = result.cursor;
  }
  return out;
}

export { buildActivePath, collectSubtreeIds, resolveActivationLeafId };

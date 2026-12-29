// 会话树与生成控制运行时（纯 TS，不 import `nsh`，可单测）。
//
// 对齐 AI-Bulter `stores/chat_store.ts` + `chat_page.tsx` + `proactive_chat_shell.tsx`：
// - 每个会话持有完整分支树 `nodes` 与 `activeNodeId`；后端线性消息全量分页拉取后与本地分支合并；
// - 本地分支/墓碑/active 指针通过注入的 Storage 持久化；
// - `editNode` 只复制子树并停在新根（不自动触发 AI 流）；
// - `regenerate` 创建 streaming 兄弟并立即跑流；
// - `deleteNode` 删除子树并写墓碑；`activateNode` 沿 `(updatedAt, seq)` 最大叶子下钻；
// - 流式期间提交进入 `queued` 队列并尽力 `steerRun`（`request_steer_once`）；本轮结束后
//   `pumpQueue` 批量转正（`MAX_BATCH_PROMOTE = 20`）；
// - 话题连续性窗口严格 `< 1200000ms`（20 分钟）。

import {
  EMPTY_MODEL_SELECTION,
  type ChatModelSelection,
  type ConversationAttachment,
  type ConversationNode,
  type MessageBlock,
  type QueuedChatMessage,
  type SummaryItem,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolCallView,
} from "./chatDomain.ts";
import {
  appendChildNode,
  buildActivePath,
  collectSubtreeIds,
  deleteNodeSubtree,
  editNodeCopySubtree,
  fetchAllMessagesPages,
  generateNodeId,
  mergeBackendMessages,
  regenerateSiblingNode,
  resolveActivationLeafId,
  type BackendMessageLike,
} from "./conversationTree.ts";
import { resolveActivationLeafId as resolveLeaf } from "./branch.ts";
import { isWithinTopicContinuityWindow } from "./topicContinuity.ts";
import { buildPromptWithAttachments } from "./attachmentDisplay.ts";
import type { ProcessRoundArchive } from "./aiChatTypes.ts";
import { buildNodeProcessRounds, resolveNodeProcessItems } from "./processItems.ts";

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

interface ActiveRunControl {
  runId: string | null;
  assistantNodeId: string;
  cancelled: boolean;
  steeredOnce: boolean;
}

interface PersistedShape {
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

export class ChatSessionRuntime {
  private readonly adapters: RuntimeAdapters;
  private readonly listeners = new Set<() => void>();

  conversations: RuntimeConversationRow[] = [];
  boundConversationId: string | null = null;
  boundConversationTitle = "";
  /** 单会话 `ChatPage` 正在查看的会话（非空时舞台内显示 ChatPage）。 */
  chatPageConversationId: string | null = null;

  private readonly nodesByConv = new Map<string, ConversationNode[]>();
  private readonly activeByConv = new Map<string, string | null>();
  private readonly deletedByConv = new Map<string, Set<string>>();
  private readonly loadedConvs = new Set<string>();
  private readonly loadingPromises = new Map<string, Promise<void>>();
  private readonly activeRuns = new Map<string, ActiveRunControl>();
  private readonly queuedByConv = new Map<string, QueuedChatMessage[]>();
  private readonly pendingApprovalByConv = new Map<string, ToolApprovalRequest | null>();
  private readonly approvalBusyByConv = new Map<string, boolean>();

  /** 模型选择：会话级内存 Map 缓存。 */
  readonly selectionByConv = new Map<string, ChatModelSelection>();
  sessionSelection: ChatModelSelection = EMPTY_MODEL_SELECTION;

  newSessionRequested = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pumpingConvs = new Set<string>();
  private pollingApprovals = false;

  constructor(adapters: RuntimeAdapters) {
    this.adapters = adapters;
  }

  private now(): number {
    return this.adapters.now ? this.adapters.now() : Date.now();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private toast(message: string, kind: "info" | "error" = "info"): void {
    this.adapters.onToast?.(message, kind);
  }

  /* ── 持久化 ── */

  async hydrate(): Promise<void> {
    if (!this.adapters.storage) return;
    try {
      const raw = await this.adapters.storage.getItem(STORAGE_KEY_TREE);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedShape>;
      if (!parsed || parsed.version !== 1) return;
      for (const [convId, activeId] of Object.entries(parsed.activeByConv ?? {})) {
        this.activeByConv.set(convId, activeId);
      }
      for (const [convId, ids] of Object.entries(parsed.deletedIdsByConv ?? {})) {
        this.deletedByConv.set(convId, new Set(ids));
      }
      for (const [convId, localNodes] of Object.entries(parsed.localNodesByConv ?? {})) {
        const backendIds = new Set<string>();
        // 本地节点先暂存，待 mergeBackend 时与后端合并；未被后端覆盖的会保留
        void backendIds;
        const prev = this.nodesByConv.get(convId) ?? [];
        this.nodesByConv.set(convId, mergeLocalIntoGraph(prev, localNodes));
      }
      this.emit();
    } catch {
      // 存储损坏忽略，下次写入自愈
    }
  }

  private schedulePersist(): void {
    if (!this.adapters.storage) return;
    if (this.persistTimer !== null) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      const localNodesByConv: Record<string, ConversationNode[]> = {};
      for (const [convId, nodes] of this.nodesByConv) {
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
      for (const [k, v] of this.activeByConv) activeByConv[k] = v;
      const deletedIdsByConv: Record<string, string[]> = {};
      for (const [k, set] of this.deletedByConv) if (set.size > 0) deletedIdsByConv[k] = [...set];
      const payload: PersistedShape = {
        version: 1,
        activeByConv,
        localNodesByConv,
        deletedIdsByConv,
      };
      void this.adapters.storage!.setItem(STORAGE_KEY_TREE, JSON.stringify(payload)).catch(() => undefined);
    }, 120);
  }

  /* ── 读取 ── */

  getNodes(conversationId: string | null): readonly ConversationNode[] {
    if (!conversationId) return [];
    return this.nodesByConv.get(conversationId) ?? [];
  }

  getActiveNodeId(conversationId: string | null): string | null {
    if (!conversationId) return null;
    return this.activeByConv.get(conversationId) ?? null;
  }

  getActivePath(conversationId: string | null): readonly ConversationNode[] {
    return buildActivePath(this.getNodes(conversationId), this.getActiveNodeId(conversationId));
  }

  getTitle(conversationId: string | null): string {
    if (!conversationId) return "新会话";
    if (conversationId === this.boundConversationId && this.boundConversationTitle) {
      return this.boundConversationTitle;
    }
    const row = this.conversations.find((item) => item.conversation_id === conversationId);
    return row?.title || "未命名会话";
  }

  isGenerating(conversationId: string | null): boolean {
    if (!conversationId) return false;
    return this.activeRuns.has(conversationId);
  }

  getQueue(conversationId: string | null): readonly QueuedChatMessage[] {
    if (!conversationId) return [];
    const items = this.queuedByConv.get(conversationId) ?? [];
    // 已正式落库的 promoted 项不再重复显示在队列里
    const nodeIds = new Set(this.getNodes(conversationId).map((n) => n.id));
    return items.filter((item) => !item.promotedNodeId || !nodeIds.has(item.promotedNodeId));
  }

  getPendingApproval(conversationId: string | null): ToolApprovalRequest | null {
    if (!conversationId) return null;
    return this.pendingApprovalByConv.get(conversationId) ?? null;
  }

  isApprovalBusy(conversationId: string | null): boolean {
    if (!conversationId) return false;
    return this.approvalBusyByConv.get(conversationId) === true;
  }

  isConversationLoaded(conversationId: string): boolean {
    return this.loadedConvs.has(conversationId);
  }

  getSelection(conversationId: string | null): ChatModelSelection {
    if (!conversationId) return this.sessionSelection;
    return this.selectionByConv.get(conversationId) ?? this.sessionSelection;
  }

  setSelection(conversationId: string | null, selection: ChatModelSelection): void {
    if (conversationId) this.selectionByConv.set(conversationId, selection);
    this.sessionSelection = selection;
    this.emit();
  }

  /* ── 列表与快照加载 ── */

  private refreshConvInflight: Promise<readonly RuntimeConversationRow[]> | null = null;
  private initialHistoryLoadPromise: Promise<readonly RuntimeConversationRow[]> | null = null;

  private static sameConversationRows(
    a: readonly RuntimeConversationRow[],
    b: readonly RuntimeConversationRow[],
  ): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      const x = a[i];
      const y = b[i];
      if (
        x.conversation_id !== y.conversation_id ||
        x.title !== y.title ||
        x.updated_at !== y.updated_at ||
        (x.last_message_preview ?? "") !== (y.last_message_preview ?? "")
      ) {
        return false;
      }
    }
    return true;
  }

  refreshConversations(): Promise<readonly RuntimeConversationRow[]> {
    const api = this.adapters.getApi();
    if (!api) return Promise.resolve(this.conversations);
    if (this.refreshConvInflight) return this.refreshConvInflight;
    const task: Promise<readonly RuntimeConversationRow[]> = (async () => {
      try {
        const list = await api.listConversations(200);
        const next = [...list.conversations].sort((a, b) => b.updated_at - a.updated_at);
        if (!ChatSessionRuntime.sameConversationRows(this.conversations, next)) {
          this.conversations = next;
          this.adapters.onConversationsChanged?.(this.conversations);
          this.emit();
        }
        return this.conversations;
      } catch {
        return this.conversations;
      } finally {
        this.refreshConvInflight = null;
      }
    })();
    this.refreshConvInflight = task;
    return task;
  }

  /** 首次进入历史层加载会话与消息（记忆化在运行时单例上，组件重渲染不会重复触发）。 */
  loadInitialHistory(limit: number, force = false): Promise<readonly RuntimeConversationRow[]> {
    if (!this.adapters.getApi()) return this.refreshConversations();
    if (!force && this.initialHistoryLoadPromise) return this.initialHistoryLoadPromise;
    const task = (async () => {
      const rows = await this.refreshConversations();
      await Promise.all(rows.slice(0, limit).map((row) => this.loadConversation(row.conversation_id)));
      return rows;
    })();
    this.initialHistoryLoadPromise = task;
    void task.catch(() => {
      if (this.initialHistoryLoadPromise === task) this.initialHistoryLoadPromise = null;
    });
    return task;
  }

  async loadConversation(conversationId: string, options?: { readonly force?: boolean }): Promise<boolean> {
    const api = this.adapters.getApi();
    if (!api) return false;
    if (this.loadedConvs.has(conversationId) && !options?.force) return true;
    const inflight = this.loadingPromises.get(conversationId);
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
        const existing = this.nodesByConv.get(conversationId) ?? [];
        const merged = mergeBackendMessages(conversationId, messages, {
          existingNodes: existing,
          activeNodeId: this.activeByConv.get(conversationId),
          deletedIds: this.deletedByConv.get(conversationId),
        });
        this.nodesByConv.set(conversationId, [...merged.nodes]);
        this.activeByConv.set(conversationId, merged.activeNodeId);
        this.loadedConvs.add(conversationId);
        this.emit();
      } catch (error) {
        this.toast(`加载会话失败：${String(error)}`, "error");
      } finally {
        this.loadingPromises.delete(conversationId);
      }
    })();
    this.loadingPromises.set(conversationId, task);
    await task;
    return this.loadedConvs.has(conversationId);
  }

  setActiveNode(conversationId: string, nodeId: string | null): void {
    if (nodeId !== null && !this.getNodes(conversationId).some((n) => n.id === nodeId)) return;
    this.activeByConv.set(conversationId, nodeId);
    this.schedulePersist();
    this.emit();
  }

  bindConversation(conversationId: string | null, title?: string): void {
    this.boundConversationId = conversationId;
    this.boundConversationTitle =
      title ?? (conversationId ? this.getTitle(conversationId) : "");
    this.emit();
  }

  openChatPage(conversationId: string | null): void {
    this.chatPageConversationId = conversationId;
    if (conversationId) {
      this.bindConversation(conversationId, this.getTitle(conversationId));
      void this.loadConversation(conversationId);
    }
    this.emit();
  }

  /* ── 内部节点更新 ── */

  private replaceNodes(conversationId: string, nodes: readonly ConversationNode[]): void {
    this.nodesByConv.set(conversationId, [...nodes]);
  }

  private patchNode(
    conversationId: string,
    nodeId: string,
    patch: (node: ConversationNode) => ConversationNode,
  ): void {
    const nodes = this.getNodes(conversationId);
    let changed = false;
    const next = nodes.map((node) => {
      if (node.id !== nodeId) return node;
      changed = true;
      return patch(node);
    });
    if (changed) {
      this.replaceNodes(conversationId, next);
      this.emit();
    }
  }

  private syncTextBlocks(node: ConversationNode, text: string): MessageBlock[] {
    const rest = (node.blocks ?? []).filter((b) => b.kind !== "text");
    if (!text) return rest;
    return [{ kind: "text", id: `text_${node.id}`, content: text, createdAt: node.createdAt }, ...rest];
  }

  /* ── 分支操作（1:1 Rust conversation_tree.rs） ── */

  async editNode(
    conversationId: string,
    nodeId: string,
    content: string,
  ): Promise<boolean> {
    const nodes = this.getNodes(conversationId);
    const result = editNodeCopySubtree(nodes, nodeId, content);
    if (!result) return false;
    this.replaceNodes(conversationId, result.nodes);
    this.activeByConv.set(conversationId, result.activeNodeId);
    this.schedulePersist();
    this.emit();
    this.toast("已保存为新支线，可在顶部「分支结构」查看原支线与复制出的内容");
    return true;
  }

  async deleteNode(conversationId: string, nodeId: string): Promise<boolean> {
    const nodes = this.getNodes(conversationId);
    const removedIds = collectSubtreeIds(nodes, nodeId);
    const result = deleteNodeSubtree(nodes, this.getActiveNodeId(conversationId), nodeId);
    if (!result.changed) return false;
    this.replaceNodes(conversationId, result.nodes);
    this.activeByConv.set(conversationId, result.activeNodeId);
    const tombstones = this.deletedByConv.get(conversationId) ?? new Set<string>();
    for (const id of removedIds) tombstones.add(id);
    this.deletedByConv.set(conversationId, tombstones);
    // 队列里 parent 在被删子树内的待发送项一并移除
    const queue = this.queuedByConv.get(conversationId);
    if (queue && queue.length > 0) {
      this.queuedByConv.set(
        conversationId,
        queue.filter((q) => !removedIds.includes(q.promotedNodeId ?? "")),
      );
    }
    this.schedulePersist();
    this.emit();
    this.toast("已删除该消息及其后续内容");
    return true;
  }

  async activateNode(conversationId: string, nodeId: string): Promise<boolean> {
    const nodes = this.getNodes(conversationId);
    const leafId = resolveLeaf(nodes, nodeId) ?? resolveActivationLeafId(nodes, nodeId);
    if (!leafId) return false;
    this.activeByConv.set(conversationId, leafId);
    this.schedulePersist();
    this.emit();
    return true;
  }

  async regenerate(
    conversationId: string,
    assistantNodeId: string,
    selection?: ChatModelSelection,
  ): Promise<boolean> {
    if (this.isGenerating(conversationId)) {
      this.toast("生成中暂不可重新生成", "error");
      return false;
    }
    const nodes = this.getNodes(conversationId);
    const result = regenerateSiblingNode(nodes, assistantNodeId);
    if (!result) return false;
    this.replaceNodes(conversationId, result.nodes);
    this.activeByConv.set(conversationId, result.node.id);
    this.schedulePersist();
    this.emit();
    const branchPrompt = buildBranchAwarePrompt(
      result.nodes,
      result.node.parentId,
      this.parentUserPrompt(result.nodes, result.node.parentId),
    );
    return this.runAssistantForNode(conversationId, result.node.id, branchPrompt, selection ?? this.getSelection(conversationId));
  }

  private parentUserPrompt(nodes: readonly ConversationNode[], parentId: string | null): string {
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

  async retryNode(conversationId: string, assistantNodeId: string): Promise<boolean> {
    return this.regenerate(conversationId, assistantNodeId);
  }

  /* ── 话题复用与新会话 ── */

  requestNewSession(): void {
    this.newSessionRequested = true;
    this.chatPageConversationId = null;
    this.emit();
  }

  /** 首页 / 未绑定历史：找最近非临时、有消息且距今 `< 20min` 的会话。 */
  resolveContinuableConversation(now: number = this.now()): RuntimeConversationRow | null {
    const rows = [...this.conversations].sort((a, b) => b.updated_at - a.updated_at);
    for (const row of rows) {
      const hasMessages = this.getNodes(row.conversation_id).length > 0 || Boolean(row.last_message_preview);
      if (!hasMessages) continue;
      const lastActivity = normalizeLastActivity(row, this.nodesByConv.get(row.conversation_id));
      if (lastActivity > 0 && isWithinTopicContinuityWindow(lastActivity, now)) {
        return row;
      }
    }
    return null;
  }

  private lastMessageAt(conversationId: string): number {
    const row = this.conversations.find((item) => item.conversation_id === conversationId);
    return normalizeLastActivity(row, this.nodesByConv.get(conversationId));
  }

  /* ── 发送与队列 ── */

  /**
   * 壳输入条提交（对齐 `proactive_chat_shell.tsx handleSend`）：
   * - 历史层已绑定会话：`<20min` 继续该会话；否则切新话题；
   * - 首页 / 未绑定历史：优先复用最近 `<20min` 会话；
   * - 新建或复用会话后绑定并进入 `/ai/history`（`onEnterHistory` 回调由壳导航）；
   * - `new_session_requested` 强制新建；
   * - 返回 `{ ok, conversationId }`：失败时调用方恢复草稿与附件。
   */
  async submitFromShell(
    text: string,
    attachments: readonly ConversationAttachment[],
    selection: ChatModelSelection,
    hooks: {
      readonly onEnterHistory: (conversationId: string) => void;
      readonly onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void;
      readonly onStartPendingFlight?: (conversationId: string, pendingId: string, content: string, attachments: readonly ConversationAttachment[]) => void;
      readonly onCancelFlight?: () => void;
    },
  ): Promise<{ ok: boolean; conversationId: string | null }> {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return { ok: false, conversationId: null };
    const api = this.adapters.getApi();
    if (!api) {
      this.toast("未配置宿主地址，无法发送", "error");
      return { ok: false, conversationId: null };
    }

    const now = this.now();
    const forceNew = this.newSessionRequested;
    const bound = this.boundConversationId;
    const targetQueueConv =
      this.chatPageConversationId ??
      (bound && (this.isGenerating(bound) || isWithinTopicContinuityWindow(this.lastMessageAt(bound), now)) ? bound : null);

    // 目标会话正在生成：转入待发送队列，不另起并发 Run
    const busyConv = targetQueueConv && this.isGenerating(targetQueueConv) ? targetQueueConv : null;
    if (busyConv) {
      const pendingId = this.enqueueMessage(busyConv, trimmed, attachments, selection);
      hooks.onStartPendingFlight?.(busyConv, pendingId, trimmed, attachments);
      hooks.onCancelFlight?.();
      this.requestSteerOnce(busyConv);
      this.emit();
      return { ok: true, conversationId: busyConv };
    }

    // 1. 历史层绑定会话且窗口内：继续
    if (bound && !forceNew) {
      const lastActivity = this.lastMessageAt(bound);
      if (lastActivity === 0 || isWithinTopicContinuityWindow(lastActivity, now)) {
        await this.loadConversation(bound);
        this.activeByConv.set(bound, this.getActiveNodeId(bound) ?? this.activeByConv.get(bound) ?? null);
        hooks.onEnterHistory(bound);
        const ok = await this.sendInConversation(bound, trimmed, attachments, selection, hooks.onStartFlight);
        return { ok, conversationId: bound };
      }
    } else if (!bound && !forceNew) {
      // 2. 首页 / 未绑定历史：复用最近可延续会话
      const continuable = this.resolveContinuableConversation(now);
      if (continuable) {
        const convId = continuable.conversation_id;
        await this.loadConversation(convId);
        this.bindConversation(convId, continuable.title ?? this.getTitle(convId));
        hooks.onEnterHistory(convId);
        if (this.isGenerating(convId)) {
          const pendingId = this.enqueueMessage(convId, trimmed, attachments, selection);
          hooks.onStartPendingFlight?.(convId, pendingId, trimmed, attachments);
          hooks.onCancelFlight?.();
          this.requestSteerOnce(convId);
          return { ok: true, conversationId: convId };
        }
        const ok = await this.sendInConversation(convId, trimmed, attachments, selection, hooks.onStartFlight);
        return { ok, conversationId: convId };
      }
    }

    // 3. 新建非临时会话
    const newId = await this.createConversationNow();
    if (!newId) {
      this.toast("无法创建新会话，请稍后重试", "error");
      return { ok: false, conversationId: null };
    }
    this.newSessionRequested = false;
    this.bindConversation(newId, this.getTitle(newId));
    hooks.onEnterHistory(newId);
    const ok = await this.sendInConversation(newId, trimmed, attachments, selection, hooks.onStartFlight);
    if (!ok) {
      // 保留会话 id 供重试；输入框由调用方恢复
    }
    return { ok, conversationId: newId };
  }

  private async createConversationNow(): Promise<string | null> {
    const api = this.adapters.getApi();
    if (!api) return null;
    let id: string;
    try {
      id = await api.createConversation("AI 对话");
    } catch (error) {
      this.toast(`创建会话失败：${String(error)}`, "error");
      return null;
    }
    const now = this.now();
    const row: RuntimeConversationRow = {
      conversation_id: id,
      title: "新对话",
      created_at: now,
      updated_at: now,
    };
    this.conversations = [row, ...this.conversations.filter((r) => r.conversation_id !== id)];
    this.nodesByConv.set(id, []);
    this.activeByConv.set(id, null);
    this.loadedConvs.add(id);
    this.adapters.onConversationsChanged?.(this.conversations);
    this.emit();
    return id;
  }

  /** 单会话 `ChatPage` 直接发送（不触发跨层切换）。 */
  async sendInChatPage(
    conversationId: string | null,
    text: string,
    attachments: readonly ConversationAttachment[],
    selection: ChatModelSelection,
    hooks?: {
      readonly onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void;
      readonly onStartPendingFlight?: (conversationId: string, pendingId: string, content: string, attachments: readonly ConversationAttachment[]) => void;
    },
  ): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return false;
    let convId = conversationId;
    if (!convId) {
      convId = await this.createConversationNow();
      if (!convId) return false;
      this.openChatPage(convId);
    }
    if (this.isGenerating(convId)) {
      const pendingId = this.enqueueMessage(convId, trimmed, attachments, selection);
      hooks?.onStartPendingFlight?.(convId, pendingId, trimmed, attachments);
      this.requestSteerOnce(convId);
      return true;
    }
    return this.sendInConversation(convId, trimmed, attachments, selection, hooks?.onStartFlight);
  }

  private async sendInConversation(
    conversationId: string,
    text: string,
    attachments: readonly ConversationAttachment[],
    selection: ChatModelSelection,
    onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void,
  ): Promise<boolean> {
    const nodesBefore = this.getNodes(conversationId);
    const activeBefore = this.getActiveNodeId(conversationId);
    const baselineIds = new Set(nodesBefore.map((n) => n.id));
    const displayContent = text.trim() || (attachments.length > 0 ? "请阅读以下附件内容。" : "");
    const userRes = appendChildNode(nodesBefore, {
      conversationId,
      parentId: activeBefore,
      role: "user",
      content: displayContent,
      status: "complete",
      attachments: [...attachments],
      now: this.now(),
    });
    let nextNodes = userRes.nodes;
    const assistantRes = appendChildNode(nextNodes, {
      conversationId,
      parentId: userRes.node.id,
      role: "assistant",
      content: "",
      status: "streaming",
      now: this.now(),
    });
    nextNodes = assistantRes.nodes;
    this.replaceNodes(conversationId, nextNodes);
    this.activeByConv.set(conversationId, assistantRes.node.id);
    this.touchConversationRow(conversationId, userRes.node.createdAt, displayContent);
    this.emit();

    // 启动消息飞行（纯附件时正文用展示文案，认领侧走合成正文特例）
    onStartFlight?.(conversationId, text.trim(), attachments, baselineIds);

    const promptBase = buildBranchAwarePrompt(nextNodes, userRes.node.parentId, text.trim());
    const prompt = buildPromptWithAttachments(
      promptBase === text.trim() ? text.trim() : `${promptBase}\n\n用户补充：${text.trim()}`,
      attachments,
    );
    return this.runAssistantForNode(conversationId, assistantRes.node.id, prompt, selection, {
      userNodeId: userRes.node.id,
      userContent: displayContent,
      userAttachments: attachments,
      baselineIds,
    });
  }

  private touchConversationRow(conversationId: string, at: number, preview: string): void {
    const existing = this.conversations.find((r) => r.conversation_id === conversationId);
    const row: RuntimeConversationRow = {
      conversation_id: conversationId,
      title: existing?.title && existing.title !== "新对话" ? existing.title : (preview.trim().slice(0, 24) || existing?.title || "新对话"),
      created_at: existing?.created_at ?? at,
      updated_at: at,
      last_message_preview: preview.slice(0, 80),
    };
    this.conversations = [row, ...this.conversations.filter((r) => r.conversation_id !== conversationId)];
    this.adapters.onConversationsChanged?.(this.conversations);
  }

  private async runAssistantForNode(
    conversationId: string,
    assistantNodeId: string,
    prompt: string,
    selection: ChatModelSelection,
    pendingUser?: {
      readonly userNodeId: string;
      readonly userContent: string;
      readonly userAttachments: readonly ConversationAttachment[];
      readonly baselineIds: ReadonlySet<string>;
    },
  ): Promise<boolean> {
    const api = this.adapters.getApi();
    if (!api) {
      this.patchNode(conversationId, assistantNodeId, (n) => ({
        ...n,
        status: "error",
        errorMessage: "未配置宿主地址，无法连接 AI 服务",
        updatedAt: this.now(),
      }));
      return false;
    }
    const control: ActiveRunControl = { runId: null, assistantNodeId, cancelled: false, steeredOnce: false };
    this.activeRuns.set(conversationId, control);
    this.emit();

    let mutatedByTool = false;
    let fullText = "";
    const upsertToolCall = (
      prev: readonly ToolCallView[],
      patch: Partial<ToolCallView> & { id: string },
      createDefaults?: { title: string; tool: string },
    ): ToolCallView[] => {
      const index = prev.findIndex((t) => t.id === patch.id);
      const base: ToolCallView =
        index >= 0
          ? prev[index]
          : {
              id: patch.id,
              serverId: "builtin",
              toolName: createDefaults?.tool ?? patch.toolName ?? "tool",
              modelName: createDefaults?.tool ?? patch.toolName ?? "tool",
              argumentsJson: "",
              intent: patch.intent ?? null,
              status: "running",
              resultPreview: null,
              errorMessage: null,
              startedAt: this.now(),
              finishedAt: null,
            };
      const merged: ToolCallView = { ...base, ...patch };
      if (index >= 0) {
        const next = [...prev];
        next[index] = merged;
        return next;
      }
      return [...prev, merged];
    };

    try {
      const created = await api.createRun(conversationId, prompt);
      if (control.cancelled) {
        void api.cancelRun(created.run_id).catch(() => undefined);
        return false;
      }
      control.runId = created.run_id;
      // 轮询待审批请求（对齐壳内 `aiApproval` 轮询）：每秒查一次活跃 Run 快照
      const approvalTimer = setInterval(() => {
        void this.syncPendingApproval(conversationId, created.run_id);
      }, 1000);
      void this.syncPendingApproval(conversationId, created.run_id);

      let result: { status: "completed" | "interrupted"; text: string | null; reason: string | null };
      try {
        result = await this.adapters.runStream(
          api,
          created.run_id,
          (chunk) => {
            if (control.cancelled) return;
            fullText += chunk;
            const now = this.now();
            this.patchNode(conversationId, assistantNodeId, (n) => ({
              ...n,
              content: fullText,
              blocks: this.syncTextBlocks(n, fullText),
              updatedAt: now,
            }));
          },
          (full) => {
            if (control.cancelled) return;
            fullText = full;
            this.patchNode(conversationId, assistantNodeId, (n) => ({
              ...n,
              content: full,
              blocks: this.syncTextBlocks(n, full),
              updatedAt: this.now(),
            }));
          },
          (step) => {
            if (control.cancelled) return;
            const now = this.now();
            this.patchNode(conversationId, assistantNodeId, (n) => {
              const toolCalls = upsertToolCall(
                n.toolCalls,
                {
                  id: `live_${assistantNodeId}_${n.toolCalls.filter((t) => t.toolName === step.tool).length}_${step.tool}`,
                  intent: step.title,
                  status: "running",
                  startedAt: now,
                },
                { title: step.title, tool: step.tool },
              );
              return { ...n, toolCalls, updatedAt: now };
            });
          },
          (step) => {
            if (control.cancelled) return;
            if (step.ok && (step.tool === "agenda.add_item" || step.tool === "focus.save_record")) {
              mutatedByTool = true;
            }
            const now = this.now();
            this.patchNode(conversationId, assistantNodeId, (n) => {
              let found = -1;
              for (let i = n.toolCalls.length - 1; i >= 0; i -= 1) {
                if (n.toolCalls[i].toolName === step.tool && n.toolCalls[i].status === "running") {
                  found = i;
                  break;
                }
              }
              const nextCalls = [...n.toolCalls];
              if (found >= 0) {
                nextCalls[found] = {
                  ...nextCalls[found],
                  status: step.ok ? "success" : "error",
                  resultPreview: step.summary || null,
                  errorMessage: step.ok ? null : step.summary || "工具执行失败",
                  finishedAt: now,
                };
              } else {
                nextCalls.push({
                  id: `live_done_${assistantNodeId}_${now}_${step.tool}`,
                  serverId: "builtin",
                  toolName: step.tool,
                  modelName: step.tool,
                  argumentsJson: "",
                  intent: step.summary || step.tool,
                  status: step.ok ? "success" : "error",
                  resultPreview: step.summary || null,
                  errorMessage: step.ok ? null : step.summary || null,
                  startedAt: now,
                  finishedAt: now,
                });
              }
              const toolItem: SummaryItem = {
                id: `proc_done_${assistantNodeId}_${now}_${nextCalls.length}`,
                roundId: assistantNodeId,
                text: step.summary || step.tool,
                behavior: "用其他工具",
                icon: "wrench",
                source: "toolCalling",
                detail: {
                  toolCalling: {
                    name: step.tool,
                    intent: step.summary || step.tool,
                    status: step.ok ? "success" : "failed",
                  },
                },
                createdAt: now,
              };
              return {
                ...n,
                toolCalls: nextCalls,
                processItems: [...(n.processItems ?? []), toolItem],
                updatedAt: now,
              };
            });
          },
        );
      } finally {
        clearInterval(approvalTimer);
      }

      if (control.cancelled) return false;
      const stopped = result.status === "interrupted" || Boolean(control.cancelled);
      const finalText = result.text ?? fullText;
      this.patchNode(conversationId, assistantNodeId, (n) => ({
        ...n,
        content: finalText || n.content,
        blocks: this.syncTextBlocks(n, finalText || n.content),
        status: stopped ? "interrupted" : "complete",
        errorMessage: null,
        updatedAt: this.now(),
      }));
      this.pendingApprovalByConv.set(conversationId, null);
      return true;
    } catch (error) {
      if (!control.cancelled) {
        this.patchNode(conversationId, assistantNodeId, (n) => ({
          ...n,
          status: "error",
          errorMessage: String(error),
          updatedAt: this.now(),
        }));
      }
      if (pendingUser) {
        // 标记失败节点保留在分支树里，输入恢复由 `submitFromShell` 上层处理
      }
      return false;
    } finally {
      if (this.activeRuns.get(conversationId) === control) {
        this.activeRuns.delete(conversationId);
      }
      this.pendingApprovalByConv.set(conversationId, null);
      this.approvalBusyByConv.set(conversationId, false);
      this.emit();
      void this.refreshConversations();
      if (mutatedByTool) this.adapters.onAgendaMutated?.();
      void Promise.resolve().then(() => this.pumpQueue(conversationId));
    }
  }

  private async syncPendingApproval(conversationId: string, runId: string): Promise<void> {
    if (!this.adapters.pollPendingApproval || this.pollingApprovals) return;
    this.pollingApprovals = true;
    try {
      const raw = await this.adapters.pollPendingApproval(runId);
      if (!raw) return;
      if (!this.activeRuns.has(conversationId)) return;
      const approval: ToolApprovalRequest = {
        requestId: raw.request_id,
        toolCallId: raw.request_id,
        conversationId,
        serverId: "builtin",
        toolName: raw.tool,
        argumentsJson: "",
        summary: raw.title,
      };
      const prev = this.pendingApprovalByConv.get(conversationId);
      if (prev?.requestId === approval.requestId) return;
      this.pendingApprovalByConv.set(conversationId, approval);
      // 对齐 `snapshotNodesWithPending`：toolCallId 不在任何 toolCalls 时补 awaiting_approval 占位
      const nodes = this.getNodes(conversationId);
      const activeId = this.getActiveNodeId(conversationId);
      const hasToolCall = nodes.some((n) => n.toolCalls.some((t) => t.id === approval.toolCallId));
      if (!hasToolCall && activeId) {
        this.patchNode(conversationId, activeId, (n) =>
          n.role === "assistant"
            ? {
                ...n,
                toolCalls: [
                  ...n.toolCalls,
                  {
                    id: approval.toolCallId,
                    serverId: "builtin",
                    toolName: approval.toolName,
                    modelName: approval.toolName,
                    argumentsJson: approval.argumentsJson,
                    intent: approval.summary ?? approval.toolName,
                    status: "awaiting_approval",
                    resultPreview: null,
                    errorMessage: null,
                    approvalSummary: approval.summary ?? null,
                    approvalRequestedAt: this.now(),
                    startedAt: this.now(),
                    finishedAt: null,
                  },
                ],
              }
            : n,
        );
      }
      this.emit();
    } catch {
      // 忽略轮询失败
    } finally {
      this.pollingApprovals = false;
    }
  }

  async decideApproval(
    conversationId: string,
    decision: ToolApprovalDecision,
  ): Promise<boolean> {
    const api = this.adapters.getApi();
    const control = this.activeRuns.get(conversationId);
    const request = this.getPendingApproval(conversationId);
    if (!api || !control?.runId || !request || this.isApprovalBusy(conversationId)) return false;
    this.approvalBusyByConv.set(conversationId, true);
    // 乐观清除（409 已处理/超时同样视为清除）
    this.pendingApprovalByConv.set(conversationId, null);
    this.emit();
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
      this.approvalBusyByConv.set(conversationId, false);
      this.emit();
    }
  }

  private enqueueMessage(
    conversationId: string,
    text: string,
    attachments: readonly ConversationAttachment[],
    selection: ChatModelSelection,
  ): string {
    const id = generateNodeId("pq");
    const item: QueuedChatMessage = {
      id,
      conversationId,
      content: text.trim() || "请阅读以下附件内容。",
      promptText: buildPromptWithAttachments(text.trim(), attachments),
      attachments: [...attachments],
      selection,
      createdAt: this.now(),
      promoting: false,
      promotedNodeId: null,
    };
    const list = this.queuedByConv.get(conversationId) ?? [];
    this.queuedByConv.set(conversationId, [...list, item]);
    this.emit();
    return id;
  }

  cancelQueuedItem(conversationId: string, itemId: string): void {
    const list = this.queuedByConv.get(conversationId) ?? [];
    this.queuedByConv.set(conversationId, list.filter((item) => item.id !== itemId));
    this.emit();
  }

  private requestSteerOnce(conversationId: string): void {
    const api = this.adapters.getApi();
    const control = this.activeRuns.get(conversationId);
    if (!api || !control || control.steeredOnce) return;
    const queue = this.queuedByConv.get(conversationId) ?? [];
    const first = queue.find((item) => !item.promoting);
    if (!first) return;
    control.steeredOnce = true;
    void api.steerRun(control.runId ?? "", first.content).catch(() => undefined);
  }

  /** 队列泵：批前最多 20 条置 promoting=true 合并一次发送；失败 800ms 后重试。 */
  pumpQueue(conversationId: string): void {
    if (this.isGenerating(conversationId) || this.pumpingConvs.has(conversationId)) return;
    const all = this.queuedByConv.get(conversationId) ?? [];
    const pending = all.filter((item) => !item.promotedNodeId && !item.promoting);
    if (pending.length === 0) return;
    const batch = pending.slice(0, MAX_BATCH_PROMOTE);
    const batchIds = new Set(batch.map((item) => item.id));
    this.pumpingConvs.add(conversationId);
    this.queuedByConv.set(
      conversationId,
      all.map((item) => (batchIds.has(item.id) ? { ...item, promoting: true } : item)),
    );
    this.emit();

    // 使用标准发送路径落正式 user/assistant 节点（批次内容合并为一条用户气泡）
    void this.runPromotedBatch(conversationId, batch, batchIds);
  }

  private async runPromotedBatch(
    conversationId: string,
    batch: readonly QueuedChatMessage[],
    batchIds: ReadonlySet<string>,
  ): Promise<void> {
    const combinedDisplay = batch.map((item) => item.content).join("\n\n");
    const combinedAttachments = batch.flatMap((item) => item.attachments);
    const selection = batch[0].selection;
    let ok = false;
    try {
      ok = await this.sendInConversation(conversationId, combinedDisplay, combinedAttachments, selection);
    } finally {
      this.pumpingConvs.delete(conversationId);
    }
    if (ok) {
      const current = this.queuedByConv.get(conversationId) ?? [];
      this.queuedByConv.set(
        conversationId,
        current.filter((item) => !batchIds.has(item.id)),
      );
      this.emit();
      // 当前批已释放单飞锁，立即续泵下一批（`sendInConversation` 内的续泵会被锁跳过）
      void Promise.resolve().then(() => this.pumpQueue(conversationId));
    } else {
      const current = this.queuedByConv.get(conversationId) ?? [];
      this.queuedByConv.set(
        conversationId,
        current.map((item) => (batchIds.has(item.id) ? { ...item, promoting: false } : item)),
      );
      this.emit();
      if (this.pumpTimer !== null) clearTimeout(this.pumpTimer);
      this.pumpTimer = setTimeout(() => {
        this.pumpTimer = null;
        this.pumpQueue(conversationId);
      }, 800);
    }
  }

  async stopGeneration(conversationId: string | null): Promise<void> {
    if (!conversationId) return;
    const api = this.adapters.getApi();
    // 清空当前会话待发送队列
    this.queuedByConv.set(conversationId, []);
    const control = this.activeRuns.get(conversationId);
    if (control) {
      control.cancelled = true;
      if (control.runId && api) {
        await api.cancelRun(control.runId).catch(() => undefined);
      }
    }
    const nodes = this.getNodes(conversationId).map((node) =>
      node.status === "streaming"
        ? { ...node, status: "interrupted" as const, updatedAt: this.now() }
        : node,
    );
    this.replaceNodes(conversationId, nodes);
    this.activeRuns.delete(conversationId);
    this.pendingApprovalByConv.set(conversationId, null);
    this.emit();
  }

  /** 队列展示投影（供 `PendingQueueList` 与旧 `aiPendingQueue` 桥接）。 */
  processArchiveForRound(roundNodes: readonly ConversationNode[], activeAssistantId?: string): ProcessRoundArchive[] {
    return buildNodeProcessRounds(roundNodes, activeAssistantId);
  }

  latestSummaryForNode(node: ConversationNode): SummaryItem | null {
    const items = resolveNodeProcessItems(node);
    return items.length > 0 ? items[items.length - 1] : null;
  }
}

function mergeLocalIntoGraph(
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

/** 全局单例由 `App.tsx` 在启动时 `configureChatRuntime` 装配。 */
let singleton: ChatSessionRuntime | null = null;

export function configureChatRuntime(adapters: RuntimeAdapters): ChatSessionRuntime {
  if (!singleton) singleton = new ChatSessionRuntime(adapters);
  return singleton;
}

export function getChatRuntime(): ChatSessionRuntime {
  if (!singleton) {
    singleton = new ChatSessionRuntime({
      getApi: () => null,
      runStream: async () => ({ status: "interrupted", text: null, reason: "unconfigured" }),
    });
  }
  return singleton;
}

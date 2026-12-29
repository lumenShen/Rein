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

import {
  MAX_BATCH_PROMOTE,
  normalizeLastActivity,
  type ActiveRunControl,
  type PersistedShape,
  type RuntimeAdapters,
  type RuntimeApprovalRequest,
  type RuntimeConversationRow,
} from "./chatRuntimeTypes.ts";
import { submitFromShellImpl, createConversationNowImpl, sendInChatPageImpl, sendInConversationImpl, touchConversationRowImpl } from "./chatRuntimeSend.ts";
import { runAssistantForNodeImpl, syncPendingApprovalImpl } from "./chatRuntimeStream.ts";
import { decideApprovalImpl, enqueueMessageImpl, cancelQueuedItemImpl, requestSteerOnceImpl, pumpQueueImpl, runPromotedBatchImpl, stopGenerationImpl } from "./chatRuntimeQueue.ts";
import { editNodeImpl, deleteNodeImpl, activateNodeImpl, regenerateImpl, parentUserPromptImpl } from "./chatRuntimeTreeOps.ts";
import { hydrateImpl, schedulePersistImpl, loadConversationImpl } from "./chatRuntimePersist.ts";

export {
  STORAGE_KEY_TREE,
  MAX_BATCH_PROMOTE,
  normalizeLastActivity,
  buildBranchAwarePrompt,
} from "./chatRuntimeTypes.ts";
export type {
  RuntimeConversationRow,
  RuntimeApprovalRequest,
  RuntimeApiLike,
  RunStreamCallbacks,
  RunStreamFn,
  RuntimeStorageLike,
  RuntimeAdapters,
  ConversationSnapshot,
} from "./chatRuntimeTypes.ts";

export class ChatSessionRuntime {
  /** @internal */ readonly adapters: RuntimeAdapters;
  private readonly listeners = new Set<() => void>();

  conversations: RuntimeConversationRow[] = [];
  boundConversationId: string | null = null;
  boundConversationTitle = "";
  /** 单会话 `ChatPage` 正在查看的会话（非空时舞台内显示 ChatPage）。 */
  chatPageConversationId: string | null = null;

  /** @internal */ readonly nodesByConv = new Map<string, ConversationNode[]>();
  /** @internal */ readonly activeByConv = new Map<string, string | null>();
  /** @internal */ readonly deletedByConv = new Map<string, Set<string>>();
  /** @internal */ readonly loadedConvs = new Set<string>();
  /** @internal */ readonly loadingPromises = new Map<string, Promise<void>>();
  /** @internal */ readonly activeRuns = new Map<string, ActiveRunControl>();
  /** @internal */ readonly queuedByConv = new Map<string, QueuedChatMessage[]>();
  /** @internal */ readonly pendingApprovalByConv = new Map<string, ToolApprovalRequest | null>();
  /** @internal */ readonly approvalBusyByConv = new Map<string, boolean>();

  /** 模型选择：会话级内存 Map 缓存。 */
  readonly selectionByConv = new Map<string, ChatModelSelection>();
  sessionSelection: ChatModelSelection = EMPTY_MODEL_SELECTION;

  newSessionRequested = false;
  /** @internal */ persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** @internal */ pumpTimer: ReturnType<typeof setTimeout> | null = null;
  /** @internal */ readonly pumpingConvs = new Set<string>();
  /** @internal */ pollingApprovals = false;

  constructor(adapters: RuntimeAdapters) {
    this.adapters = adapters;
  }

  /** @internal */ now(): number {
    return this.adapters.now ? this.adapters.now() : Date.now();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** @internal */ emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** @internal */ toast(message: string, kind: "info" | "error" = "info"): void {
    this.adapters.onToast?.(message, kind);
  }

  /* ── 持久化 ── */

  async hydrate(): Promise<void> {
    return hydrateImpl(this);
  }

  schedulePersist(): void {
    return schedulePersistImpl(this);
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
    return loadConversationImpl(this, conversationId, options);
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

  /** @internal */ replaceNodes(conversationId: string, nodes: readonly ConversationNode[]): void {
    this.nodesByConv.set(conversationId, [...nodes]);
  }

  /** @internal */ patchNode(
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

  /** @internal */ syncTextBlocks(node: ConversationNode, text: string): MessageBlock[] {
    const rest = (node.blocks ?? []).filter((b) => b.kind !== "text");
    if (!text) return rest;
    return [{ kind: "text", id: `text_${node.id}`, content: text, createdAt: node.createdAt }, ...rest];
  }

  /* ── 分支操作（1:1 Rust conversation_tree.rs） ── */

  async editNode(conversationId: string, nodeId: string, content: string): Promise<boolean> {
    return editNodeImpl(this, conversationId, nodeId, content);
  }

  async deleteNode(conversationId: string, nodeId: string): Promise<boolean> {
    return deleteNodeImpl(this, conversationId, nodeId);
  }

  async activateNode(conversationId: string, nodeId: string): Promise<boolean> {
    return activateNodeImpl(this, conversationId, nodeId);
  }

  async regenerate(
    conversationId: string,
    assistantNodeId: string,
    selection?: ChatModelSelection,
  ): Promise<boolean> {
    return regenerateImpl(this, conversationId, assistantNodeId, selection);
  }

  parentUserPrompt(nodes: readonly ConversationNode[], parentId: string | null): string {
    return parentUserPromptImpl(this, nodes, parentId);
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

  /** @internal */ lastMessageAt(conversationId: string): number {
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
    return submitFromShellImpl(this, text, attachments, selection, hooks);
  }

  createConversationNow(): Promise<string | null> {
    return createConversationNowImpl(this);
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
    return sendInChatPageImpl(this, conversationId, text, attachments, selection, hooks);
  }

  sendInConversation(
    conversationId: string,
    text: string,
    attachments: readonly ConversationAttachment[],
    selection: ChatModelSelection,
    onStartFlight?: (conversationId: string | null, content: string, attachments: readonly ConversationAttachment[], baselineIds: ReadonlySet<string>) => void,
  ): Promise<boolean> {
    return sendInConversationImpl(this, conversationId, text, attachments, selection, onStartFlight);
  }

  touchConversationRow(conversationId: string, at: number, preview: string): void {
    return touchConversationRowImpl(this, conversationId, at, preview);
  }

  runAssistantForNode(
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
    return runAssistantForNodeImpl(this, conversationId, assistantNodeId, prompt, selection, pendingUser);
  }

  syncPendingApproval(conversationId: string, runId: string): Promise<void> {
    return syncPendingApprovalImpl(this, conversationId, runId);
  }

  async decideApproval(conversationId: string, decision: ToolApprovalDecision): Promise<boolean> {
    return decideApprovalImpl(this, conversationId, decision);
  }

  enqueueMessage(
    conversationId: string,
    text: string,
    attachments: readonly ConversationAttachment[],
    selection: ChatModelSelection,
  ): string {
    return enqueueMessageImpl(this, conversationId, text, attachments, selection);
  }

  cancelQueuedItem(conversationId: string, itemId: string): void {
    return cancelQueuedItemImpl(this, conversationId, itemId);
  }

  requestSteerOnce(conversationId: string): void {
    return requestSteerOnceImpl(this, conversationId);
  }

  /** 队列泵：批前最多 20 条置 promoting=true 合并一次发送；失败 800ms 后重试。 */
  pumpQueue(conversationId: string): void {
    return pumpQueueImpl(this, conversationId);
  }

  runPromotedBatch(
    conversationId: string,
    batch: readonly QueuedChatMessage[],
    batchIds: ReadonlySet<string>,
  ): Promise<void> {
    return runPromotedBatchImpl(this, conversationId, batch, batchIds);
  }

  async stopGeneration(conversationId: string | null): Promise<void> {
    return stopGenerationImpl(this, conversationId);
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

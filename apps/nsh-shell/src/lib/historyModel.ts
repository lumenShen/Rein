// 全部历史聊天合成模型（1:1 复刻 AI-Bulter `features/history/history_page.tsx`
// 与 `features/history/history_round_item.tsx` 的摊平与字段契约）。
//
// - 只取每个会话活跃分支（`buildActivePath`）上的节点；
// - 一条 user 到下一条 user 之前为一轮（`sortAt = user.createdAt`）；
// - 摊平时 `previous_user_prompt_at` 跨轮、跨会话连续更新；
// - 相邻皆 user 且同会话且下一条无 `segment_label` → `compact_bottom = true`；
// - 严格不做末尾按 `createdAt` 重排，保持 merged_rounds 与轮内顺序。
//
// 纯逻辑模块：不 import `nsh`，可由 `node --test` 直接断言。

import { buildActivePath } from "./branch.ts";
import { TOPIC_CONTINUITY_GAP_MS } from "./topicContinuity.ts";
import type {
  ChatModelSelection,
  ConversationNode,
  ToolApprovalRequest,
} from "./chatDomain.ts";
import { EMPTY_MODEL_SELECTION } from "./chatDomain.ts";

export interface HistoryConversationSource {
  readonly id: string;
  readonly title: string;
  readonly nodes?: readonly ConversationNode[];
  readonly activeNodeId?: string | null;
  /** 兼容直接传线性活跃路径调用方。 */
  readonly messages?: readonly ConversationNode[];
}

export interface HistoryRound {
  readonly userNodeId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly sortAt: number;
  readonly nodes: readonly ConversationNode[];
}

export interface HistorySegmentLabel {
  readonly timestamp: number;
  readonly title: string;
  /** 跨日时仅当日最早一条标签展示日期；其他情况为 null。 */
  date_label?: string | null;
}

export interface HistoryItemDescriptor {
  readonly key: string;
  readonly conversation_id: string;
  readonly round_title: string;
  segment_label?: HistorySegmentLabel | null;
  compact_bottom?: boolean;
  readonly node: ConversationNode;
  readonly round_nodes: readonly ConversationNode[];
  readonly is_generating: boolean;
  readonly model_selection: ChatModelSelection;
  readonly pending_approval: ToolApprovalRequest | null;
  readonly nodes: readonly ConversationNode[];
}

/** 分段标签自身高度估算（mt-3 12 + 两行 20px + mb-5 20 = 72px）。 */
export const HISTORY_SEGMENT_LABEL_HEIGHT = 72;
export const DEFAULT_HISTORY_PAGE_SIZE = 30;

export function compareHistoryRounds(left: HistoryRound, right: HistoryRound): number {
  if (left.sortAt !== right.sortAt) return left.sortAt - right.sortAt;
  if (left.userNodeId < right.userNodeId) return -1;
  if (left.userNodeId > right.userNodeId) return 1;
  return 0;
}

/** 从活跃路径构建轮次（AI-Bulter `buildRoundsFromPath`）。 */
export function buildRoundsFromPath(
  conversationId: string,
  title: string,
  path: readonly ConversationNode[],
): HistoryRound[] {
  const rounds: HistoryRound[] = [];
  for (let index = 0; index < path.length; index += 1) {
    const userNode = path[index];
    if (userNode.role !== "user") continue;
    const roundNodes: ConversationNode[] = [userNode];
    for (let cursor = index + 1; cursor < path.length; cursor += 1) {
      if (path[cursor].role === "user") break;
      roundNodes.push(path[cursor]);
    }
    rounds.push({
      userNodeId: userNode.id,
      conversationId,
      title,
      sortAt: userNode.createdAt,
      nodes: roundNodes,
    });
  }
  return rounds;
}

/** 单个会话活跃分支轮次（`buildHistoryRounds`）。 */
export function buildHistoryRounds(conversation: HistoryConversationSource): HistoryRound[] {
  const path = conversation.nodes
    ? buildActivePath(conversation.nodes, conversation.activeNodeId)
    : (conversation.messages ?? []);
  return buildRoundsFromPath(conversation.id, conversation.title, path);
}

/** 全部会话按用户提示时间升序排列的轮次列表。 */
export function buildAllHistoryRounds(
  conversations: readonly HistoryConversationSource[],
): HistoryRound[] {
  const rounds: HistoryRound[] = [];
  for (const conversation of conversations) {
    rounds.push(...buildHistoryRounds(conversation));
  }
  return [...rounds].sort(compareHistoryRounds);
}

/** 绑定会话的实时活跃分支轮次（`buildLiveBoundRounds`）。 */
export function buildLiveBoundRounds(
  conversationId: string,
  nodes: readonly ConversationNode[],
  activeNodeId: string | null,
  title: string,
): HistoryRound[] {
  return buildRoundsFromPath(conversationId, title, buildActivePath(nodes, activeNodeId));
}

/** 把绑定会话实时轮次替换进历史轮次列表（AI-Bulter `merged_rounds`）。 */
export function mergeLiveBoundRounds(
  rounds: readonly HistoryRound[],
  liveBoundConversationId: string | null,
  liveBoundRounds: readonly HistoryRound[] | null,
): HistoryRound[] {
  if (!liveBoundConversationId || !liveBoundRounds) return [...rounds];
  const others = rounds.filter((round) => round.conversationId !== liveBoundConversationId);
  return [...others, ...liveBoundRounds].sort(compareHistoryRounds);
}

/** 按轮次去重合并（`history_store.ts` `mergeRounds`）。 */
export function mergeHistoryRounds(
  existing: readonly HistoryRound[],
  incoming: readonly HistoryRound[],
  mode: "prepend" | "append" | "replace",
): HistoryRound[] {
  if (mode === "replace") return [...incoming].sort(compareHistoryRounds);
  const seen = new Set(existing.map((round) => round.userNodeId));
  const fresh = incoming.filter((round) => !seen.has(round.userNodeId));
  const combined =
    mode === "prepend" ? [...fresh, ...existing] : [...existing, ...fresh];
  return combined.sort(compareHistoryRounds);
}

function localDayKey(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function formatDateLabel(timestamp: number, showYear: boolean): string {
  const date = new Date(timestamp);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return showYear
    ? `${date.getFullYear()}年${month}月${day}日`
    : `${month}月${day}日`;
}

export function formatClock(timestamp: number): string {
  const date = new Date(timestamp);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export interface BuildHistoryItemsContext {
  readonly defaultSelection?: ChatModelSelection;
  readonly fullNodesByConversation?: Readonly<Record<string, readonly ConversationNode[]>>;
  readonly generatingConversationIds?: ReadonlySet<string> | readonly string[];
  readonly pendingApprovalByConversation?: Readonly<Record<string, ToolApprovalRequest | null>>;
  readonly titleByConversationId?: Readonly<Record<string, string>>;
  /** 固定「当前年份」便于测试跨年规则；缺省取运行时当前年。 */
  readonly currentYear?: number;
}

/**
 * 把 merged_rounds 摊平成逐节点 `HistoryItemDescriptor`（严格对齐原版 `items` useMemo）。
 */
export function buildHistoryItems(
  rounds: readonly HistoryRound[],
  context?: BuildHistoryItemsContext,
): HistoryItemDescriptor[] {
  const flat: HistoryItemDescriptor[] = [];
  let previousUserPromptAt: number | null = null;
  const generating = context?.generatingConversationIds;
  const isConvGenerating = (id: string): boolean =>
    generating instanceof Set ? generating.has(id) : Array.isArray(generating) && generating.includes(id);
  const defaultSelection = context?.defaultSelection ?? EMPTY_MODEL_SELECTION;

  for (const round of rounds) {
    const conversationId = round.conversationId;
    const fullNodes = context?.fullNodesByConversation?.[conversationId] ?? round.nodes;
    const fullNodeMap = new Map(fullNodes.map((node) => [node.id, node]));
    const roundNodes = round.nodes.map((node) => fullNodeMap.get(node.id) ?? node);
    const roundTitle = context?.titleByConversationId?.[conversationId] ?? round.title;
    const pendingApproval = context?.pendingApprovalByConversation?.[conversationId] ?? null;

    for (const node of roundNodes) {
      const isUser = node.role === "user";
      const segmentLabel: HistorySegmentLabel | null =
        isUser &&
        previousUserPromptAt !== null &&
        node.createdAt - previousUserPromptAt >= TOPIC_CONTINUITY_GAP_MS
          ? { timestamp: node.createdAt, title: roundTitle }
          : null;
      if (isUser) previousUserPromptAt = node.createdAt;

      flat.push({
        key: node.id,
        conversation_id: conversationId,
        round_title: roundTitle,
        segment_label: segmentLabel,
        node,
        round_nodes: roundNodes,
        is_generating: isConvGenerating(conversationId),
        model_selection: defaultSelection,
        pending_approval: pendingApproval,
        nodes: fullNodes,
      });
    }
  }

  // 分段标签日期规则：跨年才带年份；跨日时每个自然日仅最早一条分段标签显示日期。
  const userTimestamps = flat
    .filter((item) => item.node.role === "user")
    .map((item) => item.node.createdAt);
  const currentYear = context?.currentYear ?? new Date().getFullYear();
  const showYear = userTimestamps.some(
    (timestamp) => new Date(timestamp).getFullYear() !== currentYear,
  );
  const crossesDay = new Set(userTimestamps.map(localDayKey)).size > 1;
  const labeledDays = new Set<string>();
  for (const item of flat) {
    const label = item.segment_label;
    if (!label) continue;
    const dayKey = localDayKey(label.timestamp);
    if (!crossesDay || labeledDays.has(dayKey)) {
      label.date_label = null;
      continue;
    }
    labeledDays.add(dayKey);
    label.date_label = formatDateLabel(label.timestamp, showYear);
  }

  for (let i = 0; i + 1 < flat.length; i += 1) {
    const current = flat[i];
    const next = flat[i + 1];
    if (
      current.node.role === "user" &&
      next.node.role === "user" &&
      current.conversation_id === next.conversation_id &&
      !next.segment_label
    ) {
      current.compact_bottom = true;
    }
  }
  return flat;
}

/** 未测量项的估算高度（含行间距）。 */
export function estimateHistoryItemHeight(item: HistoryItemDescriptor): number {
  if (item.node.role === "user") {
    const base = item.compact_bottom ? 52 : 96;
    return base + (item.segment_label ? HISTORY_SEGMENT_LABEL_HEIGHT : 0);
  }
  return 196;
}

export function historyTitleForItem(
  item: HistoryItemDescriptor | null | undefined,
): string | null {
  if (!item) return null;
  return item.round_title || null;
}

export const HISTORY_COPY = {
  loading: "正在加载历史会话…",
  errorTitle: "加载历史会话失败",
  emptyTitle: "还没有历史会话",
  emptyDescription: "发送一条消息后，所有非临时会话都会按时间汇总到这里。",
} as const;

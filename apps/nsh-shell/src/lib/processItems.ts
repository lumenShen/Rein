// 过程摘要推导（1:1 复刻自 AI-Bulter `features/chat/summary_icons.tsx`
// 的 `resolveNodeProcessItems` + 图标解析规则）。
//
// 把一条助手消息的 `parts` 投影成「思考 / 工具 / 正文」摘要列表，
// 供常驻摘要行（SummaryBar）与「查看过程」抽屉（ProcessDrawer）共用。
// 纯逻辑模块：不 import `nsh`。

import type {
  AiMessageStatus,
  AiMessageView,
  AiPart,
  ProcessRoundArchive,
  ProcessToolStatus,
  SummaryBehavior,
  SummaryItem,
} from "./aiChatTypes";
import type { ConversationNode } from "./chatDomain.ts";
import type { IconName } from "../icons";

const ICON_MAP: Readonly<Record<string, IconName>> = {
  brain: "spark",
  "file-edit": "edit",
  wrench: "tool",
  plug: "link",
  "message-circle": "chat",
  bubble: "chat",
  calendar: "calendar",
  clock: "timer",
  search: "search",
  database: "database",
  sparkles: "spark",
  "layout-grid": "grid",
};

const BEHAVIOR_ICON: Readonly<Record<SummaryBehavior, IconName>> = {
  思考: "brain",
  读与写: "edit",
  用其他工具: "tool",
  使用连接器: "plug",
  输出文本: "chat",
};

/** 图标解析规则：存在自定义图标时优先使用；否则按 behavior 映射默认图标。 */
export function resolveSummaryIcon(
  behavior: SummaryBehavior,
  customIcon?: string | null,
): IconName {
  if (customIcon) {
    const mapped = ICON_MAP[customIcon];
    if (mapped) return mapped;
  }
  return BEHAVIOR_ICON[behavior] ?? "sparkles";
}

const STEP_KEYS = ["step", "step.started", "step.completed"] as const;

export function mapStepStatus(status: string): ProcessToolStatus {
  if (status === "running") return "running";
  if (status === "failed") return "failed";
  if (status === "completed") return "success";
  if (status === "denied") return "canceled";
  if (status === "expired") return "canceled";
  return "success";
}

export function mapMessageStatus(view: {
  readonly state?: AiMessageStatus;
  readonly streaming?: boolean;
  readonly stopped?: boolean;
}): AiMessageStatus {
  if (view.streaming === true) return "streaming";
  if (view.state !== undefined) return view.state;
  if (view.stopped === true) return "stopped";
  return "final";
}

function classifyTool(tool: string): { behavior: SummaryBehavior; icon: string } {
  const name = tool.toLowerCase();
  if (
    name.includes("agenda") ||
    name.includes("focus") ||
    name.includes("timer") ||
    name.includes("schedule")
  ) {
    return { behavior: "读与写", icon: "calendar" };
  }
  if (name.includes("memory") || name.includes("note") || name.includes("profile")) {
    return { behavior: "读与写", icon: "database" };
  }
  if (name.includes("search") || name.includes("web") || name.includes("fetch")) {
    return { behavior: "使用连接器", icon: "search" };
  }
  return { behavior: "用其他工具", icon: "wrench" };
}

function activityText(text: string): string {
  const first = text
    .split(/[。；\n！？]/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return first ? first.slice(0, 24) : "思考过程";
}

/**
 * 为一条助手消息推导过程摘要列表（与 AI-Bulter `resolveNodeProcessItems` 同语义）：
 * - 正文里的 `step` → 工具调用摘要（含调用意图与状态）；
 * - `approval` → 审批摘要；
 * - `card` → 功能卡片摘要；
 * - 正文文本 → 末尾一条「已向你发送回复消息」；
 * - `reasoning` → 一条「思考」摘要。
 *
 * 顺序保持：思考 → 工具/审批/卡片（按 parts 原顺序）→ 正文。
 */
function mapToolCallStatus(status: string): ProcessToolStatus {
  if (status === "running") return "running";
  if (status === "awaiting_approval") return "awaiting_approval";
  if (status === "error") return "failed";
  if (status === "denied" || status === "cancelled") return "canceled";
  return "success";
}

function safeParseJson(value: string | null | undefined): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function resolveConversationNodeItems(node: ConversationNode): SummaryItem[] {
  if (node.processItems && node.processItems.length > 0) {
    return node.processItems as unknown as SummaryItem[];
  }
  const items: SummaryItem[] = [];
  const reasoning = (node.reasoningContent ?? "").trim();
  if (reasoning) {
    const firstLine = reasoning
      .split(/[。；\n！？]/)
      .map((part) => part.trim())
      .find(Boolean);
    items.push({
      id: `legacy_think_${node.id}`,
      roundId: node.id,
      text: firstLine ? firstLine.slice(0, 24) : "思考过程",
      behavior: "思考",
      icon: "brain",
      source: "thinking_summary",
      detail: { thinking: reasoning },
      createdAt: node.createdAt,
    });
  }
  for (const call of node.toolCalls) {
    const behavior: SummaryBehavior =
      call.serverId === "builtin-memory" || call.serverId === "builtin-schedule"
        ? "读与写"
        : call.serverId.startsWith("builtin-")
          ? "用其他工具"
          : "使用连接器";
    const intent = call.intent?.trim() || call.approvalSummary?.trim() || null;
    items.push({
      id: `legacy_tool_${call.id}`,
      roundId: node.id,
      text: intent ?? `调用工具 ${call.toolName || call.modelName}`,
      behavior,
      intent,
      icon:
        call.serverId === "builtin-schedule"
          ? "calendar"
          : call.serverId === "builtin-memory"
            ? "database"
            : "wrench",
      source: "toolCalling",
      detail: {
        toolCalling: {
          toolCallId: call.id,
          name: call.toolName || call.modelName,
          serverId: call.serverId,
          intent,
          args: safeParseJson(call.argumentsJson),
          result: safeParseJson(call.resultPreview),
          status: mapToolCallStatus(call.status),
          errorMessage: call.errorMessage,
        },
      },
      createdAt: call.startedAt || node.createdAt,
    });
  }
  if (node.content.trim()) {
    items.push({
      id: `legacy_text_${node.id}`,
      roundId: node.id,
      text: "已向你发送回复消息",
      behavior: "输出文本",
      intent: "已向你发送回复消息",
      icon: "message-circle",
      source: "assistant_text",
      detail: {
        mainContent: node.content,
        toolCalling: {
          name: "assistant_text",
          intent: "已向你发送回复消息",
          status: node.status === "error" ? "failed" : "success",
        },
      },
      createdAt: node.updatedAt || node.createdAt,
    });
  }
  return items;
}

export function resolveNodeProcessItems(node: ConversationNode): SummaryItem[];
export function resolveNodeProcessItems(
  message: Pick<AiMessageView, "id" | "text" | "parts" | "reasoning" | "createdAt"> & {
    readonly status?: AiMessageStatus;
  },
): SummaryItem[];
export function resolveNodeProcessItems(
  message: (Pick<AiMessageView, "id" | "text" | "parts" | "reasoning" | "createdAt"> & {
    readonly status?: AiMessageStatus;
  }) | ConversationNode,
): SummaryItem[] {
  if ("content" in message && "toolCalls" in message) {
    return resolveConversationNodeItems(message as ConversationNode);
  }
  const msg = message as Pick<AiMessageView, "id" | "text" | "parts" | "reasoning" | "createdAt"> & {
    readonly status?: AiMessageStatus;
  };
  const roundId = msg.id;
  const createdAt = message.createdAt ?? 0;
  const items: SummaryItem[] = [];
  const reasoning = (msg.reasoning ?? "").trim();
  if (reasoning.length > 0) {
    items.push({
      id: `reasoning_${roundId}`,
      roundId,
      text: activityText(reasoning),
      behavior: "思考",
      intent: "思考过程",
      icon: "brain",
      source: "thinking_summary",
      detail: { thinking: reasoning },
      createdAt,
    });
  }
  let stepIndex = 0;
  for (const part of msg.parts ?? []) {
    if (part.kind === "step") {
      stepIndex += 1;
      const { behavior, icon } = classifyTool(part.tool);
      const title = part.title.trim() || part.tool;
      items.push({
        id: `tool_${roundId}_${stepIndex}`,
        roundId,
        text: title,
        intent: title,
        behavior,
        icon,
        source: "toolCalling",
        detail: {
          toolCalling: {
            toolCallId: `${roundId}_step_${stepIndex}`,
            name: part.tool || "tool",
            intent: title,
            status: mapStepStatus(part.status),
          },
        },
        createdAt,
      });
    } else if (part.kind === "approval") {
      const status: ProcessToolStatus =
        part.state === "granted"
          ? "success"
          : part.state === "denied" || part.state === "expired"
            ? "canceled"
            : "awaiting_approval";
      items.push({
        id: `approval_${roundId}_${part.name}`,
        roundId,
        text: part.name,
        intent: "等待你确认",
        behavior: "读与写",
        icon: "wrench",
        source: "toolCalling",
        detail: {
          toolCalling: {
            name: part.name,
            intent: "等待你确认",
            status,
          },
        },
        createdAt,
      });
    } else if (part.kind === "card") {
      items.push({
        id: `card_${roundId}_${part.title}`,
        roundId,
        text: part.title,
        intent: part.title,
        behavior: "输出文本",
        icon: "layout-grid",
        source: "feature_card",
        detail: { mainContent: part.body },
        createdAt,
      });
    }
  }
  const body = msg.text.trim();
  if (body.length > 0) {
    items.push({
      id: `text_${roundId}`,
      roundId,
      text: "已向你发送回复消息",
      intent: "已向你发送回复消息",
      behavior: "输出文本",
      icon: "message-circle",
      source: "assistant_text",
      detail: {
        mainContent: body,
        toolCalling: {
          name: "assistant_text",
          intent: "已向你发送回复消息",
          status: message.status === "error" ? "failed" : "success",
        },
      },
      createdAt,
    });
  }
  return items;
}

/** 取当前轮次最新一条摘要（常驻摘要行完成态展示最后一条）。 */
export function latestSummaryItem(items: readonly SummaryItem[]): SummaryItem | null {
  return items.length > 0 ? items[items.length - 1] : null;
}

/** 从 `ConversationNode[]` 构建按助手消息归档的多轮过程列表（`HistoryRoundItem` / 单会话列表）。 */
export function buildNodeProcessRounds(
  roundNodes: readonly ConversationNode[],
  activeAssistantId?: string | null,
): ProcessRoundArchive[] {
  const archives: ProcessRoundArchive[] = [];
  let firstUserPrompt = "";
  let cursor = 0;
  for (let i = 0; i < roundNodes.length; i += 1) {
    const node = roundNodes[i];
    if (node.role === "user") {
      const prompt = node.content.trim().slice(0, 48);
      if (!firstUserPrompt) firstUserPrompt = prompt;
      cursor = i + 1;
    }
    if (node.role === "assistant") {
      const userPrompt = i > 0 && roundNodes[i - 1].role === "user"
        ? roundNodes[i - 1].content.trim().slice(0, 48)
        : (firstUserPrompt || roundNodes.slice(cursor, i).find((n) => n.role === "user")?.content.trim().slice(0, 48) || "");
      archives.push({
        roundId: node.id,
        roundIndex: archives.length + 1,
        userPrompt,
        isStreaming: node.status === "streaming" || node.id === activeAssistantId,
        items: resolveNodeProcessItems(node),
      });
    }
  }
  return archives;
}

/** 从活跃消息列表按轮次归档全部助手过程（主对话列表 / 历史页「查看过程」共用）。 */
export function buildProcessRounds(
  messages: readonly AiMessageView[],
): ProcessRoundArchive[];
export function buildProcessRounds(
  nodes: readonly ConversationNode[],
  activeAssistantId?: string | null,
): ProcessRoundArchive[];
export function buildProcessRounds(
  messages: readonly (AiMessageView | ConversationNode)[],
  activeAssistantId?: string | null,
): ProcessRoundArchive[] {
  if (messages.some((m) => "toolCalls" in m)) {
    return buildNodeProcessRounds(messages as readonly ConversationNode[], activeAssistantId);
  }
  const list = messages as readonly AiMessageView[];
  const rounds: ProcessRoundArchive[] = [];
  let roundIndex = 0;
  for (let index = 0; index < list.length; index += 1) {
    const message = list[index];
    if (message.role !== "assistant") continue;
    roundIndex += 1;
    const previous = index > 0 ? list[index - 1] : null;
    const userPrompt =
      previous !== null && previous.role === "user"
        ? previous.text.trim().slice(0, 48)
        : "";
    rounds.push({
      roundId: message.id,
      roundIndex,
      userPrompt,
      isStreaming: message.streaming === true || message.status === "streaming",
      items: resolveNodeProcessItems(message),
    });
  }
  return rounds;
}

/** 从某条消息所在的完整序列里截出它所属的一轮节点（历史页按轮次查看过程用）。 */
export function roundNodesOf(
  messages: readonly AiMessageView[],
  assistantId: string,
): readonly AiMessageView[] {
  const index = messages.findIndex((message) => message.id === assistantId);
  if (index < 0) return [];
  let start = index;
  while (start > 0 && messages[start].role !== "user") start -= 1;
  if (messages[start]?.role !== "user") start = index;
  let end = index + 1;
  while (end < messages.length && messages[end].role !== "user") end += 1;
  return messages.slice(start, end);
}

/** 是否为助手消息（系统消息与用户消息都不参与过程摘要）。 */
export function isAssistantRole(role: string): boolean {
  return role === "assistant";
}

/** 统计某条消息 parts 里包含的步骤数量（摘要行展示用）。 */
export function countSteps(parts: readonly AiPart[] | undefined): number {
  if (!parts) return 0;
  let count = 0;
  for (const part of parts) {
    if (part.kind === "step") count += 1;
  }
  return count;
}

export { STEP_KEYS };

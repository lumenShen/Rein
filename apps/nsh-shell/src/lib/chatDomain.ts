// 对话领域类型（1:1 对齐 AI-Bulter `types/domain.ts`，不 import `nsh`）。

export type ChatRole = "user" | "assistant" | "tool" | "system";
export type NodeStatus = "complete" | "streaming" | "interrupted" | "error";
export type NodeOrigin = "generated" | "edited_copy" | "copied" | "regenerated";
export type ToolCallStatus =
  | "running"
  | "awaiting_approval"
  | "success"
  | "error"
  | "denied"
  | "cancelled";

export interface ToolCallView {
  id: string;
  serverId: string;
  toolName: string;
  modelName: string;
  argumentsJson: string;
  intent?: string | null;
  status: ToolCallStatus;
  resultPreview: string | null;
  errorMessage: string | null;
  approvalSummary?: string | null;
  approvalRequestedAt?: number | null;
  approvalResolvedAt?: number | null;
  alwaysAsk?: boolean;
  startedAt: number;
  finishedAt: number | null;
}

export interface ToolApprovalRequest {
  requestId: string;
  toolCallId: string;
  conversationId: string;
  serverId: string;
  toolName: string;
  argumentsJson: string;
  summary?: string | null;
}

export type ToolApprovalDecision = "allow_once" | "always_allow" | "deny";

export interface ConversationAttachmentImage {
  name: string;
  mimeType: string;
  sectionIndex?: number | null;
  sectionLabel?: string | null;
  storedPath: string;
  sizeBytes: number;
}

export type AttachmentKind = "text" | "image" | "video" | "file";

export interface ConversationAttachment {
  name: string;
  text: string;
  sourcePath?: string | null;
  kind?: AttachmentKind | string;
  mimeType?: string | null;
  previewUrl?: string | null;
  images?: ConversationAttachmentImage[];
  /** 草稿本地 id（mention 节点 id 与之对应，不落库语义）。 */
  draftId?: string;
}

export type BehaviorType = "思考" | "读与写" | "用其他工具" | "使用连接器" | "输出文本";
export type SummarySource = "toolCalling" | "assistant_text" | "thinking_summary" | "feature_card";
export type ProcessToolStatus =
  | "running"
  | "awaiting_approval"
  | "success"
  | "failed"
  | "canceled"
  | "killed";

export interface ProcessToolCallDetail {
  toolCallId?: string;
  name?: string;
  serverId?: string | null;
  intent?: string | null;
  args?: unknown;
  result?: unknown;
  status?: ProcessToolStatus;
  errorMessage?: string | null;
}

export interface SummaryItemDetail {
  thinking?: string;
  mainContent?: string;
  toolCalling?: ProcessToolCallDetail;
}

export interface SummaryItem {
  id: string;
  roundId: string;
  text: string;
  behavior: BehaviorType;
  intent?: string | null;
  icon?: string | null;
  source: SummarySource;
  detail?: SummaryItemDetail | null;
  createdAt: number;
}

export type MessageBlock =
  | {
      kind: "text";
      id: string;
      content: string;
      createdAt: number;
    }
  | {
      kind: "feature_card";
      id: string;
      cardType: "schedule" | "memory" | (string & {});
      title?: string | null;
      body?: string;
      itemIds: string[];
      createdAt: number;
    };

export interface ConversationNode {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: ChatRole;
  content: string;
  reasoningContent: string;
  status: NodeStatus;
  errorMessage: string | null;
  steered?: boolean;
  origin: NodeOrigin;
  copiedFromNodeId: string | null;
  toolCalls: ToolCallView[];
  blocks?: MessageBlock[];
  processItems?: SummaryItem[];
  attachments: ConversationAttachment[];
  createdAt: number;
  updatedAt: number;
  seq: number;
}

export interface ConversationSummary {
  id: string;
  title: string;
  isPinned: boolean;
  isTemp: boolean;
  preview: string;
  hasMessages: boolean;
  lastMessageAt: number;
  createdAt: number;
  updatedAt: number;
  folderId: string | null;
}

export type ModelReasoningLevel = "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type ModelReasoningEffort = ModelReasoningLevel | (string & {});

export interface ChatModelSelection {
  config_id: string | null;
  model: string | null;
  reasoning_effort: ModelReasoningEffort | null;
}

export const EMPTY_MODEL_SELECTION: ChatModelSelection = {
  config_id: null,
  model: null,
  reasoning_effort: null,
};

export interface ChatProcessSettings {
  summaryModelConfigId: string | null;
  summaryModel: string | null;
  thinkingSummaryStrategy: "none" | "end_only" | "realtime";
  thinkingSummaryIntervalMs: number;
  thinkingSummaryWindowMs: number;
  minSummaryShowMs: number;
  hideSummaryImmediatelyOnRoundEnd: boolean;
  keepSummaryBarAfterRoundEnd: boolean;
}

export const DEFAULT_CHAT_PROCESS_SETTINGS: ChatProcessSettings = {
  summaryModelConfigId: null,
  summaryModel: null,
  thinkingSummaryStrategy: "realtime",
  thinkingSummaryIntervalMs: 3000,
  thinkingSummaryWindowMs: 8000,
  minSummaryShowMs: 300,
  hideSummaryImmediatelyOnRoundEnd: false,
  keepSummaryBarAfterRoundEnd: true,
};

export interface QueuedChatMessage {
  id: string;
  conversationId: string;
  content: string;
  promptText: string;
  attachments: ConversationAttachment[];
  selection: ChatModelSelection;
  createdAt: number;
  promoting: boolean;
  promotedNodeId: string | null;
}

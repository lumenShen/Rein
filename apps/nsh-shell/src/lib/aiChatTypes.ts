// 对话页与历史页共用的消息视图模型（纯类型，不 import `nsh`）。
//
// 形状按 AI-Bulter 的 ConversationNode 精简而来：只保留壳渲染、过程摘要与
// 历史合成需要读的字段，协议细节（run_id / grant_id 等）在宿主适配层消化。

import type { IconName } from "../icons";

export type AiMessageRole = "user" | "assistant" | "system";

/** 消息里的一段内容，与线上 `MessagePartDto` 一一对应，只留渲染需要的字段。 */
export type AiPart =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "step";
      readonly title: string;
      readonly tool: string;
      readonly status: "running" | "completed" | "failed";
    }
  | {
      readonly kind: "approval";
      readonly name: string;
      readonly risk: "read_only" | "writes_own_data" | "destructive";
      readonly state: "pending" | "granted" | "denied" | "expired";
    }
  | { readonly kind: "card"; readonly title: string; readonly body: string; readonly route?: string }
  | { readonly kind: "attachment"; readonly name: string; readonly size: number };

export type AiAttachmentKind = "image" | "video" | "file";

/** 一条消息携带的附件（输入框草稿、已发送消息共用）。 */
export interface AiAttachment {
  readonly id: string;
  readonly name: string;
  readonly kind: AiAttachmentKind;
  readonly mime: string;
  readonly size: number;
  readonly previewUrl?: string | null;
  readonly width?: number;
  readonly height?: number;
}

/** 消息生命周期状态（对齐 AI-Bulter 的 streaming / final / error / interrupted）。 */
export type AiMessageStatus = "streaming" | "final" | "error" | "interrupted" | "stopped";

/** 思考 / 工具过程摘要（摘要行与「查看过程」抽屉共用）。 */
export type SummaryBehavior = "思考" | "读与写" | "用其他工具" | "使用连接器" | "输出文本";

export type ProcessToolStatus =
  | "running"
  | "awaiting_approval"
  | "success"
  | "failed"
  | "canceled"
  | "killed";

export interface ProcessToolDetail {
  readonly toolCallId?: string;
  readonly name?: string;
  readonly serverId?: string | null;
  readonly intent?: string | null;
  readonly args?: unknown;
  readonly result?: unknown;
  readonly status?: ProcessToolStatus;
  readonly errorMessage?: string | null;
}

export interface SummaryDetail {
  readonly thinking?: string;
  readonly mainContent?: string;
  readonly toolCalling?: ProcessToolDetail;
}

export interface SummaryItem {
  readonly id: string;
  readonly roundId: string;
  readonly text: string;
  readonly behavior: SummaryBehavior;
  readonly intent?: string | null;
  readonly icon?: string | null;
  readonly source: "thinking_summary" | "toolCalling" | "assistant_text" | "feature_card";
  readonly detail?: SummaryDetail;
  readonly createdAt: number;
}

/** 历史轮次里的一个过程归档（「查看过程」按轮次切换）。 */
export interface ProcessRoundArchive {
  readonly roundId: string;
  readonly roundIndex: number;
  readonly userPrompt: string;
  readonly isStreaming: boolean;
  readonly items: readonly SummaryItem[];
}

export interface AiMessageView {
  readonly id: string;
  readonly role: AiMessageRole;
  /** 纯文本投影。`parts` 存在时以它为准——两者是同一份内容的不同粒度。 */
  readonly text: string;
  /** 结构化内容；为空表示"这条消息只有一句话"。 */
  readonly parts?: readonly AiPart[];
  /** 用户消息携带的附件（图片在前、文件在后）。 */
  readonly attachments?: readonly AiAttachment[];
  readonly state?: AiMessageStatus;
  readonly status?: AiMessageStatus;
  /** 生成中（流式）标记。 */
  readonly streaming?: boolean;
  /** 被停止 / 中断。 */
  readonly stopped?: boolean;
  /** 跳回原文时的高亮态。 */
  readonly highlighted?: boolean;
  readonly reasoning?: string;
  readonly error?: string | null;
  readonly origin?: "edited_copy" | "regenerated" | "copied" | null;
  readonly timeLabel: string;
  /** 日期分隔文案（如「今天」「昨天」「12月2日 周二」）；相邻消息不同才插入分隔 */
  readonly dayLabel?: string;
  /** 消息创建时间（毫秒）；历史排序与话题分段标签使用。 */
  readonly createdAt?: number;
  readonly conversationId?: string;
  readonly conversationTitle?: string;
}

/** 过程摘要图标名（映射到壳的矢量图标集）。 */
export type SummaryIconName = IconName;

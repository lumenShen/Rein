// 附件展示与 prompt 组装纯函数（不 import `nsh`）。

import type { AttachmentKind, ConversationAttachment } from "./chatDomain.ts";
import { sortAttachments } from "./composerModel.ts";

export const MAX_ATTACHMENT_COUNT = 10;
export const MAX_SINGLE_ATTACHMENT_CHARS = 120_000;
export const MAX_ATTACHMENT_TOTAL_CHARS = 400_000;
export const ATTACHMENT_ONLY_DISPLAY_CONTENT = "请阅读以下附件内容。";

export interface AttachmentTileItem {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "video" | "file";
  readonly sizeBytes?: number;
  readonly previewUrl?: string | null;
  readonly pending?: boolean;
}

export function attachmentKindForTile(kind: string | null | undefined): "image" | "video" | "file" {
  if (kind === "image") return "image";
  if (kind === "video") return "video";
  return "file";
}

export function conversationAttachmentToTile(
  attachment: ConversationAttachment,
  index: number,
  options?: { readonly pending?: boolean },
): AttachmentTileItem {
  return {
    id: attachment.draftId ?? `${attachment.name}_${index}`,
    name: attachment.name,
    kind: attachmentKindForTile(attachment.kind),
    previewUrl: attachment.previewUrl ?? null,
    pending: options?.pending ?? false,
  };
}

export function composerAttachmentToConversation(item: {
  readonly id: string;
  readonly name: string;
  readonly kind: "image" | "video" | "file";
  readonly mime?: string;
  readonly text?: string;
  readonly previewUrl?: string | null;
  readonly sourcePath?: string | null;
}): ConversationAttachment {
  const kind: AttachmentKind =
    item.kind === "image" ? "image" : item.kind === "video" ? "video" : "text";
  return {
    name: item.name,
    text: item.text ?? "",
    kind,
    mimeType: item.mime ?? null,
    previewUrl: item.previewUrl ?? null,
    sourcePath: item.sourcePath ?? null,
    draftId: item.id,
  };
}

export function sortConversationAttachments(
  attachments: readonly ConversationAttachment[],
): ConversationAttachment[] {
  return sortAttachments(attachments, (item) => (item.kind === "image" ? "image" : item.kind));
}

/**
 * 把附件正文拼进发送给后端 Run 的 prompt（图片由壳本地预览与节点附件展示；
 * Rein `createRun` 只收 prompt 字符串，因此文本正文内联注入，单附件截断 120,000 字、
 * 总文本 400,000 字，超出部分不静默丢失计数——附带截断说明）。
 */
export function buildPromptWithAttachments(
  userText: string,
  attachments: readonly ConversationAttachment[],
): string {
  const trimmed = userText.trim();
  let budget = MAX_ATTACHMENT_TOTAL_CHARS;
  const blocks: string[] = [];
  for (const attachment of sortConversationAttachments(attachments)) {
    const text = (attachment.text ?? "").trim();
    if (!text || budget <= 0) continue;
    const cap = Math.min(MAX_SINGLE_ATTACHMENT_CHARS, budget);
    const slice = Array.from(text).slice(0, cap).join("");
    budget -= slice.length;
    const truncatedNote = slice.length < Array.from(text).length ? "\n（附件正文过长，已截断）" : "";
    blocks.push(`<attachment name="${attachment.name}">\n${slice}${truncatedNote}\n</attachment>`);
  }
  if (blocks.length === 0) return trimmed;
  const header = trimmed.length > 0 ? trimmed : ATTACHMENT_ONLY_DISPLAY_CONTENT;
  return `${header}\n\n${blocks.join("\n\n")}`;
}

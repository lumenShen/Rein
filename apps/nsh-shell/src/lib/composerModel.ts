// 输入框富文本（提及 token）与附件模型（1:1 复刻自 AI-Bulter
// `features/chat/composer_editor.tsx` + `attachment_model.ts` + `chat_composer.tsx` 常量）。
//
// 纯逻辑模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// 富文本约定与 AI-Bulter 一致：
// - 只承认「纯文本 + 提及 token」两种段；不支持任意富文本格式；
// - 提及是原子段（序列化为 `@文件名`），整块删除；
// - 附件按「图片在前、文件在后」稳定排序；同名附件自动追加 ` (2)`、` (3)`，
//   扩展名保持在最后。

export type ComposerSegment =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "mention"; readonly attachmentId: string; readonly label: string };

export interface ComposerDocument {
  readonly segments: readonly ComposerSegment[];
  /** 与可见文本完全一致（提及渲染为 `@文件名`），用于展示、飞行与发送。 */
  readonly text: string;
}

/** AI-Bulter `chat_composer.tsx` 的布局与动效常量（原文数值）。 */
export const COMPOSER_LAYOUT = {
  maxAttachmentCount: 10,
  /** 文本域单行基准高度（px），与 44px 圆钮严格等高居中。 */
  textareaMinHeight: 44,
  /** 底栏与上方文本域的垂直间距（px）。 */
  rowGap: 2,
  /** 收起态单行胶囊高度（px）：44 + 上下 6 内边距。 */
  collapsedHeight: 56,
  /** 展开/收起、附件增减与多行输入共用同一节奏（ms）。 */
  heightTransitionMs: 600,
  /** 收起态输入层水平平移（px），让光标落在「＋」按钮右侧。 */
  collapsedTextareaOffsetX: 42,
  /** 收起态右边缘裁剪量（px），停在右侧发送钮左侧。 */
  collapsedTextareaClipRight: 88,
  /** 展开态上移量（px）：底栏 44 + 行间距 2。 */
  expandedTextareaOffsetY: -46,
  /** 编辑区文本内容相对根节点的内边距（px）。 */
  textareaPadX: 4,
  textareaPadY: 10,
  /** 用户气泡内边距（px），用于把飞行文字对齐到气泡文字位置。 */
  bubblePadX: 16,
  bubblePadY: 10,
  /** 胶囊圆角与用户气泡圆角。 */
  capsuleRadius: 28,
  userBubbleRadius: "22px 22px 8px 22px",
  assistantCardRadius: "20px",
  /** 收起态「＋」/发送钮直径与展开态按钮直径（px）。 */
  circleButton: 44,
} as const;

/** 话题防抖窗口：相邻用户提示间隔达到 20 分钟即视为非连续对话。 */
export const TOPIC_CONTINUITY_GAP_MS = 20 * 60 * 1000;

export const EMPTY_DOCUMENT: ComposerDocument = { segments: [], text: "" };

export function segmentsToText(segments: readonly ComposerSegment[]): string {
  return segments
    .map((segment) => (segment.type === "text" ? segment.text : `@${segment.label}`))
    .join("");
}

export function mergeTextSegments(segments: readonly ComposerSegment[]): ComposerSegment[] {
  const merged: ComposerSegment[] = [];
  for (const segment of segments) {
    if (segment.type === "text" && segment.text === "") {
      continue;
    }
    const previous = merged[merged.length - 1];
    if (segment.type === "text" && previous?.type === "text") {
      merged[merged.length - 1] = { type: "text", text: previous.text + segment.text };
    } else {
      merged.push(segment);
    }
  }
  return merged;
}

export function docFromSegments(segments: readonly ComposerSegment[]): ComposerDocument {
  const merged = mergeTextSegments(segments);
  return { segments: merged, text: segmentsToText(merged) };
}

/** 纯文本文档（外部受控草稿回填时用）。 */
export function docFromText(text: string): ComposerDocument {
  return text.length > 0 ? { segments: [{ type: "text", text }], text } : EMPTY_DOCUMENT;
}

/**
 * 在光标处插入提及 token（AI-Bulter `insert_mention` 的纯文本版）：
 * - 前文不是空白时补一个前导空格；
 * - 后文不是空白时补一个尾随空格（避免双空格）；
 * - 提及后光标落在尾随空格之后。
 *
 * 纯文本版把插入点落到文档末尾（与输入条「提及 chip 在前、正文输入在后」的
 * 呈现一致），其余间距规则与 AI-Bulter 完全相同。
 */
export function insertMention(
  document: ComposerDocument,
  attachmentId: string,
  label: string,
): ComposerDocument {
  const segments = [...document.segments];
  const text = document.text;
  let prefix = "";
  if (text.length > 0 && !/\s$/.test(text)) {
    prefix = " ";
  }
  const tail = segments[segments.length - 1];
  if (prefix.length > 0 && tail !== undefined && tail.type === "text") {
    segments[segments.length - 1] = { type: "text", text: tail.text + prefix };
  } else if (prefix.length > 0) {
    segments.push({ type: "text", text: prefix });
  }
  segments.push({ type: "mention", attachmentId, label });
  segments.push({ type: "text", text: " " });
  return docFromSegments(segments);
}

/** 移除某个附件对应的全部提及（附件被删时调用）。 */
export function removeMentions(
  document: ComposerDocument,
  attachmentId: string,
): ComposerDocument {
  const segments = document.segments.filter(
    (segment) => !(segment.type === "mention" && segment.attachmentId === attachmentId),
  );
  return docFromSegments(segments);
}

/**
 * 退格删除最后一个提及（光标前没有正文时调用）：
 * 删掉最后一个 mention 段，并把紧跟其后由插入时补出的占位空格一起收掉。
 */
export function deleteLastMention(document: ComposerDocument): ComposerDocument {
  const segments = [...document.segments];
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment.type !== "mention") continue;
    segments.splice(index, 1);
    const next = segments[index];
    if (next !== undefined && next.type === "text" && next.text.startsWith(" ")) {
      segments[index] = { type: "text", text: next.text.slice(1) };
    }
    return docFromSegments(segments);
  }
  return document;
}

/** 更新尾部文本段（输入框 onChange）。 */
export function setDocumentText(
  document: ComposerDocument,
  text: string,
): ComposerDocument {
  // 只用纯文本正文：若存在 mention 段，正文始终接在最后。
  const mentions = document.segments.filter(
    (segment): segment is Extract<ComposerSegment, { type: "mention" }> =>
      segment.type === "mention",
  );
  if (mentions.length === 0) {
    return docFromText(text);
  }
  // 正文输入区绑定在「移除所有文本段后的拼接文本」上；重建文档时保留提及顺序。
  return docFromSegments([
    ...mentions,
    ...(text.length > 0 ? [{ type: "text" as const, text }] : []),
  ]);
}

/** 取文档里的纯正文（不含提及占位与相邻空格），供输入框绑定。 */
export function documentBodyText(document: ComposerDocument): string {
  let body = "";
  let seenMention = false;
  for (const segment of document.segments) {
    if (segment.type === "mention") {
      seenMention = true;
      continue;
    }
    if (!seenMention) continue;
    body += segment.text;
  }
  if (!seenMention) return document.text;
  // 去掉插入提及时补出的尾随占位空格（只去掉紧邻 mention 的一个）。
  return body.replace(/^ /, "");
}

export function documentMentions(
  document: ComposerDocument,
): readonly Extract<ComposerSegment, { type: "mention" }>[] {
  return document.segments.filter(
    (segment): segment is Extract<ComposerSegment, { type: "mention" }> =>
      segment.type === "mention",
  );
}

/* ───────── 附件模型（1:1 复刻 AI-Bulter `attachment_model.ts`） ───────── */

export interface AttachmentDisplayLike {
  readonly name: string;
  readonly kind?: string | null;
  readonly mime?: string | null;
  readonly size?: number;
  readonly previewUrl?: string | null;
}

/** 只有独立图片附件进入「图片」组；视频与文档都按文件展示。 */
export function isImageAttachment(
  attachment: Pick<AttachmentDisplayLike, "kind">,
): boolean {
  return attachment.kind === "image";
}

/**
 * 规范展示/发送顺序：图片在前、文件在后，组内保持原顺序（稳定排序）。
 * 输入框、发送 payload、消息气泡和飞行目标都走这里。
 */
export function sortAttachments<T>(
  items: readonly T[],
  kindOf: (item: T) => string | null | undefined = (item) =>
    (item as { kind?: string | null }).kind,
): T[] {
  return items
    .map((item, index) => ({ item, index, rank: kindOf(item) === "image" ? 0 : 1 }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ item }) => item);
}

/** 同名附件自动追加 ` (2)`、` (3)`，扩展名保持在最后。 */
export function uniqueAttachmentName(
  desired: string,
  existing: readonly string[],
): string {
  const trimmed = desired.trim() || "未命名附件";
  if (!existing.includes(trimmed)) {
    return trimmed;
  }
  const dot = trimmed.lastIndexOf(".");
  const hasExtension = dot > 0 && dot < trimmed.length - 1;
  const stem = hasExtension ? trimmed.slice(0, dot) : trimmed;
  const extension = hasExtension ? trimmed.slice(dot) : "";
  let counter = 2;
  while (existing.includes(`${stem} (${counter})${extension}`)) {
    counter += 1;
  }
  return `${stem} (${counter})${extension}`;
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "bmp", "svg"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "webm", "mkv", "avi", "m4v"]);

export function readExtension(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

export function inferAttachmentKind(
  mime: string | null | undefined,
  name: string,
): "image" | "video" | "file" {
  const lowerMime = (mime ?? "").toLowerCase();
  if (lowerMime.startsWith("image/")) return "image";
  if (lowerMime.startsWith("video/")) return "video";
  const ext = readExtension(name);
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  return "file";
}

/** 粘贴图片的通用文件名（`image.png` / `blob:` 这类）替换成「粘贴的图片 N」。 */
export function desiredPasteName(
  file: { readonly name?: string; readonly type?: string },
  hint: "image" | "file",
  counter: number,
): string {
  const original = (file.name ?? "").trim();
  const isGenericImage =
    hint === "image" && (!original || /^(image|blob)(\.\w+)?$/i.test(original));
  if (isGenericImage) {
    const extension =
      readExtension(original) ||
      (file.type ?? "").split("/")[1]?.replace("jpeg", "jpg") ||
      "png";
    return `粘贴的图片${counter}.${extension}`;
  }
  return original || (hint === "image" ? "粘贴的图片.png" : "粘贴的文件");
}

/** 发送给模型的附件说明（多行 `[图片附件: name (mime, size)]`）。 */
export function formatAttachmentSummary(
  attachments: readonly Pick<AttachmentDisplayLike, "name" | "kind" | "mime" | "size">[],
): string {
  return attachments
    .map((item) => {
      const size = item.size ?? 0;
      const sizeLabel =
        size >= 1024 * 1024
          ? `${(size / (1024 * 1024)).toFixed(1)} MB`
          : size >= 1024
            ? `${Math.max(1, Math.round(size / 1024))} KB`
            : `${size} B`;
      const kindLabel =
        item.kind === "image" ? "图片" : item.kind === "video" ? "视频" : "文件";
      return `[${kindLabel}附件: ${item.name} (${item.mime ?? "application/octet-stream"}, ${sizeLabel})]`;
    })
    .join("\n");
}

/**
 * 在光标前后文本处插入提及 token（AI-Bulter `insert_mention` 的精确空格规则）：
 * - 前文非空且不是空白结尾时补 `" "`；
 * - 后文（包括文末）非空白开头时补 `" "`（文末也补一个空格，与原版一致）；
 * - 返回插入后的纯文本与光标位置（紧跟尾随空格之后）。
 */
export function insertMentionIntoText(
  text: string,
  caret: number,
  label: string,
): { readonly text: string; readonly caret: number } {
  const clamped = Math.max(0, Math.min(text.length, Math.floor(caret)));
  const before = text.slice(0, clamped);
  const after = text.slice(clamped);
  const prefix = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const suffix = after.length === 0 || !/^\s/.test(after) ? " " : "";
  const inserted = `${prefix}@${label}${suffix}`;
  return {
    text: `${before}${inserted}${after}`,
    caret: before.length + inserted.length,
  };
}

/** 移除指定 mention 段（删除附件卡时调用，同时收掉紧邻的一个尾随占位空格）。 */
export function removeMentionById(
  document: ComposerDocument,
  attachmentId: string,
): ComposerDocument {
  const working: ComposerSegment[] = document.segments.map((s) => ({ ...s }));
  const out: ComposerSegment[] = [];
  for (let i = 0; i < working.length; i += 1) {
    const segment = working[i];
    if (segment.type === "mention" && segment.attachmentId === attachmentId) {
      const next = working[i + 1];
      if (next && next.type === "text" && next.text.startsWith(" ")) {
        working[i + 1] = { type: "text", text: next.text.slice(1) };
      }
      continue;
    }
    out.push(segment);
  }
  return docFromSegments(out);
}

/** 在已有文本后追加一个附件同名时的命名（保持与 uniqueAttachmentName 一致）。 */
export function uniqueNamesFor(
  desiredNames: readonly string[],
  existing: readonly string[],
): string[] {
  const names = [...existing];
  const result: string[] = [];
  for (const desired of desiredNames) {
    const name = uniqueAttachmentName(desired, names);
    names.push(name);
    result.push(name);
  }
  return result;
}

/** 某条输入是否应展开为两行输入态（聚焦、有模型菜单、或有内容）。 */
export function isComposerExpanded(input: {
  readonly focused: boolean;
  readonly modelMenuOpen?: boolean;
  readonly hasText: boolean;
  readonly attachmentCount: number;
}): boolean {
  return (
    input.focused ||
    input.modelMenuOpen === true ||
    input.hasText ||
    input.attachmentCount > 0
  );
}

/** 根容器目标高度（px）：展开态 = 收起高度 + 行间距 + 编辑层高度。 */
export function composerHeight(input: {
  readonly expanded: boolean;
  readonly editorLayerHeight: number;
}): number {
  const base = COMPOSER_LAYOUT.collapsedHeight;
  if (!input.expanded) return base;
  const layer = Math.max(
    COMPOSER_LAYOUT.textareaMinHeight,
    Math.ceil(input.editorLayerHeight),
  );
  return base + COMPOSER_LAYOUT.rowGap + layer;
}

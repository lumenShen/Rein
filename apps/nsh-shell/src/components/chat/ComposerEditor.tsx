// 对话输入框富文本编辑区（1:1 复刻 AI-Bulter `features/chat/composer_editor.tsx`）。
//
// - `RichEditor` + `mention` 原子节点；
// - `insertEditorMention`：按光标前后纯文本是否空白决定补空格（文末也补一个尾随空格），
//   插入后光标停在尾随空格之后；
// - `onPasteFiles`：透传 `RichEditorFile.data` 真实字节与 `uris`，不再丢字节只报名字。

import { View } from "nsh";
import type { JSX } from "nsh";
import { RichEditor, starterSchema, withMention } from "nsh/base";
import type { RichEditorSession, RichNodeJSON } from "nsh/base";
import { palette } from "../../theme";
import { COMPOSER_LAYOUT } from "../../lib/composerModel";
import type { PastedFileLike } from "../../view";

export interface ComposerEditorProps {
  readonly session: RichEditorSession;
  readonly placeholder: string;
  readonly narrow: boolean;
  readonly focused: boolean;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
  readonly onPasteFiles?: (files: readonly PastedFileLike[], uris: readonly string[]) => void;
  readonly onContentSizeChange?: (height: number) => void;
  readonly testID?: string;
}

export function createComposerSchema() {
  return withMention(starterSchema(), { name: "mention", char: "@" });
}

/** 把 ProseMirror 文档 JSON 序列化成纯文本（mention → `@label`，段落之间 `\n`）。 */
export function editorDocToText(doc: RichNodeJSON | null | undefined): string {
  if (!doc) return "";
  if (doc.type === "text") return doc.text ?? "";
  if (doc.type === "mention") {
    const label = typeof doc.attrs?.label === "string" ? doc.attrs.label : "";
    return `@${label}`;
  }
  if (doc.type === "hardBreak") return "\n";
  const children = doc.content ?? [];
  if (doc.type === "doc") {
    return children.map((child) => editorDocToText(child)).join("\n");
  }
  return children.map((child) => editorDocToText(child)).join("");
}

/** 计算 PM `pos` 光标位置前后各自的纯文本（用于 mention 空格规则）。 */
export function plainTextAroundPos(
  doc: RichNodeJSON | null | undefined,
  pos: number,
): { before: string; after: string } {
  if (!doc) return { before: "", after: "" };
  let cursor = 1; // doc 内部第一段起点为 PM pos 1
  let before = "";
  let after = "";
  const walk = (node: RichNodeJSON, isTop: boolean): void => {
    if (node.type === "text") {
      const text = node.text ?? "";
      if (pos <= cursor) after += text;
      else if (pos >= cursor + text.length) before += text;
      else {
        const local = pos - cursor;
        before += text.slice(0, local);
        after += text.slice(local);
      }
      cursor += text.length;
      return;
    }
    if (node.type === "mention") {
      const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
      const token = `@${label}`;
      // mention 是原子节点，PM 占位 nodeSize = 1
      if (pos <= cursor) after += token;
      else before += token;
      cursor += 1;
      return;
    }
    if (node.type === "hardBreak") {
      if (pos <= cursor) after += "\n";
      else before += "\n";
      cursor += 1;
      return;
    }
    const children = node.content ?? [];
    if (isTop) cursor = 0;
    children.forEach((child, index) => {
      if (isTop && index > 0) {
        if (pos <= cursor) after += "\n";
        else before += "\n";
        cursor += 1;
      }
      walk(child, false);
    });
    if (isTop) cursor = 1;
  };
  walk(doc, true);
  return { before, after };
}

export function collectEditorMentionIds(doc: RichNodeJSON | null | undefined): string[] {
  if (!doc) return [];
  const ids: string[] = [];
  if (doc.type === "mention") {
    const id = typeof doc.attrs?.id === "string" ? doc.attrs.id : "";
    if (id) ids.push(id);
  }
  for (const child of doc.content ?? []) {
    ids.push(...collectEditorMentionIds(child));
  }
  return ids;
}

/** 移除指定 id 的 mention 节点，同时收掉紧跟它的一个占位空格。 */
export function removeEditorMention(
  doc: RichNodeJSON,
  attachmentId: string,
): { readonly doc: RichNodeJSON; readonly removed: boolean } {
  let removed = false;
  const walk = (node: RichNodeJSON): RichNodeJSON => {
    if (!node.content) {
      if (node.type === "mention" && node.attrs?.id === attachmentId) {
        removed = true;
        return { type: "paragraph", content: [] };
      }
      return node;
    }
    const content: RichNodeJSON[] = [];
    let skipSpaceOnce = false;
    for (const child of node.content) {
      if (child.type === "mention" && child.attrs?.id === attachmentId) {
        removed = true;
        skipSpaceOnce = true;
        continue;
      }
      const next = walk(child);
      if (skipSpaceOnce && next.type === "text" && (next.text ?? "").startsWith(" ")) {
        const trimmed = (next.text ?? "").slice(1);
        skipSpaceOnce = false;
        if (trimmed.length > 0) content.push({ ...next, text: trimmed });
        continue;
      }
      skipSpaceOnce = false;
      content.push(next);
    }
    return { ...node, content };
  };
  const next = walk(doc);
  return { doc: next, removed };
}

export function isEditorEmpty(session: RichEditorSession): boolean {
  try {
    return session.isEmpty;
  } catch {
    return editorDocToText(session.doc).trim().length === 0;
  }
}

/** 按 AI-Bulter `insert_mention` 空格规则在光标处插入 mention。 */
export function insertEditorMention(
  session: RichEditorSession,
  attachmentId: string,
  label: string,
): void {
  const head = session.selection?.head;
  const pos = typeof head === "number" ? head : undefined;
  const { before, after } = pos !== undefined ? plainTextAroundPos(session.doc, pos) : { before: "x", after: "" };
  const prefix = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const suffix = after.length === 0 || !/^\s/.test(after) ? " " : "";
  const fragment: RichNodeJSON[] = [
    ...(prefix ? [{ type: "text", text: prefix }] : []),
    {
      type: "mention",
      attrs: { id: attachmentId, label, mentionSuggestionChar: "@" },
    },
    ...(suffix ? [{ type: "text", text: suffix }] : []),
  ];
  session.insertContent(fragment, "json");
}

export function ComposerEditor(props: ComposerEditorProps): JSX.Element {
  const c = () => palette();

  const styles = () => ({
    root: {
      flexGrow: 1,
      minWidth: 0,
      paddingLeft: COMPOSER_LAYOUT.textareaPadX,
      paddingRight: COMPOSER_LAYOUT.textareaPadX,
      paddingTop: COMPOSER_LAYOUT.textareaPadY,
      paddingBottom: COMPOSER_LAYOUT.textareaPadY,
    },
    content: {
      color: c().label1,
      fontSize: 15,
      lineHeight: 24,
    },
    caret: { backgroundColor: c().accent },
    placeholder: { color: "rgba(27, 29, 34, 0.55)" },
    nodes: {
      paragraph: { marginTop: 0, marginBottom: 0 },
      mention: {
        color: c().accentText,
        backgroundColor: c().accentSoft,
        borderRadius: 6,
        paddingLeft: 4,
        paddingRight: 4,
        fontWeight: 500,
      },
    },
  });

  return (
    <View
      style={{
        minWidth: 0,
        width: "100%",
        flexGrow: 1,
      }}
    >
      <RichEditor
        testID={props.testID ?? "composer-editor"}
        editor={props.session}
        placeholder={props.placeholder}
        accessibilityLabel="给 AI 发消息"
        plugins={["starter"]}
        styles={styles()}
        autoCorrect={false}
        onFocus={() => props.onFocus()}
        onBlur={() => props.onBlur()}
        onContentSizeChange={(event) => props.onContentSizeChange?.(event.contentSize.height)}
        onPasteFiles={(event) => {
          if (!props.onPasteFiles) return;
          const files: PastedFileLike[] = [
            ...event.paste.files.map((file) => ({
              name: file.name,
              type: file.mime,
              size: file.data ? file.data.byteLength : 0,
              data: file.data,
            })),
            ...event.paste.tooLarge.map((file) => ({
              name: file.name,
              type: file.mime,
              size: file.size,
              status: "tooLarge" as const,
            })),
          ];
          props.onPasteFiles(files, event.paste.uris ?? []);
        }}
      />
    </View>
  );
}

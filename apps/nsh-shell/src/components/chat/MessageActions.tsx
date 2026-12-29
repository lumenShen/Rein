// 消息上下文菜单与编辑/删除弹窗（1:1 复刻 AI-Bulter `features/chat/message_actions.tsx`）。
//
// - 菜单项：查看过程（仅 AI）/ 复制 / 编辑 / 重新生成（仅 AI）/ 分隔 / 删除（danger）；
// - 生成中或本条流式中锁定编辑、重新生成与删除，底部提示；
// - 编辑保存为复制子树新支线（不调 AI），成功后 toast 提示在「分支结构」查看；
// - 删除确认显示该节点后续子树消息数量。

import { Clipboard, Text, View, signal } from "nsh";
import type { JSX } from "nsh";
import { Input, Menu, MenuItem, MenuSeparator } from "nsh/base";
import type { ChatModelSelection, ConversationNode } from "../../lib/chatDomain.ts";
import { collectSubtreeIds } from "../../lib/branch.ts";
import { focusRing, palette } from "../../theme";
import { Icon } from "../Icon";
import type { IconName } from "../../icons";
import { FloatingSheet } from "../FloatingSheet";

export interface MessageActionsProps {
  readonly node: ConversationNode;
  readonly is_menu_open: boolean;
  readonly on_menu_open_change: (open: boolean) => void;
  readonly is_generating: boolean;
  readonly model_selection: ChatModelSelection;
  readonly on_view_process?: () => void;
  readonly nodes?: readonly ConversationNode[];
  readonly on_edit?: (node_id: string, content: string) => Promise<boolean>;
  readonly on_delete?: (node_id: string) => Promise<boolean>;
  readonly on_regenerate?: (
    assistant_node_id: string,
    model_selection: ChatModelSelection,
  ) => Promise<void> | void;
  /** 气泡本体（作为 Menu trigger）。 */
  readonly trigger: JSX.Element;
  readonly onNotify?: (message: string) => void;
  readonly narrow?: boolean;
}

function collectCopyableText(node: ConversationNode): string {
  const textBlocks = (node.blocks ?? [])
    .filter((b): b is Extract<typeof b, { kind: "text" }> => b.kind === "text")
    .map((b) => b.content.trim())
    .filter(Boolean);
  if (textBlocks.length > 0) return textBlocks.join("\n\n");
  return node.content;
}

function countDescendants(nodes: readonly ConversationNode[], rootId: string): number {
  return Math.max(0, collectSubtreeIds([...nodes], rootId).length - 1);
}

export function MessageActions(props: MessageActionsProps): JSX.Element {
  const c = () => palette();
  const editOpen = signal(false);
  const deleteOpen = signal(false);
  const draft = signal(props.node.content);
  const saving = signal(false);
  const deleting = signal(false);

  const node = () => props.node;
  const isLocked = () => props.is_generating || node().status === "streaming";
  const isAssistant = () => node().role === "assistant";
  const copyableText = () => collectCopyableText(node());
  const canCopy = () => copyableText().trim().length > 0;
  const descendants = () =>
    countDescendants(props.nodes ?? [], node().id);

  const handleCopy = async () => {
    try {
      await Clipboard.writeText(copyableText());
      props.onNotify?.("已复制");
    } catch {
      props.onNotify?.("复制失败，请手动选择文本复制");
    }
  };

  const handleEdit = async () => {
    const content = draft().trim();
    if (!content || content === node().content || saving()) {
      editOpen.set(false);
      return;
    }
    saving.set(true);
    try {
      const ok = (await props.on_edit?.(node().id, content)) ?? false;
      if (ok) {
        editOpen.set(false);
        props.onNotify?.("已保存为新支线，可在顶部「分支结构」查看原支线与复制出的内容");
      }
    } finally {
      saving.set(false);
    }
  };

  const handleDelete = async () => {
    if (deleting()) return;
    deleting.set(true);
    try {
      const ok = (await props.on_delete?.(node().id)) ?? false;
      if (ok) {
        deleteOpen.set(false);
        props.onNotify?.("已删除该消息及其后续内容");
      }
    } finally {
      deleting.set(false);
    }
  };

  const itemRow = (
    icon: IconName,
    label: string,
    onSelect: () => void,
    options?: { disabled?: boolean; destructive?: boolean },
  ) => {
    const color = options?.destructive ? c().dangerText : c().label1;
    return (
      <MenuItem
        disabled={options?.disabled === true}
        destructive={options?.destructive === true}
        onSelect={onSelect}
        class="flex-row items-center"
        style={{
          minHeight: 36,
          paddingLeft: 10,
          paddingRight: 12,
          borderRadius: 8,
          gap: 10,
          opacity: options?.disabled ? 0.4 : 1,
        }}
        hoverStyle={{ backgroundColor: c().fill2 }}
      >
        <Icon name={icon} size={15} color={options?.destructive ? c().dangerText : c().label2} />
        <Text style={{ fontSize: 13, color }}>{label}</Text>
      </MenuItem>
    );
  };

  return (
    <>
      <Menu
        open={props.is_menu_open}
        onOpenChange={(event) => props.on_menu_open_change(event.open)}
        placement="bottom"
        align={node().role === "user" ? "end" : "start"}
        offset={4}
        trigger={props.trigger}
        popupStyle={{
          minWidth: 184,
          padding: 6,
          borderRadius: 14,
          backgroundColor: c().sheetBg,
          boxShadow: c().composerShadow,
          borderWidth: 1,
          borderColor: c().separator,
        }}
      >
        <View class="flex-col" style={{ gap: 2 }}>
          {isAssistant() && props.on_view_process
            ? itemRow("layers", "查看过程", () => props.on_view_process?.())
            : null}
          {itemRow("copy", "复制", () => void handleCopy(), { disabled: !canCopy() })}
          {itemRow("edit", "编辑", () => {
            draft.set(node().content);
            editOpen.set(true);
          }, { disabled: isLocked() })}
          {isAssistant()
            ? itemRow("refresh", "重新生成", () => {
                void props.on_regenerate?.(node().id, props.model_selection);
              }, { disabled: isLocked() })
            : null}
          <MenuSeparator
            style={{ height: 1, backgroundColor: c().separator, marginTop: 4, marginBottom: 4 }}
          />
          {itemRow("trash", "删除", () => deleteOpen.set(true), {
            disabled: isLocked(),
            destructive: true,
          })}
          <If when={isLocked()}>
            <Text style={{ fontSize: 11, color: c().label3, paddingLeft: 10, paddingTop: 4, paddingBottom: 4 }}>
              生成中，编辑、重新生成与删除暂不可用
            </Text>
          </If>
        </View>
      </Menu>

      {/* 编辑弹窗 */}
      <FloatingSheet
        open={editOpen()}
        narrow={props.narrow === true}
        title="编辑消息"
        subtitle="保存后将复制该节点之后的内容形成一条新支线，原支线完整保留；新支线停在修改后的这条消息上。"
        desktopMaxWidth={520}
        showGrabber={false}
        onClose={() => editOpen.set(false)}
      >
        <View class="flex-col" style={{ gap: 14, paddingLeft: 16, paddingRight: 16, paddingBottom: 18 }}>
          <Input
            value={draft()}
            onChange={(event) => draft.set(event.value)}
            multiline
            autoFocus
            placeholder="输入消息内容"
            style={{
              minHeight: 148,
              padding: 12,
              borderRadius: 12,
              backgroundColor: c().fill2,
              color: c().label1,
              fontSize: 14,
              lineHeight: 22,
            }}
          />
          <View class="flex-row justify-end" style={{ gap: 8 }}>
            <View
              role="button"
              onPress={() => editOpen.set(false)}
              style={{ height: 36, paddingLeft: 14, paddingRight: 14, borderRadius: 18, backgroundColor: c().fill2, justifyContent: "center" }}
              focusVisibleStyle={focusRing()}
            >
              <Text style={{ fontSize: 13, color: c().label1 }}>取消</Text>
            </View>
            <View
              role="button" focusVisibleStyle={focusRing()}
              onPress={() => void handleEdit()}
              style={{
                height: 36,
                paddingLeft: 16,
                paddingRight: 16,
                borderRadius: 18,
                backgroundColor: c().accent,
                justifyContent: "center",
                opacity: saving() ? 0.5 : 1,
              }}
            >
              <Text style={{ fontSize: 13, color: c().accentContrast, fontWeight: "500" }}>
                {saving() ? "保存中…" : "保存为新支线"}
              </Text>
            </View>
          </View>
        </View>
      </FloatingSheet>

      {/* 删除确认弹窗 */}
      <FloatingSheet
        open={deleteOpen()}
        narrow={props.narrow === true}
        title="删除这条消息？"
        subtitle={
          descendants() > 0
            ? `将同时删除其后的 ${descendants()} 条分支内容。此操作不会删除后端已归档的原始记录之外的其它会话。`
            : "仅删除这一条消息节点，其它分支不受影响。"
        }
        desktopMaxWidth={420}
        showGrabber={false}
        onClose={() => deleteOpen.set(false)}
      >
        <View class="flex-row justify-end" style={{ gap: 8, paddingLeft: 16, paddingRight: 16, paddingBottom: 18 }}>
          <View
            role="button" focusVisibleStyle={focusRing()}
            onPress={() => deleteOpen.set(false)}
            style={{ height: 36, paddingLeft: 14, paddingRight: 14, borderRadius: 18, backgroundColor: c().fill2, justifyContent: "center" }}
          >
            <Text style={{ fontSize: 13, color: c().label1 }}>取消</Text>
          </View>
          <View
            role="button" focusVisibleStyle={focusRing()}
            onPress={() => void handleDelete()}
            style={{
              height: 36,
              paddingLeft: 16,
              paddingRight: 16,
              borderRadius: 18,
              backgroundColor: c().dangerSoft,
              justifyContent: "center",
              opacity: deleting() ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 13, color: c().dangerText, fontWeight: "500" }}>删除</Text>
          </View>
        </View>
      </FloatingSheet>
    </>
  );
}

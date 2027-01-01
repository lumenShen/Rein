// 消息上下文菜单与编辑/删除弹窗（1:1 复刻 AI-Bulter `features/chat/message_actions.tsx`）。
//
// - 菜单项：查看过程（仅 AI）/ 复制 / 编辑 / 重新生成（仅 AI）/ 分隔 / 删除（danger）；
// - 生成中或本条流式中锁定编辑、重新生成与删除，底部提示；
// - 编辑保存为复制子树新支线（不调 AI），成功后 toast 提示在「分支结构」查看；
// - 删除确认显示该节点后续子树消息数量。

import { Clipboard, Text, View, effect, signal, windowSize } from "nsh";
import type { JSX, ViewRef } from "nsh";
import { Input } from "nsh/base";
import type { ChatModelSelection, ConversationNode } from "../../lib/chatDomain.ts";
import { collectSubtreeIds } from "../../lib/branch.ts";
import { measureMotionRect } from "../../lib/containerMotionRuntime";
import { resolveMenuAnchor } from "../../lib/menuAnchor";
import { palette } from "../../theme";
import { IosButton, IosMenu, type Ios27MenuItem, type Ios27MenuSection } from "../../ui/ios27";
import { AlertDialog } from "../AlertDialog";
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

  const menuAnchor = signal<ReturnType<typeof resolveMenuAnchor> | null>(null);
  let triggerRef: ViewRef | undefined;
  const menuWidth = () =>
    Math.min(props.narrow === true ? 250 : 244, Math.max(180, windowSize().width - 16));

  const closeMenu = () => props.on_menu_open_change(false);

  // 打开时量一次消息气泡（触发键）的窗口矩形，换算出固定定位菜单锚点。
  effect(() => {
    if (!props.is_menu_open) return;
    menuAnchor.set(null);
    const target = triggerRef;
    if (target === undefined) return;
    void measureMotionRect(target).then((rect) => {
      if (rect === null || !props.is_menu_open) return;
      const size = windowSize();
      menuAnchor.set(
        resolveMenuAnchor(rect, {
          viewportWidth: size.width,
          viewportHeight: size.height,
          menuWidth: menuWidth(),
          estimatedHeight: 300,
          align: node().role === "user" ? "end" : "start",
        }),
      );
    });
  });

  const menuSections = (): readonly Ios27MenuSection[] => {
    const primary: Ios27MenuItem[] = [];
    if (isAssistant() && props.on_view_process) {
      primary.push({
        id: "process",
        label: "查看过程",
        icon: "layers",
        onPress: () => {
          closeMenu();
          props.on_view_process?.();
        },
      });
    }
    primary.push({
      id: "copy",
      label: "复制",
      icon: "copy",
      disabled: !canCopy(),
      onPress: () => {
        closeMenu();
        void handleCopy();
      },
    });
    primary.push({
      id: "edit",
      label: "编辑",
      icon: "edit",
      disabled: isLocked(),
      onPress: () => {
        closeMenu();
        draft.set(node().content);
        editOpen.set(true);
      },
    });
    if (isAssistant()) {
      primary.push({
        id: "regenerate",
        label: "重新生成",
        icon: "refresh",
        disabled: isLocked(),
        onPress: () => {
          closeMenu();
          void props.on_regenerate?.(node().id, props.model_selection);
        },
      });
    }
    const danger: Ios27MenuItem[] = [
      {
        id: "delete",
        label: "删除",
        icon: "trash",
        role: "destructive",
        disabled: isLocked(),
        onPress: () => {
          closeMenu();
          deleteOpen.set(true);
        },
      },
    ];
    return [{ items: primary }, { items: danger }];
  };

  return (
    <>
      <View
        ref={(node: ViewRef | null) => {
          triggerRef = node ?? undefined;
        }}
        style={{ width: "100%" }}
      >
        {props.trigger}
      </View>

      <IosMenu
        testID="message-actions-menu"
        fixed
        open={props.is_menu_open && menuAnchor() !== null}
        density={props.narrow === true ? "phone" : "desktop"}
        width={menuWidth()}
        anchorStyle={menuAnchor() ?? undefined}
        accessibilityLabel="消息操作菜单"
        footer={isLocked() ? "生成中，编辑、重新生成与删除暂不可用" : undefined}
        sections={menuSections()}
        onClose={closeMenu}
      />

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
            <IosButton
              label="取消"
              accessibilityLabel="取消编辑消息"
              size="medium"
              variant="bordered"
              onPress={() => editOpen.set(false)}
            />
            <IosButton
              label={saving() ? "保存中…" : "保存为新支线"}
              accessibilityLabel="保存为新支线"
              size="medium"
              variant="borderedProminent"
              disabled={saving()}
              onPress={() => void handleEdit()}
            />
          </View>
        </View>
      </FloatingSheet>

      {/* 删除确认弹窗：与全仓破坏性确认共用 IosAlert */}
      <AlertDialog
        open={deleteOpen()}
        narrow={props.narrow === true}
        title="删除这条消息？"
        message={
          descendants() > 0
            ? `将同时删除其后的 ${descendants()} 条分支内容。此操作不会删除后端已归档的原始记录之外的其它会话。`
            : "仅删除这一条消息节点，其它分支不受影响。"
        }
        testID="message-delete-dialog"
        onDismiss={() => deleteOpen.set(false)}
        actions={[
          {
            id: "cancel",
            label: "取消",
            tone: "default",
            disabled: deleting(),
            onPress: () => deleteOpen.set(false),
          },
          {
            id: "confirm",
            label: "删除",
            tone: "danger",
            disabled: deleting(),
            onPress: () => void handleDelete(),
          },
        ]}
      />
    </>
  );
}

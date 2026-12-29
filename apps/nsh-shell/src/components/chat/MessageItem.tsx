// 单条消息气泡（1:1 复刻 AI-Bulter `features/chat/message_item.tsx`）。
//
// - 用户消息：深色 `#23262d` 气泡 + 22/22/8/22 圆角 + `px:16 py:10` + 15/25.5 白字 + 附件瓦片；
// - AI 消息：`resolveAssistantBlocks`（过滤空 text / 无 itemIds 卡，空则回退 `legacy_${id}` 单块），
//   仅最后一个 text block 开启流式 `animate` / `isStreaming`；feature_card 与审批卡桥接；
// - 空流式占位卡：`(is_streaming || steered) && !has_visible_blocks && !has_error_message` 时不画白卡；
// - 底部槽位严格顺序：`summary_bar_slot` → `round_pending` 28px 占位 →
//   `!hide_empty_streaming_card` 下 `persistent_summary_bar` 同行右标签 / 普通标签行；
// - 右键 / 长按弹 `MessageActions`（受控 `open_actions_node_id` 互斥）；
// - 用户消息认领 `claim_message_flight` 后 `visibility: hidden` 保留布局，5000ms 兜底恢复。

import { Text, View, cleanup, effect, signal } from "nsh";
import type { JSX, ViewRef, ViewStyle } from "nsh";
import type {
  ChatModelSelection,
  ConversationAttachment,
  ConversationNode,
  MessageBlock,
  ToolApprovalDecision,
  ToolApprovalRequest,
} from "../../lib/chatDomain.ts";
import {
  cancel_message_flight,
  claim_message_flight,
  get_message_flight_snapshot,
  subscribe_message_flight,
} from "../../lib/messageFlight.ts";
import { flight_attachment_kind, type FlightAttachment } from "../../lib/messageFlightMath.ts";
import { registerFlightTarget } from "../../lib/flightRegistry.ts";
import { sortConversationAttachments } from "../../lib/attachmentDisplay.ts";
import { focusRing, palette } from "../../theme";
import { IosBadge } from "../../ui/ios27";
import { Icon } from "../Icon";
import { messageCardStyle } from "../../lib/messageCardStyle";
import { AnimatedBubble } from "./AnimatedBubble";
import { MarkdownContent } from "./MarkdownContent";
import { AttachmentFullscreenPreview, AttachmentTile, type FullscreenPreviewState } from "./AttachmentTile";
import { BranchSwitcher } from "./BranchSwitcher";
import { MessageActions } from "./MessageActions";
import { ApprovalCard } from "./ApprovalCard";

export interface MessageItemProps {
  readonly node: ConversationNode;
  readonly is_generating: boolean;
  readonly model_selection: ChatModelSelection;
  readonly pending_approval: ToolApprovalRequest | null;
  readonly on_resolve_approval: (decision: ToolApprovalDecision) => Promise<boolean>;
  readonly on_retry?: () => void;
  readonly on_view_process?: () => void;
  readonly is_round_pending?: boolean;
  readonly summary_bar_slot?: JSX.Element | null;
  readonly persistent_summary_bar?: JSX.Element | null;
  readonly compact_top?: boolean;
  readonly steered?: boolean;
  readonly open_actions_node_id: string | null;
  readonly on_actions_open_change: (node_id: string | null) => void;
  readonly conversation_id?: string | null;
  readonly nodes?: readonly ConversationNode[];
  readonly on_edit?: (node_id: string, content: string) => Promise<boolean>;
  readonly on_delete?: (node_id: string) => Promise<boolean>;
  readonly on_regenerate?: (
    assistant_node_id: string,
    model_selection: ChatModelSelection,
  ) => Promise<void> | void;
  readonly on_activate?: (node_id: string) => Promise<boolean> | void;
  readonly onNotify?: (message: string) => void;
  readonly narrow?: boolean;
}

/** 1:1 对应原版 `resolveAssistantBlocks`。 */
export function resolveAssistantBlocks(node: ConversationNode): MessageBlock[] {
  const raw = node.blocks ?? [];
  const filtered = raw.filter((block) =>
    block.kind === "text" ? block.content.trim().length > 0 : block.itemIds.length > 0,
  );
  if (filtered.length > 0) return filtered;
  if (node.content.trim().length > 0) {
    return [
      {
        kind: "text",
        id: `legacy_${node.id}`,
        content: node.content,
        createdAt: node.createdAt,
      },
    ];
  }
  return [];
}

function findLastTextBlockId(blocks: readonly MessageBlock[]): string | null {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i].kind === "text") return blocks[i].id;
  }
  return null;
}

function toFlightAttachment(item: ConversationAttachment): FlightAttachment {
  return {
    name: item.name,
    kind: flight_attachment_kind(item),
    image_count: item.images?.length ?? 0,
    preview_url: item.previewUrl ?? null,
  };
}

function EmptyContentLabel(props: { readonly node: ConversationNode; readonly hasReasoning: boolean }) {
  const c = () => palette();
  const text = () => {
    const status = props.node.status;
    if (status === "streaming") return "正在生成…";
    if (status === "error") return "本次生成失败，未产生内容。可尝试重新生成。";
    if (status === "interrupted") {
      return props.hasReasoning ? "已停止，仅保留思考过程，未生成正文" : "已停止，未生成内容";
    }
    return "（空消息）";
  };
  return (
    <Text style={{ color: c().label3, fontSize: 14, lineHeight: 22 }}>{text()}</Text>
  );
}

export function MessageItem(props: MessageItemProps): JSX.Element {
  const c = () => palette();
  const node = () => props.node;
  const isUser = () => node().role === "user";
  const isAssistant = () => node().role === "assistant";
  const isStreaming = () => node().status === "streaming";
  const steered = () => props.steered === true || Boolean(node().steered);
  const conversationId = () => props.conversation_id ?? node().conversationId ?? null;

  // 同步认领消息飞行，首帧即隐藏真实气泡（避免飞行到达前闪显）
  const sortedAttachments = () => sortConversationAttachments(node().attachments ?? []);
  const flightAttachments = () => sortedAttachments().map(toFlightAttachment);

  const initiallyClaimed = isUser()
    ? claim_message_flight({
        node_id: node().id,
        conversation_id: conversationId(),
        content: node().content,
        attachments: flightAttachments(),
        created_at: node().createdAt,
      })
    : false;
  const isFlightTarget = signal(initiallyClaimed);

  // 矩形测量 ref 注册（气泡 + 各附件瓦片）
  let bubbleRef: ViewRef | undefined;
  const attRefs: Array<ViewRef | undefined> = [];
  const unregisterTarget = registerFlightTarget(node().id, {
    bubble: () => bubbleRef,
    attachments: () => flightAttachments().map((_, i) => () => attRefs[i]),
  });
  cleanup(unregisterTarget);

  effect(() => {
    if (!isFlightTarget()) return;
    const sync = () => {
      const flight = get_message_flight_snapshot();
      if (!flight || flight.target_node_id !== node().id) isFlightTarget.set(false);
    };
    sync();
    const unsubscribe = subscribe_message_flight(sync);
    const timer = setTimeout(() => {
      const flight = get_message_flight_snapshot();
      if (flight && flight.target_node_id === node().id) cancel_message_flight(flight.id);
      isFlightTarget.set(false);
    }, 5000);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  });

  const preview = signal<FullscreenPreviewState | null>(null);
  const confirmingApproval = signal(false);

  const blocks = () => (isAssistant() ? resolveAssistantBlocks(node()) : []);
  const hasVisibleBlocks = () => blocks().length > 0;
  const hasContent = () => node().content.trim().length > 0 || hasVisibleBlocks();
  const errorMessage = () => {
    const msg = node().errorMessage?.trim();
    if (msg) return msg;
    return node().status === "error" ? "生成中断或出现异常，请稍后重试" : null;
  };
  const hasErrorMessage = () => errorMessage() !== null;
  const hasReasoning = () =>
    (node().reasoningContent?.trim().length ?? 0) > 0 ||
    node().toolCalls.length > 0 ||
    (node().processItems?.length ?? 0) > 0;

  const awaitingCall = () => {
    const approval = props.pending_approval;
    if (!isAssistant() || !approval) return null;
    return (
      node().toolCalls.find(
        (call) => call.id === approval.toolCallId && call.status === "awaiting_approval",
      ) ?? null
    );
  };

  const hideEmptyStreamingCard = () =>
    isAssistant() &&
    !hasVisibleBlocks() &&
    !hasErrorMessage() &&
    (isStreaming() || steered());
  const roundPending = () =>
    isAssistant() &&
    (isStreaming() || props.is_round_pending === true || Boolean(props.summary_bar_slot));

  const previewAttachment = (attachment: ConversationAttachment) => {
    if (attachment.kind !== "image") return;
    const url = attachment.previewUrl ?? attachment.images?.[0]?.storedPath;
    if (url) preview.set({ name: attachment.name, url });
  };

  const tagsRow = () => (
    <View class="flex-row flex-wrap items-center" style={{ gap: 6 }}>
      <If when={node().origin === "edited_copy" || node().origin === "copied"}>
        <MessageTag text="基于旧内容生成" />
      </If>
      <If when={node().origin === "regenerated"}>
        <MessageTag text="重新生成" />
      </If>
      <If when={node().status === "interrupted" && !steered()}>
        <MessageTag text="已中断" />
      </If>
      <If when={node().status === "error"}>
        <MessageTag text="生成失败" tone="danger" />
      </If>
      <BranchSwitcher
        node_id={node().id}
        disabled={props.is_generating}
        nodes={props.nodes}
        on_activate={props.on_activate}
      />
    </View>
  );

  const bubbleStack = () => (
    <View
      class={isUser() ? "items-end" : "items-start"}
      onContextMenu={() => props.on_actions_open_change(node().id)}
      onLongPress={() => props.on_actions_open_change(node().id)}
      style={{ gap: 8, width: "100%" }}
    >
      <If when={isUser()}>
        <View class="flex-col items-end" style={{ gap: 8, width: "100%" }}>
          <If when={sortedAttachments().length > 0}>
            <View class="flex-row flex-wrap justify-end" style={{ gap: 8, width: "100%" }}>
              <Each of={sortedAttachments()}>
                {(attachment, index) => (
                  <AttachmentTile
                    item={{
                      id: `${node().id}_att_${index()}`,
                      name: attachment().name,
                      kind: attachment().kind === "image" ? "image" : attachment().kind === "video" ? "video" : "file",
                      previewUrl: attachment().previewUrl ?? null,
                    }}
                    viewRef={(ref) => {
                      attRefs[index()] = ref;
                    }}
                    onDoubleClick={() => previewAttachment(attachment())}
                  />
                )}
              </Each>
            </View>
          </If>
          <If when={node().content.length > 0}>
            <View ref={(ref: ViewRef) => { bubbleRef = ref; }} style={{ maxWidth: "100%" }}>
              <AnimatedBubble
                align="right"
                animate={false}
                radiusCss="22px 22px 8px 22px"
                style={{
                  maxWidth: "100%",
                  paddingLeft: 16,
                  paddingRight: 16,
                  paddingTop: 10,
                  paddingBottom: 10,
                  borderRadius: 22,
                  borderBottomRightRadius: 8,
                  backgroundColor: "#23262d",
                }}
              >
                <Text
                  style={{
                    color: "#ffffff",
                    fontSize: 15,
                    lineHeight: 25.5,
                  }}
                >
                  {node().content}
                </Text>
              </AnimatedBubble>
            </View>
          </If>
        </View>
      </If>

      <If when={isAssistant()}>
        <View class="flex-col items-start" style={{ gap: 8, width: "100%" }}>
          <Each of={blocks()}>
            {(block) =>
              block().kind === "text" ? (
                <View ref={(ref: ViewRef) => { bubbleRef = ref; }} style={{ maxWidth: "100%", width: "100%" }}>
                  <AnimatedBubble
                    align="left"
                    animate={isStreaming() && block().id === findLastTextBlockId(blocks())}
                    radiusCss="20px"
                    style={{
                      width: "100%",
                      ...messageCardStyle("content", c()),
                    }}
                  >
                    <MarkdownContent
                      content={(block() as Extract<MessageBlock, { kind: "text" }>).content}
                      isStreaming={isStreaming() && block().id === findLastTextBlockId(blocks())}
                    />
                  </AnimatedBubble>
                </View>
              ) : (
                <FeatureCardView block={block() as Extract<MessageBlock, { kind: "feature_card" }>} />
              )
            }
          </Each>

          {/* 审批卡：仅当 pending_approval 命中本节点 awaiting_approval 的 toolCall */}
          <If when={awaitingCall() !== null}>
            <View style={{ width: "100%" }}>
              <ApprovalCard
                request={{
                  request_id: props.pending_approval?.requestId ?? "",
                  tool: props.pending_approval?.toolName ?? "",
                  title: props.pending_approval?.summary ?? props.pending_approval?.toolName ?? "",
                  risk: "writes_own_data",
                }}
                busy={false}
                confirming={confirmingApproval()}
                onCancelConfirm={() => confirmingApproval.set(false)}
                onDecide={(decision) => {
                  if (decision === "always" && !confirmingApproval()) {
                    confirmingApproval.set(true);
                    return;
                  }
                  confirmingApproval.set(false);
                  void props.on_resolve_approval(
                    decision === "once"
                      ? "allow_once"
                      : decision === "always"
                        ? "always_allow"
                        : "deny",
                  );
                }}
              />
            </View>
          </If>

          {/* 空内容 / 错误提示卡 */}
          <If when={!hideEmptyStreamingCard() && (!hasVisibleBlocks() || hasErrorMessage())}>
            <View ref={(ref: ViewRef) => { bubbleRef = ref; }} style={{ maxWidth: "100%", width: "100%" }}>
              <AnimatedBubble
                align="left"
                animate={false}
                radiusCss="20px"
                style={{ width: "100%", ...messageCardStyle("content", c()), gap: 8 }}
              >
                <View class="flex-col" style={{ gap: 8 }}>
                  <If when={!hasVisibleBlocks() && !hasErrorMessage()}>
                    <View class="flex-row flex-wrap items-center justify-between" style={{ gap: 8 }}>
                      <EmptyContentLabel node={node()} hasReasoning={hasReasoning()} />
                      <If when={props.on_view_process && hasReasoning()}>
                        <View
                          role="button" focusVisibleStyle={focusRing()}
                          onPress={props.on_view_process}
                          class="flex-row items-center"
                          style={{ gap: 4, paddingLeft: 8, paddingRight: 8, height: 28, borderRadius: 14, backgroundColor: c().fill2 }}
                        >
                          <Icon name="layers" size={13} color={c().label2} />
                          <Text style={{ fontSize: 12, color: c().label1 }}>查看过程</Text>
                        </View>
                      </If>
                    </View>
                  </If>
                  <If when={errorMessage() !== null}>
                    <View class="flex-col" style={{ gap: 8 }}>
                      <Text style={{ color: c().dangerText, fontSize: 13, lineHeight: 20 }}>
                        {errorMessage()}
                      </Text>
                      <If when={props.on_retry}>
                        <View
                          role="button" focusVisibleStyle={focusRing()}
                          onPress={props.is_generating ? undefined : () => props.on_retry?.()}
                          class="flex-row items-center"
                          style={{
                            alignSelf: "flex-start",
                            height: 30,
                            paddingLeft: 10,
                            paddingRight: 10,
                            borderRadius: 15,
                            backgroundColor: c().fill2,
                            gap: 5,
                            opacity: props.is_generating ? 0.5 : 1,
                          }}
                        >
                          <Icon name="refresh" size={13} color={c().label1} />
                          <Text style={{ fontSize: 12.5, color: c().label1 }}>重试</Text>
                        </View>
                      </If>
                    </View>
                  </If>
                </View>
              </AnimatedBubble>
            </View>
          </If>
        </View>
      </If>

      <If when={!isUser() && !isAssistant()}>
        <View ref={(ref: ViewRef) => { bubbleRef = ref; }} style={{ maxWidth: "100%" }}>
          <AnimatedBubble
            align="left"
            animate={false}
            radiusCss="20px"
            style={{ ...messageCardStyle("muted", c()) }}
          >
            <Text style={{ color: c().label2, fontSize: 13.5, lineHeight: 21 }}>
              {hasContent() ? node().content : "（空消息）"}
            </Text>
          </AnimatedBubble>
        </View>
      </If>
    </View>
  );

  return (
    <View
      class={isUser() ? "justify-end" : "justify-start"}
      style={{
        flexDirection: "row",
        width: "100%",
        marginTop: props.compact_top ? -14 : 0,
      }}
    >
      <View
        class={isUser() ? "items-end" : "items-start"}
        style={{
          flex: 1,
          minWidth: 0,
          maxWidth: 680,
          gap: 8,
        }}
      >
        <View
          style={{
            width: "100%",
            visibility: isFlightTarget() ? "hidden" : "visible",
          }}
        >
          <MessageActions
            node={node()}
            is_menu_open={props.open_actions_node_id === node().id}
            on_menu_open_change={(open) => props.on_actions_open_change(open ? node().id : null)}
            is_generating={props.is_generating}
            model_selection={props.model_selection}
            on_view_process={isAssistant() ? props.on_view_process : undefined}
            nodes={props.nodes}
            on_edit={props.on_edit}
            on_delete={props.on_delete}
            on_regenerate={props.on_regenerate}
            onNotify={props.onNotify}
            narrow={props.narrow}
            trigger={bubbleStack()}
          />
        </View>

        {/* 底部摘要 / 占位 / 标签与分支切换器 */}
        <If
          when={props.summary_bar_slot !== undefined && props.summary_bar_slot !== null}
          else={
            <If
              when={roundPending()}
              else={
                <If when={!hideEmptyStreamingCard()}>
                  <If
                    when={props.persistent_summary_bar !== undefined && props.persistent_summary_bar !== null}
                    else={
                      <View
                        class={isUser() ? "justify-end" : "justify-start"}
                        style={{ flexDirection: "row", flexWrap: "wrap", width: "100%", gap: 6 }}
                      >
                        {tagsRow()}
                      </View>
                    }
                  >
                    <View
                      class="flex-row items-center justify-between"
                      style={{ width: "100%", minHeight: 28, gap: 8 }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>{props.persistent_summary_bar}</View>
                      {tagsRow()}
                    </View>
                  </If>
                </If>
              }
            >
              <View accessibilityElementsHidden={true} style={{ height: 28, width: "100%" }} />
            </If>
          }
        >
          {props.summary_bar_slot}
        </If>
      </View>

      <AttachmentFullscreenPreview
        preview={preview()}
        onClose={() => preview.set(null)}
      />
    </View>
  );
}

function MessageTag(props: { readonly text: string; readonly tone?: "muted" | "danger" }): JSX.Element {
  return (
    <IosBadge
      label={props.text}
      variant="soft"
      size="micro"
      tone={props.tone === "danger" ? "danger" : "neutral"}
    />
  );
}

function FeatureCardView(props: {
  readonly block: Extract<MessageBlock, { kind: "feature_card" }>;
}): JSX.Element {
  const c = () => palette();
  return (
    <View
      testID={`feature-card-${props.block.id}`}
      class="flex-col"
      style={{
        width: "100%",
        ...messageCardStyle("feature", c()),
        gap: 6,
      }}
    >
      <View class="flex-row items-center" style={{ gap: 8 }}>
        <Icon
          name={props.block.cardType === "memory" ? "database" : "calendar"}
          size={15}
          color={c().accent}
        />
        <Text style={{ color: c().label1, fontSize: 14, fontWeight: "600" }}>
          {props.block.title || (props.block.cardType === "memory" ? "已整理记忆" : "日程安排")}
        </Text>
      </View>
      <If when={props.block.body && props.block.body.trim().length > 0}>
        <Text style={{ color: c().label2, fontSize: 13.5, lineHeight: 21 }}>{props.block.body}</Text>
      </If>
    </View>
  );
}

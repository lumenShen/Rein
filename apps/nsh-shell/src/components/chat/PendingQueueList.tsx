// 「待发送」队列列表（1:1 复刻 AI-Bulter `features/chat/pending_queue_list.tsx`）。
//
// - 位于消息流最底部靠右，条目间距 6px，最后一条下方只放一枚「待发送」12px 小标签；
// - 入队飞行认领期间真实气泡 `visibility: hidden` 保留布局，落地后无缝显形（5000ms 兜底）；
// - 转正（`promoting=true`）时气泡背景与文字色 300ms 过渡为正式深色用户泡，「待发送」标签淡出。

import { Text, View, effect, signal } from "nsh";
import type { JSX } from "nsh";
import type { ConversationAttachment } from "../../lib/chatDomain.ts";
import {
  cancel_message_flight,
  claim_pending_message_flight,
  get_message_flight_snapshot,
  subscribe_message_flight,
} from "../../lib/messageFlight.ts";
import { flight_attachment_kind, type FlightAttachment } from "../../lib/messageFlightMath.ts";
import { sortConversationAttachments } from "../../lib/attachmentDisplay.ts";
import { registerFlightTarget } from "../../lib/flightRegistry.ts";
import type { ViewRef } from "nsh";
import { cleanup } from "nsh";
import { palette, withAlpha } from "../../theme";
import { AnimatedBubble } from "./AnimatedBubble";
import { AttachmentFullscreenPreview, AttachmentTile, type FullscreenPreviewState } from "./AttachmentTile";

export interface PendingQueueItem {
  readonly id: string;
  readonly text?: string;
  readonly content?: string;
  readonly promoting?: boolean;
  readonly attachmentCount?: number;
  readonly attachments?: readonly ConversationAttachment[];
  readonly createdAt?: number;
  readonly created_at?: number;
}

export interface PendingQueueListProps {
  readonly items: readonly PendingQueueItem[];
  readonly conversation_id?: string | null;
  readonly conversationId?: string | null;
  readonly onCancelItem?: (id: string) => void;
  readonly testID?: string;
}

export function PendingQueueList(props: PendingQueueListProps): JSX.Element | null {
  const c = () => palette();
  if (props.items.length === 0) return null;
  const allPromoting = props.items.every((item) => item.promoting === true);
  const convId = () => props.conversation_id ?? props.conversationId ?? null;

  return (
    <View
      testID={props.testID ?? "pending-queue-list"}
      accessibilityLabel="待发送消息"
      class="flex-col"
      style={{ gap: 6, width: "100%" }}
    >
      <Each of={props.items} key={(item) => item.id}>
        {(item) => <PendingQueueBubble item={() => item()} conversationId={convId} />}
      </Each>
      <View
        class="flex-row justify-end"
        style={{
          paddingRight: 4,
          opacity: allPromoting ? 0 : 1,
          transitionProperty: "opacity",
          transitionDuration: 200,
          transitionTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
        }}
      >
        <Text style={{ fontSize: 12, lineHeight: 16, color: c().label3 }}>待发送</Text>
      </View>
    </View>
  );
}

function PendingQueueBubble(props: {
  readonly item: () => PendingQueueItem;
  readonly conversationId: () => string | null;
}): JSX.Element {
  const c = () => palette();
  const item = props.item;
  const content = () => item().content ?? item().text ?? "";
  const attachments = () => sortConversationAttachments(item().attachments ?? []);

  const flightAttachments = (): FlightAttachment[] =>
    attachments().map((a) => ({
      name: a.name,
      kind: flight_attachment_kind(a),
      image_count: a.images?.length ?? 0,
      preview_url: a.previewUrl ?? null,
    }));

  const claimedInit = claim_pending_message_flight({
    node_id: item().id,
    conversation_id: props.conversationId(),
    content: content(),
    attachments: flightAttachments(),
    created_at: item().createdAt ?? item().created_at ?? Date.now(),
  });
  const isFlightTarget = signal(claimedInit);

  let bubbleRef: ViewRef | undefined;
  const attRefs: Array<ViewRef | undefined> = [];
  cleanup(
    registerFlightTarget(item().id, {
      bubble: () => bubbleRef,
      attachments: () => flightAttachments().map((_, i) => () => attRefs[i]),
    }),
  );

  effect(() => {
    if (!isFlightTarget()) return;
    const sync = () => {
      const flight = get_message_flight_snapshot();
      if (!flight || flight.target_node_id !== item().id) isFlightTarget.set(false);
    };
    sync();
    const unsubscribe = subscribe_message_flight(sync);
    const timer = setTimeout(() => {
      const flight = get_message_flight_snapshot();
      if (flight && flight.target_node_id === item().id) cancel_message_flight(flight.id);
      isFlightTarget.set(false);
    }, 5000);
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  });

  const preview = signal<FullscreenPreviewState | null>(null);
  const promoting = () => item().promoting === true;

  return (
    <View class="flex-row justify-end" style={{ width: "100%" }}>
      <View
        ref={(ref: ViewRef) => { bubbleRef = ref; }}
        testID={`pending-queue-item-${item().id}`}
        class="flex-col items-end"
        style={{
          maxWidth: 680,
          width: "100%",
          gap: 8,
          visibility: isFlightTarget() ? "hidden" : "visible",
        }}
      >
        <If when={attachments().length > 0}>
          <View class="flex-row flex-wrap justify-end" style={{ gap: 8 }}>
            <Each of={attachments()}>
              {(att, index) => (
                <View
                  ref={(r: ViewRef) => { attRefs[index()] = r; }}
                  onPress={(ev) => {
                    const url = att().previewUrl;
                    if (ev.clickCount === 2 && att().kind === "image" && url) {
                      preview.set({ name: att().name, url });
                    }
                  }}
                >
                  <AttachmentTile
                    item={{
                      id: `${item().id}_a_${index()}`,
                      name: att().name,
                      kind: att().kind === "image" ? "image" : att().kind === "video" ? "video" : "file",
                      previewUrl: att().previewUrl ?? null,
                    }}
                  />
                </View>
              )}
            </Each>
          </View>
        </If>
        <If when={content().length > 0}>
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
              borderTopLeftRadius: 22,
              borderTopRightRadius: 22,
              borderBottomLeftRadius: 22,
              borderBottomRightRadius: 8,
              backgroundColor: promoting() ? "#23262d" : withAlpha("#ffffff", 0.74),
              boxShadow: promoting() ? undefined : `inset 0 0 0 0.5px ${withAlpha(c().separator, 0.9)}`,
              transitionProperty: "background-color, color",
              transitionDuration: 300,
              transitionTimingFunction: "cubic-bezier(0.65, 0, 0.35, 1)",
            }}
          >
            <Text
              style={{
                color: promoting() ? "#ffffff" : "#5c616b",
                fontSize: 15,
                lineHeight: 25.5,
                transitionProperty: "color",
                transitionDuration: 300,
              }}
            >
              {content()}
            </Text>
          </AnimatedBubble>
        </If>
      </View>
      <AttachmentFullscreenPreview
        preview={preview()}
        onClose={() => preview.set(null)}
      />
    </View>
  );
}

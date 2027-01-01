// 单会话 `ChatPage`（1:1 对应 AI-Bulter `features/chat/chat_page.tsx` 的正文部分）。
// 作为持久舞台 `AiProactiveShell` 的第三种内部模式挂载，不走路由切换、不重挂常驻输入框。
// 顶栏（返回 + 会话标题 + 「分支结构」）由舞台统一绘制；本组件负责活跃分支路径、
// 共享活跃摘要队列、底部待发送队列、滚动贴底与「查看过程」多轮抽屉。

import { View, effect, signal } from "nsh";
import type { JSX, ScrollEvent } from "nsh";
import { RubberBandScrollView, type RubberBandScrollHandle } from "../components/RubberBandScrollView.tsx";
import type { ChatProcessSettings } from "../lib/chatDomain.ts";
import { DEFAULT_CHAT_PROCESS_SETTINGS } from "../lib/chatDomain.ts";
import { getChatRuntime } from "../lib/chatRuntime.ts";
import { useRuntimeTick } from "../lib/runtimeSignal.ts";
import type { ProcessRoundArchive } from "../lib/aiChatTypes.ts";
import { focusRing, palette } from "../theme";
import { ActivePathMessages } from "../components/chat/RoundMessage.tsx";
import { PendingQueueList } from "../components/chat/PendingQueueList.tsx";
import { ProcessDrawer } from "../components/chat/ProcessDrawer.tsx";
import { Icon } from "../components/Icon";
import { Text } from "nsh";

export type { AiMessageView } from "../lib/aiChatTypes";

export interface AiPageProps {
  readonly narrow?: boolean;
  readonly conversationId?: string | null;
  readonly processSettings?: ChatProcessSettings;
  readonly onNotify?: (message: string) => void;
}

export function AiPage(props: AiPageProps): JSX.Element {
  const runtime = getChatRuntime();
  const tick = useRuntimeTick(runtime.subscribe);
  const c = () => palette();

  const openActionsNodeId = signal<string | null>(null);
  const drawer = signal<{ rounds: ProcessRoundArchive[]; activeRoundId: string | null } | null>(null);
  const atEnd = signal(true);
  let scrollRef: RubberBandScrollHandle | undefined;
  let lastConvId: string | null = null;
  let lastItemCount = 0;

  const convId = () => {
    tick();
    return props.conversationId !== undefined && props.conversationId !== null
      ? props.conversationId
      : runtime.chatPageConversationId;
  };

  effect(() => {
    const id = convId();
    if (id !== lastConvId) {
      lastConvId = id;
      openActionsNodeId.set(null);
      if (id) void runtime.loadConversation(id);
      lastItemCount = 0;
    }
    if (id) {
      const path = runtime.getActivePath(id);
      const count = path.length + runtime.getQueue(id).length;
      if (count !== lastItemCount && atEnd()) {
        lastItemCount = count;
        setTimeout(() => scrollRef?.scrollToEnd({ animated: true }), 40);
      }
    }
  });

  const onScroll = (event: ScrollEvent) => {
    const dist = event.contentSize.height - event.size.height - event.offset.y;
    atEnd.set(dist <= 24);
  };

  const isGenerating = () => {
    tick();
    return runtime.isGenerating(convId());
  };

  const queueItems = () => {
    tick();
    return runtime.getQueue(convId()).map((item) => ({
      id: item.id,
      content: item.content,
      attachments: item.attachments,
      promoting: item.promoting,
      createdAt: item.createdAt,
    }));
  };

  const emptyOrBody = () => {
    const id = convId();
    if (!id) {
      return (
        <View class="flex-1 items-center justify-center" style={{ minHeight: 280 }}>
          <Text style={{ color: c().label3, fontSize: 14 }}>请选择或新建一个会话</Text>
        </View>
      );
    }
    const path = runtime.getActivePath(id);
    const nodes = runtime.getNodes(id);
    return (
      <View style={{ position: "relative", flex: 1, minHeight: 0, width: "100%" }}>
        <RubberBandScrollView
          testID="chat-page-scroll"
          scrollRef={(handle) => { scrollRef = handle ?? undefined; }}
          style={{ flex: 1, minHeight: 0, width: "100%" }}
          contentStyle={{ flexGrow: 1 }}
          onScroll={onScroll}
        >
          <View
            style={{
              width: "100%",
              maxWidth: 780,
              alignSelf: "center",
              paddingLeft: props.narrow ? 12 : 24,
              paddingRight: props.narrow ? 12 : 24,
              paddingTop: 16,
              paddingBottom: 24,
            }}
          >
            <ActivePathMessages
              path={path}
              nodes={nodes}
              conversationId={id}
              isGenerating={isGenerating()}
              modelSelection={runtime.getSelection(id)}
              pendingApproval={runtime.getPendingApproval(id)}
              onResolveApproval={(decision) => runtime.decideApproval(id, decision)}
              processSettings={props.processSettings ?? DEFAULT_CHAT_PROCESS_SETTINGS}
              onEdit={(nodeId, content) => runtime.editNode(id, nodeId, content)}
              onDelete={(nodeId) => runtime.deleteNode(id, nodeId)}
              onRegenerate={async (assistantId, sel) => { await runtime.regenerate(id, assistantId, sel); }}
              onActivate={(nodeId) => runtime.activateNode(id, nodeId)}
              onRetry={(assistantId) => void runtime.retryNode(id, assistantId)}
              onViewProcess={(_roundId, rounds) => {
                drawer.set({ rounds, activeRoundId: rounds.find((r) => r.items.length > 0)?.roundId ?? rounds[0]?.roundId ?? null });
              }}
              openActionsNodeId={openActionsNodeId()}
              onActionsOpenChange={(nodeId) => openActionsNodeId.set(nodeId)}
              onNotify={props.onNotify}
              narrow={props.narrow}
            />
            <If when={queueItems().length > 0}>
              <View style={{ marginTop: 16, width: "100%" }}>
                <PendingQueueList
                  items={queueItems()}
                  conversation_id={id}
                  onCancelItem={(itemId) => runtime.cancelQueuedItem(id, itemId)}
                />
              </View>
            </If>
          </View>
        </RubberBandScrollView>

        <If when={!atEnd()}>
          <View
            testID="chat-scroll-to-bottom"
            role="button" focusVisibleStyle={focusRing()}
            accessibilityLabel="回到底部"
            onPress={() => scrollRef?.scrollToEnd({ animated: true })}
            class="items-center justify-center"
            style={{
              position: "absolute",
              right: 24,
              bottom: 20,
              width: 36,
              height: 36,
              borderRadius: 18,
              backgroundColor: c().sheetBg,
              boxShadow: c().hairlineShadow,
            }}
          >
            <Icon name="chevD" size={18} color={c().label1} />
          </View>
        </If>
      </View>
    );
  };

  return (
    <View class="flex-col" style={{ flex: 1, minHeight: 0, width: "100%" }}>
      {emptyOrBody()}
      <ProcessDrawer
        open={drawer() !== null}
        narrow={props.narrow ?? false}
        rounds={drawer()?.rounds ?? []}
        activeRoundId={drawer()?.activeRoundId ?? null}
        onSelectRound={(roundId) => {
          const current = drawer();
          if (current) drawer.set({ ...current, activeRoundId: roundId });
        }}
        onClose={() => drawer.set(null)}
      />
    </View>
  );
}

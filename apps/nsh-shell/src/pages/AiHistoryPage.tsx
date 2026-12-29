// 全部历史聊天合成页（1:1 复刻 AI-Bulter `features/history/history_page.tsx` 的内容层）。
// 顶栏与上下楼切层动画由外层持久舞台 `AiProactiveShell` 统一承载；本组件只负责：
// - 跨非临时会话合并活跃分支轮次 + 绑定会话实时轮次（`mergeLiveBoundRounds`）；
// - 虚拟列表（`List`）贴底初始定位、`compact_bottom` 行距、分段标签、顶栏标题回报、向上分页加载更早会话；
// - 审批 / 编辑 / 删除 / 重新生成 / 分支切换 / 查看过程抽屉（多轮归档）；
// - 底部常驻待发送队列与「底部继续上拉回到主动服务首页」手势。

import {List, PanResponder, Text, View, cleanup, effect, signal, createAnimatedValue, untracked } from "nsh";
import type { JSX, ScrollEvent } from "nsh";
import type { ChatProcessSettings, ToolApprovalDecision } from "../lib/chatDomain.ts";
import { DEFAULT_CHAT_PROCESS_SETTINGS } from "../lib/chatDomain.ts";
import {
  DEFAULT_HISTORY_PAGE_SIZE,
  buildAllHistoryRounds,
  buildHistoryItems,
  buildLiveBoundRounds,
  estimateHistoryItemHeight,
  mergeLiveBoundRounds,
  type HistoryItemDescriptor,
} from "../lib/historyModel.ts";
import type { ProcessRoundArchive } from "../lib/aiChatTypes.ts";
import { getChatRuntime } from "../lib/chatRuntime.ts";
import { useRuntimeTick } from "../lib/runtimeSignal.ts";
import { evaluateLayerPull, shouldCommitLayerPull, type LayerPullStage } from "../lib/overscroll.ts";
import type { LayerCommitDetail } from "../components/ElasticScrollView.tsx";
import { palette } from "../theme";
import { HistoryRoundItem } from "../components/chat/RoundMessage.tsx";
import { PendingQueueList } from "../components/chat/PendingQueueList.tsx";
import { ProcessDrawer } from "../components/chat/ProcessDrawer.tsx";
import {
  AiHistoryEmptyState,
  AiHistoryErrorState,
  AiHistoryLoadingState,
} from "../components/chat/HistoryParts.tsx";

export interface AiHistoryPageProps {
  readonly narrow: boolean;
  readonly onPullToHome: (detail?: LayerCommitDetail) => void;
  readonly onTitleChange?: (title: string | null) => void;
  readonly processSettings?: ChatProcessSettings;
}

export function AiHistoryPage(props: AiHistoryPageProps): JSX.Element {
  const runtime = getChatRuntime();
  const tick = useRuntimeTick(runtime.subscribe);
  const c = () => palette();

  const limit = signal(DEFAULT_HISTORY_PAGE_SIZE);
  const loading = signal(true);
  const error = signal<string | null>(null);
  const openActionsNodeId = signal<string | null>(null);
  const drawer = signal<{ rounds: ProcessRoundArchive[]; activeRoundId: string | null } | null>(null);
  const pullStage = signal<LayerPullStage>("idle");

  const ensureInitialLoad = async (force = false) => {
    loading.set(true);
    error.set(null);
    try {
      await runtime.loadInitialHistory(limit(), force);
      error.set(null);
    } catch (err) {
      error.set(err instanceof Error ? err.message : String(err));
    } finally {
      loading.set(false);
    }
  };
  // 首次挂载触发一次；加载状态记忆化在 runtime 单例上，即使组件体因信号更新重跑也不会重复请求。
  effect(() => {
    untracked(() => {
      void ensureInitialLoad(false);
    });
  });

  // 非绑定会话若有正在生成的流（例如从 ChatPage 切回），定时强刷对齐后端快照
  effect(() => {
    const timer = setInterval(() => {
      untracked(() => {
        for (const row of runtime.conversations) {
          const id = row.conversation_id;
          if (id !== runtime.boundConversationId && runtime.isGenerating(id)) {
            void runtime.loadConversation(id, { force: true });
          }
        }
      });
    }, 2000);
    cleanup(() => clearInterval(timer));
  });

  const loadOlder = () => {
    if (loading() || limit() >= runtime.conversations.length) return;
    const nextLimit = limit() + DEFAULT_HISTORY_PAGE_SIZE;
    limit.set(nextLimit);
    const rows = runtime.conversations.slice(limit(), nextLimit);
    void Promise.all(rows.map((row) => runtime.loadConversation(row.conversation_id)));
  };

  const computeItems = (): HistoryItemDescriptor[] => {
    tick();
    const rows = runtime.conversations.slice(0, limit());
    const fullNodesByConversation: Record<string, readonly import("../lib/chatDomain.ts").ConversationNode[]> = {};
    const titleByConversationId: Record<string, string> = {};
    const pendingApprovalByConversation: Record<string, import("../lib/chatDomain.ts").ToolApprovalRequest | null> = {};
    const generatingIds = new Set<string>();
    const sources: { id: string; title: string; nodes: readonly import("../lib/chatDomain.ts").ConversationNode[]; activeNodeId: string | null }[] = [];

    for (const row of rows) {
      const id = row.conversation_id;
      const nodes = runtime.getNodes(id);
      if (nodes.length === 0) continue;
      fullNodesByConversation[id] = nodes;
      titleByConversationId[id] = row.title || runtime.getTitle(id) || "未命名会话";
      pendingApprovalByConversation[id] = runtime.getPendingApproval(id);
      if (runtime.isGenerating(id)) generatingIds.add(id);
      sources.push({
        id,
        title: titleByConversationId[id],
        nodes,
        activeNodeId: runtime.getActiveNodeId(id),
      });
    }

    const baseRounds = buildAllHistoryRounds(sources);
    const boundId = runtime.boundConversationId;
    const liveRounds = boundId
      ? buildLiveBoundRounds(
          boundId,
          runtime.getNodes(boundId),
          runtime.getActiveNodeId(boundId),
          runtime.getTitle(boundId),
        )
      : null;
    const merged = mergeLiveBoundRounds(baseRounds, boundId, liveRounds);
    const items = buildHistoryItems(merged, {
      defaultSelection: runtime.sessionSelection,
      fullNodesByConversation,
      generatingConversationIds: generatingIds,
      pendingApprovalByConversation,
      titleByConversationId,
    });
    return items.map((item) => ({
      ...item,
      model_selection: runtime.getSelection(item.conversation_id),
    }));
  };

  const items = () => computeItems();
  const boundId = () => runtime.boundConversationId;

  // 初始空数据且未报错时回报 null 标题（顶栏回落「全部历史」）
  let reportedInitial = false;
  effect(() => {
    const list = computeItems();
    if (!reportedInitial && list.length > 0) {
      reportedInitial = true;
      props.onTitleChange?.(list[list.length - 1]?.round_title ?? null);
    }
  });

  // 底部上拉回 HOME 手势（包装在 List 外层，translateY 阻尼位移）
  const translateY = createAnimatedValue(0);
  const atEnd = signal(true);
  let pullDirection = false;
  let pullOffset = 0;
  const pullResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_evt, gs) => {
      if (gs.dy >= -6 || Math.abs(gs.dy) <= Math.abs(gs.dx)) return false;
      if (!atEnd()) return false;
      pullDirection = true;
      return true;
    },
    onPanResponderMove: (_evt, gs) => {
      if (!pullDirection) return;
      const raw = Math.max(0, -gs.dy);
      pullOffset = raw;
      const ev = evaluateLayerPull(raw);
      translateY.set(-ev.dampedOffset);
      pullStage.set(ev.stage);
    },
    onPanResponderRelease: (_evt, gs) => {
      const raw = pullOffset;
      const velocity = Math.max(0, -gs.vy);
      pullDirection = false;
      pullOffset = 0;
      translateY.set(0);
      pullStage.set("idle");
      if (shouldCommitLayerPull(raw, velocity)) {
        props.onPullToHome({ trigger: "gesture", offset_px: raw, velocity_px_ms: velocity });
      }
    },
    onPanResponderTerminate: () => {
      pullDirection = false;
      pullOffset = 0;
      translateY.set(0);
      pullStage.set("idle");
    },
  });

  const handleScroll = (event: ScrollEvent) => {
    const distanceToEnd = event.contentSize.height - event.size.height - event.offset.y;
    atEnd.set(distanceToEnd <= 2);
  };

  const openProcessForItem = (item: HistoryItemDescriptor) => {
    const rounds = runtime.processArchiveForRound(item.round_nodes, item.node.id);
    drawer.set({ rounds, activeRoundId: item.node.role === "assistant" ? item.node.id : rounds[0]?.roundId ?? null });
  };

  const queueItems = () =>
    runtime.getQueue(boundId()).map((item) => ({
      id: item.id,
      content: item.content,
      attachments: item.attachments,
      promoting: item.promoting,
      createdAt: item.createdAt,
    }));

  const hasOlder = () => runtime.conversations.length > limit();

  const body = (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        maxWidth: 780,
        alignSelf: "center",
        transform: [{ translateY }],
      }}
    >
      <If
        when={loading() && items().length === 0}
        else={
          <If
            when={error() !== null && items().length === 0}
            else={
              <List
                testID="ai-history-list"
                each={items()}
                keyExtractor={(item) => item.key}
                style={{ flex: 1, minHeight: 0, width: "100%" }}
                contentStyle={{
                  paddingLeft: props.narrow ? 12 : 24,
                  paddingRight: props.narrow ? 12 : 24,
                  paddingTop: 8,
                  paddingBottom: 28,
                }}
                initialScrollAtEnd
                onScroll={handleScroll}
                onLoadMoreAtStart={hasOlder() ? loadOlder : undefined}
                onViewableItemsChange={(info) => {
                  const tokens = [...info.viewableItems].sort(
                    (a, b) => (a.index ?? 0) - (b.index ?? 0),
                  );
                  const first = tokens[0]?.item as HistoryItemDescriptor | undefined;
                  if (first) {
                    reportedInitial = true;
                    props.onTitleChange?.(first.round_title || null);
                  }
                }}
                empty={<AiHistoryEmptyState />}
                footer={
                  <View class="flex-col" style={{ gap: 12, paddingTop: 12, width: "100%" }}>
                    <PendingQueueList
                      items={queueItems()}
                      conversation_id={boundId()}
                      onCancelItem={(id) => {
                        const b = boundId();
                        if (b) runtime.cancelQueuedItem(b, id);
                      }}
                    />
                    <If when={pullStage() !== "idle"}>
                      <View class="flex-row justify-center" style={{ paddingTop: 6 }}>
                        <Text style={{ color: c().label3, fontSize: 12 }}>
                          {pullStage() === "armed" ? "松手回到主动服务" : "继续上拉查看主动服务"}
                        </Text>
                      </View>
                    </If>
                  </View>
                }
              >
                {(item) => {
                  const current = () => item();
                  const convId = current().conversation_id;
                  return (
                    <View
                      style={{
                        width: "100%",
                        paddingBottom: current().compact_bottom ? 6 : 20,
                      }}
                    >
                      <HistoryRoundItem
                        node={current().node}
                        conversation_id={convId}
                        segment_label={current().segment_label ?? null}
                        is_generating={runtime.isGenerating(convId)}
                        model_selection={runtime.getSelection(convId)}
                        pending_approval={runtime.getPendingApproval(convId)}
                        on_resolve_approval={(decision: ToolApprovalDecision) =>
                          runtime.decideApproval(convId, decision)
                        }
                        nodes={current().nodes}
                        open_actions_node_id={openActionsNodeId()}
                        on_actions_open_change={(id) => openActionsNodeId.set(id)}
                        on_edit={(nodeId, content) => runtime.editNode(convId, nodeId, content)}
                        on_delete={(nodeId) => runtime.deleteNode(convId, nodeId)}
                        on_regenerate={async (assistantId, sel) => { await runtime.regenerate(convId, assistantId, sel); }}
                        on_activate={(nodeId) => runtime.activateNode(convId, nodeId)}
                        on_retry={
                          current().node.role === "assistant"
                            ? () => void runtime.retryNode(convId, current().node.id)
                            : undefined
                        }
                        on_view_process={() => openProcessForItem(current())}
                        on_open_conversation={() => runtime.openChatPage(convId)}
                        process_settings={props.processSettings ?? DEFAULT_CHAT_PROCESS_SETTINGS}
                        narrow={props.narrow}
                      />
                    </View>
                  );
                }}
              </List>
            }
          >
            <AiHistoryErrorState
              error={error() ?? "请稍后重试"}
              narrow={props.narrow}
              onRetry={() => void ensureInitialLoad(true)}
            />
          </If>
        }
      >
        <AiHistoryLoadingState />
      </If>
    </View>
  );

  cleanup(() => {
    // 页面离开舞台时确保过程抽屉关闭状态不泄漏（抽屉挂在根 Overlay 内）
  });

  return (
    <View class="flex-col" style={{ flex: 1, minHeight: 0, width: "100%", position: "relative" }}>
      <View {...pullResponder.panHandlers} style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
        {body}
      </View>
      <ProcessDrawer
        open={drawer() !== null}
        narrow={props.narrow}
        rounds={drawer()?.rounds ?? []}
        activeRoundId={drawer()?.activeRoundId ?? null}
        onClose={() => drawer.set(null)}
      />
    </View>
  );
}

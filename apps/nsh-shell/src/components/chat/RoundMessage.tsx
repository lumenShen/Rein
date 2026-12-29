// 轮次消息组件（1:1 复刻 AI-Bulter `features/history/history_round_item.tsx` 与
// `features/chat/message_list.tsx` 的摘要槽位 / 常驻摘要 / 紧凑间距规则）。

import { View, cleanup, effect, signal } from "nsh";
import type { JSX } from "nsh";
import type {
  ChatModelSelection,
  ChatProcessSettings,
  ConversationNode,
  ToolApprovalDecision,
  ToolApprovalRequest,
} from "../../lib/chatDomain.ts";
import { DEFAULT_CHAT_PROCESS_SETTINGS } from "../../lib/chatDomain.ts";
import type { HistorySegmentLabel } from "../../lib/historyModel.ts";
import type { ProcessRoundArchive, SummaryItem } from "../../lib/aiChatTypes.ts";
import { EMPTY_SUMMARY_SNAPSHOT, SummaryRoundController, type SummaryRoundSnapshot } from "../../lib/summaryQueue.ts";
import { resolveNodeProcessItems } from "../../lib/processItems.ts";
import { MessageItem } from "./MessageItem";
import { SummaryBar } from "./SummaryBar";
import { HistorySegmentDivider } from "./HistoryParts";

export interface HistoryRoundItemProps {
  readonly node: ConversationNode;
  readonly conversation_id: string;
  readonly segment_label?: HistorySegmentLabel | null;
  readonly is_generating: boolean;
  readonly model_selection: ChatModelSelection;
  readonly pending_approval: ToolApprovalRequest | null;
  readonly on_resolve_approval: (decision: ToolApprovalDecision) => Promise<boolean>;
  readonly nodes?: readonly ConversationNode[];
  readonly on_edit?: (node_id: string, content: string) => Promise<boolean>;
  readonly on_delete?: (node_id: string) => Promise<boolean>;
  readonly on_regenerate?: (
    assistant_node_id: string,
    model_selection: ChatModelSelection,
  ) => Promise<void> | void;
  readonly on_activate?: (node_id: string) => Promise<boolean> | void;
  readonly on_retry?: () => void;
  readonly on_view_process?: () => void;
  readonly open_actions_node_id: string | null;
  readonly on_actions_open_change: (node_id: string | null) => void;
  readonly process_settings?: ChatProcessSettings;
  readonly onNotify?: (message: string) => void;
  readonly narrow?: boolean;
  /** 点击分段标签进入该会话的单会话 ChatPage（单会话含分支树与分支切换）。 */
  readonly on_open_conversation?: () => void;
}

export function HistoryRoundItem(props: HistoryRoundItemProps): JSX.Element {
  const node = () => props.node;
  const settings = () => props.process_settings ?? DEFAULT_CHAT_PROCESS_SETTINGS;
  const isAssistant = () => node().role === "assistant";
  const isStreaming = () => isAssistant() && node().status === "streaming";
  const isActive = () => isStreaming() && props.is_generating;
  const keepBar = () => settings().keepSummaryBarAfterRoundEnd;

  const snap = signal<SummaryRoundSnapshot>(EMPTY_SUMMARY_SNAPSHOT);
  let controller: SummaryRoundController | null = null;
  let boundRoundId: string | null = null;
  let lastItemsFingerprint = "";

  effect(() => {
    const current = node();
    const roundId = isAssistant() ? current.id : null;
    if (roundId !== boundRoundId) {
      controller?.dispose();
      controller = null;
      boundRoundId = roundId;
      lastItemsFingerprint = "";
      if (roundId) {
        controller = new SummaryRoundController(
          roundId,
          {
            minShowMs: settings().minSummaryShowMs,
            hideImmediatelyOnRoundEnd: keepBar() ? true : settings().hideSummaryImmediatelyOnRoundEnd,
          },
          (next) => snap.set(next),
        );
      }
    }
    const ctrl = controller;
    if (!ctrl || !roundId) return;

    if (isActive()) ctrl.startRound();
    else ctrl.endRound();

    const items = resolveNodeProcessItems(current);
    const fp = items.map((item) => `${item.id}:${item.text}`).join("|");
    if (fp !== lastItemsFingerprint) {
      lastItemsFingerprint = fp;
      for (const item of items) ctrl.enqueue(item);
    }
  });
  cleanup(() => controller?.dispose());

  return (
    <>
      <If when={props.segment_label !== null && props.segment_label !== undefined}>
        {/* 原版只传 timestamp 与 title（不传 date_label） */}
        <HistorySegmentDivider
          timestamp={props.segment_label?.timestamp ?? 0}
          title={props.segment_label?.title ?? ""}
          onOpen={props.on_open_conversation}
        />
      </If>
      <MessageItem
        node={node()}
        is_generating={props.is_generating}
        is_round_pending={isActive()}
        steered={Boolean(node().steered)}
        summary_bar_slot={summarySlot()}
        persistent_summary_bar={persistentBar()}
        model_selection={props.model_selection}
        pending_approval={props.pending_approval}
        on_resolve_approval={props.on_resolve_approval}
        on_retry={props.on_retry}
        on_view_process={props.on_view_process}
        open_actions_node_id={props.open_actions_node_id}
        on_actions_open_change={props.on_actions_open_change}
        conversation_id={props.conversation_id}
        nodes={props.nodes}
        on_edit={props.on_edit}
        on_delete={props.on_delete}
        on_regenerate={props.on_regenerate}
        on_activate={props.on_activate}
        onNotify={props.onNotify}
        narrow={props.narrow}
      />
    </>
  );

  function summarySlot(): JSX.Element | null {
    const s = snap();
    if (!s.visible || !s.current) return null;
    return (
      <SummaryBar
        current={s.current}
        previous={s.previous}
        transitionKey={s.transitionKey}
        visible={s.visible}
        onOpenDrawer={() => props.on_view_process?.()}
      />
    );
  }

  function persistentBar(): JSX.Element | null {
    const is_active = isActive();
    if (!keepBar() || !isAssistant() || is_active || summarySlot()) return null;
    const items = resolveNodeProcessItems(node());
    const finalSummary: SummaryItem | undefined = items[items.length - 1];
    if (!finalSummary) return null;
    return (
      <SummaryBar
        current={finalSummary}
        previous={null}
        transitionKey={0}
        visible
        isCompleted
        onOpenDrawer={() => props.on_view_process?.()}
      />
    );
  }
}

/* ───────── 单会话 `ChatPage` 活跃路径列表（共享当前活跃轮次的摘要队列） ───────── */

interface RenderedSummary {
  readonly roundId: string;
  readonly current: SummaryItem;
  readonly previous: SummaryItem | null;
  readonly transitionKey: number;
  readonly isVisible: boolean;
}

export interface ActivePathMessagesProps {
  readonly path: readonly ConversationNode[];
  readonly nodes: readonly ConversationNode[];
  readonly conversationId: string | null;
  readonly isGenerating: boolean;
  readonly modelSelection: ChatModelSelection;
  readonly pendingApproval: ToolApprovalRequest | null;
  readonly onResolveApproval: (decision: ToolApprovalDecision) => Promise<boolean>;
  readonly processSettings?: ChatProcessSettings;
  readonly onEdit?: (nodeId: string, content: string) => Promise<boolean>;
  readonly onDelete?: (nodeId: string) => Promise<boolean>;
  readonly onRegenerate?: (assistantNodeId: string, modelSelection: ChatModelSelection) => Promise<void> | void;
  readonly onActivate?: (nodeId: string) => Promise<boolean> | void;
  readonly onRetry?: (assistantNodeId: string) => void;
  readonly onViewProcess: (roundId: string, rounds: ProcessRoundArchive[]) => void;
  readonly openActionsNodeId: string | null;
  readonly onActionsOpenChange: (nodeId: string | null) => void;
  readonly onNotify?: (message: string) => void;
  readonly narrow?: boolean;
}

export function ActivePathMessages(props: ActivePathMessagesProps): JSX.Element {
  const settings = () => props.processSettings ?? DEFAULT_CHAT_PROCESS_SETTINGS;
  const keepBar = () => settings().keepSummaryBarAfterRoundEnd;
  const openNodeId = signal<string | null>(props.openActionsNodeId);
  effect(() => openNodeId.set(props.openActionsNodeId));

  const activeStreamingNode = (): ConversationNode | null => {
    const tail = props.path[props.path.length - 1];
    if (tail && tail.role === "assistant" && (tail.status === "streaming" || props.isGenerating)) {
      return tail;
    }
    if (props.isGenerating) {
      const lastAssistant = [...props.path].reverse().find((n) => n.role === "assistant" && n.status === "streaming");
      if (lastAssistant) return lastAssistant;
    }
    return null;
  };

  const snap = signal<SummaryRoundSnapshot>(EMPTY_SUMMARY_SNAPSHOT);
  const rendered = signal<RenderedSummary | null>(null);
  let controller: SummaryRoundController | null = null;
  let boundRoundId: string | null = null;
  let lastFp = "";

  effect(() => {
    const activeNode = activeStreamingNode();
    const roundId = activeNode?.id ?? null;
    if (roundId !== boundRoundId) {
      controller?.dispose();
      controller = null;
      boundRoundId = roundId;
      lastFp = "";
      if (roundId) {
        controller = new SummaryRoundController(
          roundId,
          {
            minShowMs: settings().minSummaryShowMs,
            hideImmediatelyOnRoundEnd: keepBar() ? true : settings().hideSummaryImmediatelyOnRoundEnd,
          },
          (next) => snap.set(next),
        );
      }
    }
    const ctrl = controller;
    if (!ctrl || !roundId) return;
    const isRoundActive = activeNode!.status === "streaming" || props.isGenerating;
    if (isRoundActive) ctrl.startRound();
    else ctrl.endRound();

    const items = resolveNodeProcessItems(activeNode!);
    const fp = items.map((item) => `${item.id}:${item.text}`).join("|");
    if (fp !== lastFp) {
      lastFp = fp;
      for (const item of items) ctrl.enqueue(item);
    }
  });
  cleanup(() => controller?.dispose());

  // 保留退场快照直至 0.3s 淡出完成
  effect(() => {
    const s = snap();
    const roundId = boundRoundId;
    if (s.visible && s.current && roundId) {
      rendered.set({
        roundId,
        current: s.current,
        previous: s.previous,
        transitionKey: s.transitionKey,
        isVisible: true,
      });
    } else if (rendered() && rendered()!.isVisible) {
      const prev = rendered()!;
      rendered.set({ ...prev, isVisible: false });
    }
  });

  const processRounds = (): ProcessRoundArchive[] => {
    const rounds: ProcessRoundArchive[] = [];
    let idx = 0;
    for (let i = 0; i < props.path.length; i += 1) {
      const item = props.path[i];
      if (item.role !== "assistant") continue;
      idx += 1;
      const prev = i > 0 ? props.path[i - 1] : null;
      rounds.push({
        roundId: item.id,
        roundIndex: idx,
        userPrompt: prev && prev.role === "user" ? prev.content.trim().slice(0, 48) : "",
        isStreaming: item.status === "streaming",
        items: resolveNodeProcessItems(item),
      });
    }
    return rounds;
  };

  const path = () => props.path;

  return (
    <View class="flex-col" style={{ gap: 20, width: "100%" }}>
      <Each of={path()} key={(item) => item.id}>
        {(item, index) => {
          const node = () => item();
          const activeSummary = (): RenderedSummary | null => {
            const r = rendered();
            return r && r.roundId === node().id ? r : null;
          };
          const isRoundPending = () =>
            node().role === "assistant" &&
            (node().status === "streaming" ||
              (props.isGenerating && node().id === activeStreamingNode()?.id) ||
              activeSummary() !== null);
          const isCompactUserTop = () =>
            node().role === "user" && index() > 0 && path()[index() - 1]?.role === "user";

          const summarySlot = (): JSX.Element | null => {
            const a = activeSummary();
            if (!a) return null;
            return (
              <SummaryBar
                current={a.current}
                previous={a.previous}
                transitionKey={a.transitionKey}
                visible={a.isVisible}
                onExitComplete={() => {
                  const current = rendered();
                  if (current && current.roundId === a.roundId && !current.isVisible) {
                    rendered.set(null);
                  }
                }}
                onOpenDrawer={() => props.onViewProcess(a.roundId, processRounds())}
              />
            );
          };

          const persistentBar = (): JSX.Element | null => {
            if (
              !keepBar() ||
              node().role !== "assistant" ||
              isRoundPending() ||
              activeSummary()
            ) {
              return null;
            }
            const items = resolveNodeProcessItems(node());
            const finalSummary = items[items.length - 1];
            if (!finalSummary) return null;
            return (
              <SummaryBar
                current={finalSummary}
                previous={null}
                transitionKey={0}
                visible
                isCompleted
                onOpenDrawer={() => props.onViewProcess(node().id, processRounds())}
              />
            );
          };

          return (
            <MessageItem
              node={node()}
              is_generating={props.isGenerating}
              is_round_pending={isRoundPending()}
              compact_top={isCompactUserTop()}
              steered={Boolean(node().steered)}
              summary_bar_slot={summarySlot()}
              persistent_summary_bar={persistentBar()}
              model_selection={props.modelSelection}
              pending_approval={props.pendingApproval}
              on_resolve_approval={props.onResolveApproval}
              open_actions_node_id={openNodeId()}
              on_actions_open_change={(id) => {
                openNodeId.set(id);
                props.onActionsOpenChange(id);
              }}
              conversation_id={props.conversationId}
              nodes={props.nodes}
              on_edit={props.onEdit}
              on_delete={props.onDelete}
              on_regenerate={props.onRegenerate}
              on_activate={props.onActivate}
              on_retry={
                node().role === "assistant" && node().status === "error"
                  ? () => props.onRetry?.(node().id)
                  : undefined
              }
              on_view_process={
                node().role === "assistant"
                  ? () => props.onViewProcess(node().id, processRounds())
                  : undefined
              }
              onNotify={props.onNotify}
              narrow={props.narrow}
            />
          );
        }}
      </Each>
    </View>
  );
}

export { HistorySegmentDivider };

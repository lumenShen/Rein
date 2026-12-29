// 主动服务 ↔ 全部历史 ↔ 单会话 ChatPage 持久舞台（1:1 复刻 AI-Bulter
// `features/home/proactive_chat_shell.tsx`）。
//
// - 常驻顶栏：HOME 为 `HintTitle`、历史层为 `ShellLayerTitle`（跨层 140ms 淡出旧标题 +
//   180ms delay 20ms 淡入新标题，230ms 后只卸载旧标题；同层 `onViewableItemsChange` 更新不播动画）；
//   单会话为返回键 + 会话标题 + 右侧「分支结构」；历史层右侧 44px SquarePen 新建会话；
//   HOME 右侧 44px 占位。
// - 内容双层轨道：`current`（`relative z-10 flex:1`）+ `leaving`（`absolute inset-0 z-0 pointer-events-none`），
//   用 `planLayerTransition` 驱动 Y 位移与透明度，`total_duration_ms + 20` 后只清理对应 leaving；
// - 单会话 `ChatPage` 由 `chatRuntime.chatPageConversationId` 驱动，作为第三种内部模式渲染，
//   不切换路由、不重挂常驻 `AiDock`。

import { Easing, Text, View, cleanup, createAnimatedValue, effect, reduceMotion, signal, untracked } from "nsh";
import type { JSX, TextStyle, ViewStyle } from "nsh";
import { getChatRuntime } from "../../lib/chatRuntime.ts";
import { useRuntimeTick } from "../../lib/runtimeSignal.ts";
import { planLayerTransition, type LayerTransitionPlan } from "../../lib/layerTransition.ts";
import type { ChatProcessSettings, ConversationNode } from "../../lib/chatDomain.ts";
import { palette, focusRing } from "../../theme";
import { Icon } from "../Icon";
import { HintTitle } from "../home/HintTitle";
import { ProactiveHomeView, type HomeAgendaItemLike } from "../../pages/ProactiveHomeView";
import { AiHistoryPage } from "../../pages/AiHistoryPage";
import { AiPage } from "../../pages/AiPage";
import { BranchTreeDialog } from "../chat/BranchTreeDialog";
import type { LayerCommitDetail } from "../ElasticScrollView";
import type { LayerPullStage } from "../../lib/overscroll.ts";

type StageMode = "home" | "history" | "chat";

export interface AiProactiveShellProps {
  readonly activeLayer: "home" | "history";
  readonly narrow: boolean;
  readonly onNavigateHome: (detail?: LayerCommitDetail) => void;
  readonly onNavigateHistory: (detail?: LayerCommitDetail) => void;
  readonly agendaItems?: readonly HomeAgendaItemLike[];
  readonly processSettings?: ChatProcessSettings;
  readonly onNotify?: (message: string) => void;
  readonly onOpenItem?: (id: string) => void;
}

function bezierFromCss(css: string) {
  const m = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(css);
  if (m) return Easing.bezier(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]));
  return Easing.out(Easing.cubic);
}

interface SlotModel {
  readonly key: string;
  readonly mode: StageMode;
  readonly plan: LayerTransitionPlan | null;
}

function AnimatedLayerSlot(props: {
  readonly slot: SlotModel;
  readonly leaving: boolean;
  readonly children: JSX.Element;
}): JSX.Element {
  const plan = props.slot.plan;
  const track = plan ? (props.leaving ? plan.exit : plan.enter) : null;
  const translateY = createAnimatedValue(track ? track.from_y_px : 0);
  const opacity = createAnimatedValue(track ? track.from_opacity : 1);

  if (track) {
    void translateY.timing(track.to_y_px, {
      duration: track.transform_duration_ms,
      easing: bezierFromCss(track.transform_easing),
    });
    void opacity.timing(track.to_opacity, {
      duration: track.opacity_duration_ms,
      delay: track.opacity_delay_ms,
      easing: bezierFromCss(track.opacity_easing),
    });
  }

  const style: ViewStyle = props.leaving
    ? {
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 0,
        pointerEvents: "none",
        opacity,
        transform: [{ translateY }],
      }
    : {
        position: "relative",
        zIndex: 10,
        flex: 1,
        minHeight: 0,
        width: "100%",
        flexDirection: "column",
        opacity,
        transform: [{ translateY }],
      };

  return <View style={style}>{props.children}</View>;
}

/**
 * 舞台标题交叉淡化（1:1 `ShellLayerTitle`）：`layerKey`（如 `is_history`）变化时
 * 旧标题 140ms EASE_OUT 淡出、新标题 180ms delay 20ms 淡入，230ms 后只卸载旧标题；
 * `layerKey` 不变时仅文本更新直接替换，不播动画。
 */
export function ShellLayerTitle(props: {
  readonly text: string;
  readonly layerKey: string;
}): JSX.Element {
  interface Entry {
    readonly key: string;
    readonly text: string;
    readonly prevText: string | null;
  }
  const entries = signal<Entry[]>([{ key: props.layerKey, text: props.text, prevText: null }]);
  let lastLayerKey = props.layerKey;
  let timer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    const nextKey = props.layerKey;
    const nextText = props.text;
    const list = entries();
    const cur = list[0];
    if (!cur) return;
    if (nextKey === lastLayerKey) {
      if (cur.text !== nextText || cur.prevText !== null) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        entries.set([{ key: nextKey, text: nextText, prevText: null }]);
      }
      return;
    }
    lastLayerKey = nextKey;
    if (timer) clearTimeout(timer);
    entries.set([{ key: nextKey, text: nextText, prevText: cur.text }]);
    timer = setTimeout(() => {
      const latest = entries()[0];
      if (latest && latest.key === nextKey) {
        entries.set([{ ...latest, prevText: null }]);
      }
      timer = null;
    }, 230);
  });
  cleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const textStyle: TextStyle = {
    fontSize: 16,
    fontWeight: "600",
    lineHeight: 21.6,
    color: palette().label1,
    letterSpacing: -0.2,
  };

  return (
    <View style={{ position: "relative", minWidth: 0, minHeight: 22, justifyContent: "center" }}>
      <Each of={entries()} key={(entry) => entry.key}>
        {(entry) => <ShellLayerTitleRow entry={entry()} textStyle={textStyle} />}
      </Each>
    </View>
  );
}

function ShellLayerTitleRow(props: {
  readonly entry: { text: string; prevText: string | null };
  readonly textStyle: TextStyle;
}): JSX.Element {
  const enterOpacity = createAnimatedValue(props.entry.prevText !== null ? 0 : 1);
  if (props.entry.prevText !== null) {
    void enterOpacity.timing(1, {
      duration: 180,
      delay: 20,
      easing: bezierFromCss("cubic-bezier(0.16, 1, 0.3, 1)"),
    });
  }
  return (
    <View style={{ minWidth: 0, width: "100%" }}>
      <View style={{ opacity: enterOpacity }}>
        <Text class="truncate" style={props.textStyle}>
          {props.entry.text}
        </Text>
      </View>
      <If when={props.entry.prevText !== null}>
        <TitleLeavingText text={props.entry.prevText ?? ""} textStyle={props.textStyle} />
      </If>
    </View>
  );
}

function TitleLeavingText(props: {
  readonly text: string;
  readonly textStyle: TextStyle;
}): JSX.Element {
  const opacity = createAnimatedValue(1);
  void opacity.timing(0, {
    duration: 140,
    easing: bezierFromCss("cubic-bezier(0.16, 1, 0.3, 1)"),
  });
  return (
    <View style={{ position: "absolute", left: 0, top: 0, right: 0, opacity, pointerEvents: "none" }}>
      <Text class="truncate" style={props.textStyle}>
        {props.text}
      </Text>
    </View>
  );
}

export function AiProactiveShell(props: AiProactiveShellProps): JSX.Element {
  const runtime = getChatRuntime();
  const tick = useRuntimeTick(runtime.subscribe);
  const c = () => palette();

  const mode = (): StageMode => {
    tick();
    if (runtime.chatPageConversationId !== null) return "chat";
    return props.activeLayer;
  };

  const hintArmed = signal(false);
  const branchDialogOpen = signal(false);
  const historyTopTitle = signal<string | null>(null);
  const pendingPull = signal<{ offset_px: number; velocity_px_ms: number } | null>(null);

  const initialMode = mode();
  const currentSlot = signal<SlotModel>({ key: "slot_init", mode: initialMode, plan: null });
  const leavingSlot = signal<SlotModel | null>(null);
  let slotSeq = 0;
  let clearTimer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    const nextMode = mode();
    const prev = currentSlot();
    if (nextMode === prev.mode) return;

    let reduced = false;
    try {
      reduced = reduceMotion() === true;
    } catch {
      reduced = false;
    }
    const pull = untracked(() => pendingPull());
    if (pull) untracked(() => pendingPull.set(null));
    const plan = planLayerTransition({
      direction: nextMode === "history" ? "to_history" : "to_home",
      trigger: pull ? "gesture" : "button",
      offset_px: pull?.offset_px ?? 0,
      velocity_px_ms: pull?.velocity_px_ms ?? 0,
      reduced_motion: reduced,
    });

    slotSeq += 1;
    const leavingKey = `leave_${slotSeq}`;
    leavingSlot.set({ key: leavingKey, mode: prev.mode, plan });
    currentSlot.set({ key: `slot_${slotSeq}`, mode: nextMode, plan });
    hintArmed.set(false);
    if (nextMode !== "history") historyTopTitle.set(null);

    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(() => {
      // 只清理本次离开的层，绝不误删新产生的 leaving
      const leavingNow = leavingSlot();
      if (leavingNow && leavingNow.key === leavingKey) leavingSlot.set(null);
      clearTimer = null;
    }, plan.total_duration_ms + 20);
  });

  cleanup(() => {
    if (clearTimer) clearTimeout(clearTimer);
  });

  const prefetchHistory = () => {
    void runtime.refreshConversations().then((rows) => {
      for (const row of rows.slice(0, 30)) void runtime.loadConversation(row.conversation_id);
    });
  };

  const renderContent = (slotMode: StageMode, onTitleChange?: (t: string | null) => void): JSX.Element => {
    if (slotMode === "chat") {
      return (
        <AiPage
          narrow={props.narrow}
          processSettings={props.processSettings}
          onNotify={props.onNotify}
        />
      );
    }
    if (slotMode === "history") {
      return (
        <AiHistoryPage
          narrow={props.narrow}
          onPullToHome={(detail) => {
            if (detail) pendingPull.set({ offset_px: detail.offset_px, velocity_px_ms: detail.velocity_px_ms });
            props.onNavigateHome(detail);
          }}
          onTitleChange={(title) => {
            if (onTitleChange) onTitleChange(title);
            else historyTopTitle.set(title);
          }}
          processSettings={props.processSettings}
        />
      );
    }
    const items = props.agendaItems ?? [];
    const hasHistory = tick() >= 0 && runtime.conversations.length > 0;
    const homeState = items.length > 0 ? "matched" : hasHistory ? "idle" : "welcome";
    return (
      <ProactiveHomeView
        narrow={props.narrow}
        homeState={homeState}
        agendaItems={items}
        onPullTopCommit={(detail) => {
          pendingPull.set({ offset_px: detail.offset_px, velocity_px_ms: detail.velocity_px_ms });
          props.onNavigateHistory(detail);
        }}
        onPullStageChange={(stage: LayerPullStage) => hintArmed.set(stage === "armed")}
        onTopPullStart={prefetchHistory}
        onOpenItem={props.onOpenItem}
      />
    );
  };

  const currentMode = () => currentSlot().mode;
  const chatId = () => {
    tick();
    return runtime.chatPageConversationId;
  };
  const topBarHeight = () => 52;

  const titleContent = (): JSX.Element => {
    const cm = currentMode();
    const id = chatId();
    if (cm === "chat" && id) {
      return (
        <Text
          class="truncate"
          style={{ color: c().label1, fontSize: 16, fontWeight: "600", lineHeight: 21.6, letterSpacing: -0.2 }}
        >
          {runtime.getTitle(id)}
        </Text>
      );
    }
    if (cm === "history") {
      return <ShellLayerTitle text={historyTopTitle() || "全部历史"} layerKey="history" />;
    }
    return <HintTitle armed={hintArmed()} narrow={props.narrow} />;
  };

  const leftSlot = () => {
    const cm = currentMode();
    if (cm === "chat") {
      return (
        <View class="flex-row items-center" style={{ gap: 8, minWidth: 0, flex: 1 }}>
          <View
            testID="chat-page-back"
            role="button"
            accessibilityLabel="返回"
            onPress={() => runtime.openChatPage(null)}
            class="items-center justify-center"
            focusVisibleStyle={focusRing()}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: c().fill2, flexShrink: 0 }}
          >
            <Icon name="chevL" size={18} color={c().label1} />
          </View>
          <View style={{ minWidth: 0, flex: 1 }}>{titleContent()}</View>
        </View>
      );
    }
    return (
      <View style={{ minWidth: 0, flex: 1, overflow: "hidden" }}>{titleContent()}</View>
    );
  };

  const rightSlot = () => {
    const cm = currentMode();
    if (cm === "chat") {
      return (
        <View
          testID="chat-branch-tree-open"
          role="button"
          accessibilityLabel="分支结构"
          onPress={() => branchDialogOpen.set(true)}
          class="flex-row items-center justify-center"
          focusVisibleStyle={focusRing()}
          style={{
            height: 36,
            paddingLeft: 12,
            paddingRight: 12,
            borderRadius: 18,
            backgroundColor: c().fill2,
            gap: 5,
            flexShrink: 0,
          }}
        >
          <Icon name="gitBranch" size={14} color={c().label1} />
          <Text style={{ color: c().label1, fontSize: 12.5, fontWeight: "500" }}>分支结构</Text>
        </View>
      );
    }
    if (cm === "history") {
      tick();
      const bound = runtime.boundConversationId;
      return (
        <View class="flex-row items-center" style={{ gap: 6, flexShrink: 0 }}>
          {bound ? (
            <View
              testID="history-open-bound-chat"
              role="button"
              accessibilityLabel="当前会话与分支"
              tooltip="打开当前会话与分支结构"
              onPress={() => runtime.openChatPage(bound)}
              class="flex-row items-center justify-center"
              focusVisibleStyle={focusRing()}
              style={{
                height: 36,
                paddingLeft: 11,
                paddingRight: 11,
                borderRadius: 18,
                backgroundColor: c().fill2,
                gap: 5,
                flexShrink: 0,
              }}
            >
              <Icon name="gitBranch" size={14} color={c().label1} />
            </View>
          ) : null}
          <View
            testID="history-new-session"
            role="button"
            accessibilityLabel="新建会话"
            tooltip="新建会话"
            onPress={() => {
              runtime.requestNewSession();
              runtime.bindConversation(null);
              props.onNavigateHome();
            }}
            class="items-center justify-center"
            focusVisibleStyle={focusRing()}
            style={{ width: 44, height: 44, borderRadius: 22, flexShrink: 0 }}
          >
            <Icon name="edit" size={20} color={c().label1} />
          </View>
        </View>
      );
    }
    return <View style={{ width: 44, height: 44, flexShrink: 0 }} />;
  };

  const chatNodes = (): readonly ConversationNode[] => {
    const id = chatId();
    return id ? runtime.getNodes(id) : [];
  };

  return (
    <View
      testID="ai-proactive-shell"
      class="flex-col"
      style={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        paddingTop: props.narrow ? 44 : 4,
      }}
    >
      {/* 持久顶栏 */}
      <View
        class="flex-row items-center justify-between"
        style={{
          minHeight: topBarHeight(),
          paddingLeft: props.narrow ? 12 : 20,
          paddingRight: props.narrow ? 12 : 20,
          gap: 12,
          flexShrink: 0,
        }}
      >
        {leftSlot()}
        {rightSlot()}
      </View>

      {/* 双层切层舞台 */}
      <View style={{ position: "relative", flex: 1, minHeight: 0, width: "100%" }}>
        <Each of={leavingSlot() ? [leavingSlot()!] : []} key={(slot) => slot.key}>
          {(slot) => (
            <AnimatedLayerSlot slot={slot()} leaving={true}>
              {renderContent(slot().mode)}
            </AnimatedLayerSlot>
          )}
        </Each>

        <Each of={[currentSlot()]} key={(slot) => slot.key}>
          {(slot) => (
            <AnimatedLayerSlot slot={slot()} leaving={false}>
              {renderContent(slot().mode, (t) => historyTopTitle.set(t))}
            </AnimatedLayerSlot>
          )}
        </Each>
      </View>

      <BranchTreeDialog
        open={branchDialogOpen() && chatId() !== null}
        narrow={props.narrow}
        nodes={chatNodes()}
        activeNodeId={chatId() ? runtime.getActiveNodeId(chatId()) : null}
        isGenerating={runtime.isGenerating(chatId())}
        onActivate={(nodeId) => {
          const id = chatId();
          if (id) return runtime.activateNode(id, nodeId);
        }}
        onClose={() => branchDialogOpen.set(false)}
      />
    </View>
  );
}

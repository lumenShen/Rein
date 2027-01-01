// 主动服务 ↔ 全部历史 ↔ 单会话 ChatPage 持久舞台（1:1 复刻 AI-Bulter
// `features/home/proactive_chat_shell.tsx`）。
//
// 标题栏与动作（AI 设置 / 历史 / 返回 / 分支结构 / 新建会话）由标准页面壳绘制，
// 本组件只负责内容双层轨道与分支弹窗：
// - 内容双层轨道：`current`（`relative z-10 flex:1`）+ `leaving`（`absolute inset-0 z-0 pointer-events-none`），
//   用 `planLayerTransition` 驱动 Y 位移与透明度，`total_duration_ms + 20` 后只清理对应 leaving；
// - 单会话 `ChatPage` 由 `chatRuntime.chatPageConversationId` 驱动，作为第三种内部模式渲染，
//   不切换路由、不重挂常驻 `AiDock`。

import { Easing, View, cleanup, createAnimatedValue, effect, reduceMotion, signal, untracked } from "nsh";
import type { JSX, ViewStyle } from "nsh";
import { getChatRuntime } from "../../lib/chatRuntime.ts";
import { useRuntimeTick } from "../../lib/runtimeSignal.ts";
import { planLayerTransition, type LayerTransitionPlan } from "../../lib/layerTransition.ts";
import type { ChatProcessSettings } from "../../lib/chatDomain.ts";
import { ProactiveHomeView, type HomeAgendaItemLike } from "../../pages/ProactiveHomeView";
import { AiHistoryPage } from "../../pages/AiHistoryPage";
import { AiPage } from "../../pages/AiPage";
import type { LayerCommitDetail } from "../ElasticScrollView";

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

export function AiProactiveShell(props: AiProactiveShellProps): JSX.Element {
  const runtime = getChatRuntime();
  const tick = useRuntimeTick(runtime.subscribe);

  const mode = (): StageMode => {
    tick();
    if (runtime.chatPageConversationId !== null) return "chat";
    return props.activeLayer;
  };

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

  const renderContent = (slotMode: StageMode): JSX.Element => {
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
        onTopPullStart={prefetchHistory}
        onOpenItem={props.onOpenItem}
      />
    );
  };

  return (
    <View
      testID="ai-proactive-shell"
      class="flex-col"
      style={{
        flex: 1,
        minHeight: 0,
        width: "100%",
      }}
    >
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
              {renderContent(slot().mode)}
            </AnimatedLayerSlot>
          )}
        </Each>
      </View>
    </View>
  );
}

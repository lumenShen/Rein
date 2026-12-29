// 全局消息飞行过渡叠加层（1:1 复刻 AI-Bulter `features/chat/message_flight_layer.tsx`）。
//
// - 挂在根层 `overlay`（路由之上、跨切层常驻），只画 `pointerEvents: "none"` 克隆体；
// - 订阅 `globalMessageFlight`；状态机 `waiting`（2600ms 超时取消）→ 目标节点认领且可见后起飞；
// - 目标缺失宽限 500ms、离屏宽限 900ms、连续 2 帧矩形变化 ≤0.5px 后 `finish_message_flight`；
// - 每帧通过 `flightRegistry` 重测目标气泡与附件矩形，飞行途中跟随贴底滚动/切层位移；
// - 文字克隆：`px:16 py:10` 15/25.5、X/Y 独立贝塞尔插值、圆角 28→22/8、背景与文字色渐变、scale 1+0.02sin(πp)；
// - 附件克隆：`AttachmentTile` 按索引飞向目标附件瓦片位置。

import { Text, View, effect, reduceMotion, signal, windowSize } from "nsh";
import type { JSX } from "nsh";
import type { MessageFlight } from "../../lib/messageFlight.ts";
import {
  cancel_message_flight,
  finish_message_flight,
  get_message_flight_snapshot,
  set_message_flight_phase,
  subscribe_message_flight,
} from "../../lib/messageFlight.ts";
import {
  FLIGHT_DURATION_MS,
  TARGET_STABLE_FRAMES,
  flightPosition,
  isRectInViewport,
  rectsClose,
  type FlightPoint,
  type FlightRect,
} from "../../lib/messageFlightMath.ts";
import { getLastComposerTextRect, measureFlightTarget, type TargetMeasurement } from "../../lib/flightRegistry.ts";
import { palette, withAlpha } from "../../theme";
import { AttachmentTile } from "./AttachmentTile";

export interface ActiveMessageFlight {
  readonly id: string;
  readonly text: string;
  readonly variant: "sent" | "pending";
  readonly origin: FlightRect;
  readonly target: FlightRect;
}

export interface MessageFlightLayerProps {
  /** 兼容旧调用：若直接传 flight 也支持；默认订阅全局单例。 */
  readonly flight?: ActiveMessageFlight | null;
  readonly onComplete?: (id: string) => void;
  readonly testID?: string;
  readonly isConversationVisible?: (conversationId: string | null) => boolean;
}

interface GhostTextFrame {
  readonly x: number;
  readonly y: number;
  readonly opacity: number;
  readonly scale: number;
  readonly mix: number;
}

interface GhostChipFrame {
  readonly x: number;
  readonly y: number;
  readonly opacity: number;
  readonly scale: number;
}

export function MessageFlightLayer(props: MessageFlightLayerProps = {}): JSX.Element {
  const c = () => palette();
  const version = signal(0);
  effect(() => {
    const unsubscribe = subscribe_message_flight(() => version.update((v) => v + 1));
    return unsubscribe;
  });

  const snapshot = (): MessageFlight | null => {
    version();
    return props.flight !== undefined ? null : get_message_flight_snapshot();
  };

  const targetState = signal<{
    text: GhostTextFrame | null;
    chips: readonly GhostChipFrame[];
  }>({ text: null, chips: [] });

  // 每帧驱动的状态机（单个 effect 跟踪 flight.id）
  effect(() => {
    const flight = snapshot();
    if (!flight) {
      targetState.set({ text: null, chips: [] });
      return;
    }
    let reduced = false;
    try {
      reduced = reduceMotion() === true;
    } catch {
      reduced = false;
    }
    if (reduced || typeof requestAnimationFrame !== "function") {
      cancel_message_flight(flight.id);
      return;
    }

    const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
    const mountedAt = nowMs();
    let phase: "waiting" | "flying" = flight.phase === "flying" ? "flying" : "waiting";
    let flightStartedAt = phase === "flying" ? mountedAt - 1 : 0;
    let fromText: FlightPoint | null = flight.source.text;
    let fromChips: FlightPoint[] = flight.source.attachments;
    const textRect = getLastComposerTextRect();
    let lastTarget: TargetMeasurement | null = null;
    let stableFrames = 0;
    let targetMissingSince: number | null = null;
    let offscreenSince: number | null = null;
    let rafId: number | null = null;
    let disposed = false;
    let measuring = false;

    // 初始静态位置（起飞前贴在输入框文字/附件位置）
    targetState.set({
      text: flight.content
        ? {
            x: fromText?.x ?? -9999,
            y: fromText?.y ?? -9999,
            opacity: fromText ? 1 : 0,
            scale: 1,
            mix: 0,
          }
        : null,
      chips: flight.attachments.map((_, i) => ({
        x: fromChips[i]?.x ?? -9999,
        y: fromChips[i]?.y ?? -9999,
        opacity: fromChips[i] ? 1 : 0,
        scale: 1,
      })),
    });

    const applyPositions = (target: TargetMeasurement, progress: number, from: FlightRect | null) => {
      const lift = 1 + 0.02 * Math.sin(Math.PI * progress);
      let textFrame: GhostTextFrame | null = null;
      if (flight.content) {
        const to = target.bubble;
        if (to && fromText) {
          const pos = flightPosition(fromText, { x: to.left, y: to.top }, progress);
          textFrame = { x: pos.x, y: pos.y, opacity: 1, scale: lift, mix: progress };
        } else if (to) {
          textFrame = { x: to.left, y: to.top, opacity: 1, scale: lift, mix: progress };
        } else {
          textFrame = {
            x: fromText?.x ?? textRect?.left ?? -9999,
            y: fromText?.y ?? textRect?.top ?? -9999,
            opacity: Math.max(0, 1 - progress),
            scale: lift,
            mix: progress * 0.5,
          };
        }
      }
      const chips: GhostChipFrame[] = flight.attachments.map((_, index) => {
        const to = target.attachments[index];
        const from = fromChips[index];
        if (to && from) {
          const pos = flightPosition(from, { x: to.left, y: to.top }, progress);
          return { x: pos.x, y: pos.y, opacity: 1, scale: lift };
        }
        if (to) return { x: to.left, y: to.top, opacity: 1, scale: lift };
        return {
          x: from?.x ?? -9999,
          y: from?.y ?? -9999,
          opacity: Math.max(0, 1 - progress),
          scale: lift,
        };
      });
      targetState.set({ text: textFrame, chips });
    };

    const step = async (current: MessageFlight, now: number): Promise<void> => {
      if (phase === "waiting" && now - mountedAt > 2600) {
        cancel_message_flight(current.id);
        return;
      }
      const targetNodeId = current.target_node_id;
      if (!targetNodeId) return;

      if (
        current.conversation_id !== null &&
        props.isConversationVisible &&
        !props.isConversationVisible(current.conversation_id)
      ) {
        cancel_message_flight(current.id);
        return;
      }

      if (measuring) return;
      measuring = true;
      let target: TargetMeasurement | null = null;
      try {
        target = await measureFlightTarget(targetNodeId);
      } finally {
        measuring = false;
      }
      if (disposed) return;
      // 测量期间可能已完成或被取消
      if (get_message_flight_snapshot()?.id !== current.id) return;

      const hasAnchor = target !== null && (target.bubble !== null || target.attachments.length > 0);
      if (!target || !hasAnchor) {
        if (targetMissingSince === null) targetMissingSince = now;
        if (now - targetMissingSince > 500) {
          cancel_message_flight(current.id);
        }
        return;
      }
      targetMissingSince = null;

      const vw = windowSize().width;
      const vh = windowSize().height;
      const rects = [target.bubble, ...target.attachments].filter((r): r is FlightRect => r !== null);
      const fullyVisible = rects.length > 0 && rects.every((r) => isRectInViewport(r, vw, vh));
      if (!fullyVisible) {
        if (offscreenSince === null) offscreenSince = now;
        if (now - offscreenSince > 900) {
          cancel_message_flight(current.id);
        }
        return;
      }
      offscreenSince = null;

      if (phase === "waiting") {
        phase = "flying";
        flightStartedAt = now;
        fromText = current.source.text;
        fromChips = current.source.attachments;
        set_message_flight_phase(current.id, "flying");
      }

      const progress = Math.min(1, Math.max(0, (now - flightStartedAt) / FLIGHT_DURATION_MS));
      applyPositions(target, progress, textRect);

      if (progress >= 1) {
        if (lastTarget && rectsClose(lastTarget.bubble, target.bubble) && lastTarget.attachments.length === target.attachments.length && target.attachments.every((r, i) => rectsClose(lastTarget!.attachments[i] ?? null, r))) {
          stableFrames += 1;
        } else {
          stableFrames = 0;
        }
        lastTarget = target;
        if (stableFrames >= TARGET_STABLE_FRAMES) {
          finish_message_flight(current.id);
        }
      }
    };

    const tick = (now: number) => {
      if (disposed) return;
      rafId = null;
      const current = get_message_flight_snapshot();
      if (!current) return;
      try {
        void step(current, now);
      } catch {
        cancel_message_flight(current.id);
      }
      if (!disposed) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = null;
    };
  });

  const renderFlight = snapshot();
  const st = targetState();

  return (
    <If when={renderFlight !== null}>
      <View
        testID={props.testID ?? "message-flight-layer"}
        accessibilityElementsHidden={true}
        style={{
          position: "fixed",
          left: 0,
          top: 0,
          width: windowSize().width,
          height: windowSize().height,
          zIndex: 40,
          pointerEvents: "none",
          overflow: "hidden",
        }}
      >
        <If when={renderFlight !== null && st.text !== null}>
          <View
            style={{
              position: "absolute",
              left: st.text?.x ?? 0,
              top: st.text?.y ?? 0,
              width: Math.max(40, Math.min(680, getLastComposerTextRect()?.width ?? 320)),
              paddingLeft: 16,
              paddingRight: 16,
              paddingTop: 10,
              paddingBottom: 10,
              borderTopLeftRadius: 28 + (22 - 28) * (st.text?.mix ?? 0),
              borderTopRightRadius: 28 + (22 - 28) * (st.text?.mix ?? 0),
              borderBottomLeftRadius: 28 + (22 - 28) * (st.text?.mix ?? 0),
              borderBottomRightRadius: 28 + (8 - 28) * (st.text?.mix ?? 0),
              backgroundColor:
                renderFlight?.variant === "pending"
                  ? withAlpha("#ffffff", 0.74 * (st.text?.mix ?? 0))
                  : withAlpha("#23262d", st.text?.mix ?? 0),
              opacity: st.text?.opacity ?? 1,
              transform: [{ scale: st.text?.scale ?? 1 }],
            }}
          >
            <Text
              style={{
                color:
                  (st.text?.mix ?? 0) > 0.5
                    ? renderFlight?.variant === "pending"
                      ? c().label1
                      : "#ffffff"
                    : c().label1,
                fontSize: 15,
                lineHeight: 25.5,
              }}
            >
              {renderFlight?.content ?? ""}
            </Text>
          </View>
        </If>

        {renderFlight !== undefined && renderFlight !== null
          ? renderFlight.attachments.map((attachment, index) => {
              const chip = st.chips[index];
              if (!chip) return null;
              return (
                <View
                  style={{
                    position: "absolute",
                    left: chip.x,
                    top: chip.y,
                    opacity: chip.opacity,
                    transform: [{ scale: chip.scale }],
                  }}
                >
                  <AttachmentTile
                    variant="flight"
                    item={{
                      id: `flight_${index}`,
                      name: attachment.name,
                      kind: attachment.kind === "image" ? "image" : "file",
                      previewUrl: attachment.preview_url ?? null,
                    }}
                  />
                </View>
              );
            })
          : null}
      </View>
    </If>
  );
}

// 消息飞行认领状态机（1:1 复刻 AI-Bulter `features/chat/message_flight.ts`）。
//
// 不依赖 `nsh`：用订阅者集合 + 可注入 reducedMotion 判定，便于单测与 NSH signal 桥接。

import {
  attachmentsMatch,
  type FlightAttachment,
  type FlightPoint,
} from "./messageFlightMath.ts";

export interface MessageFlightSource {
  text: FlightPoint | null;
  attachments: FlightPoint[];
}

export interface MessageFlight {
  id: string;
  conversation_id: string | null;
  content: string;
  attachments: FlightAttachment[];
  source: MessageFlightSource;
  started_at: number;
  baseline_ids: ReadonlySet<string>;
  target_node_id: string | null;
  target_pending_id: string | null;
  variant: "sent" | "pending";
  phase: "waiting" | "flying";
}

export interface StartMessageFlightInput {
  conversation_id: string | null;
  content: string;
  attachments: readonly FlightAttachment[];
  source: MessageFlightSource;
  baseline_ids: Iterable<string>;
  variant?: "sent" | "pending";
  target_pending_id?: string | null;
}

export interface ClaimMessageFlightInput {
  node_id: string;
  conversation_id: string | null;
  content: string;
  attachments: readonly FlightAttachment[];
  created_at: number;
}

export const CLAIM_TIME_TOLERANCE_MS = 2000;

type Listener = () => void;

let reducedMotionResolver: () => boolean = () => false;
export function setMessageFlightReducedMotionResolver(resolver: (() => boolean) | null): void {
  reducedMotionResolver = resolver ?? (() => false);
}

export class MessageFlightController {
  private current: MessageFlight | null = null;
  private readonly listeners = new Set<Listener>();
  private seq = 0;
  private readonly isReducedMotion: () => boolean;

  constructor(isReducedMotion: () => boolean = () => reducedMotionResolver()) {
    this.isReducedMotion = isReducedMotion;
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): MessageFlight | null => this.current;

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  start(input: StartMessageFlightInput): string | null {
    if (this.isReducedMotion()) return null;
    const content = input.content.trim();
    if (!content && input.attachments.length === 0) return null;
    this.seq += 1;
    const id = `flight_${Date.now().toString(36)}_${this.seq.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    this.current = {
      id,
      conversation_id: input.conversation_id,
      content,
      attachments: input.attachments.map((item) => ({ ...item })),
      source: {
        text: input.source.text ? { ...input.source.text } : null,
        attachments: input.source.attachments.map((point) => ({ ...point })),
      },
      started_at: Date.now(),
      baseline_ids: new Set(input.baseline_ids),
      target_node_id: null,
      target_pending_id: input.target_pending_id ?? null,
      variant: input.variant ?? "sent",
      phase: "waiting",
    };
    this.emit();
    return id;
  }

  claim(input: ClaimMessageFlightInput): boolean {
    return this.claimForVariant(input, "sent");
  }

  claimPending(input: ClaimMessageFlightInput): boolean {
    return this.claimForVariant(input, "pending");
  }

  private claimForVariant(
    input: ClaimMessageFlightInput,
    expectedVariant: "sent" | "pending",
  ): boolean {
    const flight = this.current;
    if (!flight || flight.variant !== expectedVariant) return false;
    if (expectedVariant === "pending" && flight.target_pending_id !== input.node_id) {
      return false;
    }
    if (flight.target_node_id !== null) {
      return flight.target_node_id === input.node_id;
    }
    if (flight.phase !== "waiting") return false;
    if (flight.baseline_ids.has(input.node_id)) return false;
    if (flight.conversation_id !== null && flight.conversation_id !== input.conversation_id) {
      return false;
    }
    if (input.created_at < flight.started_at - CLAIM_TIME_TOLERANCE_MS) return false;
    const actualContent = input.content.trim();
    if (actualContent !== flight.content) {
      const synthesizedAttachmentText =
        flight.content === "" &&
        flight.attachments.length > 0 &&
        actualContent.length > 0;
      if (!synthesizedAttachmentText) return false;
    }
    if (!attachmentsMatch(flight.attachments, input.attachments)) return false;

    this.current = {
      ...flight,
      conversation_id: flight.conversation_id ?? input.conversation_id,
      target_node_id: input.node_id,
    };
    this.emit();
    return true;
  }

  setPhase(id: string, phase: "flying"): void {
    if (!this.current || this.current.id !== id || this.current.phase === phase) return;
    this.current = { ...this.current, phase };
    this.emit();
  }

  finish(id: string): void {
    if (!this.current || this.current.id !== id) return;
    this.current = null;
    this.emit();
  }

  cancel(id?: string): void {
    if (!this.current) return;
    if (id !== undefined && this.current.id !== id) return;
    this.current = null;
    this.emit();
  }
}

/** 全局单例（与原版模块级单实例一致）+ NSH signal 版本由 `MessageFlightLayer` 订阅。 */
export const globalMessageFlight = new MessageFlightController();

export const start_message_flight = (input: StartMessageFlightInput): string | null =>
  globalMessageFlight.start(input);
export const claim_message_flight = (input: ClaimMessageFlightInput): boolean =>
  globalMessageFlight.claim(input);
export const claim_pending_message_flight = (input: ClaimMessageFlightInput): boolean =>
  globalMessageFlight.claimPending(input);
export const set_message_flight_phase = (id: string, phase: "flying"): void =>
  globalMessageFlight.setPhase(id, phase);
export const finish_message_flight = (id: string): void => globalMessageFlight.finish(id);
export const cancel_message_flight = (id?: string): void => globalMessageFlight.cancel(id);
export const get_message_flight_snapshot = (): MessageFlight | null =>
  globalMessageFlight.getSnapshot();
export const subscribe_message_flight = (listener: Listener): (() => void) =>
  globalMessageFlight.subscribe(listener);

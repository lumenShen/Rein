// 对话过程摘要队列调度器（1:1 复刻 AI-Bulter `features/chat/summary_queue.ts`）。
//
// 纯逻辑模块：不 import `nsh`，可由 `node --test` 直接断言。
//
// 提供两套接口：
// 1. `SummaryQueueController`（早期移植版，旧测试与旧调用仍在用）：按 `roundId`
//    隔离 + 300ms 最小驻留节奏；
// 2. `SummaryRoundController`（AI-Bulter 完整语义）：支持开始/结束轮次、占位项
//    「正在思考…」、同 id 摘要更新合并、切换过渡 key 与结束隐藏策略。

import type { SummaryItem } from "./aiChatTypes";

/** 切换动画与单条摘要等待换入的最大生命周期（毫秒）。 */
export const MAX_SUMMARY_SWAP_MS = 300;

export type SummaryKind = "thinking" | "tool" | "search" | "schedule" | "memory" | "done";

export interface SummaryEntry {
  readonly id: string;
  readonly roundId: string;
  readonly kind: SummaryKind;
  readonly label: string;
}

export class SummaryQueueController {
  private roundId: string | null = null;
  private current: SummaryEntry | null = null;
  private queue: SummaryEntry[] = [];
  private lastSwapMs = 0;

  getCurrent(): SummaryEntry | null {
    return this.current;
  }

  pendingCount(): number {
    return this.queue.length;
  }

  /** 推入一条新摘要；如果换了轮次则重置。返回是否立即切换了当前显示项。 */
  enqueue(entry: SummaryEntry, nowMs: number): boolean {
    if (this.roundId !== entry.roundId) {
      this.roundId = entry.roundId;
      this.queue = [];
      this.current = entry;
      this.lastSwapMs = nowMs;
      return true;
    }

    if (
      this.current !== null &&
      this.current.label === entry.label &&
      this.current.kind === entry.kind
    ) {
      return false;
    }

    const elapsed = nowMs - this.lastSwapMs;
    if (this.current === null || (this.queue.length === 0 && elapsed >= MAX_SUMMARY_SWAP_MS)) {
      this.current = entry;
      this.lastSwapMs = nowMs;
      return true;
    }

    // 队列只保留最多 2 条最新待播项，避免积压落后实时状态
    if (this.queue.length >= 2) {
      this.queue = [this.queue[this.queue.length - 1], entry];
    } else {
      this.queue.push(entry);
    }
    return false;
  }

  /** 尝试推进到下一条摘要；返回距离下次可切换还需等待的毫秒数（0 表示无待播项）。 */
  tick(nowMs: number): { readonly changed: boolean; readonly nextDelayMs: number } {
    if (this.queue.length === 0) {
      return { changed: false, nextDelayMs: 0 };
    }
    const elapsed = nowMs - this.lastSwapMs;
    if (elapsed < MAX_SUMMARY_SWAP_MS) {
      return { changed: false, nextDelayMs: MAX_SUMMARY_SWAP_MS - elapsed };
    }
    const next = this.queue.shift()!;
    this.current = next;
    this.lastSwapMs = nowMs;
    return {
      changed: true,
      nextDelayMs: this.queue.length > 0 ? MAX_SUMMARY_SWAP_MS : 0,
    };
  }

  reset(): void {
    this.roundId = null;
    this.current = null;
    this.queue = [];
    this.lastSwapMs = 0;
  }
}

/* ───────── AI-Bulter 完整语义的轮次摘要控制器 ───────── */

export interface SummaryRoundOptions {
  /** 单条摘要切换动画的最长驻留周期（毫秒），默认且上限 300ms。 */
  readonly minShowMs?: number;
  /** 本轮结束时若当前条未满切换周期，是否立即隐藏（默认 true）。 */
  readonly hideImmediatelyOnRoundEnd?: boolean;
}

export interface SummaryRoundSnapshot {
  readonly visible: boolean;
  readonly current: SummaryItem | null;
  readonly previous: SummaryItem | null;
  readonly transitionKey: number;
}

export const EMPTY_SUMMARY_SNAPSHOT: SummaryRoundSnapshot = {
  visible: false,
  current: null,
  previous: null,
  transitionKey: 0,
};

/** 当前轮次的占位摘要：等待第一段真实思考/工具摘要到达。 */
export function waitingSummary(roundId: string, createdAt: number = Date.now()): SummaryItem {
  return {
    id: `__waiting__${roundId}`,
    roundId,
    text: "正在思考…",
    behavior: "思考",
    icon: "brain",
    source: "thinking_summary",
    createdAt,
  };
}

export class SummaryRoundController {
  private readonly roundId: string;
  private readonly minShowMs: number;
  private readonly hideImmediatelyOnRoundEnd: boolean;
  private readonly onChange: (snapshot: SummaryRoundSnapshot) => void;

  private queue: SummaryItem[] = [];
  private seenIds = new Set<string>();
  private current: SummaryItem | null = null;
  private previous: SummaryItem | null = null;
  private isPlaceholder = false;
  private isLocked = false;
  private roundActive = false;
  private visible = false;
  private transitionKey = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(
    roundId: string,
    options: SummaryRoundOptions,
    onChange: (snapshot: SummaryRoundSnapshot) => void,
  ) {
    this.roundId = roundId;
    this.minShowMs = Math.min(
      MAX_SUMMARY_SWAP_MS,
      Math.max(0, options.minShowMs ?? MAX_SUMMARY_SWAP_MS),
    );
    this.hideImmediatelyOnRoundEnd = options.hideImmediatelyOnRoundEnd ?? true;
    this.onChange = onChange;
  }

  getSnapshot(): SummaryRoundSnapshot {
    return {
      visible: this.visible,
      current: this.current,
      previous: this.previous,
      transitionKey: this.transitionKey,
    };
  }

  startRound(): void {
    if (this.disposed) return;
    this.roundActive = true;
    this.visible = true;
    if (!this.current) {
      this.isPlaceholder = true;
      this.current = waitingSummary(this.roundId);
    }
    this.emit();
    this.pump();
  }

  enqueue(item: SummaryItem): void {
    if (this.disposed || item.roundId !== this.roundId) {
      return;
    }
    if (this.seenIds.has(item.id)) {
      // 同 id 的条目发生更新（如连续思考段更新摘要）：文本未变仅静默同步，
      // 文本变更按切换节奏平滑过渡，避免异常重复条目。
      if (this.current && this.current.id === item.id) {
        const textChanged = this.current.text !== item.text;
        if (!textChanged) {
          this.current = item;
          this.emit();
          return;
        }
        if (!this.roundActive) return;
        if (!this.isLocked || this.isPlaceholder) {
          this.applyTransition(item);
        } else {
          const queuedIndex = this.queue.findIndex((queued) => queued.id === item.id);
          if (queuedIndex >= 0) {
            this.queue[queuedIndex] = item;
          } else {
            this.queue.unshift(item);
          }
        }
      } else {
        this.queue = this.queue.map((queued) => (queued.id === item.id ? item : queued));
      }
      return;
    }
    this.seenIds.add(item.id);
    if (!this.roundActive) return;
    this.queue.push(item);
    this.pump();
  }

  endRound(): void {
    if (this.disposed) return;
    this.roundActive = false;
    this.queue = [];
    if (this.hideImmediatelyOnRoundEnd || !this.isLocked || this.isPlaceholder) {
      this.clearTimer();
      this.isLocked = false;
      this.visible = false;
      this.emit();
    }
    // 否则保持可见直到当前计时结束，在 timer 回调中收尾隐藏。
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
    this.queue = [];
  }

  private pump(): void {
    if (this.disposed || !this.roundActive) return;
    if (this.isLocked && !this.isPlaceholder) return;
    const next = this.queue.shift();
    if (!next) return;
    this.applyTransition(next);
  }

  private applyTransition(next: SummaryItem): void {
    this.clearTimer();
    this.previous = this.current;
    this.current = next;
    this.isPlaceholder = false;
    this.visible = true;
    this.isLocked = true;
    this.transitionKey += 1;
    this.emit();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.isLocked = false;
      if (this.disposed) return;
      if (!this.roundActive) {
        this.visible = false;
        this.emit();
        return;
      }
      this.pump();
    }, this.minShowMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private emit(): void {
    if (this.disposed) return;
    this.onChange(this.getSnapshot());
  }
}

export interface SummaryRoundQueueOptions extends SummaryRoundOptions {
  /** 轮次结束后是否常驻显示最后一条摘要（AI-Bulter `keepSummaryBarAfterRoundEnd`）。 */
  readonly keepSummaryBarAfterRoundEnd?: boolean;
}

// LocalAiEngine 内部状态类型、审批超时常量与消息/日程转换。
//
// 从 local/ai.ts 拆出。方法模块（./ai/methods/）要用这些符号，如果留在
// ai.ts 就会形成 `ai.ts → methods → ai.ts` 的运行时循环——
// interface 可以用 `import type` 规避，但常量与函数是值，必须搬出来。

import type { ApprovalRequestView, MessageDto, RunEvent } from "../../http.ts";
import type { LocalMessage } from "../store.ts";
import { dateKeyOf, startOfDay, uuid } from "../model.ts";

export interface PendingApproval {
  readonly view: ApprovalRequestView;
  readonly resolve: (decision: "once" | "always" | "deny") => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface ActiveLocalRun {
  readonly runId: string;
  readonly conversationId: string;
  readonly events: RunEvent[];
  status: "running" | "completed" | "interrupted";
  cancelled: boolean;
  readonly abort: AbortController;
  readonly approvals: Map<string, PendingApproval>;
  /** 运行中插话，在下一个模型步边界进入对话。 */
  readonly steers: string[];
}

export interface StepRecord {
  readonly title: string;
  readonly tool: string;
  readonly ok: boolean;
}

export const APPROVAL_TIMEOUT_MS = 120_000;

export function parseQuickAgenda(raw: string, nowMs: number): Record<string, unknown> {
  let rest = raw;
  let targetMs = nowMs;
  if (/明天|明日/.test(rest)) {
    targetMs = nowMs + 86_400_000;
    rest = rest.replace(/明天|明日/g, "").trim();
  } else if (/今天|今日/.test(rest)) {
    rest = rest.replace(/今天|今日/g, "").trim();
  }
  let startTime: string | undefined;
  const timeMatch = /(\d{1,2})\s*[:：点时]\s*(\d{1,2})?/.exec(rest);
  if (timeMatch) {
    const hh = String(Math.min(23, Math.max(0, Number.parseInt(timeMatch[1], 10)))).padStart(2, "0");
    const mm = String(
      timeMatch[2] ? Math.min(59, Math.max(0, Number.parseInt(timeMatch[2], 10))) : 0,
    ).padStart(2, "0");
    startTime = `${hh}:${mm}`;
    rest = rest.replace(timeMatch[0], "").trim();
  }
  return {
    title: rest.length > 0 ? rest : raw,
    date: dateKeyOf(targetMs),
    ...(startTime ? { start_time: startTime } : {}),
    duration_minutes: 60,
  };
}

export function toMessageDto(msg: LocalMessage): MessageDto {
  return {
    message_id: msg.message_id,
    conversation_id: msg.conversation_id,
    role: msg.role,
    text: msg.text,
    parts: msg.parts ? [...msg.parts] : undefined,
    state: msg.state,
    run_id: msg.run_id ?? null,
    seq: msg.seq,
    created_at: msg.created_at,
  };
}

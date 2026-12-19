// 「run」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，方法体未改动；
// 首参补 `this: LocalAiEngine` 是因为对象字面量的方法默认没有 this 类型。

import type { LocalAiEngine } from "../../ai.ts";
import type { RunCreated, RunPage } from "../../../http.ts";
import { HostApiError } from "../../../http.ts";
import type { LocalMessage } from "../../store.ts";
import type { ActiveLocalRun } from "../shared.ts";
import { uuid } from "../../model.ts";

export interface RunMethods {
  createRun(conversationId: string, prompt: string): Promise<RunCreated> ;
  getRun(runId: string, afterSeq?: number): Promise<RunPage> ;
  hasRun(runId: string): boolean ;
  cancelRun(runId: string): Promise<void> ;
  steerRun(runId: string, text: string): Promise<{ queued: number }> ;
}

export const runMethods = {
  async createRun(this: LocalAiEngine, conversationId: string, prompt: string): Promise<RunCreated> {
    const trimmed = prompt.trim();
    if (trimmed.length === 0) {
      throw new HostApiError("INVALID_REQUEST", 400, "prompt 不能为空");
    }
    const now = this.nowMs();
    const runId = `run_${uuid()}`;

    await this.store.mutate((doc) => {
      const exists = doc.conversations.some((c) => c.conversation_id === conversationId);
      const nextSeq =
        doc.messages
          .filter((m) => m.conversation_id === conversationId)
          .reduce((hi, m) => Math.max(hi, m.seq), 0) + 1;
      const autoTitle = [...trimmed].slice(0, 24).join("");
      const conversations = exists
        ? doc.conversations.map((c) =>
            c.conversation_id === conversationId
              ? { ...c, title: c.title ?? autoTitle, updated_at: now }
              : c,
          )
        : [
            ...doc.conversations,
            {
              conversation_id: conversationId,
              title: autoTitle,
              created_at: now,
              updated_at: now,
              dirty: true,
            },
          ];
      const userMsg: LocalMessage = {
        message_id: `msg_${uuid()}`,
        conversation_id: conversationId,
        role: "user",
        text: trimmed,
        parts: [{ kind: "text", text: trimmed, format: "plain" }],
        state: "final",
        run_id: null,
        seq: nextSeq,
        created_at: now,
        dirty: true,
      };
      return {
        ...doc,
        conversations,
        messages: [...doc.messages, userMsg],
        seq: doc.seq + 1,
        updated_at: now,
      };
    });

    const run: ActiveLocalRun = {
      runId,
      conversationId,
      events: [{ kind: "run.started", seq: 1, payload: { run_id: runId } }],
      status: "running",
      cancelled: false,
      abort: new AbortController(),
      approvals: new Map(),
      steers: [],
    };
    this.runs.set(runId, run);
    // 清理过旧的已结束 run，防止长时间运行内存增长。
    if (this.runs.size > 60) {
      for (const [id, entry] of this.runs) {
        if (entry.status !== "running") {
          this.runs.delete(id);
          if (this.runs.size <= 40) break;
        }
      }
    }

    void this.driveRun(run, trimmed);

    return {
      run_id: runId,
      conversation_id: conversationId,
      status: "running",
    };
  },

  async getRun(this: LocalAiEngine, runId: string, afterSeq = 0): Promise<RunPage> {
    const run = this.runs.get(runId);
    if (!run) {
      throw new HostApiError("NOT_FOUND", 404, `Run 不存在：${runId}`);
    }
    const events = run.events.filter((e) => e.seq > afterSeq);
    const cursor = run.events.length > 0 ? run.events[run.events.length - 1].seq : afterSeq;
    return {
      run_id: run.runId,
      events,
      cursor,
      has_more: false,
      status: run.status,
    };
  },

  hasRun(this: LocalAiEngine, runId: string): boolean {
    return this.runs.has(runId);
  },

  async cancelRun(this: LocalAiEngine, runId: string): Promise<void> {
    const run = this.runs.get(runId);
    if (!run || run.status !== "running") return;
    run.cancelled = true;
    run.abort.abort();
    for (const [reqId, pending] of run.approvals) {
      clearTimeout(pending.timer);
      run.approvals.delete(reqId);
      pending.resolve("deny");
    }
  },

  async steerRun(this: LocalAiEngine, runId: string, text: string): Promise<{ queued: number }> {
    const run = this.runs.get(runId);
    const trimmed = text.trim();
    if (!run || run.status !== "running") {
      throw new HostApiError("RUN_NOT_RUNNING", 409, "这次回答已经结束，请作为新消息发送");
    }
    if (trimmed.length === 0) {
      throw new HostApiError("INVALID_REQUEST", 400, "插话内容不能为空");
    }
    // 插话也是用户说过的话：立刻写进会话历史，免得回答结束后丢失。
    const now = this.nowMs();
    await this.store.mutate((doc) => {
      const nextSeq =
        doc.messages
          .filter((m) => m.conversation_id === run.conversationId)
          .reduce((hi, m) => Math.max(hi, m.seq), 0) + 1;
      const userMsg: LocalMessage = {
        message_id: `msg_${uuid()}`,
        conversation_id: run.conversationId,
        role: "user",
        text: trimmed,
        parts: [{ kind: "text", text: trimmed, format: "plain" }],
        state: "final",
        run_id: run.runId,
        seq: nextSeq,
        created_at: now,
        dirty: true,
      };
      return {
        ...doc,
        messages: [...doc.messages, userMsg],
        conversations: doc.conversations.map((c) =>
          c.conversation_id === run.conversationId ? { ...c, updated_at: now } : c,
        ),
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
    run.steers.push(trimmed);
    return { queued: run.steers.length };
  }
};

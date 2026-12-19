// 「approvals」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，方法体未改动；
// 首参补 `this: LocalAiEngine` 是因为对象字面量的方法默认没有 this 类型。

import type { LocalAiEngine } from "../../ai.ts";
import type { ApprovalRequestView, ReflectResponse, StandingApprovalsResponse } from "../../../http.ts";
import type { LocalMemory } from "../../store.ts";
import { LOCAL_REGISTERED_TOOLS, MAX_REFLECT_ITEMS, buildReflectPrompt, extractOfflineReflectCandidates, isSensitiveContent, parseReflectCandidates } from "../reflect.ts";
import { resolveActiveProvider } from "../model.ts";
import { startOfDay, uuid } from "../../model.ts";

export interface ApprovalMethods {
  listStandingApprovals(): Promise<StandingApprovalsResponse> ;
  revokeStandingApproval(toolName: string): Promise<{ tool: string; revoked: boolean }> ;
  listApprovals(runId: string): Promise<ApprovalRequestView[]> ;
  decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> ;
  runReflect(force?: boolean): Promise<ReflectResponse> ;
}

export const approvalMethods = {
  async listStandingApprovals(this: LocalAiEngine): Promise<StandingApprovalsResponse> {
    const snapshot = await this.store.coreSnapshot();
    return {
      standing: [...snapshot.standing_approvals],
      tools: [...LOCAL_REGISTERED_TOOLS],
    };
  },

  async revokeStandingApproval(this: LocalAiEngine, toolName: string): Promise<{ tool: string; revoked: boolean }> {
    const now = this.nowMs();
    let revoked = false;
    await this.store.mutate((doc) => {
      const next = doc.standing_approvals.filter((s) => s.tool !== toolName);
      revoked = next.length !== doc.standing_approvals.length;
      if (!revoked) return doc;
      return {
        ...doc,
        standing_approvals: next,
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
    return { tool: toolName, revoked };
  },

  async listApprovals(this: LocalAiEngine, runId: string): Promise<ApprovalRequestView[]> {
    const run = this.runs.get(runId);
    if (!run) return [];
    return [...run.approvals.values()].map((item) => item.view);
  },

  async decideApproval(this: LocalAiEngine, 
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> {
    const run = this.runs.get(runId);
    const pending = run?.approvals.get(requestId);
    if (!pending) return;
    run!.approvals.delete(requestId);
    clearTimeout(pending.timer);
    if (decision === "always") {
      const now = this.nowMs();
      await this.store.mutate((doc) => {
        const rest = doc.standing_approvals.filter((s) => s.tool !== pending.view.tool);
        return {
          ...doc,
          standing_approvals: [
            ...rest,
            {
              tool: pending.view.tool,
              title: pending.view.title,
              risk: pending.view.risk,
              created_at_ms: now,
            },
          ],
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
    }
    pending.resolve(decision);
  },

  async runReflect(this: LocalAiEngine, force = false): Promise<ReflectResponse> {
    const now = this.nowMs();
    const dayStart = startOfDay(now);
    const snapshot = await this.store.coreSnapshot();

    if (!force && snapshot.reflect_marker !== null && snapshot.reflect_marker.last_day_ms === dayStart) {
      return {
        memory_ids: [],
        skipped: 0,
        material_count: 0,
        already_ran_today: true,
        written: snapshot.reflect_marker.written,
      };
    }

    const todayMessages = snapshot.messages.filter((m) => m.created_at >= dayStart && m.text.trim().length > 0);
    const todayNotes = snapshot.notes.filter((n) => n.at >= dayStart && n.text.trim().length > 0);
    const material = [
      ...todayMessages.slice(-200).map((m) => `${m.role}: ${m.text.trim()}`),
      ...todayNotes.map((n) => `note: ${n.text.trim()}`),
    ];

    if (material.length === 0) {
      return {
        memory_ids: [],
        skipped: 0,
        material_count: 0,
        already_ran_today: false,
      };
    }

    const resolved = resolveActiveProvider(snapshot.providers);
    let rawCandidates: string[];
    if (resolved && resolved.model) {
      const reply = await this.callChatCompletion(
        resolved.provider,
        resolved.model,
        [{ role: "user", content: buildReflectPrompt(material) }],
        [],
        undefined,
      );
      rawCandidates = parseReflectCandidates(reply.content);
    } else {
      rawCandidates = extractOfflineReflectCandidates(todayMessages, todayNotes);
    }

    const existingTexts = new Set(snapshot.memories.map((m) => m.content.trim()));
    const newMemories: LocalMemory[] = [];
    let skipped = 0;
    for (const candidate of rawCandidates) {
      if (newMemories.length >= MAX_REFLECT_ITEMS) break;
      const clean = candidate.trim();
      if (clean.length === 0 || isSensitiveContent(clean) || existingTexts.has(clean)) {
        skipped += 1;
        continue;
      }
      existingTexts.add(clean);
      newMemories.push({
        memory_id: `mem_${uuid()}`,
        kind: "fact",
        content: clean,
        source: "model_candidate",
        confidence: 0.5,
        created_at: now,
        dirty: true,
      });
    }

    await this.store.mutate((doc) => ({
      ...doc,
      memories: [...doc.memories, ...newMemories],
      reflect_marker: { last_day_ms: dayStart, written: newMemories.length },
      seq: doc.seq + 1,
      updated_at: now,
    }));

    return {
      memory_ids: newMemories.map((m) => m.memory_id),
      skipped,
      material_count: material.length,
      already_ran_today: false,
    };
  }
};

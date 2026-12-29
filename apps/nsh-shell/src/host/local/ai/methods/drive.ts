// 「drive」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，方法体未改动；
// 首参补 `this: LocalAiEngine` 是因为对象字面量的方法默认没有 this 类型。

import type { LocalAiEngine } from "../../ai.ts";
import type { MessagePartDto } from "../../../http.ts";
import type { LocalMessage, LocalSnapshot, StoredLocalProvider } from "../../store.ts";
import { OPENAI_TOOL_SCHEMAS, buildSystemPrompt } from "../prompt.ts";
import type { ParsedModelSpec } from "../model.ts";
import { resolveActiveProvider } from "../model.ts";
import { uuid } from "../../model.ts";
import type { ActiveLocalRun, StepRecord } from "../shared.ts";
import { localEnabledTools } from "../../../../lib/connectors.ts";
import { renderRecallBlock, selectPreinjectMemories } from "../../../../lib/memorySelect.ts";

export interface DriveMethods {
  pushEvent(run: ActiveLocalRun, kind: string, payload: unknown): void ;
  commitAssistantMessage(
    run: ActiveLocalRun,
    text: string,
    steps: readonly StepRecord[],
    state: "final" | "stopped",
  ): Promise<void> ;
  driveRun(run: ActiveLocalRun, prompt: string): Promise<void> ;
  runWithProvider(
    run: ActiveLocalRun,
    provider: StoredLocalProvider,
    model: ParsedModelSpec,
    prompt: string,
    snapshot: LocalSnapshot,
    steps: StepRecord[],
  ): Promise<string> ;
}

export const driveMethods = {
  pushEvent(this: LocalAiEngine, run: ActiveLocalRun, kind: string, payload: unknown): void {
    const seq = run.events.length + 1;
    run.events.push({ kind, seq, payload });
  },

  async commitAssistantMessage(this: LocalAiEngine, 
    run: ActiveLocalRun,
    text: string,
    steps: readonly StepRecord[],
    state: "final" | "stopped",
  ): Promise<void> {
    const now = this.nowMs();
    const parts: MessagePartDto[] = [
      ...steps.map((s) => ({
        kind: "step" as const,
        title: s.title,
        tool: s.tool,
        status: s.ok ? ("completed" as const) : ("failed" as const),
      })),
      ...(text.length > 0 ? [{ kind: "text" as const, text, format: "markdown" as const }] : []),
    ];
    await this.store.mutate((doc) => {
      const nextSeq =
        doc.messages
          .filter((m) => m.conversation_id === run.conversationId)
          .reduce((hi, m) => Math.max(hi, m.seq), 0) + 1;
      const msg: LocalMessage = {
        message_id: `msg_${uuid()}`,
        conversation_id: run.conversationId,
        role: "assistant",
        text,
        parts,
        state,
        run_id: run.runId,
        seq: nextSeq,
        created_at: now,
        dirty: true,
      };
      return {
        ...doc,
        conversations: doc.conversations.map((c) =>
          c.conversation_id === run.conversationId ? { ...c, updated_at: now } : c,
        ),
        messages: [...doc.messages, msg],
        seq: doc.seq + 1,
        updated_at: now,
      };
    });
  },

  async driveRun(this: LocalAiEngine, run: ActiveLocalRun, prompt: string): Promise<void> {
    const steps: StepRecord[] = [];
    try {
      const snapshot = await this.store.coreSnapshot();
      const resolved = resolveActiveProvider(snapshot.providers);
      let finalText = "";

      if (resolved && resolved.model) {
        finalText = await this.runWithProvider(run, resolved.provider, resolved.model, prompt, snapshot, steps);
      } else {
        finalText = await this.runOfflineAssistant(run, prompt, steps);
      }

      if (run.cancelled) {
        await this.commitAssistantMessage(run, finalText, steps, "stopped");
        run.status = "interrupted";
        this.pushEvent(run, "run.interrupted", { reason: "用户取消", text: finalText });
        return;
      }

      // 分片发出 run.delta，保持与服务端流式渲染一致。
      const chars = [...finalText];
      const chunkSize = 24;
      for (let i = 0; i < chars.length; i += chunkSize) {
        if (run.cancelled) {
          const partial = chars.slice(0, i).join("");
          await this.commitAssistantMessage(run, partial, steps, "stopped");
          run.status = "interrupted";
          this.pushEvent(run, "run.interrupted", { reason: "用户取消", text: partial });
          return;
        }
        const chunk = chars.slice(i, i + chunkSize).join("");
        this.pushEvent(run, "run.delta", { text_append: chunk });
      }

      await this.commitAssistantMessage(run, finalText, steps, "final");
      run.status = "completed";
      this.pushEvent(run, "run.completed", { text: finalText });
    } catch (error) {
      if (run.cancelled) {
        run.status = "interrupted";
        this.pushEvent(run, "run.interrupted", { reason: "用户取消" });
        return;
      }
      const message = `本机 AI 执行失败：${error instanceof Error ? error.message : String(error)}`;
      await this.commitAssistantMessage(run, message, steps, "stopped").catch(() => undefined);
      run.status = "interrupted";
      this.pushEvent(run, "run.interrupted", { reason: message, text: message });
    }
  },

  async runWithProvider(this: LocalAiEngine, 
    run: ActiveLocalRun,
    provider: StoredLocalProvider,
    model: ParsedModelSpec,
    prompt: string,
    snapshot: LocalSnapshot,
    steps: StepRecord[],
  ): Promise<string> {
    const now = this.nowMs();
    // 画像完整注入；长期记忆改为两阶段：对话前选择性预注入（保守提醒块附加到当前用户消息），
    // 对话中由模型按需调用免审批的 `search_memory` 走宽松 Top-K 查漏补缺。
    const recallHits = selectPreinjectMemories(snapshot.memories, prompt);
    const recallBlock = renderRecallBlock(recallHits);
    const enabledTools = localEnabledTools(snapshot.connectors);
    const systemPrompt = buildSystemPrompt(now, snapshot.profile, enabledTools);

    const conversationMessages = snapshot.messages
      .filter((m) => m.conversation_id === run.conversationId)
      .sort((a, b) => a.seq - b.seq);
    const last = conversationMessages[conversationMessages.length - 1];
    // createRun 已经把当前用户消息写进 messages；构造请求时单独带上 prompt，
    // 所以历史要排除这最后一条，避免同一句话出现两次。
    const prior =
      last && last.role === "user" && last.text === prompt
        ? conversationMessages.slice(0, -1)
        : conversationMessages;
    const history = prior
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role, content: m.text }));

    const messages: Record<string, unknown>[] = [
      { role: "system", content: systemPrompt },
      ...history,
      { role: "user", content: recallBlock ? `${prompt}\n\n${recallBlock}` : prompt },
    ];
    const tools = model.capabilities.includes("fc")
      ? OPENAI_TOOL_SCHEMAS.filter((schema) => {
          const name = schema.function?.name;
          return typeof name === "string" ? enabledTools.has(name) : false;
        })
      : [];

    // 与 EffiBuddy 的 run_loop 一致：模型不再请求工具才结束，**没有步数上限**。
    // 停止只来自模型给最终回答、用户取消或上游失败。
    let finalText = "";
    for (;;) {
      if (run.cancelled) return "";
      // 步边界：上一轮模型与工具结果已落账，把运行中插话注入对话。
      for (const steer of run.steers.splice(0)) {
        messages.push({ role: "user", content: steer });
      }
      const response = await this.callChatCompletion(
        provider,
        model,
        messages,
        tools,
        run.abort.signal,
      );
      if (response.toolCalls.length === 0) {
        if (response.content.length > 0) {
          finalText = finalText.length === 0 ? response.content : `${finalText}\n${response.content}`;
        }
        // 长度截断：明确告诉模型从哪里继续，没有续写次数上限。绝不把半截回答当完成。
        if (response.finishReason === "length") {
          messages.push({ role: "assistant", content: response.content });
          messages.push({
            role: "user",
            content:
              "上一条回答因为长度上限被截断了。请从断点继续写，不要重复已经写过的内容，也不要道歉。",
          });
          continue;
        }
        // 模型给最终文本的同时若还有插话，回合要延长而不是丢掉它。
        if (run.steers.length > 0) {
          messages.push({ role: "assistant", content: response.content });
          for (const steer of run.steers.splice(0)) {
            messages.push({ role: "user", content: steer });
          }
          continue;
        }
        return finalText;
      }

      messages.push({
        role: "assistant",
        content: response.content || null,
        tool_calls: response.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.argumentsRaw },
        })),
      });

      for (const call of response.toolCalls) {
        if (run.cancelled) return "";
        const outcome = await this.executeLocalTool(run, call.name, call.args, steps);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: outcome.ok ? outcome.summary : `执行失败：${outcome.summary}`,
        });
      }
    }
    return "";
  }
};

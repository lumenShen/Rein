// 「tool」域的方法实现（挂在 LocalAiEngine.prototype 上）。
//
// 从 local/ai.ts 的 LocalAiEngine 类体搬出，方法体未改动；
// 首参补 `this: LocalAiEngine` 是因为对象字面量的方法默认没有 this 类型。

import type { LocalAiEngine } from "../../ai.ts";
import type { StoredLocalProvider } from "../../store.ts";
import { describeNow } from "../prompt.ts";
import type { ParsedModelSpec } from "../model.ts";
import { providerHeaders } from "../model.ts";
import { applyAgendaInput, dateKeyOf, expandRecord, startOfDay, uuid } from "../../model.ts";
import { LOCAL_REGISTERED_TOOLS } from "../reflect.ts";
import { focusEntityId, focusTitle } from "../../timer.ts";
import type { ActiveLocalRun, StepRecord } from "../shared.ts";
import { APPROVAL_TIMEOUT_MS, parseQuickAgenda } from "../shared.ts";
import { localEnabledTools } from "../../../../lib/connectors.ts";
import {
  TOOL_DEFAULT_LIMIT,
  TOOL_MAX_LIMIT,
  searchTopKMemories,
} from "../../../../lib/memorySelect.ts";

export interface ToolMethods {
  callChatCompletion(
    provider: StoredLocalProvider,
    model: ParsedModelSpec,
    messages: readonly Record<string, unknown>[],
    tools: readonly Record<string, unknown>[],
    signal: AbortSignal | undefined,
  ): Promise<{
    content: string;
    finishReason: string | null;
    toolCalls: { id: string; name: string; argumentsRaw: string; args: Record<string, unknown> }[];
  }> ;
  runOfflineAssistant(
    run: ActiveLocalRun,
    prompt: string,
    steps: StepRecord[],
  ): Promise<string> ;
  executeLocalTool(
    run: ActiveLocalRun,
    toolName: string,
    args: Record<string, unknown>,
    steps: StepRecord[],
  ): Promise<{ ok: boolean; summary: string }> ;
  waitForApproval(
    run: ActiveLocalRun,
    tool: string,
    title: string,
    risk: string,
  ): Promise<"once" | "always" | "deny"> ;
  runToolHandler(toolName: string, args: Record<string, unknown>): Promise<string> ;
}

export const toolMethods = {
  async callChatCompletion(this: LocalAiEngine, 
    provider: StoredLocalProvider,
    model: ParsedModelSpec,
    messages: readonly Record<string, unknown>[],
    tools: readonly Record<string, unknown>[],
    signal: AbortSignal | undefined,
  ): Promise<{
    content: string;
    finishReason: string | null;
    toolCalls: { id: string; name: string; argumentsRaw: string; args: Record<string, unknown> }[];
  }> {
    const baseUrl = provider.base_url.replace(/\/+$/, "");
    const isResponses = provider.api_format === "responses";
    const url = isResponses ? `${baseUrl}/responses` : `${baseUrl}/chat/completions`;
    let body: Record<string, unknown>;
    if (isResponses) {
      body = {
        model: model.deployment ?? model.id,
        input: toResponsesInput(messages),
        stream: false,
        max_output_tokens: 4096,
      };
      if (tools.length > 0) {
        body.tools = toResponsesTools(tools);
        body.tool_choice = "auto";
      }
      if (provider.reasoning_effort && provider.reasoning_effort !== "off") {
        body.reasoning = { effort: provider.reasoning_effort };
      }
    } else {
      body = {
        model: model.deployment ?? model.id,
        messages,
        stream: false,
      };
      if (tools.length > 0) {
        body.tools = tools;
        body.tool_choice = "auto";
      }
      if (
        provider.reasoning_dialect === "openai" &&
        provider.reasoning_effort &&
        provider.reasoning_effort !== "off"
      ) {
        body.reasoning_effort = provider.reasoning_effort;
      }
    }
    const response = await this.fetchFn(url, {
      method: "POST",
      headers: providerHeaders(provider),
      body: JSON.stringify(body),
      signal,
    });
    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(`上游返回 HTTP ${response.status}：${rawText.slice(0, 200)}`);
    }
    if (isResponses) {
      return parseResponsesResult(rawText);
    }
    let parsed: {
      choices?: {
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
        };
      }[];
    };
    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      throw new Error("模型服务商返回了非 JSON 响应");
    }
    const choice = parsed.choices?.[0];
    const msg = choice?.message;
    const finishReason =
      typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
    const toolCalls = (msg?.tool_calls ?? [])
      .filter((tc) => typeof tc.function?.name === "string" && tc.function.name.length > 0)
      .map((tc, index) => {
        const rawArgs = tc.function?.arguments ?? "{}";
        let args: Record<string, unknown> = {};
        try {
          const decoded = JSON.parse(rawArgs) as unknown;
          if (typeof decoded === "object" && decoded !== null) args = decoded as Record<string, unknown>;
        } catch {
          args = {};
        }
        return {
          id: tc.id || `call_${index}`,
          name: tc.function!.name!,
          argumentsRaw: rawArgs,
          args,
        };
      });
    const content = typeof msg?.content === "string" ? msg.content : "";
    if (content.length === 0 && toolCalls.length === 0 && typeof msg?.reasoning_content === "string") {
      throw new Error("模型仅返回了思考内容（reasoning_content），没有产出最终正文");
    }
    return { content, finishReason, toolCalls };
  },

  async runOfflineAssistant(this: LocalAiEngine, 
    run: ActiveLocalRun,
    prompt: string,
    steps: StepRecord[],
  ): Promise<string> {
    const clean = prompt.trim();
    const now = this.nowMs();

    // 1) 记笔记意图
    const noteMatch = /^(?:请)?(?:帮我)?(?:记一下|记笔记|记录一下|备忘|记住)[：:\s]*(.+)$/.exec(clean);
    if (noteMatch && noteMatch[1].trim().length > 0) {
      const outcome = await this.executeLocalTool(
        run,
        "notes.save",
        { text: noteMatch[1].trim() },
        steps,
      );
      return outcome.ok
        ? `已记下这条笔记：「${noteMatch[1].trim()}」`
        : `未能保存笔记：${outcome.summary}`;
    }

    // 2) 添加日程意图（如：添加日程 明天 15:00 评审 / 新建日程 14:30 开会）
    const addAgendaMatch = /^(?:请)?(?:帮我)?(?:添加|新建|加一条|安排)(?:日程|待办|事项)[：:\s]*(.+)$/.exec(clean);
    if (addAgendaMatch && addAgendaMatch[1].trim().length > 0) {
      const parsed = parseQuickAgenda(addAgendaMatch[1].trim(), now);
      const outcome = await this.executeLocalTool(run, "agenda.add_item", parsed, steps);
      return outcome.ok
        ? `已添加到日程：${outcome.summary}`
        : `未能添加日程：${outcome.summary}`;
    }

    // 3) 查时间
    if (/(?:现在几点|当前时间|今天几号|今天星期几|几月几日)/.test(clean)) {
      const outcome = await this.executeLocalTool(run, "time.now", {}, steps);
      return outcome.ok ? `当前本地时间是 ${outcome.summary}。` : `读取时间失败：${outcome.summary}`;
    }

    // 4) 查专注记录
    if (/(?:专注.*(?:记录|统计|多久|情况)|今天.*番茄|番茄.*记录)/.test(clean)) {
      const outcome = await this.executeLocalTool(run, "focus.list_records", {}, steps);
      return outcome.ok ? outcome.summary : `读取专注记录失败：${outcome.summary}`;
    }

    // 5) 查日程
    if (/(?:(?:今天|明天|今日|明日).*(?:日程|安排|待办|事项)|查看日程|有什么安排)/.test(clean)) {
      const tomorrow = /(?:明天|明日)/.test(clean);
      const targetMs = tomorrow ? now + 86_400_000 : now;
      const outcome = await this.executeLocalTool(
        run,
        "agenda.list_day",
        { date: dateKeyOf(targetMs) },
        steps,
      );
      return outcome.ok ? outcome.summary : `读取日程失败：${outcome.summary}`;
    }

    return [
      `当前处于本机离线助手模式（尚未配置 AI 模型服务商）。`,
      `你刚刚说：「${clean}」`,
      "",
      "无需连接服务器，我现在就能直接帮你处理这些本机指令：",
      "- 查询时间：如「现在几点」",
      "- 查询日程：如「今天有什么安排」「明天日程」",
      "- 添加日程：如「添加日程 15:00 代码评审」",
      "- 查看专注：如「今天专注记录」",
      "- 记录笔记：如「记一下 明天带充电器」",
      "",
      "如需完整大模型对话，点击右上角「AI 设置 → 添加服务商」，填入本机 Ollama（http://127.0.0.1:11434/v1）或任意 OpenAI 兼容 API 即可在本机直接使用，无需连接 Rein 服务器。",
    ].join("\n");
  },

  async executeLocalTool(this: LocalAiEngine, 
    run: ActiveLocalRun,
    toolName: string,
    args: Record<string, unknown>,
    steps: StepRecord[],
  ): Promise<{ ok: boolean; summary: string }> {
    const def = LOCAL_REGISTERED_TOOLS.find((t) => t.name === toolName);
    const title = def?.summary ?? toolName;
    const risk = def?.risk ?? "writes_own_data";
    const snapshot = await this.store.coreSnapshot();
    if (!localEnabledTools(snapshot.connectors).has(toolName)) {
      const reason = `工具 ${toolName} 当前未启用（在 AI 连接器里打开后可用）`;
      steps.push({ title, tool: toolName, ok: false });
      this.pushEvent(run, "step.completed", { tool: toolName, ok: false, summary: reason });
      return { ok: false, summary: reason };
    }
    this.pushEvent(run, "step.started", { title, tool: toolName });

    if (risk !== "read_only") {
      const standing = snapshot.standing_approvals.some((s) => s.tool === toolName);
      if (!standing) {
        const decision = await this.waitForApproval(run, toolName, title, risk);
        if (decision === "deny") {
          const reason = "用户拒绝了该操作（或审批超时）";
          steps.push({ title, tool: toolName, ok: false });
          this.pushEvent(run, "step.completed", { tool: toolName, ok: false, summary: reason });
          return { ok: false, summary: reason };
        }
      }
    }

    try {
      const summary = await this.runToolHandler(toolName, args);
      steps.push({ title, tool: toolName, ok: true });
      this.pushEvent(run, "step.completed", { tool: toolName, ok: true, summary });
      return { ok: true, summary };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      steps.push({ title, tool: toolName, ok: false });
      this.pushEvent(run, "step.completed", { tool: toolName, ok: false, summary: reason });
      return { ok: false, summary: reason };
    }
  },

  waitForApproval(this: LocalAiEngine, 
    run: ActiveLocalRun,
    tool: string,
    title: string,
    risk: string,
  ): Promise<"once" | "always" | "deny"> {
    if (run.cancelled) return Promise.resolve("deny");
    const requestId = `apr_${uuid()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        run.approvals.delete(requestId);
        resolve("deny");
      }, APPROVAL_TIMEOUT_MS);
      run.approvals.set(requestId, {
        view: { request_id: requestId, tool, title, risk },
        resolve,
        timer,
      });
    });
  },

  async runToolHandler(this: LocalAiEngine, toolName: string, args: Record<string, unknown>): Promise<string> {
    const now = this.nowMs();
    if (toolName === "time.now") {
      return describeNow(now);
    }

    if (toolName === "agenda.list_day") {
      const dateStr = typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
        ? args.date
        : dateKeyOf(now);
      const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
      const dayStart = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
      const dayEnd = dayStart + 86_400_000;
      const snapshot = await this.store.coreSnapshot();
      const items = snapshot.agenda
        .flatMap((record) => expandRecord(record, dayStart, dayEnd))
        .filter((occ) => (occ.override?.status ?? occ.record.status) !== "cancelled")
        .sort((a, b) => a.start_at_utc - b.start_at_utc);
      if (items.length === 0) {
        return `${dateStr} 暂无日程安排。`;
      }
      const pad = (v: number) => String(v).padStart(2, "0");
      const lines = items.map((occ) => {
        const s = new Date(occ.start_at_utc);
        const e = new Date(occ.end_at_utc);
        const title = occ.override?.title ?? occ.record.title;
        const status = (occ.override?.status ?? occ.record.status) === "completed" ? "（已完成）" : "";
        return `- ${pad(s.getHours())}:${pad(s.getMinutes())}–${pad(e.getHours())}:${pad(e.getMinutes())} ${title}${status}`;
      });
      return `${dateStr} 共 ${items.length} 条安排：\n${lines.join("\n")}`;
    }

    if (toolName === "agenda.add_item") {
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (title.length === 0) throw new Error("缺少日程标题");
      const dateStr =
        typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
          ? args.date
          : dateKeyOf(now);
      const [y, m, d] = dateStr.split("-").map((v) => Number.parseInt(v, 10));
      let hour = new Date(now).getHours() + 1;
      let minute = 0;
      if (typeof args.start_time === "string") {
        const match = /^(\d{1,2}):(\d{2})$/.exec(args.start_time.trim());
        if (match) {
          hour = Math.min(23, Math.max(0, Number.parseInt(match[1], 10)));
          minute = Math.min(59, Math.max(0, Number.parseInt(match[2], 10)));
        }
      }
      const durationMin =
        typeof args.duration_minutes === "number" && Number.isFinite(args.duration_minutes)
          ? Math.max(15, Math.min(480, Math.trunc(args.duration_minutes)))
          : 60;
      const startMs = new Date(y, m - 1, d, hour, minute, 0, 0).getTime();
      const endMs = startMs + durationMin * 60_000;
      const note = typeof args.note === "string" && args.note.trim().length > 0 ? args.note.trim() : null;
      await this.store.mutate((doc) => {
        const applied = applyAgendaInput(
          doc.agenda,
          {
            title,
            start_at_utc: startMs,
            end_at_utc: endMs,
            status: "confirmed",
            priority: "normal",
            source_plugin: "rein.app",
            note,
          },
          { now, opId: `op_${uuid()}` },
        );
        return {
          ...doc,
          agenda: applied.records,
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
      const pad = (v: number) => String(v).padStart(2, "0");
      return `${dateStr} ${pad(hour % 24)}:${pad(minute)} ${title}（${durationMin} 分钟）`;
    }

    if (toolName === "focus.list_records") {
      const dayStart = startOfDay(now);
      const dayEnd = dayStart + 86_400_000;
      const snapshot = await this.store.coreSnapshot();
      const records = snapshot.agenda
        .filter((r) => r.source_plugin === "rein.focus" && r.end_at_utc > dayStart && r.start_at_utc < dayEnd)
        .sort((a, b) => a.start_at_utc - b.start_at_utc);
      if (records.length === 0) return "今天还没有专注记录。";
      const totalMin = records.reduce(
        (sum, r) => sum + Math.max(1, Math.round((r.end_at_utc - r.start_at_utc) / 60_000)),
        0,
      );
      return `今天共完成 ${records.length} 段专注，合计 ${totalMin} 分钟：${records.map((r) => r.title).join("、")}`;
    }

    if (toolName === "focus.save_record") {
      const rawMin = typeof args.minutes === "number" ? args.minutes : Number(args.minutes);
      const minutes = Number.isFinite(rawMin) ? Math.max(1, Math.min(240, Math.round(rawMin))) : 25;
      const durationMs = minutes * 60_000;
      const startedAt = now - durationMs;
      const title =
        typeof args.title === "string" && args.title.trim().length > 0
          ? args.title.trim()
          : focusTitle({
              started_at_ms: startedAt,
              ended_at_ms: now,
              planned_ms: durationMs,
              elapsed_ms: durationMs,
              complete: true,
            });
      await this.store.mutate((doc) => {
        const applied = applyAgendaInput(
          doc.agenda,
          {
            title,
            start_at_utc: startedAt,
            end_at_utc: now,
            status: "confirmed",
            priority: "normal",
            source_plugin: "rein.focus",
            source_entity_id: focusEntityId(startedAt),
          },
          { now, opId: `op_${uuid()}` },
        );
        return {
          ...doc,
          agenda: applied.records,
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
      return `已记录：${title}`;
    }

    if (toolName === "notes.save") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (text.length === 0) throw new Error("笔记内容不能为空");
      const noteId = `note_${now}_${uuid().slice(0, 8)}`;
      await this.store.mutate((doc) => ({
        ...doc,
        notes: [...doc.notes, { id: noteId, text, at: now }],
        seq: doc.seq + 1,
        updated_at: now,
      }));
      return `已写入笔记（${noteId}）：${text}`;
    }

    if (toolName === "profile.remember") {
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (text.length === 0) throw new Error("画像内容不能为空");
      if ([...text].length > 500) throw new Error("画像条目超过 500 个字符");
      const line = `- ${text}`;
      await this.store.mutate((doc) => {
        if (doc.profile.split("\n").some((existing) => existing.trim() === line)) {
          return doc;
        }
        const nextProfile =
          doc.profile.trim().length === 0
            ? line
            : `${doc.profile.trimEnd()}\n${line}`;
        return {
          ...doc,
          profile: nextProfile,
          seq: doc.seq + 1,
          updated_at: now,
        };
      });
      return `已写入用户画像：${text}`;
    }

    if (toolName === "search_memory") {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (query.length === 0) throw new Error("缺少非空字符串字段 query（要检索的记忆问题或关键词）");
      const rawLimit = typeof args.limit === "number" ? args.limit : Number(args.limit ?? TOOL_DEFAULT_LIMIT);
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(TOOL_MAX_LIMIT, Math.trunc(rawLimit)))
        : TOOL_DEFAULT_LIMIT;
      const snapshot = await this.store.coreSnapshot();
      const hits = searchTopKMemories(snapshot.memories, query, limit);
      return JSON.stringify({
        query,
        count: hits.length,
        results: hits.map((hit) => ({ content: hit.content, score: hit.score })),
        note: "以下为宽松检索返回的候选长期记忆，请自行判断与当前问题的相关性，不要强行套用无关记忆。",
      });
    }

    throw new Error(`未知工具：${toolName}`);
  }
};

/** 把内部 Chat 消息转录转换为 Responses API 的扁平 `input` 数组。 */
function toResponsesInput(messages: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = [];
  for (const message of messages) {
    const role = typeof message.role === "string" ? message.role : "user";
    const content = typeof message.content === "string" ? message.content : "";
    if (role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: String(message.tool_call_id ?? ""),
        output: content,
      });
      continue;
    }
    if (role === "assistant") {
      if (content.trim().length > 0) {
        input.push({
          role: "assistant",
          content: [{ type: "output_text", text: content }],
        });
      }
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      for (const call of calls) {
        if (typeof call !== "object" || call === null) continue;
        const record = call as Record<string, unknown>;
        const fn = (typeof record.function === "object" && record.function !== null
          ? record.function
          : {}) as Record<string, unknown>;
        const rawArgs = typeof fn.arguments === "string" ? fn.arguments : "{}";
        input.push({
          type: "function_call",
          call_id: String(record.id ?? ""),
          name: String(fn.name ?? ""),
          arguments: rawArgs,
        });
      }
      continue;
    }
    const textType = role === "assistant" ? "output_text" : "input_text";
    input.push({ role, content: [{ type: textType, text: content }] });
  }
  return input;
}

/** Chat 的 `{type:"function", function:{...}}` 包装转成 Responses 的扁平工具声明。 */
function toResponsesTools(tools: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  return tools.map((tool) => {
    const fn = (typeof tool.function === "object" && tool.function !== null
      ? tool.function
      : {}) as Record<string, unknown>;
    return {
      type: "function",
      name: String(fn.name ?? ""),
      description: String(fn.description ?? ""),
      parameters: fn.parameters ?? { type: "object", properties: {} },
    };
  });
}

function parseResponsesResult(rawText: string): {
  content: string;
  finishReason: string | null;
  toolCalls: { id: string; name: string; argumentsRaw: string; args: Record<string, unknown> }[];
} {
  let parsed: {
    status?: string;
    error?: { message?: string } | string | null;
    output?: {
      type?: string;
      id?: string;
      call_id?: string;
      name?: string;
      arguments?: string;
      content?: { type?: string; text?: string }[];
    }[];
  };
  try {
    parsed = JSON.parse(rawText) as typeof parsed;
  } catch {
    throw new Error("模型服务商返回了非 JSON 响应");
  }
  if (parsed.error) {
    const message = typeof parsed.error === "string" ? parsed.error : parsed.error.message;
    throw new Error(`Responses 上游错误：${message ?? rawText.slice(0, 200)}`);
  }
  const output = Array.isArray(parsed.output) ? parsed.output : [];
  const texts: string[] = [];
  const toolCalls: { id: string; name: string; argumentsRaw: string; args: Record<string, unknown> }[] = [];
  for (const item of output) {
    if (item.type === "message" && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (typeof part?.text === "string") texts.push(part.text);
      }
    } else if (item.type === "function_call" && typeof item.name === "string" && item.name.length > 0) {
      const rawArgs = item.arguments ?? "{}";
      let args: Record<string, unknown> = {};
      try {
        const decoded = JSON.parse(rawArgs) as unknown;
        if (typeof decoded === "object" && decoded !== null) args = decoded as Record<string, unknown>;
      } catch {
        args = { _raw: rawArgs };
      }
      toolCalls.push({
        id: item.call_id || item.id || `call_${toolCalls.length}`,
        name: item.name,
        argumentsRaw: rawArgs,
        args,
      });
    }
  }
  const content = texts.join("");
  const finishReason =
    parsed.status === "incomplete" ? "length" : toolCalls.length > 0 ? "tool_calls" : "stop";
  if (content.trim().length === 0 && toolCalls.length === 0 && finishReason === "length") {
    throw new Error("模型仅返回了推理过程或被长度截断，没有产出最终正文");
  }
  return { content, finishReason, toolCalls };
}

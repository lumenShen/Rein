// Responses API 请求/响应转换纯函数（从 tool.ts 拆出）。

/** 把内部 Chat 消息转录转换为 Responses API 的扁平 `input` 数组。 */
export function toResponsesInput(messages: readonly Record<string, unknown>[]): Record<string, unknown>[] {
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
export function toResponsesTools(tools: readonly Record<string, unknown>[]): Record<string, unknown>[] {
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

export function parseResponsesResult(rawText: string): {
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

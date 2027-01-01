// 本机 TS 引擎：Chat / Responses 双协议、本地免 Key、上游模型拉取与 search_memory 工具闭环。

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const base = resolve(
        new URL(context.parentURL).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        "..",
        specifier,
      );
      for (const candidate of [`${base}.ts`, `${base}.tsx`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { LocalStore } = await import("../src/host/local/store.ts");
const { LocalHostApi } = await import("../src/host/local/host.ts");

function memoryStorage() {
  const map = new Map();
  return {
    map,
    async getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      map.set(key, value);
    },
    async removeItem(key) {
      map.delete(key);
    },
  };
}

const BASE = new Date(2026, 2, 2, 9, 0, 0, 0).getTime();

async function waitRunTerminal(api, runId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  let cursor = 0;
  let text = "";
  const events = [];
  while (Date.now() < deadline) {
    const page = await api.getRun(runId, cursor);
    cursor = page.cursor;
    for (const ev of page.events) {
      events.push(ev);
      if (ev.kind === "run.delta" && ev.payload?.text_append) {
        text += ev.payload.text_append;
      }
      if (ev.kind === "run.completed" && typeof ev.payload?.text === "string") {
        text = ev.payload.text;
      }
      if (ev.kind === "run.completed" || ev.kind === "run.failed" || ev.kind === "run.stopped") {
        return { status: ev.kind === "run.completed" ? "completed" : "failed", text, events };
      }
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
  }
  throw new Error("waitRunTerminal timeout");
}

test("本机 Chat 协议：Ollama 免 Key 不发 Authorization，首轮预注入命中且 search_memory 免审批", async () => {
  let clock = BASE;
  const store = new LocalStore(memoryStorage(), () => clock);
  const requests = [];
  const mockFetch = async (url, init = {}) => {
    if (String(url).endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "qwen2.5", context_length: 32768 }] }), { status: 200 });
    }
    requests.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    if (requests.length === 1) {
      // 首轮用户消息末尾应带选择性预注入的保守提醒块（荞麦记忆与查询直接相关且库小）。
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: { name: "search_memory", arguments: JSON.stringify({ query: "荞麦过敏" }) },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "你过去记录过荞麦过敏，建议避开荞麦制品。" } }],
      }),
      { status: 200 },
    );
  };
  const api = new LocalHostApi(store, () => clock, mockFetch);

  const saved = await api.upsertProvider({
    id: "ollama",
    name: "本地 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "",
    modelList: "-all,+qwen2.5:14b<32768:fc>",
    apiFormat: "chat",
  });
  assert.equal(saved.providers[0].api_format, "chat");
  assert.equal(saved.providers[0].is_local, true);

  const models = await api.fetchProviderModels({ baseUrl: "http://127.0.0.1:11434/v1" });
  assert.deepEqual(models, [{ id: "qwen2.5", context_window: 32768, supports_tools: true }]);

  await api.createMemory("用户对荞麦严重过敏，吃了荞麦面会起红疹");
  const convId = await api.createConversation();
  const run = await api.createRun(convId, "荞麦过敏要注意什么");
  const done = await waitRunTerminal(api, run.run_id);
  assert.equal(done.status, "completed");
  assert.equal(requests.length, 2);
  assert.ok(requests[0].url.endsWith("/chat/completions"));
  assert.equal(requests[0].init.headers.authorization, undefined, "本地免 Key 不得发 Authorization");
  const firstUser = requests[0].body.messages.filter((m) => m.role === "user").at(-1);
  assert.ok(firstUser.content.includes("相关长期记忆"), "首轮预注入应附加到当前用户消息末尾");
  assert.ok(!requests[0].body.messages[0].content.includes("全部注入"));

  // 第二轮包含 search_memory 工具结果（免审批直接执行）。
  const toolMsg = requests[1].body.messages.find((m) => m.role === "tool");
  assert.ok(toolMsg, "search_memory 应免审批直接返回 tool 结果");
  assert.ok(toolMsg.content.includes("荞麦"), `工具结果应包含过敏记忆：${toolMsg.content}`);
});

test("本机 Responses 协议：扁平 input/工具、max_output_tokens 与 function_call 解析", async () => {
  let clock = BASE;
  const store = new LocalStore(memoryStorage(), () => clock);
  const requests = [];
  const mockFetch = async (url, init = {}) => {
    requests.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    if (requests.length === 1) {
      return new Response(
        JSON.stringify({
          status: "completed",
          output: [
            {
              type: "function_call",
              id: "fc_1",
              call_id: "call_resp_1",
              name: "search_memory",
              arguments: JSON.stringify({ query: "父亲的偏好", limit: 3 }),
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "根据记忆检索结果回答完毕。" }],
          },
        ],
      }),
      { status: 200 },
    );
  };
  const api = new LocalHostApi(store, () => clock, mockFetch);

  const saved = await api.upsertProvider({
    id: "local-resp",
    name: "Responses 本地服务",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
    modelList: "-all,+gpt-oss<32768:fc>",
    apiFormat: "responses",
    reasoningDialect: "openai",
    reasoningEffort: "medium",
  });
  assert.equal(saved.providers[0].api_format, "responses");

  await api.createMemory("用户的父亲喜欢周末下棋");
  const convId = await api.createConversation();
  const run = await api.createRun(convId, "帮我查一下家里人的爱好");
  const done = await waitRunTerminal(api, run.run_id);
  assert.equal(done.status, "completed");
  assert.equal(done.text, "根据记忆检索结果回答完毕。");
  assert.equal(requests.length, 2);
  assert.ok(requests[0].url.endsWith("/responses"));

  const first = requests[0].body;
  assert.equal(first.max_output_tokens, 4096);
  assert.equal(first.max_tokens, undefined);
  assert.ok(Array.isArray(first.input));
  assert.equal(first.messages, undefined);
  assert.deepEqual(first.reasoning, { effort: "medium" });
  assert.ok(first.tools.every((t) => t.type === "function" && typeof t.name === "string" && t.function === undefined));
  const searchTool = first.tools.find((t) => t.name === "search_memory");
  assert.ok(searchTool, "扁平工具列表应包含 search_memory");
  assert.deepEqual(searchTool.parameters.required, ["query"]);

  // 第二轮 input 必须带 function_call 与 function_call_output（call_id 对齐）。
  const secondInput = requests[1].body.input;
  const callOut = secondInput.find((item) => item.type === "function_call_output");
  assert.ok(callOut, `Responses input 应包含 function_call_output：${JSON.stringify(secondInput)}`);
  assert.equal(callOut.call_id, "call_resp_1");
  assert.ok(callOut.output.includes("父亲"));
  assert.equal(requests[1].init.headers.authorization, undefined);
});

test("本机远程 /embeddings 与 DeepSeek 推理参数：配置持久化、测试维度、两阶段 0.45 vs 0.01 解耦", async () => {
  let clock = BASE;
  const store = new LocalStore(memoryStorage(), () => clock);
  let embedCalls = 0;
  let chatBody = null;
  const mockFetch = async (url, init = {}) => {
    const parsed = JSON.parse(String(init.body));
    if (String(url).endsWith("/embeddings")) {
      embedCalls += 1;
      const inputs = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
      // 模拟 4 维正交向量空间：测试 query 精确落在 0.4495 以下（拦截首轮预注入，但工具检索返回）。
      const vecFor = (text) => {
        if (text === "hello") return [1, 0, 0, 0];
        if (text.includes("过敏")) return [1, 0, 0, 0];
        if (text.includes("杭州")) return [0, 1, 0, 0];
        if (text.includes("父亲")) return [0, 0, 1, 0];
        if (text.includes("橘猫")) return [0, 0, 0, 1];
        // 对齐 [1,0,0,0] 与 [0,1,0,0] 的混合弱查询：N=4 居中后仍为正但低于 0.45
        if (text.includes("吃面注意什么")) return [0.55, 0.55, 0.45, 0.45];
        return [0.9, 0.1, 0, 0];
      };
      return new Response(
        JSON.stringify({
          data: inputs.map((t, index) => ({ index, embedding: vecFor(String(t)) })),
        }),
        { status: 200 },
      );
    }
    chatBody = parsed;
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "收到，已启用 DeepSeek 思考。" } }],
      }),
      { status: 200 },
    );
  };
  const api = new LocalHostApi(store, () => clock, mockFetch);

  await api.upsertProvider({
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "sk-test-1234567890",
    modelList: "-all,+deepseek-reasoner<131072:fc:reasoning>",
    apiFormat: "chat",
    reasoningDialect: "deepseek",
    reasoningEffort: "high",
  });

  // 默认本地状态
  const initialStatus = await api.getMemoryEmbeddingStatus();
  assert.equal(initialStatus.source, "local");
  assert.equal(initialStatus.local_model, "multilingual-e5-small");

  // 测试并保存远程 /embeddings
  const tested = await api.testMemoryEmbedding({
    source: "remote",
    provider_id: "deepseek",
    model: "bge-m3",
  });
  assert.equal(tested.ok, true);
  assert.equal(tested.dim, 4);

  const savedStatus = await api.saveMemoryEmbeddingConfig({
    source: "remote",
    provider_id: "deepseek",
    model: "bge-m3",
  });
  assert.equal(savedStatus.source, "remote");
  assert.equal(savedStatus.active_backend, "remote_api");
  assert.equal(savedStatus.model, "bge-m3");

  // 写入 4 条记忆触发居中
  for (const fact of [
    "用户对荞麦严重过敏",
    "用户住在杭州西湖区",
    "用户的父亲喜欢下棋",
    "用户养了一只橘猫",
  ]) {
    await api.createMemory(fact);
  }
  const preinject = await api.searchMemories("吃面注意什么", { mode: "preinject" });
  const tool = await api.searchMemories("吃面注意什么", { mode: "tool", limit: 5 });
  assert.equal(preinject.count, 0, "居中分低于 0.45 必须被首轮严门控拦截");
  assert.ok(tool.count >= 1, "第二阶段宽松 Top-K 必须返回候选记忆供模型甄别");
  assert.ok(embedCalls >= 2);

  // 验证 DeepSeek 推理参数方言写入 thinking + reasoning_effort
  const convId = await api.createConversation();
  const run = await api.createRun(convId, "你好");
  const done = await waitRunTerminal(api, run.run_id);
  assert.equal(done.status, "completed");
  assert.deepEqual(chatBody.thinking, { type: "enabled" });
  assert.equal(chatBody.reasoning_effort, "high");
});

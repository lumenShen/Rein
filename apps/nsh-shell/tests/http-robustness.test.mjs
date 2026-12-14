import assert from "node:assert/strict";
import test from "node:test";

import { HostApiError, HttpHostApi } from "../src/host/http.ts";

const realFetch = globalThis.fetch;

function restoreFetch() {
  globalThis.fetch = realFetch;
}

function jsonResponse(body, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  };
}

function makeApi(requestTimeoutMs = 100) {
  return new HttpHostApi({
    baseUrl: "http://127.0.0.1:9",
    accountId: "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813",
    requestTimeoutMs,
  });
}

function hangingFetch() {
  const fetchFn = (_url, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal === undefined || signal === null) {
        // 不应发生：配置了超时就该带上 AbortSignal；给个短兜底避免测试挂死。
        setTimeout(() => reject(new Error("missing abort signal")), 300);
        return;
      }
      if (signal.aborted) {
        reject(new Error("aborted"));
        return;
      }
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  return fetchFn;
}

test.afterEach(() => {
  restoreFetch();
});

test("请求超时映射为 NETWORK 错误，不会无限挂起", async () => {
  globalThis.fetch = hangingFetch();
  const api = makeApi(40);
  const started = Date.now();
  let caught;
  try {
    await api.getTimer();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof HostApiError);
  assert.equal(caught.code, "NETWORK");
  assert.match(caught.message, /超时/);
  assert.ok(Date.now() - started < 1000);
});

test("响应体读取阶段超时同样生效（不只连接阶段）", async () => {
  globalThis.fetch = async (_url, init) => ({
    ok: true,
    status: 200,
    text: () =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        assert.ok(signal, "应该传入 AbortSignal");
        signal.addEventListener("abort", () => reject(new Error("body aborted")), { once: true });
      }),
  });
  const api = makeApi(35);
  let caught;
  try {
    await api.listAgenda();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof HostApiError, `实际抛出：${String(caught)}`);
  assert.equal(caught.code, "NETWORK");
  assert.match(caught.message, /超时/);
});

test("服务端返回畸形 JSON 结构时抛 BAD_RESPONSE，而不是让调用方崩在属性访问上", async () => {
  globalThis.fetch = async () => jsonResponse({});
  const api = makeApi(200);

  const calls = [
    ["listAgenda", () => api.listAgenda()],
    ["listConversations", () => api.listConversations()],
    ["listMessages", () => api.listMessages("conv_1", 0)],
    ["listDevices", () => api.listDevices()],
    ["listMemories", () => api.listMemories()],
    ["getProviders", () => api.getProviders()],
    ["listPlugins", () => api.listPlugins("windows")],
    ["listStandingApprovals", () => api.listStandingApprovals()],
    ["getTimer", () => api.getTimer()],
  ];
  for (const [name, call] of calls) {
    let caught;
    try {
      await call();
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof HostApiError, `${name} 应该抛 HostApiError，实际：${String(caught)}`);
    assert.equal(caught.code, "BAD_RESPONSE", `${name} 错误码应为 BAD_RESPONSE`);
  }
});

test("顶层形状正确但个别条目畸形时：坏条目被跳过，合法条目被规范化", async () => {
  const responses = {
    "/v1/agenda": {
      items: [null, "junk", { item_id: 42 }, { item_id: "item_1", title: 7 }],
      cursor: "bad",
      has_more: "yes",
    },
    "/v1/conversations?limit=20": {
      conversations: [null, { conversation_id: "conv_1", title: null, created_at: 1, updated_at: 2 }],
      has_more: 1,
    },
  };
  globalThis.fetch = async (url) => {
    const key = Object.keys(responses).find((path) => String(url).endsWith(path));
    return jsonResponse(key ? responses[key] : {});
  };
  const api = makeApi(200);
  const agenda = await api.listAgenda();
  assert.deepEqual(agenda.items.map((item) => item.item_id), ["item_1"]);
  assert.equal(agenda.items[0].title, "");
  assert.equal(agenda.cursor, 0);
  assert.equal(agenda.has_more, false);

  const conversations = await api.listConversations(20);
  assert.deepEqual(conversations.conversations.map((row) => row.conversation_id), ["conv_1"]);
  assert.equal(conversations.has_more, false);
});

test("探活也带超时，卡住的主机不会让连接界面一直转圈", async () => {
  globalThis.fetch = hangingFetch();
  const started = Date.now();
  const probe = await HttpHostApi.probeServer("http://127.0.0.1:9", 35);
  assert.equal(probe.ok, false);
  assert.match(probe.error, /超时/);
  assert.ok(Date.now() - started < 1000);
});

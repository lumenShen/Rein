import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatSessionRuntime,
  MAX_BATCH_PROMOTE,
  STORAGE_KEY_TREE,
} from "../src/lib/chatRuntime.ts";
import { flightPosition } from "../src/lib/messageFlightMath.ts";
import { pickModelTriggerTier } from "../src/lib/modelSelectorModel.ts";

const SELECTION = { config_id: "cfg", model: "m1", reasoning_effort: null };

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeStorage() {
  const map = new Map();
  return {
    map,
    api: {
      getItem: async (k) => (map.has(k) ? map.get(k) : null),
      setItem: async (k, v) => { map.set(k, String(v)); },
    },
  };
}

function makeMockApi({ createdIds = [], listMessagesImpl, nowFn = () => Date.now() } = {}) {
  let convSeq = 0;
  let runSeq = 0;
  const updatedAtById = new Map();
  const calls = { createConversation: 0, createRun: [], steerRun: [], cancelRun: [] };
  const api = {
    async listConversations() {
      const now = nowFn();
      return {
        conversations: createdIds.map((id) => ({
          conversation_id: id,
          title: "AI 对话",
          created_at: updatedAtById.get(id) ?? now,
          updated_at: updatedAtById.get(id) ?? now,
          last_message_preview: "最近对话",
        })),
        has_more: false,
        cursor: 0,
      };
    },
    async createConversation() {
      calls.createConversation += 1;
      const id = `c_${++convSeq}`;
      createdIds.push(id);
      updatedAtById.set(id, nowFn());
      return id;
    },
    async listMessages(convId, afterSeq) {
      if (listMessagesImpl) return listMessagesImpl(convId, afterSeq);
      return { messages: [], cursor: afterSeq, has_more: false };
    },
    async createRun(convId, prompt) {
      runSeq += 1;
      calls.createRun.push({ convId, prompt, runId: `r_${runSeq}` });
      return { run_id: `r_${runSeq}` };
    },
    async cancelRun(runId) { calls.cancelRun.push(runId); },
    async steerRun(runId, text) { calls.steerRun.push({ runId, text }); return { queued: 1 }; },
    async decideApproval() {},
  };
  return { api, calls };
}

test("chatRuntime: 20 分钟话题连续性窗口复用会话，超窗或 requestNewSession 后新建", async () => {
  const base = 1_700_000_000_000;
  let now = base;
  const ids = [];
  const { api, calls } = makeMockApi({ createdIds: ids, nowFn: () => now });
  const rt = new ChatSessionRuntime({
    getApi: () => api,
    now: () => now,
    runStream: async () => ({ status: "completed", text: "回复", reason: null }),
  });

  const entered = [];
  const flights = [];
  const hooks = {
    onEnterHistory: (cid) => entered.push(cid),
    onStartFlight: (cid, content) => flights.push({ cid, content }),
  };

  const first = await rt.submitFromShell("第一句", [], SELECTION, hooks);
  assert.equal(first.ok, true);
  assert.equal(first.conversationId, "c_1");
  assert.equal(calls.createConversation, 1);
  assert.equal(rt.boundConversationId, "c_1");
  assert.deepEqual(entered, ["c_1"]);
  assert.equal(flights.length, 1);

  // 窗口内（1_199_999ms）：未绑定也复用最近会话
  rt.boundConversationId = null;
  now = base + 1_199_999;
  const second = await rt.submitFromShell("窗口内追问", [], SELECTION, hooks);
  assert.equal(second.ok, true);
  assert.equal(second.conversationId, "c_1");
  assert.equal(calls.createConversation, 1);

  // 超窗（严格 ≥1_200_000ms 间隔）：新建会话
  now += 1_200_001;
  rt.boundConversationId = "c_1";
  const third = await rt.submitFromShell("超窗新话题", [], SELECTION, hooks);
  assert.equal(third.ok, true);
  assert.equal(third.conversationId, "c_2");
  assert.equal(calls.createConversation, 2);

  // requestNewSession 强制新建
  rt.requestNewSession();
  now += 1000;
  const fourth = await rt.submitFromShell("手动新会话", [], SELECTION, hooks);
  assert.equal(fourth.conversationId, "c_3");
  assert.equal(calls.createConversation, 3);
});

test("chatRuntime: 发送失败时 submitFromShell 返回 ok:false，供壳恢复草稿", async () => {
  const { api } = makeMockApi();
  api.createConversation = async () => { throw new Error("network down"); };
  const rt = new ChatSessionRuntime({
    getApi: () => api,
    runStream: async () => ({ status: "completed", text: "x", reason: null }),
  });
  const res = await rt.submitFromShell("会失败", [], SELECTION, { onEnterHistory: () => {} });
  assert.equal(res.ok, false);
});

test("chatRuntime: 生成中入队触发 onStartPendingFlight，pumpQueue 每批最多转正 20 条合并", async () => {
  const { api, calls } = makeMockApi();
  const streams = [];
  const rt = new ChatSessionRuntime({
    getApi: () => api,
    runStream: async (_api, runId) => {
      const d = deferred();
      streams.push({ runId, d });
      return d.promise;
    },
  });

  // 发起第 1 条占住 Run（后台跑流）
  const started = rt.sendInChatPage("conv_q", "第一条", [], SELECTION);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(rt.isGenerating("conv_q"), true);

  const pendingFlights = [];
  for (let i = 0; i < 23; i += 1) {
    const ok = await rt.sendInChatPage("conv_q", `插话${i + 1}`, [], SELECTION, {
      onStartPendingFlight: (cid, pid, content) => pendingFlights.push({ cid, pid, content }),
    });
    assert.equal(ok, true);
  }
  void started;
  assert.equal(pendingFlights.length, 23);
  assert.equal(rt.getQueue("conv_q").length, 23);

  // 第一批：前 20 条合并成一条 user 气泡并启动第 2 个 Run
  const batch1 = rt["runPromotedBatch"] ? null : null;
  assert.equal(MAX_BATCH_PROMOTE, 20);
  // 结束第一条流，触发自动 pumpQueue
  streams[0].d.resolve({ status: "completed", text: "首条回复", reason: null });
  await new Promise((r) => setTimeout(r, 50));
  // 完成可能已触发第二批（若 pumpQueue 在批结束后立即续泵）
  // 等全部队列排空
  for (let guard = 0; guard < 10 && (rt.getQueue("conv_q").length > 0 || rt.isGenerating("conv_q")); guard += 1) {
    for (const s of streams) s.d.resolve({ status: "completed", text: "回复", reason: null });
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(rt.getQueue("conv_q").length, 0);
  assert.equal(rt.isGenerating("conv_q"), false);
  assert.equal(streams.length, 3, "23 条应按 20 + 3 分两批跑流（外加首条共 3 个 Run）");

  const userNodes = rt.getNodes("conv_q").filter((n) => n.role === "user");
  assert.equal(userNodes.length, 1 + 2, "1 条首发 + 2 个合并批 user 节点");
  const mergedNodes = userNodes.filter((n) => n.content.includes("插话"));
  assert.equal(mergedNodes.length, 2);
  assert.ok(mergedNodes[0].content.includes("插话1"));
  assert.ok(mergedNodes[0].content.includes("插话20"));
  assert.ok(!mergedNodes[0].content.includes("插话21"));
});

test("chatRuntime: deleteNode 记墓碑持久化，新实例 hydrate 且后端仍返回旧消息也不复活", async () => {
  const store = makeStorage();
  const backendMessages = [
    { message_id: "m_u1", conversation_id: "conv_t", role: "user", text: "问题1", seq: 1, created_at: 1_700_000_000_000, state: "final" },
    { message_id: "m_a1", conversation_id: "conv_t", role: "assistant", text: "回答1", seq: 2, created_at: 1_700_000_001_000, state: "final" },
    { message_id: "m_u2", conversation_id: "conv_t", role: "user", text: "问题2", seq: 3, created_at: 1_700_000_002_000, state: "final" },
  ];
  const { api } = makeMockApi({ listMessagesImpl: async () => ({ messages: backendMessages, cursor: 3, has_more: false }) });
  const runStream = async () => ({ status: "completed", text: "ok", reason: null });
  const rt1 = new ChatSessionRuntime({ getApi: () => api, runStream, storage: store.api });
  await rt1.hydrate();
  await rt1.loadConversation("conv_t", { force: true });

  const nodes1 = rt1.getNodes("conv_t");
  assert.equal(nodes1.length, 3);
  rt1.activateNode("conv_t", "m_u2");
  assert.equal(rt1.getActiveNodeId("conv_t"), "m_u2");
  const deleted = await rt1.deleteNode("conv_t", "m_u2");
  assert.notEqual(deleted, false);
  assert.equal(rt1.getNodes("conv_t").some((n) => n.id === "m_u2"), false);
  assert.equal(rt1.getActiveNodeId("conv_t"), "m_a1");

  // 等防抖持久化写入
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(store.map.has(STORAGE_KEY_TREE), "树持久化键已写入 Storage");

  // 新实例从 Storage 恢复 + 后端分页仍含 m_u2：墓碑必须屏蔽
  const rt2 = new ChatSessionRuntime({ getApi: () => api, runStream, storage: store.api });
  await rt2.hydrate();
  await rt2.loadConversation("conv_t", { force: true });
  assert.equal(rt2.getNodes("conv_t").some((n) => n.id === "m_u2"), false, "墓碑屏蔽后端已删节点");
  assert.equal(rt2.getNodes("conv_t").length, 2);
});

test("flightPosition: 端点精确、进度夹在 [0,1]、起止附件映射字段稳定", () => {
  const from = { x: 100, y: 200 };
  const to = { x: 300, y: 80 };
  assert.deepEqual(flightPosition(from, to, 0), { x: 100, y: 200 });
  assert.deepEqual(flightPosition(from, to, 1), { x: 300, y: 80 });
  assert.deepEqual(flightPosition(from, to, -2), { x: 100, y: 200 });
  assert.deepEqual(flightPosition(from, to, 3), { x: 300, y: 80 });
  const mid = flightPosition(from, to, 0.5);
  assert.ok(Number.isFinite(mid.x) && Number.isFinite(mid.y));
});

test("pickModelTriggerTier: 宽度从窄到宽单调升级（覆盖 1 / 2 / 3 三档）", () => {
  const base = { providerLabel: "OpenCode", modelLabel: "DeepSeek V4 Flash", effortLabel: "最高" };
  const seen = [];
  let prev = Infinity;
  for (let w = 40; w <= 900; w += 5) {
    const tier = pickModelTriggerTier({ ...base, availableWidth: w });
    assert.ok(tier <= prev, "宽度增加时档位不得回退（3→2→1）");
    prev = tier;
    if (seen[seen.length - 1] !== tier) seen.push(tier);
  }
  assert.deepEqual(seen, [3, 2, 1]);
});

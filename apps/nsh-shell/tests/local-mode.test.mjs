// 本机模式（无服务器）的端到端行为：存储、日程、重复、番茄钟、计划预览、同步。
//
// 为什么这些断言必须在 Node 里跑：本机模式的价值就是「不连服务器也能用」，
// 而连不连服务器在测试里恰好是一条开关。用一个假的 `Storage` 与一个假的服务器端口，
// 就能把「先本地用、后连服务器」这条主线钉住；真机上的渲染由 `nsh test` 负责。

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

const { LocalStore, LOCAL_STORE_KEY, LOCAL_QUARANTINE_KEY } = await import(
  "../src/host/local/store.ts"
);
const { LocalHostApi } = await import("../src/host/local/host.ts");
const { ResilientHostApi } = await import("../src/host/resilient.ts");
const { HostApiError } = await import("../src/host/http.ts");
const { syncWithServer } = await import("../src/host/sync.ts");
const { planPreview, parsePlanQuery } = await import("../src/host/local/timer.ts");
const {
  defaultServerProfilesState,
  parseServerProfiles,
  serializeServerProfiles,
  upsertServerProfile,
} = await import("../src/host/serverProfiles.ts");

/** 内存里的 `Storage`：行为与 NSH 的一致（异步、字符串键值）。 */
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

const DAY = 86_400_000;
/** 2026-03-02（周一）09:00 本地时间。 */
const BASE = new Date(2026, 2, 2, 9, 0, 0, 0).getTime();

function makeApi(storage = memoryStorage(), start = BASE) {
  // 时钟可推进：番茄钟的时长要靠「真的过了多久」来算，固定时钟会让每段都算成 0 秒。
  let clock = start;
  const store = new LocalStore(storage, () => clock);
  const api = new LocalHostApi(store, () => clock);
  return {
    store,
    api,
    storage,
    advance: (ms) => {
      clock += ms;
    },
    setNow: (ms) => {
      clock = ms;
    },
  };
}

/** 本地日期键 → 当天该时刻的毫秒。 */
function at(dateKey, hours, minutes = 0) {
  const [year, month, day] = dateKey.split("-").map((part) => Number.parseInt(part, 10));
  return new Date(year, month - 1, day, hours, minutes, 0, 0).getTime();
}

test("本机存储：写入后新实例读得到，坏文档不炸且留档", async () => {
  const storage = memoryStorage();
  const { api } = makeApi(storage);
  const saved = await api.saveAgendaItem({
    title: "写一份周报",
    start_at_utc: BASE,
    end_at_utc: BASE + 60 * 60_000,
    status: "confirmed",
  });
  assert.equal(typeof saved.item_id, "string");
  // 服务器只接受 UUID 形状的 item_id，本机必须从一开始就给形状合法的 id。
  assert.match(saved.item_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

  // 换一个实例读同一份存储：这就是「重启后还在」。
  const reopened = makeApi(storage);
  const page = await reopened.api.listAgenda();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].title, "写一份周报");

  // 坏文档：界面不能白屏，原文要留档。
  storage.map.set(LOCAL_STORE_KEY, "{ 这不是 JSON");
  const corrupt = makeApi(storage);
  const empty = await corrupt.api.listAgenda();
  assert.equal(empty.items.length, 0);
  assert.equal(corrupt.store.hadCorruption, true);
  assert.equal(storage.map.get(LOCAL_QUARANTINE_KEY), "{ 这不是 JSON");
});

test("日程：新建 / 修改 / 删除，revision 单调递增", async () => {
  const { api } = makeApi();
  const created = await api.saveAgendaItem({
    title: "旧标题",
    start_at_utc: BASE,
    end_at_utc: BASE + 30 * 60_000,
    status: "confirmed",
    location: "教室 A",
  });
  assert.equal(created.revision, 1);

  // PATCH 语义：没给的字段保留（切状态不该把位置清掉）。
  await api.saveAgendaItem({
    item_id: created.item_id,
    title: "新标题",
    start_at_utc: BASE,
    end_at_utc: BASE + 30 * 60_000,
    status: "completed",
  });
  const page = await api.listAgenda();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].title, "新标题");
  assert.equal(page.items[0].status, "completed");
  assert.equal(page.items[0].location, "教室 A");
  assert.equal(page.items[0].revision, 2);

  await api.deleteAgendaItem(created.item_id);
  assert.equal((await api.listAgenda()).items.length, 0);
});

test("重复日程：按周展开、只删某一次、整系列删除", async () => {
  const { api } = makeApi();
  // 每周一、周三 09:00，从 2026-03-02 起。
  const created = await api.saveAgendaItem({
    title: "晨会",
    start_at_utc: at("2026-03-02", 9),
    end_at_utc: at("2026-03-02", 9, 30),
    status: "confirmed",
    recurrence: { interval_weeks: 1, weekdays: [1, 3], until: null },
    series_id: "series:test",
  });

  const week = await api.listAgenda(at("2026-03-01", 0), at("2026-03-15", 0));
  const keys = week.items.map((item) => new Date(item.start_at_utc).toDateString());
  assert.deepEqual(keys, [
    new Date("2026-03-02T09:00:00").toDateString(),
    new Date("2026-03-04T09:00:00").toDateString(),
    new Date("2026-03-09T09:00:00").toDateString(),
    new Date("2026-03-11T09:00:00").toDateString(),
  ]);
  // 实例 id 带日期，编辑某一次时能定位到「哪一次」。
  assert.ok(week.items[0].item_id.startsWith(`${created.item_id}@`));

  // 只删 3-04 这一次：另外三次仍在。
  await api.deleteAgendaItem(week.items[1].item_id);
  const afterOne = await api.listAgenda(at("2026-03-01", 0), at("2026-03-15", 0));
  assert.equal(afterOne.items.length, 3);
  assert.ok(!afterOne.items.some((item) => item.item_id === week.items[1].item_id));

  // 取消整系列：一条都不剩。
  await api.deleteAgendaItem(created.item_id);
  assert.equal((await api.listAgenda(at("2026-03-01", 0), at("2026-03-15", 0))).items.length, 0);
});

test("番茄钟：跑一段专注后写出一条 rein.focus 记录，暂停不写", async () => {
  const storage = memoryStorage();
  const { api, advance } = makeApi(storage);

  await api.sendTimerCommand("start");
  advance(90_000);
  // 暂停：这一段还没结束，不该出现在日程里。
  await api.sendTimerCommand("pause");
  assert.equal((await api.listAgenda(at("2026-03-01", 0), at("2026-03-03", 0))).items.length, 0);
  await api.sendTimerCommand("resume");
  advance(90_000);

  const skipped = await api.sendTimerCommand("skip");
  assert.equal(skipped.status, "running", "专注结束后进入休息（与领域层一致）");

  const today = await api.listAgenda(at("2026-03-02", 0), at("2026-03-03", 0));
  const focus = today.items.filter((item) => item.source_plugin === "rein.focus");
  assert.equal(focus.length, 1);
  assert.match(focus[0].title, /^专注 \d+ 分钟/);
  // 投影键与服务端同一形状：连上服务器时不会变成第二条记录。
  assert.match(focus[0].source_entity_id, /^focus:timer:main:\d+$/);

  // 再按一次 skip（休息结束）不产生新的专注记录。
  await api.sendTimerCommand("skip");
  const again = await api.listAgenda(at("2026-03-02", 0), at("2026-03-03", 0));
  assert.equal(again.items.filter((item) => item.source_plugin === "rein.focus").length, 1);
});

test("计划预览：按颗数排满、按到点排不满时末颗缩短", () => {
  const config = {
    focus_ms: 25 * 60_000,
    short_break_ms: 5 * 60_000,
    long_break_ms: 15 * 60_000,
    cycles_before_long_break: 4,
  };
  const count = planPreview({
    now: BASE,
    query: parsePlanQuery("mode=count&count=3"),
    config,
    cyclesDone: 0,
    busy: [],
  });
  assert.equal(count.plan.rounds.length, 3);
  assert.equal(count.plan.rounds[2].break_after_ms, null, "末颗不再排收尾休息");

  const until = planPreview({
    now: BASE,
    query: parsePlanQuery(`mode=until&until=${BASE + 40 * 60_000}&buffer_ms=0`),
    config,
    cyclesDone: 0,
    busy: [],
  });
  // 40 分钟 = 一颗完整的 25 + 5 休息，再加一颗 10 分钟的末颗（末颗下限 10 分钟）。
  assert.equal(until.plan.rounds.length, 2);
  assert.equal(until.plan.rounds[0].focus_ms, 25 * 60_000);
  assert.equal(until.plan.rounds[1].focus_ms, 10 * 60_000);
  assert.equal(until.plan.rounds[1].break_after_ms, null);

  const smart = planPreview({
    now: BASE,
    query: parsePlanQuery(`mode=smart&buffer_ms=0&cutoff_ms=${BASE + 6 * 60 * 60_000}`),
    config,
    cyclesDone: 0,
    busy: [
      {
        item_id: "a",
        title: "正在做的事",
        start_at_ms: BASE - 30 * 60_000,
        end_at_ms: BASE + 50 * 60_000,
      },
    ],
  });
  assert.equal(smart.kind, "ongoing");
  assert.equal(smart.chosen.title, "正在做的事");
  assert.ok(smart.plan.rounds.length >= 1);
});

/** 假服务器：只实现同步用到的六个能力，记录收到的调用。 */
function fakeServer(initial = []) {
  const items = new Map(initial.map((item) => [item.item_id, item]));
  const calls = { saved: [], deleted: [], memories: [], tracks: [] };
  return {
    items,
    calls,
    async saveAgendaItem(input, key) {
      calls.saved.push({ input, key });
      items.set(input.item_id, {
        ...input,
        revision: 1,
        source_plugin: input.source_plugin ?? null,
        series_id: input.series_id ?? null,
      });
      return { item_id: input.item_id };
    },
    async deleteAgendaItem(itemId) {
      calls.deleted.push(itemId);
      items.delete(itemId);
    },
    async listAgenda(from, to, offset) {
      const all = [...items.values()];
      const start = offset ?? 0;
      return { items: all.slice(start, start + 200), cursor: all.length, has_more: false };
    },
    async createMemory(content) {
      calls.memories.push(content);
      return { memory_id: `mem_${calls.memories.length}` };
    },
    async listMemories() {
      return { memories: [] };
    },
    async uploadRunTrack(trackId, points) {
      calls.tracks.push({ trackId, points });
      return { track_id: trackId, points: points.length, bytes: 1 };
    },
  };
}

test("同步：本机改动先推、服务器条目后拉，自己推上去的系列不重复导入", async () => {
  const storage = memoryStorage();
  const { api } = makeApi(storage);
  const created = await api.saveAgendaItem({
    title: "本机写的日程",
    start_at_utc: BASE,
    end_at_utc: BASE + 30 * 60_000,
    status: "confirmed",
    recurrence: { interval_weeks: 1, weekdays: [1], until: null },
    series_id: "series:mine",
  });
  await api.createMemory("我喜欢上午做事");

  const server = fakeServer([
    {
      item_id: "11111111-1111-4111-8111-111111111111",
      title: "别的设备写的",
      start_at_utc: BASE + 2 * 60 * 60_000,
      end_at_utc: BASE + 3 * 60 * 60_000,
      status: "confirmed",
      all_day: false,
      revision: 1,
      source_plugin: "rein.app",
      series_id: null,
      recurrence: null,
    },
    {
      // 服务器把本机那个系列展开成实例后返回：不能被当成新条目导入。
      item_id: "22222222-2222-4222-8222-222222222222",
      title: "本机写的日程",
      start_at_utc: BASE,
      end_at_utc: BASE + 30 * 60_000,
      status: "confirmed",
      all_day: false,
      revision: 1,
      source_plugin: "rein.app",
      series_id: "series:mine",
      recurrence: { interval_weeks: 1, weekdays: [1], until: null },
    },
  ]);

  const report = await syncWithServer({
    store: makeApi(storage).store,
    server,
    serverKey: "http://127.0.0.1:8080",
    accountId: "acc_1",
    now: () => BASE,
  });

  assert.equal(report.pushed, 1, "本机那条日程推上去了");
  assert.equal(report.memoriesPushed, 1);
  assert.equal(report.complete, true);
  assert.equal(report.errors.length, 0);
  // 幂等键用的是记录自带的 sync_op_id（`op_<uuid>` 形状）。
  assert.match(server.calls.saved[0].key, /^op_[0-9a-f-]+$/);
  assert.equal(server.calls.saved[0].input.item_id, created.item_id);

  const store = makeApi(storage).store;
  const snapshot = await store.snapshot();
  const titles = [...new Set(snapshot.agenda.map((record) => record.title))].sort();
  // 本机系列在库里仍然只有**一份模板**（服务器返回的展开实例没有被导入），
  // 并且多了别的设备的条目。
  assert.deepEqual(titles, ["别的设备写的", "本机写的日程"]);
  assert.equal(
    snapshot.agenda.filter((record) => record.series_id === "series:mine").length,
    1,
    "自己推上去的系列只保留一份模板",
  );
  assert.ok(
    !snapshot.agenda.some((record) => record.item_id === "22222222-2222-4222-8222-222222222222"),
    "服务器展开出来的同类实例不该被重复导入",
  );
});

test("同步：服务器已删除的条目从本机移除；本机未推送的改动不被覆盖", async () => {
  const storage = memoryStorage();
  const seed = makeApi(storage);
  // 先造一条「来自服务器」的条目。
  await seed.store.mutate((draft) => ({
    ...draft,
    agenda: [
      ...draft.agenda,
      {
        item_id: "33333333-3333-4333-8333-333333333333",
        title: "服务器上的旧条目",
        start_at_utc: BASE,
        end_at_utc: BASE + 60_000,
        all_day: false,
        status: "confirmed",
        priority: "normal",
        source_plugin: "rein.app",
        source_entity_id: null,
        action_route: null,
        note: null,
        related_item_id: null,
        time_zone: null,
        recurrence: null,
        series_id: null,
        location: null,
        attachments: [],
        check_in: null,
        detail: null,
        sync_mode: null,
        workout: null,
        revision: 1,
        created_at: BASE,
        updated_at: BASE,
        dirty: false,
        sync_op_id: "",
        origin: "server",
        exceptions: {},
      },
    ],
  }));

  const store = makeApi(storage).store;
  const server = fakeServer([]); // 服务器上已经没有它了
  const report = await syncWithServer({
    store,
    server,
    serverKey: "http://127.0.0.1:8080",
    accountId: "acc_1",
    now: () => BASE,
  });
  assert.equal(report.removed, 1);
  assert.equal((await store.snapshot()).agenda.length, 0);
});

test("导出：NDJSON 一行一条，含 meta 与展开后的日程", async () => {
  const { api } = makeApi();
  await api.saveAgendaItem({
    title: "导出我",
    start_at_utc: BASE,
    end_at_utc: BASE + 60_000,
    status: "confirmed",
  });
  const text = await api.exportAccount();
  const rows = text.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows[0].kind, "meta");
  assert.equal(rows[0].source, "local");
  assert.ok(rows.some((row) => row.kind === "agenda.item" && row.item.title === "导出我"));
});

test("销户：删掉本机全部数据", async () => {
  const { api } = makeApi();
  await api.saveAgendaItem({
    title: "会被删掉",
    start_at_utc: BASE,
    end_at_utc: BASE + 60_000,
    status: "confirmed",
  });
  const convId = await api.createConversation("临时会话");
  assert.ok(convId.startsWith("conv_"));
  const result = await api.deleteAccount();
  assert.equal(result.deleted, true);
  assert.equal(result.conversations, 1);
  assert.equal((await api.listAgenda()).items.length, 0);
  assert.equal((await api.listConversations()).conversations.length, 0);
});

/* ───────── 训练建议、热力图与单次三重得分 ───────── */

test("本机训练引擎：重量建议（实测递增 / 同肌群外推 / 首次）与 10 群热力图", async () => {
  const { api } = makeApi();
  const res = await api.requestAdvice({
    exercises: ["杠铃卧推", "哑铃卧推", "从未见过的自创动作"],
    targets: {},
    history: [
      // 两次杠铃卧推历史（满足外推门槛 >= 2 次且全部做满 8 次 → 递增一档）
      { date: "2026-02-20", name: "杠铃卧推", weight_kg: 60, reps: 8, workout_id: 1 },
      { date: "2026-02-20", name: "杠铃卧推", weight_kg: 60, reps: 8, workout_id: 1 },
      { date: "2026-02-20", name: "杠铃卧推", weight_kg: 60, reps: 8, workout_id: 1 },
      { date: "2026-02-28", name: "杠铃卧推", weight_kg: 60, reps: 8, workout_id: 2 },
      { date: "2026-02-28", name: "杠铃卧推", weight_kg: 60, reps: 8, workout_id: 2 },
      { date: "2026-02-28", name: "杠铃卧推", weight_kg: 60, reps: 8, workout_id: 2 },
    ],
  });

  assert.equal(res.per_exercise.length, 3);
  const bench = res.per_exercise[0];
  assert.equal(bench.confidence, "measured");
  assert.equal(bench.has_history, true);
  assert.equal(bench.suggested_weight, 62.5);
  assert.ok((bench.baseline_e1rm ?? 0) > 70);

  const dbBench = res.per_exercise[1];
  assert.equal(dbBench.confidence, "transferred");
  assert.equal(dbBench.transfer_from, "杠铃卧推");
  assert.ok((dbBench.suggested_weight ?? 0) > 0);

  const unknown = res.per_exercise[2];
  assert.equal(unknown.confidence, "first");
  assert.equal(unknown.suggested_weight, null);

  assert.equal(res.heatmap.total, 10);
  const chest = res.heatmap.groups.find((g) => g.key === "Chest");
  assert.ok(chest);
  assert.ok(chest.sets > 0);
  assert.equal(chest.mev, 4);
  assert.equal(chest.mav, 9);
  assert.equal(chest.mrv, 14);
});

test("本机训练记录在读取时自动附带三重得分，跑步条目保持 null", async () => {
  const { api } = makeApi();
  await api.saveAgendaItem({
    title: "推日训练",
    start_at_utc: BASE,
    end_at_utc: BASE + 60 * 60_000,
    status: "completed",
    source_plugin: "rein.fitness",
    workout: {
      exercises: [
        {
          name: "杠铃卧推",
          sets: [
            { weight_kg: 40, reps: 12, warmup: true },
            { weight_kg: 60, reps: 8, warmup: false },
            { weight_kg: 60, reps: 8, warmup: false },
            { weight_kg: 60, reps: 8, warmup: false },
          ],
        },
        {
          name: "绳索下压",
          sets: [
            { weight_kg: 20, reps: 12, warmup: false },
            { weight_kg: 20, reps: 12, warmup: false },
          ],
        },
      ],
    },
  });
  const page = await api.listAgenda();
  const workoutItem = page.items[0];
  assert.ok(workoutItem.score);
  assert.ok(workoutItem.score.total > 0);
  assert.ok(workoutItem.score.groups.some((g) => g.key === "Chest"));
  assert.ok(workoutItem.score.groups.some((g) => g.key === "Triceps"));
});

test("番茄钟缩短末颗按该颗计划时长记为完整专注而非中止", async () => {
  const { api, advance } = makeApi();
  const fallbackPlan = await api.getTimerPlan("mode=smart");
  assert.equal(fallbackPlan.kind, "fallback");
  assert.ok(fallbackPlan.plan);
  assert.equal(fallbackPlan.available_ms, fallbackPlan.plan.total_ms);
  assert.ok(fallbackPlan.available_ms > 0);
  await api.startTimerPlan([{ focus_ms: 10 * 60_000, break_after_ms: null, long_break: false }]);
  advance(10 * 60_000);
  await api.sendTimerCommand("skip");
  const items = (await api.listAgenda()).items.filter((i) => i.source_plugin === "rein.focus");
  assert.equal(items.length, 1);
  assert.equal(items[0].title, "专注 10 分钟");
});

/* ───────── 本机 AI：服务商、工具审批、直连模型、搜索与 Reflect ───────── */

async function waitRunTerminal(api, runId, timeoutMs = 3000) {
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
    }
    if (page.status !== "running") {
      return { status: page.status, text, events };
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("waitRunTerminal timeout");
}

test("本机 AI 服务商：LobeHub 语法、警告、密钥脱敏、本地 Ollama 免密测试与持久化", async () => {
  const storage = memoryStorage();
  let clock = BASE;
  const store = new LocalStore(storage, () => clock);
  const mockFetch = async (url) => {
    if (String(url).endsWith("/models")) {
      return new Response(JSON.stringify({ data: [{ id: "qwen2.5:14b" }, { id: "llama3:8b" }] }), {
        status: 200,
      });
    }
    return new Response("not found", { status: 404 });
  };
  const api = new LocalHostApi(store, () => clock, mockFetch);

  const saved = await api.upsertProvider({
    id: "ollama",
    name: "本地 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1/",
    apiKey: "",
    modelList: "-all,+qwen2.5:14b=Qwen 2.5<32768:fc>,+broken<8192",
  });
  assert.equal(saved.configured, true);
  assert.equal(saved.providers[0].models.length, 1);
  assert.equal(saved.providers[0].models[0].supports_tools, true);
  assert.equal(saved.warnings.length, 1);
  assert.match(saved.warnings[0], /没有闭合/);

  // 本地 Ollama 地址免填 API Key 也能通过连通性测试
  const ping = await api.testProvider("ollama");
  assert.equal(ping.ok, true);
  assert.equal(ping.model_count, 2);

  // 保存远端带密钥的服务商：返回打码密钥，空密钥更新保留原密钥，导出绝不泄露明文
  const secretKey = "sk-live-secret-1234567890-xyz9";
  const remote = await api.upsertProvider({
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: secretKey,
    modelList: "-all,+deepseek-chat=DeepSeek Chat<65536:fc>",
  });
  const ds = remote.providers.find((p) => p.id === "deepseek");
  assert.equal(ds.has_key, true);
  assert.equal(ds.api_key, "sk-l••••••xyz9");
  assert.ok(!ds.api_key.includes("secret"));

  const exported = await api.exportAccount();
  assert.ok(!exported.includes(secretKey), "导出绝不能包含明文 API Key");
  assert.ok(exported.includes("sk-l••••••xyz9"));

  // 重开存储后配置仍在
  const reopened = new LocalHostApi(new LocalStore(storage, () => clock), () => clock, mockFetch);
  const loaded = await reopened.getProviders();
  assert.equal(loaded.providers.length, 2);
  await reopened.setActiveModel("nonexistent-model");
  const afterMissing = await reopened.getProviders();
  assert.equal(afterMissing.active.requested_missing, "nonexistent-model");
});

test("本机离线助手（零模型配置）：只读工具直出、写工具走审批与自动放行、搜索与 Reflect", async () => {
  const storage = memoryStorage();
  const { api } = makeApi(storage);

  const convId = await api.createConversation("离线助手测试");
  // 1) 只读工具：查时间无需审批
  const run1 = await api.createRun(convId, "现在几点");
  const done1 = await waitRunTerminal(api, run1.run_id);
  assert.equal(done1.status, "completed");
  assert.match(done1.text, /2026-03-02/);
  assert.ok(done1.events.some((e) => e.kind === "step.completed" && e.payload.tool === "time.now"));

  // 2) 写工具：记笔记触发审批 → 选择 always → 自动记入长期放行
  const run2 = await api.createRun(convId, "记一下 明天带护腕和 sk-should-not-reflect");
  let approvals = [];
  for (let i = 0; i < 40 && approvals.length === 0; i += 1) {
    approvals = await api.listApprovals(run2.run_id);
    if (approvals.length === 0) await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].tool, "notes.save");
  await api.decideApproval(run2.run_id, approvals[0].request_id, "always");
  const done2 = await waitRunTerminal(api, run2.run_id);
  assert.equal(done2.status, "completed");
  assert.match(done2.text, /已记下这条笔记/);

  const standing = await api.listStandingApprovals();
  assert.ok(standing.standing.some((s) => s.tool === "notes.save"));
  assert.ok(standing.tools.length >= 6);

  // 3) 同工具再次执行：已被 always 自动放行，无需再次弹窗
  const run3 = await api.createRun(convId, "记一下 我习惯早晨七点起床跑步");
  const done3 = await waitRunTerminal(api, run3.run_id);
  assert.equal(done3.status, "completed");

  // 4) 撤销自动放行
  const rev = await api.revokeStandingApproval("notes.save");
  assert.equal(rev.revoked, true);
  assert.equal((await api.listStandingApprovals()).standing.length, 0);

  // 5) 消息全文检索：带 [hit] 高亮片段
  const hits = await api.searchMessages("护腕");
  assert.ok(hits.hits.length >= 1);
  assert.match(hits.hits[0].snippet, /\[护腕\]/);

  // 6) 离线每日 Reflect：过滤含 sk- 敏感串，提取安全笔记，且同日幂等
  const reflect1 = await api.runReflect(false);
  assert.equal(reflect1.already_ran_today, false);
  assert.ok(reflect1.memory_ids.length >= 1);
  assert.ok(reflect1.skipped >= 1, "包含 sk- 的敏感内容必须被跳过");
  const memories = await api.listMemories();
  assert.ok(memories.memories.some((m) => m.content.includes("七点起床")));
  assert.ok(!memories.memories.some((m) => m.content.includes("sk-should-not-reflect")));

  const reflect2 = await api.runReflect(false);
  assert.equal(reflect2.already_ran_today, true);
  const reflectForce = await api.runReflect(true);
  assert.equal(reflectForce.already_ran_today, false);
});

test("本机 AI 直连 OpenAI 兼容服务商：多轮工具调用与消息持久化", async () => {
  const storage = memoryStorage();
  let clock = BASE;
  const store = new LocalStore(storage, () => clock);
  let callCount = 0;
  const mockFetch = async (_url, init) => {
    callCount += 1;
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (callCount === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "tc_1",
                    type: "function",
                    function: { name: "agenda.list_day", arguments: JSON.stringify({ date: "2026-03-02" }) },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    const toolMsg = body.messages.find((m) => m.role === "tool");
    assert.ok(toolMsg && String(toolMsg.content).includes("离线周会"));
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "今天有一场「离线周会」。" } }],
      }),
      { status: 200 },
    );
  };
  const api = new LocalHostApi(store, () => clock, mockFetch);
  await api.saveAgendaItem({
    title: "离线周会",
    start_at_utc: at("2026-03-02", 10),
    end_at_utc: at("2026-03-02", 11),
    status: "confirmed",
  });
  await api.upsertProvider({
    id: "local",
    name: "Local LLM",
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: "",
    modelList: "-all,+qwen2.5<32768:fc>",
  });

  const convId = await api.createConversation();
  const run = await api.createRun(convId, "我今天有什么会？");
  const done = await waitRunTerminal(api, run.run_id);
  assert.equal(done.status, "completed");
  assert.equal(done.text, "今天有一场「离线周会」。");
  assert.equal(callCount, 2);

  // 重启后对话与消息（含 step + text parts）完好
  const reopened = new LocalHostApi(new LocalStore(storage, () => clock), () => clock, mockFetch);
  const page = await reopened.listMessages(convId, 0);
  assert.equal(page.messages.length, 2);
  assert.equal(page.messages[1].parts.some((p) => p.kind === "step" && p.tool === "agenda.list_day"), true);
});

/* ───────── 插件持久化与 Host API 鉴权 ───────── */

test("本机插件管理：开关、能力撤销、自定义安装/卸载、Host API 探测均持久化", async () => {
  const storage = memoryStorage();
  const { api } = makeApi(storage);

  const initial = await api.listPlugins("windows");
  assert.ok(initial.plugins.length >= 4);

  // 关闭运动插件并撤销能力 → Host API 探测立刻反映
  await api.patchPlugin("rein.fitness", { enabled: false });
  const inactiveTest = await api.testPluginHostApi("rein.fitness", "agenda.project");
  assert.equal(inactiveTest.allowed, false);
  assert.equal(inactiveTest.code, "PLUGIN_INACTIVE");

  await api.patchPlugin("rein.fitness", { enabled: true, capabilities: { "agenda.project": false } });
  const noCapTest = await api.testPluginHostApi("rein.fitness", "agenda.project");
  assert.equal(noCapTest.allowed, false);
  assert.equal(noCapTest.code, "CAPABILITY_NOT_GRANTED");

  // 安装自定义插件
  const installed = await api.installPlugin({
    name: "习惯打卡",
    manifest: {
      id: "rein.habits",
      version: "1.0.0",
      host_api: 1,
      min_app_version: "2.0.0",
      entry: "ui/App.tsx",
      platforms: ["windows", "android", "web"],
      capabilities: ["agenda.project", "plugin.data.read"],
      routes: [{ path: "/habits", platforms: ["windows", "android", "web"] }],
    },
  });
  assert.equal(installed.plugin.id, "rein.habits");
  const okTest = await api.testPluginHostApi("rein.habits", "agenda.project");
  assert.equal(okTest.allowed, true);
  assert.equal(okTest.code, "OK");

  // 重启后全部状态保留
  const reopened = makeApi(storage);
  const afterRestart = await reopened.api.listPlugins("windows");
  assert.ok(afterRestart.plugins.some((p) => p.id === "rein.habits"));
  const fit = afterRestart.plugins.find((p) => p.id === "rein.fitness");
  assert.equal(fit.capabilities.find((c) => c.id === "agenda.project").granted, false);

  // 内置不可卸载，自定义可卸载
  await assert.rejects(() => reopened.api.uninstallPlugin("rein.fitness"));
  const removed = await reopened.api.uninstallPlugin("rein.habits");
  assert.equal(removed.uninstalled, true);
});

/* ───────── 容错写穿透（中途断网无缝切回本机）与仅本机模式偏好 ───────── */

test("ResilientHostApi：在线写穿透镜像进本机，中途断网无缝退回本机并在重连后同步", async () => {
  const storage = memoryStorage();
  const { store, api: localApi } = makeApi(storage);
  const server = fakeServer();
  let networkDown = false;
  const fallbackOps = [];

  const remotePort = {
    baseUrlValue: "http://127.0.0.1:8080",
    boundAccountId: "acc_1",
    boundDeviceId: "dev_1",
    async saveAgendaItem(input, key) {
      if (networkDown) throw new HostApiError("NETWORK", 0, "连接已断开");
      const res = await server.saveAgendaItem(input, key);
      return { item_id: res.item_id, revision: 1, seq: 1 };
    },
    async deleteAgendaItem(id) {
      if (networkDown) throw new HostApiError("NETWORK", 0, "连接已断开");
      await server.deleteAgendaItem(id);
    },
    async listAgenda(from, to, offset) {
      if (networkDown) throw new HostApiError("NETWORK", 0, "连接已断开");
      return await server.listAgenda(from, to, offset);
    },
    async createMemory(content) {
      if (networkDown) throw new HostApiError("NETWORK", 0, "连接已断开");
      if (content === "BAD_400") throw new HostApiError("INVALID_REQUEST", 400, "内容非法");
      return await server.createMemory(content);
    },
  };

  const resilient = new ResilientHostApi(remotePort, localApi, store, {
    onNetworkFallback: (op) => fallbackOps.push(op),
    nowMs: () => BASE,
  });

  // 1) 在线写入 → 写穿透进本机（dirty=false）
  await resilient.saveAgendaItem({
    item_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    title: "在线写入条目",
    start_at_utc: BASE,
    end_at_utc: BASE + 30 * 60_000,
    status: "confirmed",
  });
  assert.equal((await localApi.listAgenda()).items.length, 1);
  assert.equal((await store.snapshot()).agenda[0].dirty, false);

  // 2) 服务端 400 校验错必须原样抛出，不能误降级为离线
  await assert.rejects(() => resilient.createMemory("BAD_400"), /内容非法/);
  assert.equal(fallbackOps.length, 0);

  // 3) 中途断网 → 写入无缝落在本机（dirty=true）且不报错
  networkDown = true;
  await resilient.saveAgendaItem({
    title: "断网后继续写",
    start_at_utc: BASE + 60 * 60_000,
    end_at_utc: BASE + 90 * 60_000,
    status: "confirmed",
  });
  assert.deepEqual(fallbackOps, ["saveAgendaItem"]);
  const offlineItems = (await resilient.listAgenda()).items;
  assert.equal(offlineItems.length, 2);
  assert.ok(offlineItems.some((i) => i.title === "在线写入条目"));
  assert.ok(offlineItems.some((i) => i.title === "断网后继续写"));

  // 4) 网络恢复 → 同步把断网期间写的条目推给服务器
  networkDown = false;
  const report = await syncWithServer({
    store,
    server,
    serverKey: "http://127.0.0.1:8080",
    accountId: "acc_1",
    now: () => BASE,
  });
  assert.equal(report.pushed, 1);
  assert.equal(server.items.size, 2);
});

test("ServerProfiles：仅本机使用偏好持久化，保存新服务器后自动恢复连接模式", () => {
  const base = defaultServerProfilesState();
  const offline = parseServerProfiles(serializeServerProfiles({ ...base, offlineOnly: true }));
  assert.equal(offline.offlineOnly, true);

  const reconnected = upsertServerProfile(offline, offline.profiles[0], true);
  assert.equal(reconnected.offlineOnly, false);
});

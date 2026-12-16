// 启动性能管线的回归钉：埋点、合并写、同步批量落盘、读路径不等待整库写。
//
// 为什么必须在 Node 里断言：这些改动都藏在「不显眼的次数」里——多一次 store.mutate
// 就是多一次整份文档 JSON.stringify + Storage.setItem（NSH 原生还会重写整个
// storage.json）。真机上就是打开后卡住几十秒；这里用计数型存储把次数钉死。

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

const { createBootPerf } = await import("../src/lib/bootPerf.ts");
const { LocalStore, LOCAL_STORE_KEY, LOCAL_TRACKS_KEY, emptySnapshot } = await import("../src/host/local/store.ts");
const { LocalHostApi } = await import("../src/host/local/host.ts");
const { ResilientHostApi } = await import("../src/host/resilient.ts");
const { syncWithServer, pendingSummary } = await import("../src/host/sync.ts");

const BASE = new Date(2026, 2, 2, 9, 0, 0, 0).getTime();
const HOUR = 60 * 60_000;

function countingStorage() {
  const map = new Map();
  const setCounts = new Map();
  const getCounts = new Map();
  const state = { gate: null };
  return {
    map,
    state,
    async getItem(key) {
      getCounts.set(key, (getCounts.get(key) ?? 0) + 1);
      return map.has(key) ? map.get(key) : null;
    },
    async setItem(key, value) {
      if (state.gate !== null && key === LOCAL_STORE_KEY) await state.gate;
      setCounts.set(key, (setCounts.get(key) ?? 0) + 1);
      map.set(key, value);
    },
    async removeItem(key) {
      map.delete(key);
    },
    writes(key) {
      return setCounts.get(key) ?? 0;
    },
    reads(key) {
      return getCounts.get(key) ?? 0;
    },
  };
}

test("启动埋点：记录阶段耗时与长间隔，可汇总成一行", () => {
  let t = 0;
  const lines = [];
  const perf = createBootPerf({ now: () => t, log: (line) => lines.push(line), stallMs: 50 });
  t = 10;
  perf.mark("module-eval-done");
  t = 25;
  perf.mark("first-render");
  t = 200;
  perf.mark("local-ready", "rows=3");
  assert.equal(perf.entries().length, 3);
  assert.equal(perf.entries()[2].elapsedMs, 200);
  assert.equal(perf.entries()[2].gapMs, 175);
  assert.equal(perf.entries()[2].detail, "rows=3");
  assert.equal(perf.stalls().length, 1);
  assert.match(lines[2], /STALL/);
  assert.match(lines[2], /rows=3/);
  assert.match(perf.summary(), /local-ready=200ms/);
  assert.match(perf.summary(), /stalls=local-ready/);
});

test("本机存储：mutator 原样返回同一引用时不重写整库，真变化才写", async () => {
  const storage = countingStorage();
  const store = new LocalStore(storage, () => BASE);
  const initial = await store.snapshot();
  assert.equal(storage.writes(LOCAL_STORE_KEY), 0);
  const same = await store.mutate((draft) => draft);
  assert.equal(same, initial);
  assert.equal(storage.writes(LOCAL_STORE_KEY), 0, "没有变化不应该落盘");
  await store.mutate((draft) => ({ ...draft, seq: draft.seq + 1 }));
  assert.equal(storage.writes(LOCAL_STORE_KEY), 1);
});

test("同步：一批待同步日程与记忆只在阶段末写库，不再每条一次整库写", async () => {
  const storage = countingStorage();
  const store = new LocalStore(storage, () => BASE);
  const api = new LocalHostApi(store, () => BASE);
  for (let i = 0; i < 8; i += 1) {
    await api.saveAgendaItem({
      title: `待同步 ${i}`,
      start_at_utc: BASE + i * HOUR,
      end_at_utc: BASE + i * HOUR + 30 * 60_000,
      status: "confirmed",
    });
  }
  await api.createMemory("一条待同步记忆");
  const writesBeforeSync = storage.writes(LOCAL_STORE_KEY);

  const serverItems = new Map();
  const server = {
    async saveAgendaItem(input) {
      serverItems.set(input.item_id, {
        ...input,
        item_id: input.item_id,
        revision: 1,
        source_plugin: input.source_plugin ?? null,
        series_id: input.series_id ?? null,
        recurrence: input.recurrence ?? null,
      });
      return { item_id: input.item_id };
    },
    async deleteAgendaItem(itemId) {
      serverItems.delete(itemId);
    },
    async listAgenda(from, to, offset) {
      const all = [...serverItems.values()];
      const start = offset ?? 0;
      return { items: all.slice(start, start + 200), cursor: all.length, has_more: false };
    },
    async createMemory() {
      return { memory_id: "mem_1" };
    },
    async listMemories() {
      return { memories: [] };
    },
    async uploadRunTrack(trackId, points) {
      return { track_id: trackId, points: points.length, bytes: 1 };
    },
  };

  const report = await syncWithServer({
    store,
    server,
    serverKey: "http://127.0.0.1:8080",
    accountId: "acc_1",
    now: () => BASE,
  });
  assert.equal(report.pushed, 8);
  assert.equal(report.memoriesPushed, 1);
  assert.equal(report.complete, true);
  assert.equal(serverItems.size, 8);

  // 改造前是每推一条写一次整库（8 条日程 + 1 条记忆 = 9 次，再加认领/合并）。
  // 现在：认领 1 次 + 日程批 1 次 + 记忆批 1 次 + 合并 1 次。
  const writesDuringSync = storage.writes(LOCAL_STORE_KEY) - writesBeforeSync;
  assert.ok(writesDuringSync <= 5, `同步的整库写应已批量合并，实际 ${writesDuringSync} 次`);

  const snap = await store.snapshot();
  assert.equal(snap.agenda.filter((r) => r.dirty).length, 0);
  assert.equal(snap.memories.filter((m) => m.dirty).length, 0);
});

test("容错读路径：全量读不等待整库落盘，多页合并成一次镜像写且未变化不重写", async () => {
  const storage = countingStorage();
  const store = new LocalStore(storage, () => BASE);
  await store.snapshot();
  const localApi = new LocalHostApi(store, () => BASE);

  let release = () => {};
  storage.state.gate = new Promise((resolve) => {
    release = resolve;
  });

  const dtoA = {
    item_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    title: "来自服务器的 A",
    start_at_utc: BASE,
    end_at_utc: BASE + HOUR,
    status: "confirmed",
    revision: 1,
    source_plugin: "rein.app",
    series_id: null,
    recurrence: null,
  };
  const dtoB = {
    item_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    title: "来自服务器的 B",
    start_at_utc: BASE + HOUR,
    end_at_utc: BASE + 2 * HOUR,
    status: "confirmed",
    revision: 1,
    source_plugin: "rein.app",
    series_id: null,
    recurrence: null,
  };
  const pages = [[dtoA], [dtoB]];
  const remote = {
    baseUrlValue: "http://127.0.0.1:8080",
    boundAccountId: "acc_1",
    boundDeviceId: "dev_1",
    async listAgenda(_from, _to, offset) {
      return { items: pages[offset ?? 0] ?? [], cursor: 2, has_more: false };
    },
  };
  const resilient = new ResilientHostApi(remote, localApi, store, {
    nowMs: () => BASE,
    mirrorDelayMs: 5,
  });

  // 落盘被闸住时，读路径仍必须立刻返回（若在 listAgenda 里 await 整库写，这里会卡死）。
  const first = await resilient.listAgenda(undefined, undefined, 0);
  const second = await resilient.listAgenda(undefined, undefined, 1);
  assert.equal(first.items.length, 1);
  assert.equal(second.items.length, 1);

  const flushing = resilient.flushMirror();
  release();
  storage.state.gate = null;
  await flushing;

  assert.equal((await store.snapshot()).agenda.length, 2, "两页都镜像进了本机库");
  assert.equal(storage.writes(LOCAL_STORE_KEY), 1, "两页合并成一次整库写");

  // 同样 revision 再读一遍：内容没变，不应再发生整库写。
  await resilient.listAgenda(undefined, undefined, 0);
  await resilient.listAgenda(undefined, undefined, 1);
  await resilient.flushMirror();
  assert.equal(storage.writes(LOCAL_STORE_KEY), 1, "未变化的镜像不应重写整库");
});

test("同步推送：待同步条目有限并发推送，不再逐条串行等 RTT", async () => {
  const storage = countingStorage();
  const store = new LocalStore(storage, () => BASE);
  const api = new LocalHostApi(store, () => BASE);
  for (let i = 0; i < 12; i += 1) {
    await api.saveAgendaItem({
      title: `并发推送 ${i}`,
      start_at_utc: BASE + i * HOUR,
      end_at_utc: BASE + i * HOUR + 30 * 60_000,
      status: "confirmed",
    });
  }
  let inflight = 0;
  let maxInflight = 0;
  const serverItems = new Map();
  const server = {
    async saveAgendaItem(input) {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((done) => setTimeout(done, 5));
      inflight -= 1;
      serverItems.set(input.item_id, {
        ...input,
        item_id: input.item_id,
        revision: 1,
        source_plugin: input.source_plugin ?? null,
        series_id: input.series_id ?? null,
        recurrence: input.recurrence ?? null,
      });
      return { item_id: input.item_id };
    },
    async deleteAgendaItem(itemId) {
      serverItems.delete(itemId);
    },
    async listAgenda() {
      return { items: [...serverItems.values()], cursor: serverItems.size, has_more: false };
    },
    async createMemory() {
      return { memory_id: "mem_1" };
    },
    async listMemories() {
      return { memories: [] };
    },
    async uploadRunTrack(trackId, points) {
      return { track_id: trackId, points: points.length, bytes: 1 };
    },
  };
  const report = await syncWithServer({
    store,
    server,
    serverKey: "http://127.0.0.1:8080",
    accountId: "acc_1",
    now: () => BASE,
  });
  assert.equal(report.pushed, 12);
  assert.ok(maxInflight >= 2, `推送应当并发（实际最大并发 ${maxInflight}）`);
  assert.ok(maxInflight <= 4, `并发应有上限 4（实际最大并发 ${maxInflight}）`);
  const snap = await store.snapshot();
  assert.equal(snap.agenda.filter((r) => r.dirty).length, 0);
});

test("本机存储：轨迹拆到 sidecar 键，核心读取不解析轨迹，重启/写入后轨迹不丢", async () => {
  const storage = countingStorage();
  const store = new LocalStore(storage, () => BASE);
  const api = new LocalHostApi(store, () => BASE);
  await api.saveAgendaItem({
    title: "带轨迹前的日程",
    start_at_utc: BASE,
    end_at_utc: BASE + HOUR,
    status: "confirmed",
  });
  const track = {
    track_id: "trk_1",
    points: [{ t_ms: BASE, lat: 31.2, lon: 121.4 }],
    synced: false,
  };
  await store.mutate((draft) => ({ ...draft, tracks: [track] }));

  // 持久化布局：主文档不含轨迹，轨迹在 sidecar 键里。
  assert.equal(JSON.parse(storage.map.get(LOCAL_STORE_KEY)).tracks.length, 0);
  assert.equal(JSON.parse(storage.map.get(LOCAL_TRACKS_KEY)).length, 1);

  // 重启：主文档 + 核心读取（日程/计时/计划）都不读轨迹键。
  const reopened = new LocalStore(storage, () => BASE);
  const reopenedApi = new LocalHostApi(reopened, () => BASE);
  const core = await reopened.coreSnapshot();
  assert.equal(core.tracks.length, 0);
  // 强制解析轨迹前：「待同步」计数用主文档里的轻量提示，数值准确且不读 sidecar。
  assert.equal(reopened.knownPendingTracks(), 1);
  // 核心快照里有 1 条 dirty 日程 + 轻量提示里的 1 条未同步轨迹 = 2 条。
  assert.equal(pendingSummary(core, reopened.knownPendingTracks()), "本机还有 2 条改动未同步");
  const list = await reopenedApi.listAgenda();
  assert.equal(list.items.length, 1);
  await reopenedApi.getTimer();
  await reopenedApi.getTimerPlan("排一下今天");
  assert.equal(storage.reads(LOCAL_TRACKS_KEY), 0, "首屏核心读取不应读取/解析轨迹键");

  // 真正需要完整快照（同步/改库）时才读 sidecar，轨迹内容完整。
  const full = await reopened.snapshot();
  assert.equal(full.tracks.length, 1);
  assert.deepEqual(full.tracks[0].points, track.points);
  assert.equal(storage.reads(LOCAL_TRACKS_KEY), 1);

  // 之后改日程：轨迹没变就不重写 sidecar；再重启轨迹仍在。
  const trackWrites = storage.writes(LOCAL_TRACKS_KEY);
  await reopenedApi.saveAgendaItem({
    title: "第二条",
    start_at_utc: BASE + HOUR,
    end_at_utc: BASE + 2 * HOUR,
    status: "confirmed",
  });
  assert.equal(storage.writes(LOCAL_TRACKS_KEY), trackWrites, "轨迹未变不应重写 sidecar");
  const third = new LocalStore(storage, () => BASE);
  const thirdFull = await third.snapshot();
  assert.equal(thirdFull.agenda.length, 2);
  assert.equal(thirdFull.tracks.length, 1);

  // 轨迹标记已同步后：提示值随之归零，重启后核心读取也能正确报 0。
  await third.mutate((draft) => ({
    ...draft,
    tracks: draft.tracks.map((item) => ({ ...item, synced: true })),
  }));
  const fourth = new LocalStore(storage, () => BASE);
  const fourthCore = await fourth.coreSnapshot();
  assert.equal(fourth.knownPendingTracks(), 0);
  // 只剩 2 条 dirty 日程（轨迹提示已归零，不再被算进待同步数）。
  assert.equal(pendingSummary(fourthCore, fourth.knownPendingTracks()), "本机还有 2 条改动未同步");
});

test("本机存储：旧版内联轨迹兼容，保存后自动迁移到 sidecar", async () => {
  const storage = countingStorage();
  const legacy = {
    ...emptySnapshot(BASE),
    tracks: [{ track_id: "old", points: [{ t_ms: BASE, lat: 31.2, lon: 121.4 }], synced: true }],
  };
  storage.map.set(LOCAL_STORE_KEY, JSON.stringify(legacy));
  const store = new LocalStore(storage, () => BASE);
  const core = await store.coreSnapshot();
  assert.equal(core.tracks.length, 1, "旧内联轨迹启动即可用，不丢失");

  await store.mutate((draft) => ({ ...draft, seq: draft.seq + 1 }));
  assert.equal(JSON.parse(storage.map.get(LOCAL_STORE_KEY)).tracks.length, 0, "保存后主文档不再内联轨迹");
  assert.equal(JSON.parse(storage.map.get(LOCAL_TRACKS_KEY)).length, 1, "轨迹迁移到了 sidecar");

  const migrated = new LocalStore(storage, () => BASE);
  const full = await migrated.snapshot();
  assert.equal(full.tracks.length, 1);
  assert.equal(full.tracks[0].track_id, "old");

  await migrated.wipe();
  assert.equal(storage.map.has(LOCAL_STORE_KEY), false);
  assert.equal(storage.map.has(LOCAL_TRACKS_KEY), false);
});

test("本机日程列表：默认全量分页复用排序结果，新增/删除后缓存失效且结果正确", async () => {
  const storage = countingStorage();
  const store = new LocalStore(storage, () => BASE);
  const api = new LocalHostApi(store, () => BASE);
  for (let i = 0; i < 5; i += 1) {
    await api.saveAgendaItem({
      title: `分页 ${i}`,
      start_at_utc: BASE + i * HOUR,
      end_at_utc: BASE + i * HOUR + 30 * 60_000,
      status: "confirmed",
    });
  }
  const page0 = await api.listAgenda(undefined, undefined, 0, 2);
  const page1 = await api.listAgenda(undefined, undefined, 2, 2);
  const page2 = await api.listAgenda(undefined, undefined, 4, 2);
  assert.equal(page0.items.length, 2);
  assert.equal(page0.has_more, true);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.has_more, true);
  assert.equal(page2.items.length, 1);
  assert.equal(page2.has_more, false);
  const titles = [...page0.items, ...page1.items, ...page2.items].map((item) => item.title);
  assert.deepEqual(titles, ["分页 0", "分页 1", "分页 2", "分页 3", "分页 4"]);

  // 新增一条最早的条目：默认列表缓存必须失效，第一页就能看到它。
  await api.saveAgendaItem({
    title: "插到最前",
    start_at_utc: BASE - HOUR,
    end_at_utc: BASE - HOUR + 30 * 60_000,
    status: "confirmed",
  });
  const refreshed = await api.listAgenda(undefined, undefined, 0, 2);
  assert.equal(refreshed.items[0].title, "插到最前");
  assert.equal(refreshed.has_more, true);

  // 显式窗口查询仍按窗口过滤，不受默认列表缓存影响。
  const windowed = await api.listAgenda(BASE, BASE + 2 * HOUR);
  assert.deepEqual(windowed.items.map((item) => item.title), ["分页 0", "分页 1"]);

  // 删除一条后默认列表也立即反映。
  const target = refreshed.items[0].item_id;
  await api.deleteAgendaItem(target);
  const afterDelete = await api.listAgenda(undefined, undefined, 0, 2);
  assert.notEqual(afterDelete.items[0].title, "插到最前");
});

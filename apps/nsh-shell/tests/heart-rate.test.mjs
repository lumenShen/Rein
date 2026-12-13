// 心率纯函数与落盘的测试。
//
// 与 `session-machine.test.mjs` 同一套做法：`node:test` + 一个解析 .ts 的钩子，
// 直接 import 源码，不经过 nsh 运行时。心率的口径（区间、时间加权、断档）
// 是会被两块屏同时展示的东西，必须能在 CI 里单独验证。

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

const {
  DEFAULT_MAX_HR_BPM,
  MAX_SAMPLE_GAP_MS,
  ZONES,
  chartGeometry,
  decodeSamples,
  encodeSamples,
  formatClock,
  formatDuration,
  maxHrForAge,
  resolveMaxHr,
  splitRuns,
  summarize,
  trackedSeconds,
  zoneIndexFor,
  zoneLowerBpm,
} = await import("../src/lib/heartRate.ts");

const {
  HeartRateRecorder,
  appendSample,
  defaultSessionId,
  INDEX_KEY,
  ACTIVE_KEY,
  sessionKey,
} = await import("../src/lib/heartRateRecorder.ts");

/** 简单的内存 Storage。 */
function memoryStore() {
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
    async keys() {
      return [...map.keys()];
    },
  };
}

/** 可控的桥接层替身。 */
function fakeBridge(initial = []) {
  const queue = [...initial];
  const state = {
    kind: "connected",
    connected: null,
    scans: 0,
  };
  return {
    state,
    queue,
    async scan() {
      state.scans += 1;
      return [{ id: "AA:BB", name: "Polar H10", sensor_location: 1, rssi: -52 }];
    },
    async connect(deviceId) {
      state.connected = deviceId;
    },
    async disconnect() {
      state.connected = null;
    },
    status() {
      return {
        state: state.connected === null ? "idle" : "connected",
        device:
          state.connected === null
            ? null
            : { id: state.connected, name: "Polar H10", sensor_location: 1 },
        message: null,
      };
    },
    async drain() {
      return queue.splice(0, queue.length);
    },
  };
}

function hr(atSeconds, bpm, extra = {}) {
  return { atMs: 1_700_000_000_000 + atSeconds * 1_000, bpm, ...extra };
}

test("区间边界是闭下界，最大心率会被夹到可信范围", () => {
  assert.equal(zoneIndexFor(119, 200), 0);
  assert.equal(zoneIndexFor(120, 200), 1);
  assert.equal(zoneIndexFor(139, 200), 1);
  assert.equal(zoneIndexFor(140, 200), 2);
  assert.equal(zoneIndexFor(160, 200), 3);
  assert.equal(zoneIndexFor(180, 200), 4);
  assert.equal(zoneIndexFor(200, 200), 4);
  // 最大心率过低时夹到 100，不除零。
  assert.equal(zoneIndexFor(60, 0), 1);
  assert.equal(zoneIndexFor(59, 0), 0);
  assert.equal(zoneLowerBpm(1, 200), 120);
  assert.equal(zoneLowerBpm(4, 200), 180);
});

test("最大心率：年龄、手动、默认三种来源", () => {
  assert.equal(maxHrForAge(30), 190);
  assert.equal(maxHrForAge(5), null);
  assert.equal(maxHrForAge(101), null);
  assert.deepEqual(resolveMaxHr({ kind: "age", age: 30 }), { bpm: 190, source: "age" });
  assert.deepEqual(resolveMaxHr({ kind: "manual", bpm: 201 }), { bpm: 201, source: "manual" });
  assert.deepEqual(resolveMaxHr(), { bpm: DEFAULT_MAX_HR_BPM, source: "default" });
  // 手动值越界时夹到范围，而不是整条配置作废。
  assert.deepEqual(resolveMaxHr({ kind: "manual", bpm: 40 }), { bpm: 100, source: "manual" });
});

test("平均心率按时间加权，不按样本数", () => {
  const samples = [];
  for (let second = 0; second < 10; second += 1) {
    samples.push(hr(second, 100));
  }
  samples.push(hr(14, 200));
  samples.push(hr(19, 100));
  samples.push(hr(20, 100));

  const summary = summarize(samples, { kind: "manual", bpm: 200 });
  assert.equal(summary.avgBpm, 125, JSON.stringify(summary));
  assert.equal(summary.minBpm, 100);
  assert.equal(summary.maxBpm, 200);
  assert.equal(summary.sampleCount, 13);
  assert.equal(trackedSeconds(summary), 20);
});

test("断档不计入区间时长，也不连成一条曲线", () => {
  const samples = [hr(0, 120), hr(1, 120), hr(61, 120)];
  const flat = [hr(0, 120), hr(1, 120), hr(61, 120)];
  const summary = summarize(flat, { kind: "manual", bpm: 200 });
  assert.equal(trackedSeconds(summary), 1);
  assert.equal(summary.gapSeconds, 60);
  assert.equal(summary.zoneSeconds[1], 1);

  const runs = splitRuns(samples);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].length, 2);
  assert.equal(runs[1].length, 1);
});

test("接触丢失的样本是屏障，只计数不计时", () => {
  const samples = [hr(0, 120), hr(1, 120, { contact: false }), hr(2, 130)];
  const summary = summarize(samples, { kind: "default" });
  assert.equal(summary.contactLostSamples, 1);
  assert.equal(summary.sampleCount, 2);
  assert.equal(trackedSeconds(summary), 0);
  assert.equal(summary.gapSeconds, 2);
  assert.equal(summary.avgBpm, 125);
});

test("乱序与重复时间戳被收敛", () => {
  const samples = [hr(2, 130), hr(0, 120), hr(1, 121), hr(1, 122)];
  const summary = summarize(samples, { kind: "manual", bpm: 200 });
  assert.equal(summary.sampleCount, 3);
  assert.equal(summary.startedAtMs, 1_700_000_000_000);
  // 同一毫秒保留最后一条（122），所以最小心率是 120（t=0），不是 121。
  assert.equal(summary.minBpm, 120);
});

test("没有可测样本时没有摘要", () => {
  assert.equal(summarize([]), null);
  assert.equal(summarize([hr(0, 120, { contact: false })]), null);
  assert.equal(summarize([hr(0, 0)]), null);
});

test("落盘格式：往返、增量、坏数据拒绝修复", () => {
  const samples = [hr(0, 72), hr(1, 73), hr(3, 74)];
  const wire = encodeSamples(samples);
  assert.match(wire, /"v":1/);
  const back = decodeSamples(wire);
  assert.deepEqual(
    back.map((sample) => [sample.atMs - 1_700_000_000_000, sample.bpm]),
    [
      [0, 72],
      [1_000, 73],
      [3_000, 74],
    ],
  );

  assert.throws(() => encodeSamples([]));
  assert.throws(() => encodeSamples([hr(0, 10)]));
  assert.throws(() => encodeSamples([hr(2, 70), hr(1, 71)]));
  assert.throws(() => decodeSamples('{"v":2,"t":1,"s":[[0,70]]}'));
  assert.throws(() => decodeSamples('{"v":1,"t":1,"s":[[-1,70]]}'));
  assert.throws(() => decodeSamples('{"v":1,"t":1,"s":[[5,70]]}'));
  assert.throws(() => decodeSamples('{"v":1,"t":1,"s":[[0,70],[0,71]]}'));
  assert.throws(() => decodeSamples("not json"));
});

test("appendSample：同一毫秒替换、更早丢弃", () => {
  const samples = [hr(0, 120), hr(1, 121)];
  assert.equal(appendSample(samples, hr(1, 122)), true);
  assert.equal(samples[1].bpm, 122);
  assert.equal(appendSample(samples, hr(0, 100)), false);
  assert.equal(samples.length, 2);
});

test("折线图几何：点落在绘图区、尖峰保留、断档切开", () => {
  const samples = [];
  for (let second = 0; second < 60; second += 1) {
    samples.push(hr(second, 100));
  }
  samples[30] = hr(30, 190);
  const geometry = chartGeometry(
    samples,
    { width: 320, height: 160 },
    200,
    { padding: { top: 10, right: 8, bottom: 18, left: 34 } },
  );
  assert.ok(geometry.points.length > 0);
  for (const point of geometry.points) {
    assert.ok(point.x >= geometry.plot.left - 0.01, `x=${point.x}`);
    assert.ok(
      point.x <= geometry.plot.left + geometry.plot.width + 0.01,
      `x=${point.x}`,
    );
    assert.ok(point.y >= geometry.plot.top - 0.01, `y=${point.y}`);
    assert.ok(
      point.y <= geometry.plot.top + geometry.plot.height + 0.01,
      `y=${point.y}`,
    );
  }
  assert.ok(
    geometry.points.some((point) => point.maxBpm === 190),
    "尖峰必须保留",
  );
  assert.ok(geometry.domain[1] >= 190);
  assert.ok(geometry.yTicks.length >= 2);
  assert.ok(geometry.xTicks.length >= 2);

  const gapped = [hr(0, 100), hr(1, 101), hr(300, 102), hr(301, 103)];
  const gappedGeometry = chartGeometry(gapped, { width: 320, height: 160 }, 200);
  assert.equal(gappedGeometry.runs.length, 2, JSON.stringify(gappedGeometry.runs));

  assert.equal(chartGeometry([], { width: 320, height: 160 }).points.length, 0);
});

test("时间与时长格式化", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(3_725), "1:02:05");
  assert.match(formatClock(1_700_000_000_000), /^\d{2}:\d{2}$/);
});

test("记录器：开始、轮询、落盘、结束并入历史", async () => {
  const store = memoryStore();
  const bridge = fakeBridge();
  let clock = 1_000_000;
  const recorder = new HeartRateRecorder({
    bridge,
    storage: store,
    maxHr: { kind: "manual", bpm: 200 },
    now: () => clock,
    flushIntervalMs: 500,
    idFactory: () => "hrs_00000000-0000-4000-8000-000000000000",
  });

  await assert.rejects(() => recorder.start(), /还没有选择心率设备/);
  bridge.state.connected = "AA:BB";
  const meta = await recorder.start();
  assert.equal(meta.id, "hrs_00000000-0000-4000-8000-000000000000");
  assert.equal(bridge.state.connected, "AA:BB");

  for (let second = 0; second < 10; second += 1) {
    bridge.queue.push({ at_ms: 1_700_000_000_000 + second * 1_000, bpm: 120 + second });
  }
  clock += 1_000;
  const polled = await recorder.poll();
  assert.equal(polled.added, 10);
  assert.equal(recorder.currentSamples.length, 10);

  // 到落盘间隔后样本已经在 Storage 里（进程被杀也不丢）。
  clock += 5_000;
  await recorder.flush();
  assert.ok(store.map.get(sessionKey(meta.id)), "样本必须已落盘");

  const finished = await recorder.finish("ent_00000000-0000-4000-8000-000000000001");
  assert.equal(finished.workoutItemId, "ent_00000000-0000-4000-8000-000000000001");
  assert.equal(finished.summary.sampleCount, 10);
  assert.equal(recorder.recording, false);
  assert.equal(store.map.has(ACTIVE_KEY), false);

  const index = await recorder.history();
  assert.equal(index.length, 1);
  assert.equal(index[0].id, meta.id);

  const loaded = await recorder.load(meta.id);
  assert.equal(loaded.samples.length, 10);
  assert.equal(loaded.meta.summary.avgBpm, 124);

  // 一条可测样本都没有的训练不进历史。
  bridge.state.connected = "AA:BB";
  await recorder.start();
  assert.equal(await recorder.finish(), null);
  assert.equal((await recorder.history()).length, 1);
});

test("记录器：诊断到 30 次上限后丢最旧的", async () => {
  const store = memoryStore();
  const bridge = fakeBridge();
  bridge.state.connected = "AA:BB";
  let clock = 1_000;
  const recorder = new HeartRateRecorder({
    bridge,
    storage: store,
    now: () => clock,
    maxSessions: 2,
    idFactory: () => `hrs_${clock}`,
  });
  for (let round = 0; round < 3; round += 1) {
    clock += 1;
    bridge.state.connected = "AA:BB";
    await recorder.start();
    bridge.queue.push({ at_ms: 1_700_000_000_000 + round * 10_000, bpm: 130 });
    bridge.queue.push({ at_ms: 1_700_000_010_000 + round * 10_000, bpm: 140 });
    await recorder.poll();
    await recorder.finish();
  }
  const index = await recorder.history();
  assert.equal(index.length, 2);
  const keys = [...store.map.keys()].filter((key) => key.startsWith("rein.hr.v1.session."));
  assert.equal(keys.length, 2, keys.join(","));
});

test("记录器：恢复上次进程留下的半场记录", async () => {
  const store = memoryStore();
  const samples = [hr(0, 120), hr(1, 130)];
  await store.setItem(
    ACTIVE_KEY,
    JSON.stringify({
      v: 1,
      meta: {
        id: "hrs_11111111-1111-4111-8111-111111111111",
        deviceId: "AA:BB",
        deviceName: "Polar H10",
        startedAtMs: 1_700_000_000_000,
        endedAtMs: 1_700_000_000_000,
        savedAtMs: 1_700_000_000_000,
        summary: {
          sampleCount: 0,
          startedAtMs: 1_700_000_000_000,
          endedAtMs: 1_700_000_000_000,
          minBpm: 0,
          maxBpm: 0,
          avgBpm: 0,
          maxHrBpm: 190,
          maxHrSource: "default",
          zoneSeconds: [0, 0, 0, 0, 0],
          gapSeconds: 0,
          contactLostSamples: 0,
        },
        workoutItemId: null,
      },
    }),
  );
  await store.setItem(
    "rein.hr.v1.session.hrs_11111111-1111-4111-8111-111111111111",
    encodeSamples(samples),
  );

  const recorder = new HeartRateRecorder({ bridge: null, storage: store });
  const recovered = await recorder.recover();
  assert.ok(recovered, "应当恢复出一场");
  assert.equal(recovered.summary.sampleCount, 2);
  assert.equal(store.map.has(ACTIVE_KEY), false);
  assert.equal((await recorder.history()).length, 1);
});

test("记录器：没有桥接层时显示未接入，不抛", async () => {
  const recorder = new HeartRateRecorder({ bridge: null, storage: memoryStore() });
  const status = recorder.status();
  assert.equal(status.bridge.state, "unsupported");
  assert.equal(recorder.available, false);
  await assert.rejects(() => recorder.start(), /没有蓝牙心率桥接层/);
});

test("记录器：Storage 写失败不丢内存样本", async () => {
  const bridge = fakeBridge();
  bridge.state.connected = "AA:BB";
  const failing = {
    async getItem() {
      return null;
    },
    async setItem() {
      throw new Error("配额已满");
    },
    async removeItem() {},
    async keys() {
      return [];
    },
  };
  const recorder = new HeartRateRecorder({ bridge, storage: failing });
  await recorder.start();
  bridge.queue.push({ at_ms: 1_700_000_000_000, bpm: 120 });
  await recorder.poll();
  await recorder.flush();
  assert.equal(recorder.status().storageError, "配额已满");
  assert.equal(recorder.currentSamples.length, 1);
  const meta = await recorder.finish();
  assert.equal(meta.summary.sampleCount, 1, "摘要仍要返回，随训练结果走服务端");
});

test("会话 id 形状是 hrs_ + UUID", () => {
  assert.match(defaultSessionId(), /^hrs_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(MAX_SAMPLE_GAP_MS, 5_000);
  assert.equal(ZONES.length, 5);
  assert.equal(INDEX_KEY, "rein.hr.v1.index");
});

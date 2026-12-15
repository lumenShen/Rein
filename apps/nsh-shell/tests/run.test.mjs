// 跑步纯函数：格式化、投影、线上摘要转换、回放源。
//
// 这些都不依赖 nsh，跑在 Node 里；统计口径（距离/配速/分段）由 Rust 引擎
// 的测试负责，这里只钉住壳侧显示与契约转换。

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
  formatKm,
  formatPace,
  formatRunTime,
  goalProgress,
  intensityOf,
  paceFrom,
  projectTrack,
  runPayloadFromSummary,
  runSummaryFromWire,
  runTrackPoints,
  scaleBar,
} = await import("../src/lib/run.ts");

const { ReplayRunSource, demoRunTrack } = await import("../src/lib/runSession.ts");
const { toRunPoint } = await import("../src/host/run.ts");

test("格式化：配速、时长、公里", () => {
  assert.equal(formatPace(342), "5'42\"");
  assert.equal(formatPace(59), "0'59\"");
  assert.equal(formatPace(null), "—");
  assert.equal(formatPace(Number.NaN), "—");

  assert.equal(formatRunTime(0), "0:00");
  assert.equal(formatRunTime(65_000), "1:05");
  assert.equal(formatRunTime(3_725_000), "1:02:05");

  assert.equal(formatKm(5_230), "5.23");
  assert.equal(formatKm(-1), "0.00");
});

test("配速由距离与运动时长导出，强度分档与 Rust 一致", () => {
  assert.equal(paceFrom(1_000, 350_000), 350);
  assert.equal(paceFrom(10, 5_000), null, "距离太短不算配速");
  assert.equal(paceFrom(1_000, 0), null);

  assert.equal(intensityOf(300), "high");
  assert.equal(intensityOf(330), "high");
  assert.equal(intensityOf(400), "moderate");
  assert.equal(intensityOf(480), "low");
  assert.equal(intensityOf(null), "moderate");
});

test("投影：点落在画布内，断档切成两段", () => {
  const points = [
    { tMs: 0, lat: 0, lon: 0 },
    { tMs: 1_000, lat: 0, lon: 0.001 },
    { tMs: 2_000, lat: 0, lon: 0.002 },
    { tMs: 3_000, lat: 0, lon: 0.003, brk: true },
    { tMs: 4_000, lat: 0, lon: 0.004 },
  ];
  const track = projectTrack(points, { width: 300, height: 200, padding: 12 });
  assert.equal(track.points.length, 5);
  for (const point of track.points) {
    assert.ok(point.x >= 12 - 0.01 && point.x <= 288 + 0.01, `x=${point.x}`);
    assert.ok(point.y >= 12 - 0.01 && point.y <= 188 + 0.01, `y=${point.y}`);
  }
  assert.equal(track.runs.length, 2);
  assert.equal(track.runs[0].length, 3);
  assert.equal(track.runs[1].length, 2);
  assert.ok(track.scale > 0);

  assert.deepEqual(projectTrack([], { width: 300, height: 200 }).points, []);
});

test("投影抽稀保留首尾，比例尺落在可读范围", () => {
  const points = Array.from({ length: 2_000 }, (_, index) => ({
    tMs: index * 1_000,
    lat: 0,
    lon: index * 0.000_01,
  }));
  const track = projectTrack(points, { width: 320, height: 200, maxPoints: 100 });
  assert.ok(track.points.length <= 102, `${track.points.length}`);
  assert.equal(track.points[0].index, 0);
  assert.equal(track.points[track.points.length - 1].index, points.length - 1);

  const bar = scaleBar(track.scale);
  assert.ok(bar !== null);
  assert.ok(bar.width >= 40 && bar.width <= 120);
  assert.equal(scaleBar(0), null);
});

test("目标进度夹在 0..1", () => {
  assert.equal(goalProgress({ kind: "open" }, 5_000, 600_000), null);
  assert.equal(goalProgress({ kind: "time", minutes: 30 }, 0, 900_000), 0.5);
  assert.equal(goalProgress({ kind: "time", minutes: 30 }, 0, 1_800_000), 1);
  assert.equal(goalProgress({ kind: "distance", km: 5 }, 2_500, 0), 0.5);
  assert.equal(goalProgress({ kind: "distance", km: 0 }, 2_500, 0), null);
});

test("线上摘要转换：snake_case → camelCase，坏数据返回 null", () => {
  const wire = {
    distance_m: 5230,
    duration_s: 1830,
    moving_s: 1790,
    paused_s: 20,
    auto_paused_s: 20,
    auto_pause_count: 2,
    avg_pace_s_per_km: 342,
    best_pace_s_per_km: 330,
    elevation_gain_m: 84,
    elevation_loss_m: 79,
    kcal: 412,
    kcal_source: "acsm",
    splits: [
      { index: 1, distance_m: 1000, duration_s: 342, pace_s_per_km: 342, ascent_m: 12, suspect: false },
    ],
    gaps: { count: 1, seconds: 12, meters: 30 },
    track: { id: "trk_1", points: 4321, encoding: "v1", distance_m: 5230, synced: true, bytes: 48000 },
    goal: { kind: "distance", target_m: 5000 },
    goal_achieved: true,
    source: "gps",
    algorithm: "rein_run_v1",
    started_at_ms: 1700000000000,
    ended_at_ms: 1700001830000,
  };
  const summary = runSummaryFromWire(wire);
  assert.ok(summary);
  assert.equal(summary.distanceM, 5230);
  assert.equal(summary.avgPaceSPerKm, 342);
  assert.equal(summary.splits[0].paceSPerKm, 342);
  assert.equal(summary.track.id, "trk_1");
  assert.equal(summary.track.synced, true);
  assert.deepEqual(summary.goal, { kind: "distance", target_m: 5000 });
  assert.equal(summary.goalAchieved, true);

  const payload = runPayloadFromSummary(summary);
  assert.equal(payload.distance_m, 5230);
  assert.equal(payload.avg_pace_s_per_km, 342);
  assert.equal(payload.track.id, "trk_1");
  assert.equal(runSummaryFromWire(payload)?.distanceM, 5230, "线上形状可往返");

  assert.equal(runSummaryFromWire(null), null);
  assert.equal(runSummaryFromWire({ distance_m: 1 }), null);
  assert.equal(
    runSummaryFromWire({ ...wire, track: null }),
    null,
    "没有 track 的摘要不可信",
  );
});

test("轨迹点转线上形状：t/精度/海拔/断档", () => {
  const payload = runTrackPoints([
    { tMs: 1_000, lat: 31.2, lon: 121.4, accM: 5, altM: 10, altAccM: 3, brk: false },
    { tMs: 2_000, lat: 31.2001, lon: 121.4001, brk: true },
  ]);
  assert.deepEqual(payload[0], {
    t_ms: 1_000,
    lat: 31.2,
    lon: 121.4,
    acc_m: 5,
    alt_m: 10,
    alt_acc_m: 3,
    brk: false,
  });
  assert.equal(payload[1].acc_m, 0);
  assert.equal(payload[1].alt_m, null);
  assert.equal(payload[1].brk, true);
});

test("轨迹点规范：兼容线上 snake_case 与桥接层已规范化的 camelCase", () => {
  const wire = toRunPoint({
    t_ms: 1_000,
    lat: 31.2,
    lon: 121.4,
    acc_m: 5,
    alt_m: 10,
    alt_acc_m: 3,
    brk: true,
  });
  const normalized = toRunPoint({
    tMs: 1_000,
    lat: 31.2,
    lon: 121.4,
    accM: 5,
    altM: 10,
    altAccM: 3,
    brk: true,
  });
  assert.deepEqual(normalized, wire);
  assert.equal(normalized?.tMs, 1_000);
  assert.equal(toRunPoint({ tMs: -1, lat: 31.2, lon: 121.4 }), null);
  assert.equal(toRunPoint({ lat: 31.2, lon: 121.4 }), null);
});

test("回放源：距离单调、结束能结算、带演示标记", async () => {
  const source = new ReplayRunSource(demoRunTrack(120));
  assert.equal(source.demo, true);
  await source.start({ goal: { kind: "open" } });

  let last = -1;
  for (let index = 0; index < 60; index += 1) {
    const tick = await source.tick();
    assert.ok(tick.distanceM >= last, "距离必须单调不减");
    last = tick.distanceM;
    assert.equal(tick.gpsLevel, 3);
  }
  const summary = await source.finish();
  assert.ok(summary.distanceM > 0);
  assert.ok(summary.movingS > 0);
  assert.ok(summary.splits.length > 0);
  assert.equal(summary.algorithm, "rein_run_v1");
});

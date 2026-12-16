// 真实 nshm 的端到端检查：不经过 TS 引擎，直接把 fix 灌进 `rein-run`。
//
// 这条测试证明：生成的 TS 导出、Rust 引擎、轨迹写盘与摘要 JSON 在同一个
// 进程里能跑通；平台定位（Windows Geolocator）另由 `examples/geolocator`
// 与真机验收覆盖。

import { RunTracker } from "rein-run";
import { expect, test } from "nsh/test";
import { nativeRunBridge } from "../src/host/runNative";
import { BridgeRunSource } from "../src/lib/runSession";

test("nshm：注入 500 秒轨迹 → 实时快照 → 结算", () => {
  const tracker = new RunTracker();
  const started = JSON.parse(
    tracker.startRun("target/test-run-native", "run_native", "trk_native", true),
  );
  expect(started).toMatchObject({ ok: true });

  const start = 1_700_000_000_000;
  for (let second = 0; second <= 500; second += 1) {
    tracker.inject(
      start + second * 1_000,
      0,
      (second * 3) / 111_194.9,
      5,
      10,
      3,
    );
  }
  const live = JSON.parse(tracker.pollLive());
  expect(live.active).toBe(true);
  expect(live.distance_m).toBeGreaterThan(800);

  const summary = JSON.parse(tracker.finishRun(70));
  expect(summary.distance_m).toBeGreaterThan(800);
  expect(summary.algorithm).toBe("rein_run_v1");
  expect(summary.splits.length).toBe(2);
});

test("适配层：nativeRunBridge 启动 → 注入 → 结算", async () => {
  const bridge = nativeRunBridge();
  expect(bridge).not.toBeNull();
  const injectable = bridge as unknown as {
    inject: (
      t: number,
      lat: number,
      lon: number,
      acc: number,
      alt?: number | null,
      altAcc?: number | null,
    ) => boolean;
  };
  await bridge?.start({ goal: { kind: "open" }, auto_pause: true });
  const start = 1_700_000_000_000;
  for (let second = 0; second <= 400; second += 1) {
    injectable.inject(
      start + second * 1_000,
      0,
      (second * 3) / 111_194.9,
      5,
      10,
      3,
    );
  }
  const live = bridge?.poll();
  expect(live?.active).toBe(true);
  expect(live?.distance_m).toBeGreaterThan(1100);

  const summary = await bridge?.finish();
  expect(summary?.distanceM).toBeGreaterThan(1100);
  expect(summary?.algorithm).toBe("rein_run_v1");
});

test("适配层：Windows 桌面粗定位（约 70m）仍能入账并产出轨迹点", async () => {
  const bridge = nativeRunBridge();
  expect(bridge).not.toBeNull();
  if (bridge === null) return;
  const injectable = bridge as unknown as {
    inject: (
      t: number,
      lat: number,
      lon: number,
      acc: number,
      alt?: number | null,
      altAcc?: number | null,
    ) => boolean;
  };
  const source = new BridgeRunSource(bridge);
  await source.start({ goal: { kind: "open" }, auto_pause: true });
  const start = 1_700_000_000_000;
  for (let second = 0; second <= 30; second += 1) {
    injectable.inject(
      start + second * 1_000,
      0,
      (second * 3) / 111_194.9,
      71,
      0,
      null,
    );
  }
  const tick = await source.tick();
  expect(tick.distanceM).toBeGreaterThan(50);
  expect(tick.points.length).toBeGreaterThan(0);
  expect(tick.accuracyM).not.toBeNull();
  await source.cancel();
});

test("适配层：注入 IMU 后 BridgeRunSource 快照带自动放置/步频", async () => {
  const bridge = nativeRunBridge();
  expect(bridge).not.toBeNull();
  if (bridge === null) return;
  const injectable = bridge as unknown as {
    inject: (t: number, lat: number, lon: number, acc: number, alt?: number | null, altAcc?: number | null) => boolean;
    injectImu: (
      t: number,
      ax: number,
      ay: number,
      az: number,
      gx: number,
      gy: number,
      gz: number,
    ) => boolean;
  };
  const source = new BridgeRunSource(bridge);
  await source.start({ goal: { kind: "open" }, auto_pause: true });
  const base = Date.now();
  const dt = 20;
  const freq = 180 / 60;
  for (let i = 0; i < 260; i += 1) {
    const t = base + i * dt;
    const phase = 2 * Math.PI * freq * (i * dt) / 1000;
    injectable.injectImu(
      t,
      5.5 * Math.sin(phase),
      8.0 * Math.sin(phase + 0.4),
      10.0 * Math.sin(phase + 0.2),
      3.4 * Math.sin(0.5 * phase),
      0.9 * Math.sin(0.5 * phase + 0.5),
      0.5 * Math.sin(0.5 * phase + 1.0),
    );
  }
  // 等 worker 消费完这批样本并产出快照。
  await new Promise<void>((resolve) => setTimeout(resolve, 800));
  const tick = await source.tick();
  expect(tick.motion).not.toBeNull();
  expect(tick.motion?.placement).toBe("pocket");
  expect(tick.motion?.cadence_spm ?? 0).toBeGreaterThan(170);
  expect(tick.motion?.cadence_spm ?? 0).toBeLessThan(190);
  await source.cancel();
});

test("适配层：BridgeRunSource 能取回原生轨迹点（地图与轨迹的数据源）", async () => {
  const bridge = nativeRunBridge();
  expect(bridge).not.toBeNull();
  if (bridge === null) return;
  const injectable = bridge as unknown as {
    inject: (
      t: number,
      lat: number,
      lon: number,
      acc: number,
      alt?: number | null,
      altAcc?: number | null,
    ) => boolean;
  };
  const source = new BridgeRunSource(bridge);
  await source.start({ goal: { kind: "open" }, auto_pause: true });
  const start = 1_700_000_000_000;
  for (let second = 0; second <= 30; second += 1) {
    injectable.inject(
      start + second * 1_000,
      0,
      (second * 3) / 111_194.9,
      5,
      10,
      3,
    );
  }
  const tick = await source.tick();
  expect(tick.distanceM).toBeGreaterThan(50);
  expect(tick.points.length).toBeGreaterThan(0);
  const last = tick.points[tick.points.length - 1];
  expect(last?.tMs).toBeGreaterThan(0);
  expect(last?.lon).toBeGreaterThan(0);
  await source.cancel();
});

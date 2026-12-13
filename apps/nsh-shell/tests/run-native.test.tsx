// 真实 nshm 的端到端检查：不经过 TS 引擎，直接把 fix 灌进 `rein-run`。
//
// 这条测试证明：生成的 TS 导出、Rust 引擎、轨迹写盘与摘要 JSON 在同一个
// 进程里能跑通；平台定位（Windows Geolocator）另由 `examples/geolocator`
// 与真机验收覆盖。

import { RunTracker } from "rein-run";
import { expect, test } from "nsh/test";
import { nativeRunBridge } from "../src/host/runNative";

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

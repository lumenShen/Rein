// 跨设备详情：日程里只有摘要，点开后按需拉轨迹。
//
// 用 `nsh/test` 的 HTTP stub 模拟另一台设备写下的跑步记录：
// `GET /v1/agenda` 返回 `workout.run`，`GET /v1/run-tracks/{id}` 返回点。
// 验证详情页出现距离/分段/轨迹，而不是把轨迹塞进日程响应。

import { expect, open, test } from "nsh/test";
import type { StubRequest, StubResponse } from "nsh/test";

const START = new Date();
START.setHours(10, 0, 0, 0);
const END = new Date(START.getTime() + 30 * 60_000);

const RUN = {
  distance_m: 5_000,
  duration_s: 1_800,
  moving_s: 1_770,
  paused_s: 30,
  auto_paused_s: 0,
  auto_pause_count: 0,
  avg_pace_s_per_km: 354,
  best_pace_s_per_km: 342,
  elevation_gain_m: 24,
  elevation_loss_m: 24,
  kcal: 320,
  kcal_source: "acsm",
  splits: [
    { index: 1, distance_m: 1_000, duration_s: 354, pace_s_per_km: 354, ascent_m: 5, suspect: false },
  ],
  gaps: { count: 0, seconds: 0, meters: 0 },
  track: {
    id: "trk_00000000-0000-4000-8000-000000000000",
    points: 2,
    encoding: "v1",
    distance_m: 5_000,
    synced: false,
    bytes: 200,
  },
  goal: { kind: "open" },
  goal_achieved: null,
  source: "gps",
  algorithm: "rein_run_v1",
  started_at_ms: START.getTime(),
  ended_at_ms: END.getTime(),
};

const ITEM = {
  item_id: "run-1",
  title: "户外跑 · 5.00 km",
  start_at_utc: START.getTime(),
  end_at_utc: END.getTime(),
  status: "completed",
  all_day: false,
  revision: 1,
  source_plugin: "rein.fitness",
  source_entity_id: "app:run:1",
  workout: { exercises: [], run: RUN },
};

function host(): Record<string, (request: StubRequest) => StubResponse> {
  return {
    "GET http://127.0.0.1:8080/v1/agenda": () => ({
      body: { items: [ITEM], cursor: 0, has_more: false },
    }),
    "GET http://127.0.0.1:8080/v1/run-tracks/trk_00000000-0000-4000-8000-000000000000": () => ({
      body: {
        track_id: "trk_00000000-0000-4000-8000-000000000000",
        points: [
          { t_ms: 1_700_000_000_000, lat: 31.2, lon: 121.4, acc_m: 5, alt_m: 10, alt_acc_m: 3, brk: false },
          { t_ms: 1_700_000_001_000, lat: 31.2001, lon: 121.4001, acc_m: 5, alt_m: 10, alt_acc_m: 3, brk: false },
        ],
      },
    }),
  };
}

test("日程里的跑步：点开详情后才拉轨迹", async () => {
  const app = await open("../App.tsx", {
    platform: "windows",
    width: 1280,
    height: 900,
    network: host(),
  });

  await app.waitFor("text:户外跑 · 5.00 km");
  await app.press("户外跑 · 5.00 km >> nth=0");
  await app.waitFor("text:跑步 · 5.00 km");
  await app.waitFor("text:逐公里分段");
  const texts = app.texts();
  expect(texts).toContain("5'54\"");
  expect(texts).toContain("5.00");
  expect(texts).toContain("轨迹按需拉取");
});

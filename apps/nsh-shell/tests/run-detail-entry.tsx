// 跑步详情测试入口：只读摘要 + 分段；轨迹为空（手动距离）以避免 WebView。

import { mount } from "nsh";

import { RunDetail } from "../src/pages/RunDetail";
import type { RunSummary } from "../src/lib/run";

const SUMMARY: RunSummary = {
  distanceM: 5_000,
  durationS: 1_800,
  movingS: 1_770,
  pausedS: 30,
  autoPausedS: 0,
  autoPauseCount: 0,
  avgPaceSPerKm: 354,
  bestPaceSPerKm: 342,
  elevationGainM: 24,
  elevationLossM: 24,
  kcal: 320,
  kcalSource: "acsm",
  splits: [
    { index: 1, distanceM: 1_000, durationS: 354, paceSPerKm: 354, ascentM: 5, suspect: false },
    { index: 2, distanceM: 1_000, durationS: 350, paceSPerKm: 350, ascentM: 4, suspect: false },
  ],
  gaps: { count: 0, seconds: 0, meters: 0 },
  track: {
    id: "trk_00000000-0000-4000-8000-000000000000",
    points: 0,
    encoding: "v1",
    distanceM: 5_000,
    synced: false,
  },
  goal: { kind: "open" },
  goalAchieved: null,
  source: "manual",
  algorithm: "rein_run_v1",
  startedAtMs: 1_700_000_000_000,
  endedAtMs: 1_700_001_800_000,
};

mount(() => (
  <RunDetail
    run={SUMMARY}
    points={[]}
    loading={false}
    error={null}
    narrow={false}
    onClose={() => undefined}
  />
));

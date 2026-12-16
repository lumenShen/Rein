// 跑步数据源：真实 nshm 与回放演示共用同一个接口。
//
// 页面只认 `RunSource.tick()` 返回的快照，不关心背后是 GPS 还是回放。这样
// 在没有 rustc 1.97、nshm 还不能启用的阶段，跑步页与统计/落盘可以先跑通；
// 接上真机后只换 source，页面不动。
//
// 边界：回放源是**测试/演示**，`demo = true`，界面必须显示「演示」角标；
// 它不会因为没设备就冒充真实 GPS。

import type { RunBridge, RunMotionDto, RunStartOptions } from "../host/run";
import { toRunLive, toRunPoint } from "../host/run";
import type { RunPoint, RunSplit, RunSummary } from "./run";

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const phi1 = lat1 * toRad;
  const phi2 = lat2 * toRad;
  const dPhi = (lat2 - lat1) * toRad;
  const dLambda = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dPhi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return 2 * Math.asin(Math.sqrt(a)) * 6_371_000;
}

/** 一帧实时快照。 */
export interface RunTick {
  readonly elapsedMs: number;
  readonly distanceM: number;
  readonly paceSPerKm: number | null;
  readonly autoPaused: boolean;
  readonly points: readonly RunPoint[];
  readonly gpsLevel: number;
  readonly accuracyM: number | null;
  readonly lastFixMs: number | null;
  readonly locationError: string | null;
  /** 传感器派生指标（步频/步幅/放置/跑姿）；无传感器为 null。 */
  readonly motion: RunMotionDto | null;
  readonly workerActive: boolean;
}

/** 数据源。 */
export interface RunSource {
  /** 是否是回放/演示数据。 */
  readonly demo: boolean;
  start(options: RunStartOptions): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  tick(): Promise<RunTick>;
  /** 结束并结算。 */
  finish(): Promise<RunSummary>;
  /** 放弃。 */
  cancel(): Promise<void>;
}

/** 真实 nshm。 */
export class BridgeRunSource implements RunSource {
  readonly demo = false;
  private readonly bridge: RunBridge;
  private points: RunPoint[] = [];
  private lastPointT = -1;

  constructor(bridge: RunBridge) {
    this.bridge = bridge;
  }

  async start(options: RunStartOptions): Promise<void> {
    this.points = [];
    this.lastPointT = -1;
    await this.bridge.start(options);
  }

  async pause(): Promise<void> {
    await this.bridge.pause();
  }

  async resume(): Promise<void> {
    await this.bridge.resume();
  }

  async tick(): Promise<RunTick> {
    const live = toRunLive(this.bridge.poll());
    let fresh: readonly unknown[] = [];
    try {
      fresh = await this.bridge.points(this.lastPointT);
    } catch {
      // 取点失败不阻塞 HUD：下一次 tick 再试。
      fresh = [];
    }
    for (const row of fresh) {
      const point = toRunPoint(row);
      if (point === null || point.tMs <= this.lastPointT) continue;
      this.points.push(point);
      this.lastPointT = point.tMs;
    }
    return {
      elapsedMs: live.elapsed_ms,
      distanceM: live.distance_m,
      paceSPerKm: live.pace_s_per_km,
      autoPaused: live.auto_paused,
      points: this.points.slice(),
      gpsLevel: live.gps_level ?? 0,
      accuracyM: live.accuracy_m,
      lastFixMs: live.last_fix_ms,
      locationError: live.location_error ?? null,
      motion: live.motion ?? null,
      workerActive: live.worker_active === true,
    };
  }

  async finish(): Promise<RunSummary> {
    const summary = await this.bridge.finish();
    if (summary === null || typeof summary !== "object") {
      throw new Error("跑步结算失败：桥接层没有返回摘要");
    }
    return summary;
  }

  async cancel(): Promise<void> {
    await this.bridge.cancel();
  }
}

/**
 * 回放源：把一条预置轨迹按 1 秒/帧喂给页面。
 *
 * 只用于演示与 UI 测试；距离来自轨迹几何，配速取最近 10 秒，
 * 与生产口径（Rust 引擎）不同，所以 `demo=true` 必须显示出来。
 */
export class ReplayRunSource implements RunSource {
  readonly demo = true;
  private readonly track: readonly RunPoint[];
  private readonly cumulative: readonly number[];
  private readonly startedAt = Date.now();
  private index = 0;
  private paused = false;
  private elapsedMs = 0;

  constructor(track: readonly RunPoint[]) {
    if (track.length === 0) {
      throw new Error("回放轨迹不能为空");
    }
    this.track = track;
    const cumulative: number[] = [0];
    for (let i = 1; i < track.length; i += 1) {
      cumulative.push(
        cumulative[i - 1] +
          haversineM(track[i - 1].lat, track[i - 1].lon, track[i].lat, track[i].lon),
      );
    }
    this.cumulative = cumulative;
  }

  async start(_options: RunStartOptions): Promise<void> {
    this.index = 0;
    this.elapsedMs = 0;
    this.paused = false;
  }

  async pause(): Promise<void> {
    this.paused = true;
  }

  async resume(): Promise<void> {
    this.paused = false;
  }

  async tick(): Promise<RunTick> {
    if (!this.paused && this.index < this.track.length - 1) {
      this.index = Math.min(this.track.length - 1, this.index + 1);
      this.elapsedMs = this.track[this.index].tMs;
    }
    const distance = this.cumulative[this.index] ?? 0;
    const back = Math.max(0, this.index - 10);
    const recent = distance - (this.cumulative[back] ?? 0);
    const recentMs = this.track[this.index].tMs - this.track[back].tMs;
    return {
      elapsedMs: this.elapsedMs,
      distanceM: distance,
      paceSPerKm: recent > 5 && recentMs > 0 ? Math.round(recentMs / recent) : null,
      autoPaused: false,
      points: this.track.slice(0, this.index + 1),
      gpsLevel: 3,
      accuracyM: 4,
      lastFixMs: this.startedAt + this.elapsedMs,
      locationError: null,
      motion: null,
      workerActive: false,
    };
  }

  async finish(): Promise<RunSummary> {
    const movingMs = this.track[this.track.length - 1].tMs;
    const distanceM = this.cumulative[this.cumulative.length - 1] ?? 0;
    const movingS = Math.round(movingMs / 1_000);
    const durationS = Math.max(movingS, Math.round((Date.now() - this.startedAt) / 1_000));
    const splits = replaySplits(this.track, this.cumulative, distanceM);
    const gain = replayAscent(this.track);
    return {
      distanceM: Math.round(distanceM),
      durationS,
      movingS,
      pausedS: 0,
      autoPausedS: 0,
      autoPauseCount: 0,
      avgPaceSPerKm: distanceM >= 50 && movingS > 0
        ? Math.round((movingS * 1_000) / distanceM)
        : null,
      bestPaceSPerKm:
        splits
          .filter((split) => !split.suspect)
          .map((split) => split.paceSPerKm)
          .filter((pace): pace is number => pace !== null)
          .sort((a, b) => a - b)[0] ?? null,
      elevationGainM: gain,
      elevationLossM: gain,
      kcal: Math.round(70 * (movingS / 60) * 0.15),
      kcalSource: "met",
      splits,
      gaps: { count: 1, seconds: 20, meters: 56 },
      track: {
        id: "trk_demo",
        points: this.track.length,
        encoding: "v1",
        distanceM: Math.round(distanceM),
        synced: false,
      },
      goal: { kind: "open" },
      goalAchieved: null,
      source: "gps",
      algorithm: "rein_run_v1",
      startedAtMs: this.startedAt,
      endedAtMs: this.startedAt + movingMs,
    };
  }

  async cancel(): Promise<void> {
    this.index = 0;
  }
}

function replaySplits(
  track: readonly RunPoint[],
  cumulative: readonly number[],
  total: number,
): RunSplit[] {
  const splits: RunSplit[] = [];
  let next = 1_000;
  let startIndex = 0;
  let index = 1;
  while (next <= total && index < track.length) {
    while (index < track.length && (cumulative[index] ?? 0) < next) index += 1;
    if (index >= track.length) break;
    const distance = next - (cumulative[startIndex] ?? 0);
    const durationS = Math.round((track[index].tMs - track[startIndex].tMs) / 1_000);
    splits.push({
      index: splits.length + 1,
      distanceM: Math.round(distance),
      durationS,
      paceSPerKm: distance > 0 ? Math.round((durationS * 1_000) / distance) : null,
      ascentM: replayAscent(track.slice(startIndex, index + 1)),
      suspect: durationS > 600,
    });
    startIndex = index;
    next += 1_000;
  }
  const rest = total - (cumulative[startIndex] ?? 0);
  if (rest >= 200 && startIndex < track.length - 1) {
    const durationS = Math.round(
      (track[track.length - 1].tMs - track[startIndex].tMs) / 1_000,
    );
    splits.push({
      index: splits.length + 1,
      distanceM: Math.round(rest),
      durationS,
      paceSPerKm: Math.round((durationS * 1_000) / rest),
      ascentM: replayAscent(track.slice(startIndex)),
      suspect: false,
    });
  }
  return splits;
}

function replayAscent(track: readonly RunPoint[]): number | null {
  const alts = track
    .map((point) => point.altM)
    .filter((alt): alt is number => typeof alt === "number");
  if (alts.length < 20) return null;
  let gain = 0;
  let reference = alts[0];
  for (const alt of alts) {
    if (alt - reference >= 5) {
      gain += alt - reference;
      reference = alt;
    } else if (alt < reference) {
      reference = alt;
    }
  }
  return Math.round(gain);
}

/** 生成一条 30 分钟、约 5 km 的环形回放轨迹（演示/测试用）。 */
export function demoRunTrack(seconds = 1_800, seed = 7): RunPoint[] {
  const baseLat = 31.2304;
  const baseLon = 121.4737;
  const speed = 2.8;
  const radius = 420;
  let state = seed;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  const points: RunPoint[] = [];
  let travelled = 0;
  for (let second = 0; second <= seconds; second += 1) {
    // 中途断 20 秒：轨迹断开，测试断档与分段。
    if (second >= 900 && second < 920) continue;
    const angle = travelled / radius;
    const lat = baseLat + (Math.sin(angle) * radius) / 110_540;
    const lon = baseLon + (Math.cos(angle) * radius) / (111_320 * Math.cos((baseLat * Math.PI) / 180));
    const alt = 12 + Math.sin(angle * 1.5) * 9 + (travelled / 5_000) * 20;
    points.push({
      tMs: second * 1_000,
      lat: lat + (random() - 0.5) * 0.000_004,
      lon: lon + (random() - 0.5) * 0.000_004,
      accM: 5,
      altM: alt,
      altAccM: 5,
      brk: second === 920,
    });
    travelled += speed;
  }
  return points;
}

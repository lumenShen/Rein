// 跑步的纯函数：格式化、轨迹投影、抽稀。不 import `nsh`，可以用 `node --test` 直测。
//
// 统计口径不在这里——距离/配速/分段由 Rust `run-engine` 算，壳只负责显示。
// 这里唯一的几何计算是「把经纬度投到画布」，它不影响任何落盘数字。

/** 一个显示用轨迹点（与 nshm 的线上形状对应）。 */
export interface RunPoint {
  /** 运动毫秒（不含暂停），从开跑起算。 */
  readonly tMs: number;
  readonly lat: number;
  readonly lon: number;
  readonly accM?: number;
  readonly altM?: number | null;
  readonly altAccM?: number | null;
  /** 这个点之前断过（暂停/长间隔），画线时断开。 */
  readonly brk?: boolean;
}

/** 与 Rust `RunSplit` 同形。 */
export interface RunSplit {
  readonly index: number;
  readonly distanceM: number;
  readonly durationS: number;
  readonly paceSPerKm: number | null;
  readonly ascentM?: number | null;
  readonly suspect: boolean;
}

/** 与 Rust `RunSummary` 同形（只声明壳用到的字段）。 */
export interface RunSummary {
  readonly distanceM: number;
  readonly durationS: number;
  readonly movingS: number;
  readonly pausedS: number;
  readonly autoPausedS: number;
  readonly autoPauseCount: number;
  readonly avgPaceSPerKm: number | null;
  readonly bestPaceSPerKm: number | null;
  readonly elevationGainM?: number | null;
  readonly elevationLossM?: number | null;
  readonly kcal?: number | null;
  readonly kcalSource?: string | null;
  readonly splits: readonly RunSplit[];
  readonly gaps: { count: number; seconds: number; meters: number };
  readonly track: {
    id: string;
    points: number;
    encoding: string;
    distanceM: number;
    synced: boolean;
    bytes?: number | null;
  };
  readonly goal: { kind: "open" } | { kind: "time"; target_s: number } | { kind: "distance"; target_m: number };
  readonly goalAchieved?: boolean | null;
  readonly source: "gps" | "manual" | "imported";
  readonly algorithm: string;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
}

/** 训练强度分档（与 Rust 一致）。 */
export type RunIntensity = "low" | "moderate" | "high";

/** 秒/公里 → `5'42"`；无效返回 `—`。 */
export function formatPace(secondsPerKm: number | null | undefined): string {
  if (secondsPerKm === null || secondsPerKm === undefined) return "—";
  if (!Number.isFinite(secondsPerKm) || secondsPerKm <= 0) return "—";
  const total = Math.round(secondsPerKm);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}'${String(seconds).padStart(2, "0")}"`;
}

/** 秒/公里 → 纯数字 `342`（给 aria 用）。 */
export function paceText(secondsPerKm: number | null | undefined): string {
  const formatted = formatPace(secondsPerKm);
  return formatted === "—" ? "无配速" : `${formatted}/公里`;
}

/** 运动毫秒 → `12:34` / `1:02:03`。 */
export function formatRunTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** 米 → `5.23`（千米，两位小数）。 */
export function formatKm(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "0.00";
  return (meters / 1_000).toFixed(2);
}

/** 距离 + 运动时长 → 秒/公里；太短或没动返回 `null`。 */
export function paceFrom(distanceM: number, movingMs: number): number | null {
  if (!Number.isFinite(distanceM) || distanceM < 50) return null;
  if (!Number.isFinite(movingMs) || movingMs <= 0) return null;
  return Math.round(movingMs / distanceM);
}

/** 与 Rust `RunSummary::intensity` 同口径：≤330 高，≤450 中，否则低。 */
export function intensityOf(paceSPerKm: number | null): RunIntensity {
  if (paceSPerKm === null) return "moderate";
  if (paceSPerKm <= 330) return "high";
  if (paceSPerKm <= 450) return "moderate";
  return "low";
}

/** 投影后的一个点。 */
export interface ProjectedPoint {
  readonly x: number;
  readonly y: number;
  /** 对应原始点下标，方便画起点/终点。 */
  readonly index: number;
}

/** 投影结果。`runs` 是连续段落的点下标，断档处切成两段。 */
export interface ProjectedTrack {
  readonly points: readonly ProjectedPoint[];
  readonly runs: readonly (readonly number[])[];
  readonly bounds: {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  };
  readonly scale: number;
}

export interface ProjectOptions {
  readonly width: number;
  readonly height: number;
  readonly padding?: number;
  /** 最多保留的点数；超出按等距抽稀。 */
  readonly maxPoints?: number;
}

/**
 * 把轨迹投到画布：局部等距投影，按包围盒等比缩放并居中。
 *
 * 为什么不用 Web Mercator：跑步范围通常 <50 km，等距投影的误差在米级，
 * 而它不需要处理纬度缩放/瓦片坐标，画布和相机都更简单。地图组件（MapLibre）
 * 有自己的投影，这条只服务 Canvas 兜底。
 */
export function projectTrack(
  points: readonly RunPoint[],
  options: ProjectOptions,
): ProjectedTrack {
  const width = Math.max(0, options.width);
  const height = Math.max(0, options.height);
  const padding = Math.max(0, options.padding ?? 16);
  const usableW = Math.max(1, width - padding * 2);
  const usableH = Math.max(1, height - padding * 2);
  const ordered = points
    .filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lon))
    .slice();
  if (ordered.length === 0 || width <= 0 || height <= 0) {
    return {
      points: [],
      runs: [],
      bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
      scale: 1,
    };
  }

  const origin = ordered[0];
  const cosLat = Math.cos((origin.lat * Math.PI) / 180);
  const xs = new Array<number>(ordered.length);
  const ys = new Array<number>(ordered.length);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let index = 0; index < ordered.length; index += 1) {
    const point = ordered[index];
    const x = (point.lon - origin.lon) * 111_320 * cosLat;
    const y = -(point.lat - origin.lat) * 110_540;
    xs[index] = x;
    ys[index] = y;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min(usableW / spanX, usableH / spanY);
  const offsetX = padding + (usableW - spanX * scale) / 2;
  const offsetY = padding + (usableH - spanY * scale) / 2;

  const maxPoints = Math.max(2, options.maxPoints ?? 800);
  const stride = Math.max(1, Math.ceil(ordered.length / maxPoints));
  const projected: ProjectedPoint[] = [];
  const runs: number[][] = [];
  let current: number[] | null = null;
  for (let index = 0; index < ordered.length; index += 1) {
    const point = ordered[index];
    if (index > 0 && point.brk === true) {
      current = null;
    }
    if (index % stride !== 0 && index !== ordered.length - 1) {
      continue;
    }
    const projectedIndex = projected.length;
    projected.push({
      x: offsetX + (xs[index] - minX) * scale,
      y: offsetY + (ys[index] - minY) * scale,
      index,
    });
    if (current === null) {
      current = [];
      runs.push(current);
    }
    current.push(projectedIndex);
  }
  return {
    points: projected,
    runs,
    bounds: { minX, maxX, minY, maxY },
    scale,
  };
}

/** 起点/终点在投影里的坐标；没有点时返回 null。 */
export function endpoints(track: ProjectedTrack): {
  start: ProjectedPoint | null;
  end: ProjectedPoint | null;
} {
  if (track.points.length === 0) return { start: null, end: null };
  return {
    start: track.points[0],
    end: track.points[track.points.length - 1],
  };
}

/** 比例尺：取 1/2/5×10ⁿ 里能落在 40–120px 的最长米数。 */
export function scaleBar(scale: number): { meters: number; width: number } | null {
  if (!Number.isFinite(scale) || scale <= 0) return null;
  for (let power = 0; power <= 7; power += 1) {
    for (const base of [1, 2, 5]) {
      const meters = base * 10 ** power;
      const width = meters * scale;
      if (width >= 40 && width <= 120) {
        return { meters, width };
      }
    }
  }
  return null;
}

/** 目标配置（准备页）。 */
export type RunGoalConfig =
  | { readonly kind: "open" }
  | { readonly kind: "time"; readonly minutes: number }
  | { readonly kind: "distance"; readonly km: number };

/** 目标进度 0..1；自由跑返回 null。 */
export function goalProgress(
  goal: RunGoalConfig,
  distanceM: number,
  elapsedMs: number,
): number | null {
  if (goal.kind === "time") {
    if (goal.minutes <= 0) return null;
    return Math.min(1, elapsedMs / (goal.minutes * 60_000));
  }
  if (goal.kind === "distance") {
    if (goal.km <= 0) return null;
    return Math.min(1, distanceM / (goal.km * 1_000));
  }
  return null;
}

/** 线上摘要（`workout.run`）的形状；与 Rust `RunSummary` 一致。 */
export interface RunPayload {
  readonly distance_m: number;
  readonly duration_s: number;
  readonly moving_s: number;
  readonly paused_s: number;
  readonly auto_paused_s: number;
  readonly auto_pause_count: number;
  readonly avg_pace_s_per_km: number | null;
  readonly best_pace_s_per_km: number | null;
  readonly elevation_gain_m: number | null;
  readonly elevation_loss_m: number | null;
  readonly kcal: number | null;
  readonly kcal_source: string | null;
  readonly splits: readonly {
    readonly index: number;
    readonly distance_m: number;
    readonly duration_s: number;
    readonly pace_s_per_km: number | null;
    readonly ascent_m: number | null;
    readonly suspect: boolean;
  }[];
  readonly gaps: { readonly count: number; readonly seconds: number; readonly meters: number };
  readonly track: {
    readonly id: string;
    readonly points: number;
    readonly encoding: string;
    readonly distance_m: number;
    readonly synced: boolean;
    readonly bytes: number | null;
  };
  readonly goal: RunSummary["goal"];
  readonly goal_achieved: boolean | null;
  readonly source: string;
  readonly algorithm: string;
  readonly started_at_ms: number;
  readonly ended_at_ms: number;
}

/** 壳内 camelCase 摘要 → 服务端 `workout.run`（snake_case）。 */
export function runPayloadFromSummary(run: RunSummary): RunPayload {
  return {
    distance_m: run.distanceM,
    duration_s: run.durationS,
    moving_s: run.movingS,
    paused_s: run.pausedS,
    auto_paused_s: run.autoPausedS,
    auto_pause_count: run.autoPauseCount,
    avg_pace_s_per_km: run.avgPaceSPerKm,
    best_pace_s_per_km: run.bestPaceSPerKm,
    elevation_gain_m: run.elevationGainM ?? null,
    elevation_loss_m: run.elevationLossM ?? null,
    kcal: run.kcal ?? null,
    kcal_source: run.kcalSource ?? null,
    splits: run.splits.map((split) => ({
      index: split.index,
      distance_m: split.distanceM,
      duration_s: split.durationS,
      pace_s_per_km: split.paceSPerKm,
      ascent_m: split.ascentM ?? null,
      suspect: split.suspect,
    })),
    gaps: { count: run.gaps.count, seconds: run.gaps.seconds, meters: run.gaps.meters },
    track: {
      id: run.track.id,
      points: run.track.points,
      encoding: run.track.encoding,
      distance_m: run.track.distanceM,
      synced: run.track.synced,
      bytes: run.track.bytes ?? null,
    },
    goal: run.goal,
    goal_achieved: run.goalAchieved ?? null,
    source: run.source,
    algorithm: run.algorithm,
    started_at_ms: run.startedAtMs,
    ended_at_ms: run.endedAtMs,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 把线上的 snake_case 摘要转成壳里的 camelCase 形状。
 *
 * 服务端 `workout.run` 与 nshm `finish()` 用的是同一份 Rust 结构，所以只在这里
 * 做一次转换；任何字段缺失都返回 `null` 而不是给默认值——缺字段的摘要不该
 * 被显示成一场 0 公里的跑步。
 */
export function runSummaryFromWire(value: unknown): RunSummary | null {
  if (!isRecord(value)) return null;
  const distance = number(value.distance_m);
  const duration = number(value.duration_s);
  const moving = number(value.moving_s);
  const track = value.track;
  if (distance === null || duration === null || moving === null) return null;
  if (!isRecord(track) || typeof track.id !== "string") return null;
  const splitsRaw = Array.isArray(value.splits) ? value.splits : [];
  const splits: RunSplit[] = [];
  for (const row of splitsRaw) {
    if (!isRecord(row)) continue;
    const distanceM = number(row.distance_m);
    const durationS = number(row.duration_s);
    if (distanceM === null || durationS === null) continue;
    splits.push({
      index: number(row.index) ?? splits.length + 1,
      distanceM,
      durationS,
      paceSPerKm: number(row.pace_s_per_km),
      ascentM: number(row.ascent_m),
      suspect: row.suspect === true,
    });
  }
  const gaps = isRecord(value.gaps) ? value.gaps : {};
  const goalRaw = value.goal;
  let goal: RunSummary["goal"] = { kind: "open" };
  if (isRecord(goalRaw) && goalRaw.kind === "time" && number(goalRaw.target_s) !== null) {
    goal = { kind: "time", target_s: number(goalRaw.target_s) as number };
  } else if (
    isRecord(goalRaw) &&
    goalRaw.kind === "distance" &&
    number(goalRaw.target_m) !== null
  ) {
    goal = { kind: "distance", target_m: number(goalRaw.target_m) as number };
  }
  return {
    distanceM: distance,
    durationS: duration,
    movingS: moving,
    pausedS: number(value.paused_s) ?? 0,
    autoPausedS: number(value.auto_paused_s) ?? 0,
    autoPauseCount: number(value.auto_pause_count) ?? 0,
    avgPaceSPerKm: number(value.avg_pace_s_per_km),
    bestPaceSPerKm: number(value.best_pace_s_per_km),
    elevationGainM: number(value.elevation_gain_m),
    elevationLossM: number(value.elevation_loss_m),
    kcal: number(value.kcal),
    kcalSource: typeof value.kcal_source === "string" ? value.kcal_source : null,
    splits,
    gaps: {
      count: number(gaps.count) ?? 0,
      seconds: number(gaps.seconds) ?? 0,
      meters: number(gaps.meters) ?? 0,
    },
    track: {
      id: track.id,
      points: number(track.points) ?? 0,
      encoding: typeof track.encoding === "string" ? track.encoding : "v1",
      distanceM: number(track.distance_m) ?? distance,
      synced: track.synced === true,
      bytes: number(track.bytes),
    },
    goal,
    goalAchieved:
      typeof value.goal_achieved === "boolean" ? value.goal_achieved : null,
    source:
      value.source === "manual" || value.source === "imported" ? value.source : "gps",
    algorithm: typeof value.algorithm === "string" ? value.algorithm : "rein_run_v1",
    startedAtMs: number(value.started_at_ms) ?? 0,
    endedAtMs: number(value.ended_at_ms) ?? 0,
  };
}

/** 轨迹点 → `PUT /v1/run-tracks/{id}` 的线上形状。 */
export function runTrackPoints(
  points: readonly RunPoint[],
): readonly {
  readonly t_ms: number;
  readonly lat: number;
  readonly lon: number;
  readonly acc_m: number;
  readonly alt_m: number | null;
  readonly alt_acc_m: number | null;
  readonly brk: boolean;
}[] {
  return points.map((point) => ({
    t_ms: point.tMs,
    lat: point.lat,
    lon: point.lon,
    acc_m: point.accM ?? 0,
    alt_m: point.altM ?? null,
    alt_acc_m: point.altAccM ?? null,
    brk: point.brk === true,
  }));
}

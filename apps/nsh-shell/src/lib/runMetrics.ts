// 跑步专业指标纯计算：不 import `nsh`，可用 `node --test` 直测。
//
// 严格遵循「不做假数据」原则：
// - 海拔/爬升/坡度/GAP 只在轨迹点包含有效海拔（altM 且 altAccM ≤ 20m）时产出，否则返回 null；
// - 热量在结算后以引擎 summary.kcal 为准；实时阶段用与 Rust 引擎同口径的 ACSM 公式估算；
// - 心率效率只在同时有实时心率与有效速度时产出，否则返回 null；
// - 实时逐公里分段与配速/海拔曲线直接由轨迹点几何推导，用于 HUD 展示，不覆盖落盘摘要。

import type { RunMotionDto } from "../host/run";
import type { RunGoalConfig, RunPoint, RunSplit, RunSummary } from "./run";

const DEFAULT_WEIGHT_KG = 70;
const ALT_ACC_MAX_M = 20;
const ELEV_HYSTERESIS_M = 5;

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

/** 速度（km/h）；由配速（秒/公里）换算，无效返回 null。 */
export function speedKmhFromPace(paceSPerKm: number | null | undefined): number | null {
  if (paceSPerKm === null || paceSPerKm === undefined) return null;
  if (!Number.isFinite(paceSPerKm) || paceSPerKm <= 0) return null;
  return 3_600 / paceSPerKm;
}

/** 平均速度（km/h）；距离 < 50m 或时长 <= 0 返回 null。 */
export function avgSpeedKmh(distanceM: number, elapsedMs: number): number | null {
  if (!Number.isFinite(distanceM) || distanceM < 50) return null;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  return (distanceM / elapsedMs) * 3_600;
}

/**
 * Minetti (2002) 跑步代谢成本比值（相对平地 3.6 J/(kg·m)），
 * 用于把带坡度的配速折算为等强平地配速（GAP, Grade Adjusted Pace）。
 * 坡度范围夹在 [-0.45, +0.45] 避免极端 GPS 噪声发散。
 */
export function minettiCostFactor(grade: number): number {
  const g = Math.max(-0.45, Math.min(0.45, grade));
  const cost =
    155.4 * g ** 5 -
    30.4 * g ** 4 -
    43.3 * g ** 3 +
    46.3 * g ** 2 +
    19.5 * g +
    3.6;
  return Math.max(0.5, cost / 3.6);
}

/** 等强配速 GAP（秒/公里）：上坡更快（数值更小），下坡适度变慢。 */
export function gradeAdjustedPace(
  paceSPerKm: number | null,
  gradeRatio: number | null,
): number | null {
  if (paceSPerKm === null || gradeRatio === null) return null;
  if (!Number.isFinite(paceSPerKm) || paceSPerKm <= 0 || !Number.isFinite(gradeRatio)) {
    return null;
  }
  const factor = minettiCostFactor(gradeRatio);
  return Math.round(paceSPerKm / factor);
}

/** 实时 ACSM 热量估算（kcal）：与 Rust `run-engine` 同口径。 */
export function estimateLiveKcal(
  distanceM: number,
  elapsedMs: number,
  elevationGainM: number | null,
  weightKg = DEFAULT_WEIGHT_KG,
): number | null {
  if (!Number.isFinite(distanceM) || distanceM < 30) return null;
  if (!Number.isFinite(elapsedMs) || elapsedMs < 10_000) return null;
  const minutes = elapsedMs / 60_000;
  const speedMPerMin = distanceM / minutes;
  const avgGrade =
    elevationGainM !== null && elevationGainM > 0 && distanceM > 0
      ? Math.min(0.25, elevationGainM / distanceM)
      : 0;
  const vo2 = 0.2 * speedMPerMin + 0.9 * speedMPerMin * avgGrade + 3.5;
  const kcal = (vo2 * weightKg * minutes) / 200;
  return Number.isFinite(kcal) && kcal > 0 ? Math.round(kcal) : null;
}

/** 有氧效率（米/次心跳）：速度(m/min) ÷ 心率(bpm)。 */
export function metersPerBeat(
  paceSPerKm: number | null,
  bpm: number | null | undefined,
): number | null {
  if (paceSPerKm === null || bpm === null || bpm === undefined) return null;
  if (!Number.isFinite(paceSPerKm) || paceSPerKm <= 0 || !Number.isFinite(bpm) || bpm <= 30) {
    return null;
  }
  const metersPerMin = (1_000 / paceSPerKm) * 60;
  return metersPerMin / bpm;
}

export interface ElevationStats {
  readonly currentM: number | null;
  readonly gainM: number | null;
  readonly lossM: number | null;
  readonly minM: number | null;
  readonly maxM: number | null;
  /** 实时坡度比（如 0.045 表示 +4.5%）；窗口不足返回 null。 */
  readonly gradeRatio: number | null;
}

export interface CurrentKmSplit {
  /** 当前正在跑的第几公里（1-based）。 */
  readonly kmIndex: number;
  /** 本公里已跑米数（0..1000）。 */
  readonly metersInKm: number;
  /** 本公里当前配速（秒/公里）。 */
  readonly paceSPerKm: number | null;
}

export interface ChartSeries {
  /** 抽稀后的配速序列（秒/公里），按时间推进。 */
  readonly paces: readonly number[];
  /** 抽稀后的海拔序列（米），按时间推进。 */
  readonly altitudes: readonly number[];
}

export interface GoalProjection {
  /** 剩余文案（如 "还剩 2.45 km" / "还剩 12:30" / "已达成"）。 */
  readonly remainingLabel: string;
  /** 预计完赛/总距文案（如 "预计总用时 28:40" / "预计总距 5.42 km"）。 */
  readonly projectedLabel: string | null;
}

export interface LiveRunMetrics {
  readonly avgPaceSPerKm: number | null;
  readonly currentSpeedKmh: number | null;
  readonly avgSpeedKmh: number | null;
  readonly gapSPerKm: number | null;
  readonly elevation: ElevationStats;
  readonly kcal: number | null;
  readonly kcalEstimated: boolean;
  readonly metersPerBeat: number | null;
  readonly liveSplits: readonly RunSplit[];
  readonly fastestSplitPace: number | null;
  readonly currentKm: CurrentKmSplit | null;
  readonly charts: ChartSeries;
  readonly goalProjection: GoalProjection | null;
  readonly accuracyM: number | null;
  /** ── 高精度运动传感器派生指标（原始 IMU 不落盘） ── */
  readonly placement: "hand" | "pocket" | "waist" | "unknown";
  readonly placementConfidence: number | null;
  readonly cadenceSpm: number | null;
  readonly cadenceConfidence: number | null;
  readonly strideM: number | null;
  readonly strideCalibrated: boolean;
  readonly motionSpeedKmh: number | null;
  readonly estimatedDistanceM: number | null;
  readonly speedSource: "gps" | "imu_estimate" | "fused" | "none";
  readonly verticalOscM: number | null;
  readonly impactG: number | null;
  readonly rhythmRegularity: number | null;
  readonly cadenceStability: number | null;
  readonly fatigueScore: number | null;
  readonly motionMoving: boolean;
}

function validAlt(point: RunPoint): number | null {
  if (typeof point.altM !== "number" || !Number.isFinite(point.altM)) return null;
  if (
    typeof point.altAccM === "number" &&
    Number.isFinite(point.altAccM) &&
    point.altAccM > ALT_ACC_MAX_M
  ) {
    return null;
  }
  return point.altM;
}

/** 计算实时海拔、累计爬升/下降与近期坡度。 */
export function computeElevationStats(
  points: readonly RunPoint[],
  cumulative: readonly number[],
): ElevationStats {
  const validAlts: { alt: number; dist: number }[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const alt = validAlt(points[i]);
    if (alt !== null) {
      validAlts.push({ alt, dist: cumulative[i] ?? 0 });
    }
  }
  if (validAlts.length === 0) {
    return {
      currentM: null,
      gainM: null,
      lossM: null,
      minM: null,
      maxM: null,
      gradeRatio: null,
    };
  }
  const currentM = Math.round(validAlts[validAlts.length - 1].alt);
  let minM = Infinity;
  let maxM = -Infinity;
  for (const item of validAlts) {
    if (item.alt < minM) minM = item.alt;
    if (item.alt > maxM) maxM = item.alt;
  }

  let gainM: number | null = null;
  let lossM: number | null = null;
  if (validAlts.length >= 8) {
    let gain = 0;
    let loss = 0;
    let refHigh = validAlts[0].alt;
    let refLow = validAlts[0].alt;
    for (let i = 1; i < validAlts.length; i += 1) {
      const alt = validAlts[i].alt;
      if (alt - refHigh >= ELEV_HYSTERESIS_M) {
        gain += alt - refHigh;
        refHigh = alt;
        refLow = alt;
      } else if (alt < refHigh) {
        refHigh = alt;
      }
      if (refLow - alt >= ELEV_HYSTERESIS_M) {
        loss += refLow - alt;
        refLow = alt;
        refHigh = alt;
      } else if (alt > refLow) {
        refLow = alt;
      }
    }
    gainM = Math.round(gain);
    lossM = Math.round(loss);
  }

  // 近期坡度：向前回溯至少 40 米的水平距离，避免 1 秒 GPS 抖动把坡度算爆。
  let gradeRatio: number | null = null;
  const latest = validAlts[validAlts.length - 1];
  for (let i = validAlts.length - 2; i >= 0; i -= 1) {
    const dDist = latest.dist - validAlts[i].dist;
    if (dDist >= 40) {
      const dAlt = latest.alt - validAlts[i].alt;
      gradeRatio = Math.max(-0.35, Math.min(0.35, dAlt / dDist));
      break;
    }
  }

  return {
    currentM,
    gainM,
    lossM,
    minM: Math.round(minM),
    maxM: Math.round(maxM),
    gradeRatio,
  };
}

/** 计算目标剩余与完赛预估。 */
export function computeGoalProjection(
  goal: RunGoalConfig,
  distanceM: number,
  elapsedMs: number,
  paceSPerKm: number | null,
): GoalProjection | null {
  if (goal.kind === "distance") {
    const targetM = goal.km * 1_000;
    const remM = Math.max(0, targetM - distanceM);
    if (remM <= 5) {
      return { remainingLabel: "目标已达成", projectedLabel: null };
    }
    const remKm = (remM / 1_000).toFixed(2);
    let projectedLabel: string | null = null;
    if (paceSPerKm !== null && paceSPerKm > 0) {
      const estTotalS = Math.round(elapsedMs / 1_000 + (remM / 1_000) * paceSPerKm);
      const mins = Math.floor(estTotalS / 60);
      const secs = estTotalS % 60;
      projectedLabel = `预计完赛 ${mins}:${String(secs).padStart(2, "0")}`;
    }
    return { remainingLabel: `剩余 ${remKm} km`, projectedLabel };
  }
  if (goal.kind === "time") {
    const targetMs = goal.minutes * 60_000;
    const remMs = Math.max(0, targetMs - elapsedMs);
    if (remMs <= 1_000) {
      return { remainingLabel: "目标已达成", projectedLabel: null };
    }
    const remS = Math.ceil(remMs / 1_000);
    const mins = Math.floor(remS / 60);
    const secs = remS % 60;
    let projectedLabel: string | null = null;
    if (paceSPerKm !== null && paceSPerKm > 0) {
      const estTotalKm = (distanceM + (remS / paceSPerKm) * 1_000) / 1_000;
      projectedLabel = `预计总距 ${estTotalKm.toFixed(2)} km`;
    }
    return {
      remainingLabel: `剩余 ${mins}:${String(secs).padStart(2, "0")}`,
      projectedLabel,
    };
  }
  return null;
}

/** 汇总所有跑步实时/结算专业指标。 */
export function computeRunMetrics(input: {
  readonly points: readonly RunPoint[];
  readonly distanceM: number;
  readonly elapsedMs: number;
  readonly paceSPerKm: number | null;
  readonly goal: RunGoalConfig;
  readonly summary: RunSummary | null;
  readonly liveBpm?: number | null;
  /** 最新实时快照的水平精度（米）；为空时退回最新轨迹点的精度。 */
  readonly liveAccuracyM?: number | null;
  /** 运动传感器派生快照；未接入时为 null/undefined。 */
  readonly motion?: RunMotionDto | null;
}): LiveRunMetrics {
  const { points, distanceM, elapsedMs, paceSPerKm, goal, summary, liveBpm } = input;

  // 累积轨迹几何距离（供实时分段、坡度窗口与图表使用）
  const cumulative: number[] = new Array(points.length);
  if (points.length > 0) {
    cumulative[0] = 0;
    for (let i = 1; i < points.length; i += 1) {
      const prev = points[i - 1];
      const curr = points[i];
      if (curr.brk === true) {
        cumulative[i] = cumulative[i - 1];
      } else {
        cumulative[i] = cumulative[i - 1] + haversineM(prev.lat, prev.lon, curr.lat, curr.lon);
      }
    }
  }

  const avgPace =
    summary?.avgPaceSPerKm ??
    (distanceM >= 50 && elapsedMs > 0 ? Math.round(elapsedMs / distanceM) : null);
  const activePace = paceSPerKm ?? avgPace;
  const elevation = computeElevationStats(points, cumulative);

  // 结算后优先采用引擎的爬升/下降值
  const finalElevation: ElevationStats =
    summary !== null
      ? {
          ...elevation,
          gainM: summary.elevationGainM ?? elevation.gainM,
          lossM: summary.elevationLossM ?? elevation.lossM,
        }
      : elevation;

  const gapSPerKm = gradeAdjustedPace(activePace, finalElevation.gradeRatio);
  const kcal =
    summary?.kcal !== null && summary?.kcal !== undefined
      ? summary.kcal
      : estimateLiveKcal(distanceM, elapsedMs, finalElevation.gainM);

  // 实时逐公里分段（结算后直接使用 summary.splits）
  let liveSplits: readonly RunSplit[];
  let currentKm: CurrentKmSplit | null = null;
  if (summary !== null) {
    liveSplits = summary.splits;
  } else {
    const computedSplits: RunSplit[] = [];
    let nextKm = 1_000;
    let segStart = 0;
    let idx = 1;
    while (idx < points.length) {
      if ((cumulative[idx] ?? 0) >= nextKm) {
        const dist = (cumulative[idx] ?? 0) - (cumulative[segStart] ?? 0);
        const durS = Math.max(1, Math.round((points[idx].tMs - points[segStart].tMs) / 1_000));
        const segElev = computeElevationStats(
          points.slice(segStart, idx + 1),
          cumulative.slice(segStart, idx + 1),
        );
        computedSplits.push({
          index: computedSplits.length + 1,
          distanceM: Math.round(dist),
          durationS: durS,
          paceSPerKm: dist > 0 ? Math.round((durS * 1_000) / dist) : null,
          ascentM: segElev.gainM,
          suspect: durS > 600,
        });
        segStart = idx;
        nextKm += 1_000;
      }
      idx += 1;
    }
    liveSplits = computedSplits;

    if (points.length >= 2) {
      const lastIdx = points.length - 1;
      const inKmDist = Math.max(0, (cumulative[lastIdx] ?? 0) - (cumulative[segStart] ?? 0));
      const inKmMs = Math.max(0, points[lastIdx].tMs - points[segStart].tMs);
      currentKm = {
        kmIndex: computedSplits.length + 1,
        metersInKm: Math.min(999, Math.round(inKmDist)),
        paceSPerKm: inKmDist >= 30 && inKmMs > 0 ? Math.round(inKmMs / inKmDist) : null,
      };
    }
  }

  const fastestSplitPace =
    summary?.bestPaceSPerKm ??
    liveSplits
      .filter((s) => !s.suspect && s.paceSPerKm !== null && s.paceSPerKm > 0)
      .map((s) => s.paceSPerKm as number)
      .sort((a, b) => a - b)[0] ??
    null;

  // 配速趋势 & 海拔剖面（最多采样 48 个点，平滑且轻量）
  const paces: number[] = [];
  const altitudes: number[] = [];
  if (points.length >= 4) {
    const bucketCount = Math.min(48, Math.max(4, Math.floor(points.length / 4)));
    const step = (points.length - 1) / bucketCount;
    for (let b = 1; b <= bucketCount; b += 1) {
      const endI = Math.min(points.length - 1, Math.round(b * step));
      const startI = Math.max(0, Math.round((b - 1) * step));
      const dDist = (cumulative[endI] ?? 0) - (cumulative[startI] ?? 0);
      const dMs = points[endI].tMs - points[startI].tMs;
      if (dDist >= 10 && dMs > 0) {
        const p = Math.round(dMs / dDist);
        if (p >= 120 && p <= 1_200) {
          paces.push(p);
        }
      }
      const alt = validAlt(points[endI]);
      if (alt !== null) {
        altitudes.push(alt);
      }
    }
  }

  const liveAccuracy = input.liveAccuracyM;
  const latestPoint = points.length > 0 ? points[points.length - 1] : null;
  const accuracyM =
    typeof liveAccuracy === "number" && Number.isFinite(liveAccuracy)
      ? Math.round(liveAccuracy)
      : latestPoint?.accM !== undefined && Number.isFinite(latestPoint.accM)
        ? Math.round(latestPoint.accM)
        : null;

  const motion = input.motion ?? null;
  const finiteOrNull = (value: number | null | undefined): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const motionSpeed =
    finiteOrNull(motion?.estimated_speed_mps) !== null
      ? (finiteOrNull(motion?.estimated_speed_mps) as number) * 3.6
      : null;
  const placement = motion?.placement ?? "unknown";

  return {
    avgPaceSPerKm: avgPace,
    currentSpeedKmh: speedKmhFromPace(activePace),
    avgSpeedKmh: avgSpeedKmh(distanceM, elapsedMs),
    gapSPerKm,
    elevation: finalElevation,
    kcal,
    kcalEstimated: summary?.kcal === null || summary?.kcal === undefined,
    metersPerBeat: metersPerBeat(activePace, liveBpm),
    liveSplits,
    fastestSplitPace,
    currentKm,
    charts: { paces, altitudes },
    goalProjection: computeGoalProjection(goal, distanceM, elapsedMs, activePace),
    accuracyM,
    placement,
    placementConfidence: finiteOrNull(motion?.placement_confidence),
    cadenceSpm: finiteOrNull(motion?.cadence_spm),
    cadenceConfidence: finiteOrNull(motion?.cadence_confidence),
    strideM: finiteOrNull(motion?.stride_m),
    strideCalibrated: motion?.stride_calibrated === true,
    motionSpeedKmh: motionSpeed,
    estimatedDistanceM: finiteOrNull(motion?.estimated_distance_m),
    speedSource: motion?.speed_source ?? "none",
    verticalOscM: placement === "hand" && (finiteOrNull(motion?.placement_confidence) ?? 0) < 0.6
      ? null
      : finiteOrNull(motion?.vertical_osc_m),
    impactG: placement === "hand" && (finiteOrNull(motion?.placement_confidence) ?? 0) < 0.6
      ? null
      : finiteOrNull(motion?.impact_g),
    rhythmRegularity: finiteOrNull(motion?.rhythm_regularity),
    cadenceStability: finiteOrNull(motion?.cadence_stability),
    fatigueScore: finiteOrNull(motion?.fatigue_score),
    motionMoving: motion?.moving === true,
  };
}

/** 格式化速度：`10.4` 或 `—`。 */
export function formatSpeed(kmh: number | null | undefined): string {
  if (kmh === null || kmh === undefined || !Number.isFinite(kmh) || kmh <= 0) return "—";
  return kmh.toFixed(1);
}

/** 格式化坡度：`+3.2%` / `-1.5%` / `0.0%` 或 `—`。 */
export function formatGrade(gradeRatio: number | null | undefined): string {
  if (gradeRatio === null || gradeRatio === undefined || !Number.isFinite(gradeRatio)) return "—";
  const pct = gradeRatio * 100;
  const sign = pct > 0.05 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

/** 格式化步频：`178` 或 `—`。 */
export function formatCadence(spm: number | null | undefined): string {
  if (spm === null || spm === undefined || !Number.isFinite(spm) || spm <= 0) return "—";
  return String(Math.round(spm));
}

/** 格式化步幅：`1.12 m` 或 `—`。 */
export function formatStride(strideM: number | null | undefined): string {
  if (strideM === null || strideM === undefined || !Number.isFinite(strideM) || strideM <= 0) return "—";
  return `${strideM.toFixed(2)} m`;
}

/** 放置位置中文名。 */
export function placementLabel(placement: string | null | undefined): string {
  switch (placement) {
    case "hand":
      return "手持";
    case "pocket":
      return "口袋";
    case "waist":
      return "腰包";
    case "unknown":
      return "识别中";
    default:
      return "—";
  }
}

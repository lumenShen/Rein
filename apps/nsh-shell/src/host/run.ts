// 跑步桥接层的**形状**，不是实现。
//
// 与 `host/ble.ts` 同一套约定：nshm 通过 `globalThis.__REIN_RUN__` 注入一个
// 已解析好的对象；没有注入时页面的「开始跑步」按钮禁用并显示原因，绝不用假
// 数据顶上。真实实现见 `docs/design/run.md` §5（Kotlin 前台服务 + Rust 引擎）。
//
// 数据方向：
// - TSX → nshm：start / pause / resume / finish / cancel / points(since)
// - nshm → TSX：poll() 的实时快照、points() 的增量点、finish() 的摘要
//
// 时间基准：`elapsed_ms` 与点的 `t_ms` 都是**运动毫秒**（不含暂停），
// 墙钟时间只在开始/结束时间戳里出现。这样改系统时间不会把配速算歪。

import type { RunPoint, RunSummary } from "../lib/run";

/** 传感器派生指标（高精度 IMU → 步频/步幅/放置/跑姿代理）；原始 IMU 不上行。 */
export interface RunMotionDto {
  /** 自动识别的手机放置位置。 */
  readonly placement?: "hand" | "pocket" | "waist" | "unknown";
  readonly placement_confidence?: number;
  /** 实时步频（步/分钟）；无步态或低置信为 null。 */
  readonly cadence_spm?: number | null;
  readonly cadence_confidence?: number;
  readonly stride_m?: number | null;
  readonly estimated_speed_mps?: number | null;
  readonly estimated_distance_m?: number | null;
  readonly stride_calibrated?: boolean;
  readonly speed_source?: "gps" | "imu_estimate" | "fused" | "none";
  readonly vertical_osc_m?: number | null;
  readonly impact_g?: number | null;
  readonly rhythm_regularity?: number | null;
  readonly cadence_stability?: number | null;
  readonly fatigue_score?: number | null;
  readonly moving?: boolean;
  readonly motion_confidence?: number;
}

/** 实时快照（与 nshm 的 live JSON 对应）。 */
export interface RunLiveDto {
  readonly phase: "running" | "paused" | "summary";
  /** 运动毫秒。 */
  readonly elapsed_ms: number;
  /** 入账距离（米）。 */
  readonly distance_m: number;
  /** 瞬时配速（秒/公里）；没有有效移动时为 null。 */
  readonly pace_s_per_km: number | null;
  /** 自动暂停中。 */
  readonly auto_paused: boolean;
  /** 最后一次有效 fix 的 UTC 毫秒。 */
  readonly last_fix_ms: number | null;
  /** 最后 fix 的水平精度（米）。 */
  readonly accuracy_m: number | null;
  /** 卫星/信号档：0 未连接，1 弱，2 良，3 优。 */
  readonly gps_level?: number;
  /** 定位线程/权限错误；成功为 null。 */
  readonly location_error?: string | null;
  /** 断档统计。 */
  readonly gap_count?: number;
  readonly gap_seconds?: number;
  /** 传感器派生指标；未接入/无传感器时为 null 或缺失。 */
  readonly motion?: RunMotionDto | null;
  /** 后台 native worker 是否存活（用于诊断）。 */
  readonly worker_active?: boolean;
}

/** 开始参数。 */
export interface RunStartOptions {
  /** 目标；不传为自由跑。 */
  readonly goal?: { kind: "open" } | { kind: "time"; minutes: number } | { kind: "distance"; km: number };
  /** 自动暂停；默认开。 */
  readonly auto_pause?: boolean;
  /** 最大心率等设置透传（心率由壳侧单独记录）。 */
  readonly weight_kg?: number;
}

/** 桥接层状态。 */
export interface RunStatusDto {
  readonly state: "unsupported" | "idle" | "running" | "paused" | "error";
  /** 是否已授予定位（含后台）。 */
  readonly location_granted: boolean;
  /** 是否已授予通知（Android 13+）。 */
  readonly notification_granted: boolean;
  /** 前台服务是否在跑。 */
  readonly foreground: boolean;
  /** 可读错误/引导。 */
  readonly message: string | null;
}

/** 异常重启后的可恢复跑步信息。 */
export interface RunRecoveryDto {
  readonly run_id: string;
  readonly track_id: string;
  readonly points: number;
  readonly distance_m: number;
  readonly elapsed_ms: number;
}

/** 开跑前单次定位结果（用于地图蓝点与「跟随」）。 */
export interface RunLocationFix {
  readonly lat: number;
  readonly lon: number;
  readonly accM: number | null;
  readonly tMs: number;
}

/** nshm 注入的接口。 */
export interface RunBridge {
  start(options: RunStartOptions): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  /** 结束并结算；返回摘要。失败时抛错，本地轨迹仍保留。 */
  finish(): Promise<RunSummary>;
  /** 放弃本场（不写记录）。 */
  cancel(): Promise<void>;
  /** 当前快照。 */
  poll(): RunLiveDto;
  /** `since_t_ms` 之后的新点（含边界？不含，避免重复）。 */
  points(since_t_ms: number): Promise<readonly RunPoint[]>;
  /** 权限/服务状态。 */
  status(): RunStatusDto;
  /** 获取一次当前坐标（开跑前居中地图与点击「跟随」时调用）；可选。 */
  locate?(): Promise<{ readonly fix: RunLocationFix | null; readonly error: string | null }>;
  /** 进程重启后恢复未完成的跑步；可选。 */
  recover?(): Promise<RunRecoveryDto | null>;
  /** 打开系统设置（定位/通知）；可选。 */
  openSettings?(): Promise<void>;
  /** Android 后台节拍器（native 精确排程）；不支持时返回 false。可选。 */
  audioMetronomeStart?(bpm: number, beatsPerBar: number): Promise<boolean>;
  audioMetronomeStop?(): Promise<void>;
  /** 播放短提示音；返回是否由 native 播放。可选。 */
  audioPlayCue?(kind: string, volume: number): Promise<boolean>;
  /** 系统 TTS 语音提醒；返回是否已入队/播放。可选。 */
  audioSpeak?(text: string): Promise<boolean>;
  /** 把当前轨迹导出为 GPX 文件；可选。 */
  exportGpx?(): Promise<{ readonly path: string | null; readonly error: string | null }>;
  /** 后台循环/热身训练提示排程（绝对时间）；可选。 */
  audioScheduleInterval?(
    cues: readonly { readonly atMs: number; readonly kind: string; readonly text?: string }[],
  ): Promise<boolean>;
  audioCancelInterval?(): Promise<void>;
}

interface RunGlobal {
  __REIN_RUN__?: RunBridge;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** 取注入的桥接层；方法不齐时返回 null。 */
export function runBridge(): RunBridge | null {
  const injected = (globalThis as unknown as RunGlobal).__REIN_RUN__;
  if (!isRecord(injected)) return null;
  for (const method of ["start", "pause", "resume", "finish", "cancel", "poll", "points", "status"]) {
    if (typeof (injected as unknown as Record<string, unknown>)[method] !== "function") {
      return null;
    }
  }
  return injected as unknown as RunBridge;
}

/**
 * 规范化点；坏数据返回 null（不猜一个坐标）。
 *
 * 同时接受线上 snake_case（`t_ms`）与桥接层已规范化的 camelCase（`tMs`）：
 * `NativeRunBridge.points()` 已转成 `RunPoint[]`，`BridgeRunSource` 再做一次
 * 防御性校验时不能把 `tMs` 丢掉——否则轨迹点全部被滤成 null，地图永远没有轨迹。
 */
export function toRunPoint(value: unknown): RunPoint | null {
  if (!isRecord(value)) return null;
  const t = typeof value.t_ms === "number" ? value.t_ms : value.tMs;
  const lat = value.lat;
  const lon = value.lon;
  if (typeof t !== "number" || !Number.isFinite(t) || t < 0) return null;
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  const rawAcc = typeof value.acc_m === "number" ? value.acc_m : value.accM;
  const rawAlt = typeof value.alt_m === "number" ? value.alt_m : value.altM;
  const rawAltAcc = typeof value.alt_acc_m === "number" ? value.alt_acc_m : value.altAccM;
  const acc = typeof rawAcc === "number" && Number.isFinite(rawAcc) ? rawAcc : undefined;
  const alt = typeof rawAlt === "number" && Number.isFinite(rawAlt) ? rawAlt : null;
  const altAcc = typeof rawAltAcc === "number" && Number.isFinite(rawAltAcc) ? rawAltAcc : null;
  return {
    tMs: Math.round(t),
    lat,
    lon,
    accM: acc,
    altM: alt,
    altAccM: altAcc,
    brk: value.brk === true,
  };
}

/** 规范化运动传感器快照；无法识别时返回 null，不伪造步频/步幅。 */
export function normalizeRunMotion(value: unknown): RunMotionDto | null {
  if (!isRecord(value)) return null;
  const num = (key: string): number | null =>
    typeof value[key] === "number" && Number.isFinite(value[key] as number)
      ? (value[key] as number)
      : null;
  const optionalNum = (key: string): number | undefined => {
    const parsed = num(key);
    return parsed === null ? undefined : parsed;
  };
  const placementValue = value.placement;
  const placement: RunMotionDto["placement"] =
    placementValue === "hand" || placementValue === "pocket" || placementValue === "waist" || placementValue === "unknown"
      ? placementValue
      : "unknown";
  const sourceValue = value.speed_source;
  const speedSource: RunMotionDto["speed_source"] =
    sourceValue === "gps" || sourceValue === "imu_estimate" || sourceValue === "fused" || sourceValue === "none"
      ? sourceValue
      : "none";
  const cadence = num("cadence_spm");
  const hasAny =
    num("cadence_spm") !== null ||
    num("stride_m") !== null ||
    num("estimated_speed_mps") !== null ||
    num("placement_confidence") !== null ||
    num("motion_confidence") !== null;
  if (!hasAny) return null;
  return {
    placement,
    placement_confidence: optionalNum("placement_confidence"),
    cadence_spm: cadence,
    cadence_confidence: optionalNum("cadence_confidence"),
    stride_m: num("stride_m"),
    estimated_speed_mps: num("estimated_speed_mps"),
    estimated_distance_m: num("estimated_distance_m"),
    stride_calibrated: value.stride_calibrated === true,
    speed_source: speedSource,
    vertical_osc_m: num("vertical_osc_m"),
    impact_g: num("impact_g"),
    rhythm_regularity: num("rhythm_regularity"),
    cadence_stability: num("cadence_stability"),
    fatigue_score: num("fatigue_score"),
    moving: value.moving === true,
    motion_confidence: optionalNum("motion_confidence"),
  };
}

/** 规范化快照；字段缺失按「没有数据」处理。 */
export function toRunLive(value: unknown): RunLiveDto {
  if (!isRecord(value)) {
    return {
      phase: "running",
      elapsed_ms: 0,
      distance_m: 0,
      pace_s_per_km: null,
      auto_paused: false,
      last_fix_ms: null,
      accuracy_m: null,
      location_error: null,
    };
  }
  const phase = value.phase === "paused" || value.phase === "summary" ? value.phase : "running";
  const number = (key: string): number | null =>
    typeof value[key] === "number" && Number.isFinite(value[key] as number)
      ? (value[key] as number)
      : null;
  return {
    phase,
    elapsed_ms: Math.max(0, number("elapsed_ms") ?? 0),
    distance_m: Math.max(0, number("distance_m") ?? 0),
    pace_s_per_km: number("pace_s_per_km"),
    auto_paused: value.auto_paused === true,
    last_fix_ms: number("last_fix_ms"),
    accuracy_m: number("accuracy_m"),
    location_error: typeof value.location_error === "string" ? value.location_error : null,
    gps_level: number("gps_level") ?? undefined,
    gap_count: number("gap_count") ?? undefined,
    gap_seconds: number("gap_seconds") ?? undefined,
    motion: normalizeRunMotion(value.motion),
    worker_active: value.worker_active === true,
  };
}

/** 信号档 → 卫星文案（附水平精度米数，室内静止时能直观看到实时采样状态）。 */
export function gpsLabel(level: number | null | undefined, accuracyM: number | null): string {
  const acc = accuracyM !== null && Number.isFinite(accuracyM) ? ` ±${Math.round(accuracyM)}m` : "";
  if (level === 3) return `卫星优${acc}`;
  if (level === 2) return `卫星良${acc}`;
  if (level === 1) return `卫星弱${acc}`;
  if (level === 0) return acc.length > 0 ? `信号弱${acc}` : "等待定位";
  if (acc.length > 0) return `精度${acc}`;
  return "定位中";
}

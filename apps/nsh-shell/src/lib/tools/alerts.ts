// 跑步语音/音频提醒的纯规划逻辑：设置归一化、冷却判断、事件判定与中文文案。
//
// 不 import `nsh`、不读时钟、不访问 DOM；可直接被 `node --test` 加载。
// `buildRunAlerts(input)` 不直接播放音频，只根据当前快照与设置返回「要播报的
// 文案 + 优先级 + 建议音量」，并返回更新后的冷却时间表供下一次调用传回。

export type AlertPriority = "high" | "normal" | "low";

/** 优先级数值越小越紧急，便于排序。 */
export const ALERT_PRIORITY_ORDER: Readonly<Record<AlertPriority, number>> = {
  high: 0,
  normal: 1,
  low: 2,
};

export type AlertKind =
  | "kmSplit"
  | "pace"
  | "heartRate"
  | "autoPause"
  | "autoResume"
  | "cadence";

/** 语音/音频提醒设置。 */
export interface AlertSettings {
  /** 总开关：关闭时任何提醒都不触发。 */
  readonly enabled: boolean;
  /** 建议音量 0–1（归一化时夹取）。 */
  readonly volume: number;
  /** 每公里播报。 */
  readonly kmSplit: boolean;
  /** 配速越界提醒。 */
  readonly pace: boolean;
  /** 心率越界提醒。 */
  readonly heartRate: boolean;
  /** 自动暂停/恢复提示。 */
  readonly autoPause: boolean;
  /** 步频纠偏提示。 */
  readonly cadence: boolean;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  enabled: true,
  volume: 0.8,
  kmSplit: true,
  pace: true,
  heartRate: true,
  autoPause: true,
  cadence: true,
};

/** 归一化设置：缺省或非法字段回退默认值，音量夹取到 0–1。 */
export function normalizeAlertSettings(
  input?: Partial<AlertSettings> | null,
): AlertSettings {
  const raw: Partial<AlertSettings> =
    input !== null && input !== undefined && typeof input === "object" ? input : {};
  const pickBoolean = (value: unknown, fallback: boolean): boolean =>
    typeof value === "boolean" ? value : fallback;
  let volume = DEFAULT_ALERT_SETTINGS.volume;
  if (typeof raw.volume === "number" && Number.isFinite(raw.volume)) {
    volume = Math.min(1, Math.max(0, raw.volume));
  }
  return {
    enabled: pickBoolean(raw.enabled, DEFAULT_ALERT_SETTINGS.enabled),
    volume,
    kmSplit: pickBoolean(raw.kmSplit, DEFAULT_ALERT_SETTINGS.kmSplit),
    pace: pickBoolean(raw.pace, DEFAULT_ALERT_SETTINGS.pace),
    heartRate: pickBoolean(raw.heartRate, DEFAULT_ALERT_SETTINGS.heartRate),
    autoPause: pickBoolean(raw.autoPause, DEFAULT_ALERT_SETTINGS.autoPause),
    cadence: pickBoolean(raw.cadence, DEFAULT_ALERT_SETTINGS.cadence),
  };
}

/** 各提醒的默认冷却时间（毫秒），用于避免刷屏。 */
export const ALERT_COOLDOWNS_MS = {
  kmSplit: 10_000,
  pace: 30_000,
  heartRate: 30_000,
  autoPause: 5_000,
  autoResume: 5_000,
  cadence: 45_000,
} as const;

/**
 * 冷却判断：距离上次触发（`lastMs`）已过 `cooldownMs` 才允许再次触发。
 * - `lastMs` 缺失/非法：允许触发；
 * - `nowMs` 非法或早于 `lastMs`（时钟倒退）：不允许触发；
 * - `cooldownMs` 非法/≤0：按 0 冷却处理。
 */
export function shouldFire(
  lastMs: number | null | undefined,
  nowMs: number,
  cooldownMs: number,
): boolean {
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return false;
  if (
    lastMs === null ||
    lastMs === undefined ||
    typeof lastMs !== "number" ||
    !Number.isFinite(lastMs)
  ) {
    return true;
  }
  const cooldown = typeof cooldownMs === "number" && Number.isFinite(cooldownMs) && cooldownMs > 0
    ? cooldownMs
    : 0;
  return nowMs - lastMs >= cooldown;
}

/** 按 key 从冷却时间表中取上次触发时间并判断是否可触发。 */
export function shouldFireFor(
  key: string,
  cooldowns: Readonly<Record<string, number>> | null | undefined,
  nowMs: number,
  cooldownMs: number,
): boolean {
  const last =
    cooldowns !== null &&
    cooldowns !== undefined &&
    typeof cooldowns === "object" &&
    typeof key === "string"
      ? cooldowns[key]
      : undefined;
  return shouldFire(last, nowMs, cooldownMs);
}

export interface PaceTarget {
  /** 允许的最快配速（秒/公里，较小值）。 */
  readonly minSPerKm: number;
  /** 允许的最慢配速（秒/公里，较大值）。 */
  readonly maxSPerKm: number;
}

export interface HeartRateTarget {
  readonly minBpm: number;
  readonly maxBpm: number;
}

export interface CadenceTarget {
  readonly minSpm: number;
  readonly maxSpm: number;
}

/** 解析配速目标文本 `mm:ss`（秒/公里），生成 ±tolerance 秒区间；非法返回 null。 */
export function parsePaceTarget(text: string, toleranceSec = 15): PaceTarget | null {
  if (typeof text !== "string") return null;
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(text.trim());
  if (match === null) return null;
  const seconds = Number(match[1]) * 60 + Number(match[2]);
  const tol = Number.isFinite(toleranceSec) && toleranceSec >= 0 ? Math.round(toleranceSec) : 15;
  if (seconds < 120 || seconds > 1_200) return null;
  return {
    minSPerKm: Math.max(60, seconds - tol),
    maxSPerKm: seconds + tol,
  };
}

/** 解析 `min-max` 整数区间（如 `140-160`），min>max 时自动交换；非法返回 null。 */
function parseRange(text: string, lowLimit: number, highLimit: number): readonly [number, number] | null {
  if (typeof text !== "string") return null;
  const match = /^(\d{2,3})\s*[-~–—]\s*(\d{2,3})$/.exec(text.trim());
  if (match === null) return null;
  let low = Number(match[1]);
  let high = Number(match[2]);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  if (low > high) [low, high] = [high, low];
  if (low < lowLimit || high > highLimit) return null;
  return [low, high];
}

/** 解析心率目标区间文本（`140-160`）；合法范围 60–230 bpm。 */
export function parseHeartRateTarget(text: string): HeartRateTarget | null {
  const range = parseRange(text, 60, 230);
  return range === null ? null : { minBpm: range[0], maxBpm: range[1] };
}

/** 解析步频目标区间文本（`170-190`）；合法范围 100–250 步/分。 */
export function parseCadenceTarget(text: string): CadenceTarget | null {
  const range = parseRange(text, 100, 250);
  return range === null ? null : { minSpm: range[0], maxSpm: range[1] };
}

/** 一次提醒判定所需的跑步快照。 */
export interface BuildRunAlertsInput {
  readonly settings?: Partial<AlertSettings> | null;
  readonly nowMs: number;
  /** 当前累计距离（米），用于推导已完成整公里数。 */
  readonly distanceM?: number | null;
  /** 已完成公里数（可选，优先于 distanceM 推导）。 */
  readonly completedKm?: number | null;
  /** 上次已经播报过的公里数（避免重复播报同一公里）。 */
  readonly lastAnnouncedKm?: number | null;
  /** 当前配速（秒/公里）。 */
  readonly paceSPerKm?: number | null;
  readonly targetPaceSPerKm?: PaceTarget | null;
  /** 当前心率（bpm）。 */
  readonly bpm?: number | null;
  readonly targetHeartRateBpm?: HeartRateTarget | null;
  /** 自动暂停状态：当前/上一次，仅在 false↔true 跃迁时提示。 */
  readonly autoPaused?: boolean | null;
  readonly previousAutoPaused?: boolean | null;
  /** 当前步频（步/分）。 */
  readonly cadenceSpm?: number | null;
  readonly targetCadenceSpm?: CadenceTarget | null;
  /** 上次各提醒 key 的触发时间（毫秒），用于冷却；传入上次返回的 cooldowns。 */
  readonly cooldowns?: Readonly<Record<string, number>> | null;
}

/** 一条待播报的提醒。 */
export interface PlannedAlert {
  readonly kind: AlertKind;
  /** 冷却 key（同一条 cooldowns 表中唯一）。 */
  readonly key: string;
  readonly priority: AlertPriority;
  /** 中文播报文案。 */
  readonly text: string;
  readonly atMs: number;
  /** 建议音量 0–1。 */
  readonly volume: number;
}

export interface RunAlertsResult {
  /** 按优先级（high → normal → low）排序后的提醒列表。 */
  readonly alerts: readonly PlannedAlert[];
  /** 更新后的冷却时间表（已写入本次触发的 key）。 */
  readonly cooldowns: Readonly<Record<string, number>>;
}

function formatPace(secondsPerKm: number): string {
  const rounded = Math.max(1, Math.round(secondsPerKm));
  const minutes = Math.floor(rounded / 60);
  const seconds = rounded % 60;
  return `${minutes}'${String(seconds).padStart(2, "0")}"`;
}

function validRange(min: number, max: number): boolean {
  return Number.isFinite(min) && Number.isFinite(max) && min <= max;
}

function copyCooldowns(
  input: Readonly<Record<string, number>> | null | undefined,
): Record<string, number> {
  const copy: Record<string, number> = {};
  if (input !== null && input !== undefined && typeof input === "object") {
    for (const [key, value] of Object.entries(input)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        copy[key] = value;
      }
    }
  }
  return copy;
}

/**
 * 根据跑步快照与设置判断本刻应播报的提醒。
 *
 * 判定规则（含冷却与开关）：
 * - 主开关 `enabled=false`：不产生任何提醒，也不更新冷却表；
 * - 每公里：完成整公里数 > lastAnnouncedKm，冷却 10s，优先级 normal；
 * - 配速越界：超出 [minSPerKm, maxSPerKm]（闭区间内不提醒），偏快 high / 偏慢 normal，
 *   冷却 30s；
 * - 心率越界：高于上限 high / 低于下限 normal，冷却 30s；
 * - 自动暂停/恢复：仅在布尔状态发生跃迁时提醒，冷却各 5s；
 * - 步频纠偏：超出 [minSpm, maxSpm]，优先级 low，冷却 45s。
 */
export function buildRunAlerts(input: BuildRunAlertsInput): RunAlertsResult {
  const settings = normalizeAlertSettings(input?.settings);
  const cooldowns = copyCooldowns(input?.cooldowns);
  const empty: RunAlertsResult = { alerts: [], cooldowns };
  if (input === null || input === undefined || typeof input !== "object") return empty;
  if (typeof input.nowMs !== "number" || !Number.isFinite(input.nowMs)) return empty;
  if (!settings.enabled) return empty;

  const nowMs = input.nowMs;
  const alerts: PlannedAlert[] = [];

  const tryPush = (
    kind: AlertKind,
    key: string,
    priority: AlertPriority,
    text: string,
    cooldownMs: number,
  ): void => {
    if (!shouldFire(cooldowns[key], nowMs, cooldownMs)) return;
    alerts.push({ kind, key, priority, text, atMs: nowMs, volume: settings.volume });
    cooldowns[key] = nowMs;
  };

  // 1) 每公里播报
  if (settings.kmSplit) {
    let km = 0;
    if (typeof input.completedKm === "number" && Number.isFinite(input.completedKm) && input.completedKm >= 1) {
      km = Math.floor(input.completedKm);
    } else if (typeof input.distanceM === "number" && Number.isFinite(input.distanceM) && input.distanceM >= 1_000) {
      km = Math.floor(input.distanceM / 1_000);
    }
    const lastAnnounced =
      typeof input.lastAnnouncedKm === "number" &&
      Number.isFinite(input.lastAnnouncedKm) &&
      input.lastAnnouncedKm > 0
        ? Math.floor(input.lastAnnouncedKm)
        : 0;
    if (km >= 1 && km > lastAnnounced) {
      let text = `第 ${km} 公里完成`;
      if (
        typeof input.paceSPerKm === "number" &&
        Number.isFinite(input.paceSPerKm) &&
        input.paceSPerKm > 0
      ) {
        text += `，当前配速 ${formatPace(input.paceSPerKm)}/公里`;
      }
      tryPush("kmSplit", "kmSplit", "normal", text, ALERT_COOLDOWNS_MS.kmSplit);
    }
  }

  // 2) 心率越界
  if (settings.heartRate) {
    const bpm = input.bpm;
    const target = input.targetHeartRateBpm;
    if (
      typeof bpm === "number" &&
      Number.isFinite(bpm) &&
      bpm > 0 &&
      target !== null &&
      target !== undefined &&
      validRange(target.minBpm, target.maxBpm) &&
      target.minBpm > 0
    ) {
      const rounded = Math.round(bpm);
      if (bpm > target.maxBpm) {
        tryPush(
          "heartRate",
          "heartRate",
          "high",
          `心率偏高：当前 ${rounded}，上限 ${Math.round(target.maxBpm)}，请降低强度`,
          ALERT_COOLDOWNS_MS.heartRate,
        );
      } else if (bpm < target.minBpm) {
        tryPush(
          "heartRate",
          "heartRate",
          "normal",
          `心率偏低：当前 ${rounded}，目标下限 ${Math.round(target.minBpm)}，可适当提高强度`,
          ALERT_COOLDOWNS_MS.heartRate,
        );
      }
    }
  }

  // 3) 配速越界
  if (settings.pace) {
    const pace = input.paceSPerKm;
    const target = input.targetPaceSPerKm;
    if (
      typeof pace === "number" &&
      Number.isFinite(pace) &&
      pace > 0 &&
      target !== null &&
      target !== undefined &&
      validRange(target.minSPerKm, target.maxSPerKm) &&
      target.minSPerKm > 0
    ) {
      const range = `${formatPace(target.minSPerKm)}–${formatPace(target.maxSPerKm)}`;
      if (pace < target.minSPerKm) {
        tryPush(
          "pace",
          "pace",
          "high",
          `配速偏快：当前 ${formatPace(pace)}/公里，目标 ${range}/公里，请适当放慢`,
          ALERT_COOLDOWNS_MS.pace,
        );
      } else if (pace > target.maxSPerKm) {
        tryPush(
          "pace",
          "pace",
          "normal",
          `配速偏慢：当前 ${formatPace(pace)}/公里，目标 ${range}/公里，请适当加快`,
          ALERT_COOLDOWNS_MS.pace,
        );
      }
    }
  }

  // 4) 自动暂停 / 恢复
  if (settings.autoPause) {
    const wasPaused = input.previousAutoPaused;
    const isPaused = input.autoPaused;
    if (typeof wasPaused === "boolean" && typeof isPaused === "boolean" && wasPaused !== isPaused) {
      if (isPaused) {
        tryPush("autoPause", "autoPause", "normal", "已自动暂停", ALERT_COOLDOWNS_MS.autoPause);
      } else {
        tryPush("autoResume", "autoResume", "low", "已恢复记录，继续加油", ALERT_COOLDOWNS_MS.autoResume);
      }
    }
  }

  // 5) 步频纠偏
  if (settings.cadence) {
    const cadence = input.cadenceSpm;
    const target = input.targetCadenceSpm;
    if (
      typeof cadence === "number" &&
      Number.isFinite(cadence) &&
      cadence > 0 &&
      target !== null &&
      target !== undefined &&
      validRange(target.minSpm, target.maxSpm) &&
      target.minSpm > 0
    ) {
      const low = Math.round(target.minSpm);
      const high = Math.round(target.maxSpm);
      const current = Math.round(cadence);
      if (cadence < target.minSpm) {
        tryPush(
          "cadence",
          "cadence",
          "low",
          `步频偏低：当前 ${current}，目标 ${low}–${high} 步/分，请加快步频`,
          ALERT_COOLDOWNS_MS.cadence,
        );
      } else if (cadence > target.maxSpm) {
        tryPush(
          "cadence",
          "cadence",
          "low",
          `步频偏快：当前 ${current}，目标 ${low}–${high} 步/分，请放慢步频`,
          ALERT_COOLDOWNS_MS.cadence,
        );
      }
    }
  }

  alerts.sort((a, b) => ALERT_PRIORITY_ORDER[a.priority] - ALERT_PRIORITY_ORDER[b.priority]);
  return { alerts, cooldowns };
}

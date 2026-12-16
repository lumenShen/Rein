// 运动工具纯计算：配速/完赛时间换算、GAP、最大心率与区间、周训练量速算。
//
// 不 import `nsh`，不读时钟，不访问 DOM；可以直接被 `node --test` 加载。
// 所有导出函数对非法输入（NaN / Infinity / 负数 / 0 / null）都返回 null 或
// 空结果，不抛异常。

/** 时间字符串（`mm:ss` 或 `hh:mm:ss`）解析为总秒数；非法返回 null。 */
export function parseDuration(input: string): number | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text.length === 0 || text.length > 32) return null;
  if (!/^\d+(?::\d+){1,2}$/.test(text)) return null;
  const parts = text.split(":");
  const nums = parts.map((part) => Number(part));
  if (nums.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;

  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (nums.length === 2) {
    minutes = nums[0];
    seconds = nums[1];
  } else if (nums.length === 3) {
    hours = nums[0];
    minutes = nums[1];
    seconds = nums[2];
    // hh:mm:ss 中的分必须小于 60；mm:ss 的分允许大于 59（如 90:00 表示 90 分钟）。
    if (minutes >= 60) return null;
  } else {
    return null;
  }
  if (seconds >= 60) return null;

  const total = hours * 3_600 + minutes * 60 + seconds;
  if (!Number.isSafeInteger(total)) return null;
  return total;
}

/**
 * 秒数格式化为 `mm:ss`（不足 1 小时）或 `hh:mm:ss`（达到 1 小时）。
 * 四舍五入到整秒；非法输入返回 null。
 */
export function formatDuration(totalSeconds: number | null | undefined): string | null {
  if (typeof totalSeconds !== "number" || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return null;
  }
  const rounded = Math.round(totalSeconds);
  if (!Number.isFinite(rounded) || !Number.isSafeInteger(rounded)) return null;
  const hours = Math.floor(rounded / 3_600);
  const minutes = Math.floor((rounded % 3_600) / 60);
  const seconds = rounded % 60;
  const pad = (value: number): string => String(value).padStart(2, "0");
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/** `formatDuration` 的别名：时间格式化。 */
export function formatTime(totalSeconds: number | null | undefined): string | null {
  return formatDuration(totalSeconds);
}

/** 由目标距离（公里）与目标时间（秒）反推所需配速（秒/公里）。 */
export function paceSecondsPerKmFromTarget(
  distanceKm: number,
  targetSeconds: number,
): number | null {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return null;
  if (!Number.isFinite(targetSeconds) || targetSeconds <= 0) return null;
  const pace = Math.round(targetSeconds / distanceKm);
  return Number.isFinite(pace) && pace > 0 ? pace : null;
}

/** 由距离（公里）与配速（秒/公里）计算完赛时间（秒）。 */
export function finishSecondsFromPace(
  distanceKm: number,
  paceSPerKm: number,
): number | null {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return null;
  if (!Number.isFinite(paceSPerKm) || paceSPerKm <= 0) return null;
  const seconds = Math.round(distanceKm * paceSPerKm);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/**
 * Minetti (2002) 跑步代谢成本比值（相对平地 3.6 J/(kg·m)）。
 * 与 `src/lib/runMetrics.ts` 中的 `minettiCostFactor` 同一公式与夹取范围
 * [-0.45, +0.45]，这里独立实现以避免与 runMetrics 形成依赖/循环。
 */
export function minettiCostFactor(gradeRatio: number): number | null {
  if (!Number.isFinite(gradeRatio)) return null;
  const g = Math.max(-0.45, Math.min(0.45, gradeRatio));
  const cost =
    155.4 * g ** 5 -
    30.4 * g ** 4 -
    43.3 * g ** 3 +
    46.3 * g ** 2 +
    19.5 * g +
    3.6;
  const factor = Math.max(0.5, cost / 3.6);
  return Number.isFinite(factor) && factor > 0 ? factor : null;
}

/**
 * 坡度修正配速 GAP（秒/公里）。
 *
 * 参数 `gradePercent` 为百分比坡度（如 +5 表示上坡 5%）；与 runMetrics 的
 * `gradeAdjustedPace(pace, gradeRatio)` 口径一致（内部转成比例后走 Minetti 公式）。
 * 上坡 GAP 数值更小（等效更快），下坡适度变慢；非法输入返回 null。
 */
export function gradeAdjustedPaceForGrade(
  paceSPerKm: number,
  gradePercent: number,
): number | null {
  if (!Number.isFinite(paceSPerKm) || paceSPerKm <= 0) return null;
  if (!Number.isFinite(gradePercent)) return null;
  const factor = minettiCostFactor(gradePercent / 100);
  if (factor === null) return null;
  const gap = Math.round(paceSPerKm / factor);
  return Number.isFinite(gap) && gap > 0 ? gap : null;
}

/** 支持的最大心率估算公式。 */
export type MaxHeartRateFormula = "classic" | "tanaka";

/** 公式说明：classic = 220 - 年龄；tanaka = 208 - 0.7 × 年龄（更贴近实测）。 */
export const MAX_HEART_RATE_FORMULAS: readonly MaxHeartRateFormula[] = ["classic", "tanaka"];

/**
 * 按年龄估算最大心率（bpm，四舍五入取整）。
 *
 * - `classic`（默认）：220 - age
 * - `tanaka`：208 - 0.7 × age
 *
 * 年龄合理范围 10–100 岁；超出范围、非有限数或未知公式返回 null。
 */
export function estimateMaxHeartRate(
  age: number,
  formula: MaxHeartRateFormula = "classic",
): number | null {
  if (!Number.isFinite(age) || age < 10 || age > 100) return null;
  let value: number;
  if (formula === "classic") {
    value = 220 - age;
  } else if (formula === "tanaka") {
    value = 208 - 0.7 * age;
  } else {
    return null;
  }
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded) || rounded <= 0) return null;
  return Math.min(220, Math.max(100, rounded));
}

export type HeartRateZoneKey = "warmup" | "fatBurn" | "cardio" | "anaerobic" | "peak";

/** 一档心率区间（bpm 上下限均为闭区间）。 */
export interface HeartRateZone {
  readonly key: HeartRateZoneKey;
  readonly name: string;
  readonly lowerPercent: number;
  readonly upperPercent: number;
  readonly lowerBpm: number;
  readonly upperBpm: number;
  /** 用途提示（面向训练场景的简短说明）。 */
  readonly purpose: string;
}

interface ZoneDefinition {
  readonly key: HeartRateZoneKey;
  readonly name: string;
  readonly lowerPercent: number;
  readonly upperPercent: number;
  readonly purpose: string;
}

// 与 `src/lib/heartRate.ts` 的五档划分保持一致：<60% / 60–70% / 70–80% / 80–90% / ≥90%。
const ZONE_DEFINITIONS: readonly ZoneDefinition[] = [
  {
    key: "warmup",
    name: "热身",
    lowerPercent: 0,
    upperPercent: 60,
    purpose: "热身、恢复走或极轻松慢跑，能正常聊天",
  },
  {
    key: "fatBurn",
    name: "燃脂",
    lowerPercent: 60,
    upperPercent: 70,
    purpose: "轻松有氧、燃脂与长距离慢跑，呼吸平稳",
  },
  {
    key: "cardio",
    name: "有氧",
    lowerPercent: 70,
    upperPercent: 80,
    purpose: "有氧耐力与节奏跑，提升心肺能力",
  },
  {
    key: "anaerobic",
    name: "无氧",
    lowerPercent: 80,
    upperPercent: 90,
    purpose: "无氧耐力与间歇跑，呼吸明显加深",
  },
  {
    key: "peak",
    name: "极限",
    lowerPercent: 90,
    upperPercent: 100,
    purpose: "极限冲刺与短间歇，仅适合短时间维持",
  },
];

/**
 * 按最大心率生成 5 个心率区间（bpm 上下限闭区间）。
 * 最大心率合理范围 100–220 bpm（与 heartRate.ts 的手动范围一致），否则返回空数组。
 */
export function heartRateZones(maxHr: number): HeartRateZone[] {
  if (!Number.isFinite(maxHr) || maxHr < 100 || maxHr > 220) return [];
  const max = Math.round(maxHr);
  const zones: HeartRateZone[] = [];
  for (let i = 0; i < ZONE_DEFINITIONS.length; i += 1) {
    const def = ZONE_DEFINITIONS[i];
    const isLast = i === ZONE_DEFINITIONS.length - 1;
    const lowerBpm = Math.ceil((def.lowerPercent * max) / 100);
    const upperBpm = isLast
      ? max
      : Math.max(lowerBpm, Math.ceil((def.upperPercent * max) / 100) - 1);
    zones.push({
      key: def.key,
      name: def.name,
      lowerPercent: def.lowerPercent,
      upperPercent: def.upperPercent,
      lowerBpm,
      upperBpm,
      purpose: def.purpose,
    });
  }
  return zones;
}

/** 一次训练记录（用于周训练负荷速算）。 */
export interface TrainingLoadSession {
  /** 训练时长（分钟），必须为有限正数。 */
  readonly durationMinutes: number;
  /**
   * 强度系数（1.0 约为中等强度；轻松有氧约 0.6–0.8，高强度约 1.5–2）。
   * 缺省按 1；合法范围 0.1–3，超出会被夹取；非法（NaN/≤0）则跳过该条记录。
   */
  readonly intensityFactor?: number;
}

/** 周训练负荷速算结果（估算值，仅作训练量参考，不是医学/生理学精确负荷）。 */
export interface WeeklyLoadSummary {
  readonly sessionCount: number;
  readonly totalMinutes: number;
  /** 口径：Σ(durationMinutes × intensityFactor)，保留 1 位小数。 */
  readonly load: number;
  readonly estimated: true;
}

/**
 * 周训练负荷速算：Σ(时长分钟 × 强度系数)。
 *
 * 只是一个便于横向比较的估算口径（类似简化版 RPE 负荷），不能替代专业
 * TRIMP/TSS 计算。非法数组返回 null；数组中的非法记录会被跳过。
 */
export function weeklyLoadFromSessions(
  sessions: readonly TrainingLoadSession[] | null | undefined,
): WeeklyLoadSummary | null {
  if (!Array.isArray(sessions)) return null;
  let sessionCount = 0;
  let totalMinutes = 0;
  let load = 0;
  for (const session of sessions) {
    if (session === null || typeof session !== "object") continue;
    const duration = session.durationMinutes;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) {
      continue;
    }
    let factor = 1;
    if (session.intensityFactor !== undefined && session.intensityFactor !== null) {
      if (
        typeof session.intensityFactor !== "number" ||
        !Number.isFinite(session.intensityFactor) ||
        session.intensityFactor <= 0
      ) {
        continue;
      }
      factor = Math.min(3, Math.max(0.1, session.intensityFactor));
    }
    sessionCount += 1;
    totalMinutes += duration;
    load += duration * factor;
  }
  if (!Number.isFinite(totalMinutes) || !Number.isFinite(load)) return null;
  return {
    sessionCount,
    totalMinutes: Math.round(totalMinutes * 10) / 10,
    load: Math.round(load * 10) / 10,
    estimated: true,
  };
}

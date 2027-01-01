// 跑步页的用户偏好：设备侧存储的纯解析/序列化。不 import `nsh`，可用
// `node --test` 直测。存储可能被旧版本写过、也可能被手工改过，所以任何
// 读不懂的值都回退到默认值（自动暂停默认开启）。

/** 自动暂停开关的本地存储键。带 v1：解析规则变化时换新键。 */
export const RUN_AUTO_PAUSE_STORAGE_KEY = "rein.run.autoPause.v1";

/** 默认开启自动暂停（与旧版写死的初始值一致）。 */
export const RUN_AUTO_PAUSE_DEFAULT = true;

/** 把存储里的原始字符串解析成布尔；缺失或非法值回退默认开启。 */
export function parseRunAutoPause(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return RUN_AUTO_PAUSE_DEFAULT;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "off" || normalized === "no") {
    return false;
  }
  if (normalized === "true" || normalized === "1" || normalized === "on" || normalized === "yes") {
    return true;
  }
  return RUN_AUTO_PAUSE_DEFAULT;
}

/** 写入存储用的字符串。 */
export function serializeRunAutoPause(enabled: boolean): string {
  return enabled ? "true" : "false";
}

/** 语音提醒下五个子开关的状态。 */
export interface RunVoiceSubAlerts {
  readonly kmSplit: boolean;
  readonly pace: boolean;
  readonly heartRate: boolean;
  readonly autoPause: boolean;
  readonly cadence: boolean;
}

/** 语音提醒子开关的默认值：与旧版写死的内存初始值一致（全部开启）。 */
export const RUN_VOICE_SUB_ALERTS_DEFAULT: RunVoiceSubAlerts = {
  kmSplit: true,
  pace: true,
  heartRate: true,
  autoPause: true,
  cadence: true,
};

/** 跑步页专属工具配置（右上角设置入口）。 */
export interface RunToolConfig {
  readonly metronome: boolean;
  readonly metronomeBpm: number;
  readonly voiceAlerts: boolean;
  readonly voiceSubAlerts: RunVoiceSubAlerts;
  readonly intervalRunner: boolean;
  readonly intervalPreset: string;
  readonly trackTools: boolean;
}

export const RUN_TOOL_CONFIG_STORAGE_KEY = "rein.run.tools.v1";

export const RUN_TOOL_CONFIG_DEFAULT: RunToolConfig = {
  metronome: false,
  metronomeBpm: 180,
  voiceAlerts: false,
  voiceSubAlerts: RUN_VOICE_SUB_ALERTS_DEFAULT,
  intervalRunner: false,
  intervalPreset: "running-intervals",
  trackTools: false,
};

/** 合法的间歇预设；未知值回退默认预设。 */
export const RUN_INTERVAL_PRESETS = [
  "warmup-circuit",
  "running-intervals",
  "tabata",
  "rest-between-sets",
] as const;

/** 把存储里的 JSON 解析成跑步工具配置；坏数据逐项回退默认值。 */
export function parseRunToolConfig(raw: string | null | undefined): RunToolConfig {
  if (raw === null || raw === undefined || raw.trim() === "") return RUN_TOOL_CONFIG_DEFAULT;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return RUN_TOOL_CONFIG_DEFAULT;
  }
  if (typeof value !== "object" || value === null) return RUN_TOOL_CONFIG_DEFAULT;
  const record = value as Record<string, unknown>;
  const bool = (key: keyof RunToolConfig, fallback: boolean): boolean =>
    typeof record[key] === "boolean" ? (record[key] as boolean) : fallback;
  const rawBpm = record.metronomeBpm;
  const bpm =
    typeof rawBpm === "number" && Number.isFinite(rawBpm)
      ? Math.max(30, Math.min(240, Math.round(rawBpm)))
      : RUN_TOOL_CONFIG_DEFAULT.metronomeBpm;
  const rawPreset = record.intervalPreset;
  const preset =
    typeof rawPreset === "string" && (RUN_INTERVAL_PRESETS as readonly string[]).includes(rawPreset)
      ? rawPreset
      : RUN_TOOL_CONFIG_DEFAULT.intervalPreset;
  const rawSubAlerts = record.voiceSubAlerts;
  const subRecord =
    typeof rawSubAlerts === "object" && rawSubAlerts !== null && !Array.isArray(rawSubAlerts)
      ? (rawSubAlerts as Record<string, unknown>)
      : {};
  const subBool = (key: keyof RunVoiceSubAlerts): boolean =>
    typeof subRecord[key] === "boolean"
      ? (subRecord[key] as boolean)
      : RUN_VOICE_SUB_ALERTS_DEFAULT[key];
  return {
    metronome: bool("metronome", RUN_TOOL_CONFIG_DEFAULT.metronome),
    metronomeBpm: bpm,
    voiceAlerts: bool("voiceAlerts", RUN_TOOL_CONFIG_DEFAULT.voiceAlerts),
    voiceSubAlerts: {
      kmSplit: subBool("kmSplit"),
      pace: subBool("pace"),
      heartRate: subBool("heartRate"),
      autoPause: subBool("autoPause"),
      cadence: subBool("cadence"),
    },
    intervalRunner: bool("intervalRunner", RUN_TOOL_CONFIG_DEFAULT.intervalRunner),
    intervalPreset: preset,
    trackTools: bool("trackTools", RUN_TOOL_CONFIG_DEFAULT.trackTools),
  };
}

/** 序列化跑步工具配置（只写已知字段，保证版本可控）。 */
export function serializeRunToolConfig(config: RunToolConfig): string {
  const subValue = (key: keyof RunVoiceSubAlerts): boolean => {
    const value = config.voiceSubAlerts?.[key];
    return typeof value === "boolean" ? value : RUN_VOICE_SUB_ALERTS_DEFAULT[key];
  };
  const normalized: RunToolConfig = {
    metronome: config.metronome === true,
    metronomeBpm: Math.max(30, Math.min(240, Math.round(Number.isFinite(config.metronomeBpm) ? config.metronomeBpm : 180))),
    voiceAlerts: config.voiceAlerts === true,
    voiceSubAlerts: {
      kmSplit: subValue("kmSplit"),
      pace: subValue("pace"),
      heartRate: subValue("heartRate"),
      autoPause: subValue("autoPause"),
      cadence: subValue("cadence"),
    },
    intervalRunner: config.intervalRunner === true,
    intervalPreset: (RUN_INTERVAL_PRESETS as readonly string[]).includes(config.intervalPreset)
      ? config.intervalPreset
      : RUN_TOOL_CONFIG_DEFAULT.intervalPreset,
    trackTools: config.trackTools === true,
  };
  return JSON.stringify(normalized);
}

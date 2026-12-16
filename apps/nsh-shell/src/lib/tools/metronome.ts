// 运动节拍器纯逻辑：BPM 约束、拍号、重音、预设、点按测速与无漂移调度规划。
//
// 不 import `nsh`、不读时钟、不访问 DOM；可直接被 `node --test` 加载。
// 调度采用「整数微秒 + 绝对拍号」计算（atUs = startUs + beatIndex × intervalUs），
// 而不是每拍浮点累加 interval，因此长时间运行不会累计漂移。

export const MIN_BPM = 30;
export const MAX_BPM = 240;
export const DEFAULT_BPM = 120;
export const DEFAULT_BEATS_PER_BAR = 4;

/** 拍号：3/4 或 4/4（以每小节拍数表示）。 */
export type TimeSignature = 3 | 4;

/** 节拍器可调参数。 */
export interface MetronomeConfig {
  readonly bpm: number;
  readonly beatsPerBar: TimeSignature;
  /** 每小节第一拍是否重音。 */
  readonly accentFirst: boolean;
}

/** 节拍器状态（不可变；所有变更函数返回新对象）。 */
export interface MetronomeState extends MetronomeConfig {
  readonly running: boolean;
  /** 运行起点墙钟时间（毫秒）；第 0 拍在 `startMs` 响起。 */
  readonly startMs: number;
}

/** 时间窗内规划出的一拍。 */
export interface PlannedBeat {
  /** 该拍响起的墙钟时间（毫秒）。 */
  readonly atMs: number;
  /** 自运行起点开始的全局拍序号（0-based）。 */
  readonly beatIndex: number;
  /** 小节内拍位（0-based，0 为第一拍）。 */
  readonly beatInBar: number;
  /** 是否重音。 */
  readonly accent: boolean;
}

/** 一次调度最多返回的拍数，避免误传超大时间窗导致内存/循环失控。 */
export const MAX_PLANNED_BEATS = 4_096;

/** BPM 合法化：夹取到 [30, 240] 并保留 1 位小数；非法返回 null。 */
export function clampBpm(bpm: number): number | null {
  if (typeof bpm !== "number" || !Number.isFinite(bpm)) return null;
  const clamped = Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
  return Math.round(clamped * 10) / 10;
}

function normalizeTimeSignature(value: unknown): TimeSignature | null {
  return value === 3 || value === 4 ? value : null;
}

/** 创建节拍器初始状态（默认停止；非法选项回退到默认值）。 */
export function createMetronomeState(options?: Partial<MetronomeConfig> | null): MetronomeState {
  const opts: Partial<MetronomeConfig> =
    options !== null && options !== undefined && typeof options === "object" ? options : {};
  const bpm = clampBpm(opts.bpm ?? DEFAULT_BPM) ?? DEFAULT_BPM;
  const beatsPerBar = normalizeTimeSignature(opts.beatsPerBar) ?? DEFAULT_BEATS_PER_BAR;
  const accentFirst = typeof opts.accentFirst === "boolean" ? opts.accentFirst : true;
  return { bpm, beatsPerBar, accentFirst, running: false, startMs: 0 };
}

/** 开始运行：以 `nowMs` 为第 0 拍起点；已在运行或非法时间则原样返回。 */
export function startMetronome(state: MetronomeState, nowMs: number): MetronomeState {
  if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) return state;
  if (state.running) return state;
  return { ...state, running: true, startMs: nowMs };
}

/** 停止运行（保留参数配置）。 */
export function stopMetronome(state: MetronomeState): MetronomeState {
  if (!state.running) return state;
  return { ...state, running: false };
}

/** 设置 BPM：夹取到 30–240；运行中传入 `nowMs` 时会以当前时刻重新对齐相位。 */
export function setMetronomeBpm(
  state: MetronomeState,
  bpm: number,
  nowMs?: number,
): MetronomeState {
  const next = clampBpm(bpm);
  if (next === null) return state;
  if (next === state.bpm) return state;
  if (state.running && typeof nowMs === "number" && Number.isFinite(nowMs)) {
    return { ...state, bpm: next, startMs: nowMs };
  }
  return { ...state, bpm: next };
}

/** 设置拍号（3/4 或 4/4）；非法值原样返回。 */
export function setMetronomeTimeSignature(
  state: MetronomeState,
  beatsPerBar: number,
): MetronomeState {
  const next = normalizeTimeSignature(beatsPerBar);
  if (next === null || next === state.beatsPerBar) return state;
  return { ...state, beatsPerBar: next };
}

/** 设置首拍重音开关。 */
export function setMetronomeAccent(
  state: MetronomeState,
  accentFirst: boolean,
): MetronomeState {
  if (typeof accentFirst !== "boolean" || accentFirst === state.accentFirst) return state;
  return { ...state, accentFirst };
}

/**
 * 规划 [fromMs, toMs) 时间窗内的所有拍点（半开区间，`atMs >= startMs`）。
 *
 * - 使用整数微秒计算每拍位置，无浮点累加漂移；
 * - 未运行、非法参数或时间窗为空时返回空数组；
 * - 结果最多 `MAX_PLANNED_BEATS` 条，避免超长时间窗造成过大分配。
 */
export function planBeats(
  state: MetronomeState,
  fromMs: number,
  toMs: number,
): PlannedBeat[] {
  if (!state || typeof state !== "object") return [];
  if (state.running !== true) return [];
  const bpm = clampBpm(state.bpm);
  if (bpm === null) return [];
  const beatsPerBar = normalizeTimeSignature(state.beatsPerBar);
  if (beatsPerBar === null) return [];
  if (!Number.isFinite(state.startMs)) return [];
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return [];

  const intervalUs = Math.round(60_000_000 / bpm);
  if (!Number.isFinite(intervalUs) || intervalUs <= 0) return [];
  const startUs = Math.round(state.startMs * 1_000);
  const upperUs = Math.round(toMs * 1_000);
  if (!Number.isFinite(startUs) || !Number.isFinite(upperUs)) return [];
  if (upperUs <= startUs) return [];

  const lowerUs = Math.max(Math.round(fromMs * 1_000), startUs);
  if (lowerUs >= upperUs) return [];

  const deltaUs = lowerUs - startUs;
  let firstIndex: number;
  if (deltaUs <= 0) {
    firstIndex = 0;
  } else {
    const rem = deltaUs % intervalUs;
    firstIndex = Math.floor(deltaUs / intervalUs) + (rem === 0 ? 0 : 1);
  }
  if (!Number.isFinite(firstIndex) || firstIndex < 0) return [];

  const beats: PlannedBeat[] = [];
  const accentFirst = state.accentFirst === true;
  let index = firstIndex;
  while (beats.length < MAX_PLANNED_BEATS) {
    const atUs = startUs + index * intervalUs;
    if (!Number.isFinite(atUs) || atUs >= upperUs) break;
    const beatInBar = index % beatsPerBar;
    beats.push({
      atMs: atUs / 1_000,
      beatIndex: index,
      beatInBar,
      accent: accentFirst && beatInBar === 0,
    });
    index += 1;
  }
  return beats;
}

/**
 * 由点击时间戳（毫秒）估算 BPM。
 *
 * 合理平滑/限幅口径：
 * - 过滤非有限值并按时间排序；连续重复时间戳忽略；
 * - 取最近 8 个间隔；若其中存在 100–3000ms 的「正常间隔」，则忽略过长停顿
 *   （如暂停后继续点）和明显误触（<100ms）；
 * - 用平均间隔换算 BPM，并夹取到 [30, 240]，保留 1 位小数；
 * - 少于 2 个有效点击或无法得到正间隔时返回 null。
 */
export function tapTempo(timestampsMs: readonly number[] | null | undefined): number | null {
  if (!Array.isArray(timestampsMs)) return null;
  const taps: number[] = [];
  for (const raw of timestampsMs) {
    if (typeof raw === "number" && Number.isFinite(raw)) taps.push(raw);
  }
  if (taps.length < 2) return null;
  taps.sort((a, b) => a - b);

  const intervals: number[] = [];
  for (let i = 1; i < taps.length; i += 1) {
    const delta = taps[i] - taps[i - 1];
    if (Number.isFinite(delta) && delta > 0) intervals.push(delta);
  }
  if (intervals.length === 0) return null;

  const recent = intervals.slice(-8);
  const plausible = recent.filter((delta) => delta >= 100 && delta <= 3_000);
  const used = plausible.length > 0 ? plausible : recent;
  if (used.length === 0) return null;
  let sum = 0;
  for (const delta of used) sum += delta;
  const average = sum / used.length;
  if (!Number.isFinite(average) || average <= 0) return null;

  const bpm = clampBpm(60_000 / average);
  return bpm;
}

/** 力量训练节奏预设（如 `2-0-2`：离心 2 秒 / 底部停留 0 秒 / 向心 2 秒）。 */
export interface StrengthTempoPreset extends MetronomePreset {
  readonly kind: "strength";
  /** 原始节奏字符串，例如 `2-0-2`。 */
  readonly tempo: string;
  readonly eccentricSec: number;
  readonly pauseSec: number;
  readonly concentricSec: number;
  /** 单次动作总秒数。 */
  readonly secondsPerRep: number;
  /** 每分钟可完成次数（60 / secondsPerRep，保留 1 位小数）。 */
  readonly repsPerMinute: number;
}

/** 节拍器预设（跑步步频或力量节奏）。 */
export interface MetronomePreset {
  readonly id: string;
  readonly label: string;
  readonly kind: "running" | "strength";
  readonly bpm: number;
  readonly beatsPerBar: TimeSignature;
  readonly accentFirst: boolean;
}

/**
 * 解析力量节奏字符串 `离心-底部停留-向心`（如 `2-0-2`、`3-1-3`）。
 *
 * 映射口径（注释即约定）：
 * - 1 拍 = 1 秒，因此 BPM 固定为 60；
 * - 拍号固定 4/4（每 4 秒一个首拍重音），便于数秒；
 * - 各段秒数之和即单次动作秒数（`secondsPerRep`），并给出 `repsPerMinute`；
 * - 非法格式（负数、非数字、全 0、段数不为 3）返回 null。
 */
export function parseStrengthTempo(tempo: string): StrengthTempoPreset | null {
  if (typeof tempo !== "string") return null;
  const text = tempo.trim();
  if (!/^\d+(?:\.\d+)?-\d+(?:\.\d+)?-\d+(?:\.\d+)?$/.test(text)) return null;
  const parts = text.split("-").map((part) => Number(part));
  if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value) || value < 0 || value > 60)) {
    return null;
  }
  const [eccentricSec, pauseSec, concentricSec] = parts;
  const secondsPerRep = eccentricSec + pauseSec + concentricSec;
  if (!Number.isFinite(secondsPerRep) || secondsPerRep <= 0) return null;
  return {
    id: `strength-${text}`,
    label: `力量节奏 ${text}`,
    kind: "strength",
    tempo: text,
    bpm: 60,
    beatsPerBar: 4,
    accentFirst: true,
    eccentricSec,
    pauseSec,
    concentricSec,
    secondsPerRep: Math.round(secondsPerRep * 10) / 10,
    repsPerMinute: Math.round((60 / secondsPerRep) * 10) / 10,
  };
}

/** 跑步步频预设：160 / 170 / 180 / 190 步/分（每拍对应一步，4/4 计小节）。 */
export const RUNNING_CADENCE_PRESETS: readonly MetronomePreset[] = [
  { id: "cadence-160", label: "慢跑 160", kind: "running", bpm: 160, beatsPerBar: 4, accentFirst: true },
  { id: "cadence-170", label: "轻松跑 170", kind: "running", bpm: 170, beatsPerBar: 4, accentFirst: true },
  { id: "cadence-180", label: "标准步频 180", kind: "running", bpm: 180, beatsPerBar: 4, accentFirst: true },
  { id: "cadence-190", label: "快步频 190", kind: "running", bpm: 190, beatsPerBar: 4, accentFirst: true },
];

/** 力量节奏预设（2-0-2 与 3-1-3）。 */
export const STRENGTH_TEMPO_PRESETS: readonly StrengthTempoPreset[] = ["2-0-2", "3-1-3"]
  .map((tempo) => parseStrengthTempo(tempo))
  .filter((preset): preset is StrengthTempoPreset => preset !== null);

/** 由预设生成停止状态的节拍器配置。 */
export function createMetronomeStateFromPreset(preset: MetronomePreset): MetronomeState {
  return createMetronomeState({
    bpm: preset.bpm,
    beatsPerBar: preset.beatsPerBar,
    accentFirst: preset.accentFirst,
  });
}

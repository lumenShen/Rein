// 心率：样本、区间、摘要与折线图几何。
//
// 这个文件只做纯计算，不碰 `nsh`、不读时钟、不发请求——因此可以直接被
// `node --test` 加载（见 `tests/heart-rate.test.mjs`）。渲染在
// `src/components/HeartRateChart.tsx`，落盘在 `src/lib/heartRateRecorder.ts`。
//
// 口径与 Rust 领域层 `crates/domain/src/heart_rate.rs` 必须一致：
// - 五档区间：<60% / 60–70% / 70–80% / 80–90% / ≥90% 最大心率，下界闭区间；
// - 平均心率是**时间加权**平均，断档（相邻样本 > 5 秒）不计入任何区间；
// - 同一毫秒的重复样本只留最后一条；接触丢失的样本是「屏障」，前后时间都不计时。
//
// 这不是重复实现：Rust 是权威口径，壳侧在原生桥接层接入前按同一套规则先算，
// 接上之后摘要改由宿主返回、这里只保留展示用的下采样与几何。两边都有测试，
// 任何一侧改口径都必须同时改另一侧与 `docs/design/heart-rate.md`。

/** 可信心率下限（次/分）。低于它通常是「没接触皮肤」报的 0。 */
export const MIN_BPM = 25;

/** 可信心率上限（次/分）。 */
export const MAX_BPM = 250;

/** 相邻样本超过这个间隔就是断档（毫秒）。 */
export const MAX_SAMPLE_GAP_MS = 5_000;

/** 没有配置最大心率时使用的估算值（220 − 30）。 */
export const DEFAULT_MAX_HR_BPM = 190;

/** 手动最大心率的可信范围。 */
export const MIN_MAX_HR_BPM = 100;

/** 手动最大心率的可信范围。 */
export const MAX_MAX_HR_BPM = 220;

/** 一次记录最多保留的样本数（120 小时 × 1 Hz）。 */
export const MAX_SAMPLES = 432_000;

/** 落盘序列的版本号。改字段必须升版本，不能偷偷加。 */
export const WIRE_VERSION = 1;

/** 一个心率样本（UTC 毫秒 + 次/分）。 */
export interface HeartRateSample {
  readonly atMs: number;
  readonly bpm: number;
  /** 皮肤接触：`undefined` 表示设备没有上报这一项。 */
  readonly contact?: boolean;
  /** 最近一个 RR 间期（毫秒），只保留、不参与统计。 */
  readonly rrMs?: number;
}

/** 最大心率的来源：用户手填、按年龄估算、还是默认值。 */
export type MaxHrSource = "manual" | "age" | "default";

/** 最大心率配置。 */
export interface MaxHrConfig {
  readonly kind: "manual" | "age" | "default";
  /** `manual` 时使用。 */
  readonly bpm?: number;
  /** `age` 时使用。 */
  readonly age?: number;
}

/** 解析后的最大心率与来源。 */
export interface MaxHrValue {
  readonly bpm: number;
  readonly source: MaxHrSource;
}

/** 一次训练的心率摘要。字段与 Rust `HeartRateSummary` 一一对应。 */
export interface HeartRateSummary {
  readonly sampleCount: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly minBpm: number;
  readonly maxBpm: number;
  readonly avgBpm: number;
  readonly maxHrBpm: number;
  readonly maxHrSource: MaxHrSource;
  /** 五档区间的秒数，下标同 `ZONES`。 */
  readonly zoneSeconds: readonly [number, number, number, number, number];
  /** 断档秒数（含接触丢失造成的中断）。 */
  readonly gapSeconds: number;
  /** 设备明确报告「没有接触」的样本数。 */
  readonly contactLostSamples: number;
}

/** 一档训练强度。 */
export interface HeartRateZoneMeta {
  readonly key: "warmup" | "fatBurn" | "cardio" | "anaerobic" | "peak";
  readonly label: string;
  /** 下界（最大心率的百分比，含）。 */
  readonly lowerPercent: number;
  /** 上界（不含；极限档为 100）。 */
  readonly upperPercent: number;
  /** 界面上直接显示的区间文案。 */
  readonly range: string;
}

/**
 * 五档，按强度升序。下标就是 `zoneSeconds` 的下标。
 *
 * 与 v2 的心率卡一致；颜色不在这里，避免领域逻辑依赖主题。
 */
export const ZONES: readonly HeartRateZoneMeta[] = [
  { key: "warmup", label: "热身", lowerPercent: 0, upperPercent: 60, range: "< 60%" },
  { key: "fatBurn", label: "燃脂", lowerPercent: 60, upperPercent: 70, range: "60–70%" },
  { key: "cardio", label: "有氧", lowerPercent: 70, upperPercent: 80, range: "70–80%" },
  { key: "anaerobic", label: "无氧", lowerPercent: 80, upperPercent: 90, range: "80–90%" },
  { key: "peak", label: "极限", lowerPercent: 90, upperPercent: 100, range: "≥ 90%" },
];

/** 按年龄估算最大心率；10–100 岁之外不估算（多半是填错了）。 */
export function maxHrForAge(age: number): number | null {
  if (!Number.isInteger(age) || age < 10 || age > 100) {
    return null;
  }
  return Math.min(MAX_MAX_HR_BPM, Math.max(MIN_MAX_HR_BPM, 220 - age));
}

/** 解析最大心率配置，得到实际使用的分母与来源。 */
export function resolveMaxHr(config: MaxHrConfig = { kind: "default" }): MaxHrValue {
  if (
    config.kind === "manual" &&
    typeof config.bpm === "number" &&
    Number.isFinite(config.bpm)
  ) {
    const bpm = Math.min(MAX_MAX_HR_BPM, Math.max(MIN_MAX_HR_BPM, Math.round(config.bpm)));
    return { bpm, source: "manual" };
  }
  if (config.kind === "age" && typeof config.age === "number") {
    const bpm = maxHrForAge(config.age);
    if (bpm !== null) {
      return { bpm, source: "age" };
    }
  }
  return { bpm: DEFAULT_MAX_HR_BPM, source: "default" };
}

/** 读数落在哪一档。下界闭区间：最大心率 200 时 120 bpm 算燃脂。 */
export function zoneIndexFor(bpm: number, maxHrBpm: number): number {
  const max = Math.min(MAX_MAX_HR_BPM, Math.max(MIN_MAX_HR_BPM, Math.round(maxHrBpm)));
  const percent = Math.min(100, Math.floor((bpm * 100) / max));
  for (let index = ZONES.length - 1; index >= 0; index -= 1) {
    if (percent >= ZONES[index]!.lowerPercent) {
      return index;
    }
  }
  return 0;
}

/** 一档区间的 bpm 下界（含）。 */
export function zoneLowerBpm(zoneIndex: number, maxHrBpm: number): number {
  const zone = ZONES[Math.max(0, Math.min(ZONES.length - 1, zoneIndex))]!;
  const max = Math.min(MAX_MAX_HR_BPM, Math.max(MIN_MAX_HR_BPM, Math.round(maxHrBpm)));
  return Math.ceil((zone.lowerPercent * max) / 100);
}

/** 这一条样本能不能参与统计。 */
export function isMeasurable(sample: HeartRateSample): boolean {
  return (
    Number.isFinite(sample.atMs) &&
    sample.atMs > 0 &&
    Number.isFinite(sample.bpm) &&
    sample.bpm >= MIN_BPM &&
    sample.bpm <= MAX_BPM &&
    sample.contact !== false
  );
}

/** 秒数四舍五入（与 Rust 的 `millis_to_seconds` 一致）。 */
function millisToSeconds(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) {
    return 0;
  }
  return Math.round(ms / 1_000);
}

/**
 * 从样本算摘要；没有可测样本时返回 `null`。
 *
 * 输入可以乱序：设备时钟回跳、同一帧被解析两次都真实发生过。排序、去重、
 * 接触屏障都在这里处理，调用方不需要自己维护「最后一条是什么时候」。
 */
export function summarize(
  samples: readonly HeartRateSample[],
  maxHr: MaxHrConfig = { kind: "default" },
): HeartRateSummary | null {
  const ordered = samples
    .filter(
      (sample) =>
        Number.isFinite(sample.atMs) &&
        sample.atMs > 0 &&
        Number.isFinite(sample.bpm) &&
        sample.bpm >= MIN_BPM &&
        sample.bpm <= MAX_BPM,
    )
    .slice()
    .sort((left, right) => left.atMs - right.atMs);

  // 同一毫秒保留最后一条：它通常是最新解析出来的那条。
  const deduped: HeartRateSample[] = [];
  for (const sample of ordered) {
    const last = deduped[deduped.length - 1];
    if (last !== undefined && last.atMs === sample.atMs) {
      deduped[deduped.length - 1] = sample;
    } else {
      deduped.push(sample);
    }
  }

  const measurable = deduped.filter(isMeasurable);
  if (measurable.length === 0) {
    return null;
  }

  const resolved = resolveMaxHr(maxHr);
  const zoneMs = [0, 0, 0, 0, 0];
  let gapMs = 0;
  let trackedMs = 0;
  let weightedBpm = 0;

  for (let index = 1; index < deduped.length; index += 1) {
    const previous = deduped[index - 1]!;
    const next = deduped[index]!;
    const delta = next.atMs - previous.atMs;
    if (delta <= 0) {
      continue;
    }
    // 接触丢失的样本是屏障：它前后的时间都不属于任何区间。
    if (delta > MAX_SAMPLE_GAP_MS || !isMeasurable(previous) || !isMeasurable(next)) {
      gapMs += delta;
      continue;
    }
    trackedMs += delta;
    weightedBpm += previous.bpm * delta;
    const zone = zoneIndexFor(previous.bpm, resolved.bpm);
    zoneMs[zone] = (zoneMs[zone] ?? 0) + delta;
  }

  // 逐条扫描而不是 `Math.min(...bpms)`：一次 120 小时的记录有几十万条，
  // 展开成参数会直接爆栈（V8 的参数上限约 6 万）。
  let minBpm = MAX_BPM;
  let maxBpm = MIN_BPM;
  let bpmSum = 0;
  for (const sample of measurable) {
    minBpm = Math.min(minBpm, sample.bpm);
    maxBpm = Math.max(maxBpm, sample.bpm);
    bpmSum += sample.bpm;
  }
  const avgBpm =
    trackedMs === 0
      ? Math.round(bpmSum / measurable.length)
      : Math.round(weightedBpm / trackedMs);

  const first = measurable[0]!;
  const last = measurable[measurable.length - 1]!;
  return {
    sampleCount: measurable.length,
    startedAtMs: first.atMs,
    endedAtMs: last.atMs,
    minBpm,
    maxBpm,
    avgBpm: Math.min(MAX_BPM, Math.max(MIN_BPM, avgBpm)),
    maxHrBpm: resolved.bpm,
    maxHrSource: resolved.source,
    zoneSeconds: [
      millisToSeconds(zoneMs[0]!),
      millisToSeconds(zoneMs[1]!),
      millisToSeconds(zoneMs[2]!),
      millisToSeconds(zoneMs[3]!),
      millisToSeconds(zoneMs[4]!),
    ] as const,
    gapSeconds: millisToSeconds(gapMs),
    contactLostSamples: deduped.filter((sample) => sample.contact === false).length,
  };
}

/** 计入统计的总秒数（五档之和）。 */
export function trackedSeconds(summary: HeartRateSummary): number {
  return summary.zoneSeconds.reduce((sum, seconds) => sum + seconds, 0);
}

/**
 * 编码成落盘字符串。
 *
 * 形状与 Rust `encode_samples` 相同：`{"v":1,"t":<首条时间>,"s":[[dt_ms,bpm],…]}`。
 * 1 Hz、90 分钟约 5 400 条，把时间戳写成增量可以让体积减半。
 *
 * @throws RangeError 空序列、越界读数、时间倒流。
 */
export function encodeSamples(samples: readonly HeartRateSample[]): string {
  if (samples.length === 0) {
    throw new RangeError("心率序列为空");
  }
  if (samples.length > MAX_SAMPLES) {
    throw new RangeError(`心率序列过长：${samples.length} > ${MAX_SAMPLES}`);
  }
  const rows: [number, number][] = [];
  let previous = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index]!;
    if (!Number.isInteger(sample.atMs) || sample.atMs <= 0) {
      throw new RangeError(`心率样本时间戳无效：${sample.atMs}`);
    }
    if (!Number.isInteger(sample.bpm) || sample.bpm < MIN_BPM || sample.bpm > MAX_BPM) {
      throw new RangeError(`心率 ${sample.bpm} 超出可信范围`);
    }
    if (index > 0 && sample.atMs <= previous) {
      throw new RangeError(`心率样本未按时间递增：${previous} 之后出现了 ${sample.atMs}`);
    }
    rows.push([index === 0 ? 0 : sample.atMs - previous, sample.bpm]);
    previous = sample.atMs;
  }
  return JSON.stringify({ v: WIRE_VERSION, t: samples[0]!.atMs, s: rows });
}

/**
 * 解码落盘字符串。解码出的样本不含 `contact` / `rrMs`（落盘格式刻意不存）。
 *
 * @throws RangeError 形状不对、版本不认识、时间差为负、心率越界。
 */
export function decodeSamples(encoded: string): HeartRateSample[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(encoded);
  } catch {
    throw new RangeError("心率序列不是合法 JSON");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new RangeError("心率序列不是对象");
  }
  const wire = parsed as { v?: unknown; t?: unknown; s?: unknown };
  if (wire.v !== WIRE_VERSION) {
    throw new RangeError(`心率序列版本 ${String(wire.v)} 不受支持`);
  }
  if (typeof wire.t !== "number" || !Number.isInteger(wire.t) || wire.t <= 0) {
    throw new RangeError("心率序列缺少首条时间戳");
  }
  if (!Array.isArray(wire.s) || wire.s.length === 0) {
    throw new RangeError("心率序列为空");
  }
  if (wire.s.length > MAX_SAMPLES) {
    throw new RangeError(`心率序列过长：${wire.s.length} > ${MAX_SAMPLES}`);
  }
  let at = wire.t;
  const samples: HeartRateSample[] = [];
  wire.s.forEach((row: unknown, index: number) => {
    if (!Array.isArray(row) || row.length !== 2) {
      throw new RangeError("心率序列的行必须是 [dt,bpm]");
    }
    const delta = row[0] as unknown;
    const bpm = row[1] as unknown;
    if (typeof delta !== "number" || !Number.isInteger(delta) || delta < 0) {
      throw new RangeError("心率序列的时间差必须是非负整数");
    }
    if (index === 0 && delta !== 0) {
      throw new RangeError("心率序列的首条时间差必须是 0（t 就是首条时间）");
    }
    if (index > 0 && delta === 0) {
      throw new RangeError("心率序列出现重复时间戳");
    }
    if (typeof bpm !== "number" || !Number.isInteger(bpm) || bpm < MIN_BPM || bpm > MAX_BPM) {
      throw new RangeError(`心率 ${String(bpm)} 超出可信范围`);
    }
    at += delta;
    samples.push({ atMs: at, bpm });
  });
  return samples;
}

/** 按断档切成连续的几段；每段用于画一条独立的折线。 */
export function splitRuns(
  samples: readonly HeartRateSample[],
  gapMs: number = MAX_SAMPLE_GAP_MS,
): HeartRateSample[][] {
  const ordered = samples
    .filter((sample) => Number.isFinite(sample.atMs) && sample.atMs > 0)
    .slice()
    .sort((left, right) => left.atMs - right.atMs);
  const runs: HeartRateSample[][] = [];
  let run: HeartRateSample[] = [];
  let lastAt = Number.NEGATIVE_INFINITY;
  let lastMeasurable = true;
  for (const sample of ordered) {
    const measurable = isMeasurable(sample);
    if (run.length > 0) {
      const broken = !measurable || !lastMeasurable || sample.atMs - lastAt > gapMs;
      if (broken) {
        runs.push(run);
        run = [];
      }
    }
    if (measurable) {
      run.push(sample);
      lastAt = sample.atMs;
    }
    lastMeasurable = measurable;
  }
  if (run.length > 0) {
    runs.push(run);
  }
  return runs;
}

/** 折线图的内边距（pt）。 */
export interface ChartPadding {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

/** 折线图上的一个点：平均值连成线，最小/最大值画成竖条（保留尖峰）。 */
export interface ChartPoint {
  readonly atMs: number;
  readonly x: number;
  readonly y: number;
  readonly minY: number;
  readonly maxY: number;
  readonly bpm: number;
  readonly minBpm: number;
  readonly maxBpm: number;
}

/** 一条连续折线：`points` 的下标。 */
export type ChartRun = readonly number[];

/** 折线图的全部几何，渲染层只负责按它画。 */
export interface ChartGeometry {
  readonly points: readonly ChartPoint[];
  readonly runs: readonly ChartRun[];
  readonly domain: readonly [number, number];
  readonly minBpm: number;
  readonly maxBpm: number;
  readonly yTicks: readonly { readonly bpm: number; readonly y: number }[];
  readonly xTicks: readonly { readonly atMs: number; readonly x: number; readonly label: string }[];
  readonly zoneBands: readonly { readonly zone: number; readonly y0: number; readonly y1: number }[];
  readonly plot: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
}

/** 默认内边距：左边留给 bpm 刻度，下边留给时间。 */
export const DEFAULT_CHART_PADDING: ChartPadding = { top: 10, right: 8, bottom: 18, left: 34 };

/** 把毫秒格式化成 `HH:mm`（本地时区）。 */
export function formatClock(atMs: number): string {
  const date = new Date(atMs);
  const hours = `${date.getHours()}`.padStart(2, "0");
  const minutes = `${date.getMinutes()}`.padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** 秒数格式化：`12:34` / `1:02:03`。 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const rest = total % 60;
  if (hours > 0) {
    return `${hours}:${`${minutes}`.padStart(2, "0")}:${`${rest}`.padStart(2, "0")}`;
  }
  return `${minutes}:${`${rest}`.padStart(2, "0")}`;
}

/**
 * 计算折线图几何。
 *
 * - **按时间分桶**，不是按样本数：设备在休息时暂停上报，按样本分桶会把休息
 *   拉成和训练一样宽；
 * - 每个桶保留最小/最大，冲刺的尖峰不会被平均掉；
 * - 跨断档、跨接触丢失不连线（两条独立折线），不虚构中间那一段；
 * - y 轴范围至少覆盖 55%–90% 最大心率，这样「今天整体偏低」看得出来，
 *   而不是让一条 60→65 的曲线被拉满整屏。
 */
export function chartGeometry(
  samples: readonly HeartRateSample[],
  size: { readonly width: number; readonly height: number },
  maxHrBpm: number = DEFAULT_MAX_HR_BPM,
  options: {
    readonly padding?: ChartPadding;
    readonly gapMs?: number;
    readonly maxPoints?: number;
  } = {},
): ChartGeometry {
  const padding = options.padding ?? DEFAULT_CHART_PADDING;
  const gapMs = options.gapMs ?? MAX_SAMPLE_GAP_MS;
  const width = Math.max(0, size.width - padding.left - padding.right);
  const height = Math.max(0, size.height - padding.top - padding.bottom);
  const plot = { left: padding.left, top: padding.top, width, height };
  const maxHr = Math.min(MAX_MAX_HR_BPM, Math.max(MIN_MAX_HR_BPM, Math.round(maxHrBpm)));

  const orderedAll = samples
    .filter((sample) => Number.isFinite(sample.atMs) && sample.atMs > 0)
    .slice()
    .sort((left, right) => left.atMs - right.atMs);
  const measurable = orderedAll.filter(isMeasurable);
  if (measurable.length === 0 || width <= 0 || height <= 0) {
    return {
      points: [],
      runs: [],
      domain: [Math.round(maxHr * 0.55), Math.round(maxHr * 0.95)],
      minBpm: 0,
      maxBpm: 0,
      yTicks: [],
      xTicks: [],
      zoneBands: [],
      plot,
    };
  }

  const firstAt = measurable[0]!.atMs;
  const lastAt = measurable[measurable.length - 1]!.atMs;
  const span = Math.max(1, lastAt - firstAt);
  const maxPoints = Math.max(1, Math.min(240, options.maxPoints ?? Math.floor(width / 3)));
  // 按时间分桶，不按样本数：休息时设备暂停上报，按样本数分桶会把休息
  // 拉成和训练一样宽，图上看起来「一直在动」。
  const bucketMs = Math.max(1, Math.ceil(span / maxPoints));

  let dataMin = MAX_BPM;
  let dataMax = MIN_BPM;
  for (const sample of measurable) {
    dataMin = Math.min(dataMin, sample.bpm);
    dataMax = Math.max(dataMax, sample.bpm);
  }

  // y 轴：至少覆盖 55%–90% 最大心率，并留 10 bpm 的呼吸空间。
  const lowRaw = Math.min(dataMin - 8, Math.floor((maxHr * 0.55) / 10) * 10);
  const highRaw = Math.max(dataMax + 8, Math.ceil((maxHr * 0.9) / 10) * 10);
  const domainLow = Math.max(30, Math.floor(lowRaw / 10) * 10);
  let domainHigh = Math.ceil(highRaw / 10) * 10;
  if (domainHigh - domainLow < 30) {
    domainHigh = domainLow + 30;
  }
  const toY = (bpm: number): number =>
    plot.top + ((domainHigh - bpm) / (domainHigh - domainLow)) * plot.height;
  const toX = (atMs: number): number =>
    plot.left + (span <= 1 ? 0.5 : (atMs - firstAt) / span) * plot.width;

  // 逐条扫描原始序列：断档或接触丢失之后的第一条可测样本，标记为新折线的起点。
  const buckets = new Map<
    number,
    { atMs: number; bpms: number[]; breakBefore: boolean }
  >();
  let lastMeasurableAt = Number.NEGATIVE_INFINITY;
  let pendingBarrier = false;
  for (const sample of orderedAll) {
    if (!isMeasurable(sample)) {
      pendingBarrier = true;
      continue;
    }
    const breakBefore =
      pendingBarrier ||
      (lastMeasurableAt > Number.NEGATIVE_INFINITY && sample.atMs - lastMeasurableAt > gapMs);
    pendingBarrier = false;
    lastMeasurableAt = sample.atMs;
    const index = Math.floor((sample.atMs - firstAt) / bucketMs);
    const bucket = buckets.get(index);
    if (bucket === undefined) {
      buckets.set(index, { atMs: sample.atMs, bpms: [sample.bpm], breakBefore });
    } else {
      bucket.bpms.push(sample.bpm);
      bucket.breakBefore = bucket.breakBefore || breakBefore;
    }
  }

  const points: ChartPoint[] = [];
  const runs: number[][] = [];
  let currentRun: number[] = [];
  for (const [, bucket] of [...buckets.entries()].sort((left, right) => left[0] - right[0])) {
    const bpms = bucket.bpms;
    const minBpm = Math.min(...bpms);
    const maxBpm = Math.max(...bpms);
    const avgBpm = Math.round(bpms.reduce((sum, value) => sum + value, 0) / bpms.length);
    const atMs = bucket.atMs;
    if (bucket.breakBefore && currentRun.length > 0) {
      runs.push(currentRun);
      currentRun = [];
    }
    currentRun.push(points.length);
    points.push({
      atMs,
      x: toX(atMs),
      y: toY(avgBpm),
      minY: toY(maxBpm),
      maxY: toY(minBpm),
      bpm: avgBpm,
      minBpm,
      maxBpm,
    });
  }
  if (currentRun.length > 0) {
    runs.push(currentRun);
  }

  const step = domainHigh - domainLow <= 60 ? 10 : 20;
  const yTicks: { bpm: number; y: number }[] = [];
  for (let bpm = Math.ceil(domainLow / step) * step; bpm <= domainHigh; bpm += step) {
    yTicks.push({ bpm, y: toY(bpm) });
  }

  const xTicks: { atMs: number; x: number; label: string }[] = [];
  const tickCount = width < 220 ? 2 : 3;
  for (let index = 0; index < tickCount; index += 1) {
    const ratio = index / (tickCount - 1);
    const atMs = Math.round(firstAt + span * ratio);
    xTicks.push({ atMs, x: toX(atMs), label: formatClock(atMs) });
  }

  const zoneBands: { zone: number; y0: number; y1: number }[] = [];
  for (let zone = 0; zone < ZONES.length; zone += 1) {
    const lower = zoneLowerBpm(zone, maxHr);
    const upper =
      zone === ZONES.length - 1 ? domainHigh + 20 : zoneLowerBpm(zone + 1, maxHr);
    const y0 = toY(Math.min(domainHigh, upper));
    const y1 = toY(Math.max(domainLow, lower));
    if (y1 > y0) {
      zoneBands.push({ zone, y0, y1 });
    }
  }

  return {
    points,
    runs,
    domain: [domainLow, domainHigh],
    minBpm: dataMin,
    maxBpm: dataMax,
    yTicks,
    xTicks,
    zoneBands,
    plot,
  };
}

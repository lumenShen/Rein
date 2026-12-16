// 心率记录的本地落盘。
//
// 为什么落盘（而不是只放在内存里）：
// 1. 训练中途切后台、锁屏、进程被回收，样本已经写进设备存储，不必重连重练；
// 2. 折线图要能回看「上一次、上上次」训练，只在内存里的数据过了这一场就没了；
// 3. 心率是敏感数据，默认只留在本机（`Storage`，最多 5 MB），摘要才随训练
//    结果进服务端——这是 `docs/design/heart-rate.md` §6 的明确取舍。
//
// 存储布局（键名带 `v1`，改格式时换前缀而不是猜旧数据）：
//
// ```text
// rein.hr.v1.index               { v, sessions: [SessionMeta] }   最近 N 次的摘要
// rein.hr.v1.active              { v, meta }                      正在记录的那一次
// rein.hr.v1.session.<id>        "<wire JSON>"                    压缩样本（见 heartRate.ts）
// ```
//
// 一次 90 分钟、1 Hz 的训练约 5 400 条样本，压缩后约 40 KB；默认保留 30 次，
// 总量约 1.2 MB，在 `Storage` 的 5 MB 上限内。超了就丢最旧的，不静默丢当前。

import type {
  BleHeartRateBridge,
  BleHeartRateStatusDto,
  BleHeartRateDeviceDto,
} from "../host/ble";
import { normalizeStatus, toHeartRateSample } from "../host/ble";
import {
  MAX_SAMPLES,
  decodeSamples,
  encodeSamples,
  resolveMaxHr,
  summarize,
  type HeartRateSample,
  type HeartRateSummary,
  type MaxHrConfig,
} from "./heartRate";

/** `Storage` 的子集；测试用一个内存实现即可。 */
export interface KeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  keys(): Promise<readonly string[]>;
}

/** 一次已保存的心率记录（不含样本）。 */
export interface HeartRateSessionMeta {
  readonly id: string;
  readonly deviceId: string;
  readonly deviceName: string | null;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly savedAtMs: number;
  readonly summary: HeartRateSummary;
  /** 关联的日程条目；训练结果还没落库时为 null。 */
  readonly workoutItemId: string | null;
}

/** 一次读取的结果。 */
export interface HeartRateSessionDetail {
  readonly meta: HeartRateSessionMeta;
  readonly samples: readonly HeartRateSample[];
}

/** 记录的当前状态，供界面显示。 */
export interface RecorderStatus {
  readonly bridge: BleHeartRateStatusDto;
  /** 正在记录（已经 setActive）。 */
  readonly recording: boolean;
  /** 本场样本数。 */
  readonly sampleCount: number;
  /** 落盘失败时的可读原因；成功时为 null。 */
  readonly storageError: string | null;
}

/** 默认保留的次数。 */
export const DEFAULT_MAX_SESSIONS = 30;

/** 默认落盘间隔（毫秒）。
 *
 * 为什么不是 1 秒：`Storage` 在设备上是一整张 `storage.json`，每次写入都会
 * 序列化整张表（30 场样本约 1.2 MB）。每秒写一次等于每分钟重写几十 MB，
 * 在手机上是白耗电。15 秒一次的代价是崩溃最多丢 15 秒样本——而进程被杀时
 * 训练本身也没了，这 15 秒并不比训练结果更可惜。
 */
export const DEFAULT_FLUSH_INTERVAL_MS = 15_000;

/** 索引键。 */
export const INDEX_KEY = "rein.hr.v1.index";

/** 「正在记录」键。 */
export const ACTIVE_KEY = "rein.hr.v1.active";

/** 单场样本键。 */
export function sessionKey(id: string): string {
  return `rein.hr.v1.session.${id}`;
}

interface IndexDoc {
  readonly v: 1;
  readonly sessions: readonly HeartRateSessionMeta[];
}

interface ActiveDoc {
  readonly v: 1;
  readonly meta: HeartRateSessionMeta;
}

/** 生成 `hrs_<uuid>`；测试可注入自己的工厂。 */
export function defaultSessionId(): string {
  const cryptoLike = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoLike?.randomUUID === "function") {
    return `hrs_${cryptoLike.randomUUID()}`;
  }
  // 没有 randomUUID 的宿主（老运行时）也要能记：手写一个 v4 形状的 UUID。
  const hex = "0123456789abcdef";
  let out = "";
  for (let index = 0; index < 36; index += 1) {
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      out += "-";
    } else if (index === 14) {
      out += "4";
    } else if (index === 19) {
      out += hex[8 + Math.floor(Math.random() * 4)];
    } else {
      out += hex[Math.floor(Math.random() * 16)];
    }
  }
  return `hrs_${out}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseMeta(value: unknown): HeartRateSessionMeta | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.id !== "string" ||
    typeof value.deviceId !== "string" ||
    typeof value.startedAtMs !== "number" ||
    typeof value.endedAtMs !== "number" ||
    typeof value.savedAtMs !== "number" ||
    !isRecord(value.summary)
  ) {
    return null;
  }
  const summary = value.summary as unknown as HeartRateSummary;
  if (
    typeof summary.avgBpm !== "number" ||
    typeof summary.maxBpm !== "number" ||
    !Array.isArray(summary.zoneSeconds)
  ) {
    return null;
  }
  return {
    id: value.id,
    deviceId: value.deviceId,
    deviceName: typeof value.deviceName === "string" ? value.deviceName : null,
    startedAtMs: value.startedAtMs,
    endedAtMs: value.endedAtMs,
    savedAtMs: value.savedAtMs,
    summary,
    workoutItemId: typeof value.workoutItemId === "string" ? value.workoutItemId : null,
  };
}

function parseIndex(raw: string | null): HeartRateSessionMeta[] {
  if (raw === null) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.sessions)) {
      return [];
    }
    return parsed.sessions
      .map(parseMeta)
      .filter((meta): meta is HeartRateSessionMeta => meta !== null);
  } catch {
    // 索引坏了不阻断记录：宁可列出空历史，也不能让一场新训练写不进去。
    return [];
  }
}

/**
 * 把样本追加进序列。
 *
 * 与 Rust `HeartRateRecording::push` 同一套规则：同一毫秒替换、更早的丢弃、
 * 超过上限丢弃。返回是否真的写入了。
 */
export function appendSample(samples: HeartRateSample[], sample: HeartRateSample): boolean {
  if (!Number.isFinite(sample.atMs) || sample.atMs <= 0) {
    return false;
  }
  const last = samples[samples.length - 1];
  if (last !== undefined) {
    if (sample.atMs < last.atMs) {
      return false;
    }
    if (sample.atMs === last.atMs) {
      samples[samples.length - 1] = sample;
      return true;
    }
  }
  if (samples.length >= MAX_SAMPLES) {
    return false;
  }
  samples.push(sample);
  return true;
}

/** 一次记录的累加器 + 落盘。 */
export class HeartRateRecorder {
  private readonly bridge: BleHeartRateBridge | null;
  private readonly storage: KeyValueStore | null;
  private readonly now: () => number;
  private readonly flushIntervalMs: number;
  private readonly maxSessions: number;
  private readonly idFactory: () => string;
  private maxHr: MaxHrConfig;
  private samples: HeartRateSample[] = [];
  private activeMeta: HeartRateSessionMeta | null = null;
  private lastFlushAtMs = 0;
  private lastFlushCount = 0;
  private storageError: string | null = null;
  private bridgeError: string | null = null;

  constructor(options: {
    readonly bridge: BleHeartRateBridge | null;
    readonly storage: KeyValueStore | null;
    readonly maxHr?: MaxHrConfig;
    readonly now?: () => number;
    readonly flushIntervalMs?: number;
    readonly maxSessions?: number;
    readonly idFactory?: () => string;
  }) {
    this.bridge = options.bridge;
    this.storage = options.storage;
    this.maxHr = options.maxHr ?? { kind: "default" };
    this.now = options.now ?? (() => Date.now());
    this.flushIntervalMs = Math.max(500, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
    this.maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_SESSIONS);
    this.idFactory = options.idFactory ?? defaultSessionId;
  }

  /** 桥接层是否可用。 */
  get available(): boolean {
    return this.bridge !== null;
  }

  /** 是否正在记录。 */
  get recording(): boolean {
    return this.activeMeta !== null;
  }

  /** 当前设备。 */
  get device(): BleHeartRateDeviceDto | null {
    return this.bridge?.status().device ?? null;
  }

  /** 本场样本（只读）。 */
  get currentSamples(): readonly HeartRateSample[] {
    return this.samples;
  }

  /** 当前摘要；没有可测样本时为 null。 */
  currentSummary(): HeartRateSummary | null {
    return summarize(this.samples, this.maxHr);
  }

  /** 当前状态，界面直接用。 */
  status(): RecorderStatus {
    let bridge: BleHeartRateStatusDto;
    if (this.bridge === null) {
      bridge = { state: "unsupported", device: null, message: "这个构建没有蓝牙心率桥接层" };
    } else {
      try {
        bridge = normalizeStatus(this.bridge.status());
      } catch (error) {
        bridge = { state: "error", device: null, message: messageOf(error) };
      }
    }
    return {
      bridge:
        this.bridgeError === null
          ? bridge
          : { ...bridge, state: "error", message: this.bridgeError },
      recording: this.recording,
      sampleCount: this.samples.length,
      storageError: this.storageError,
    };
  }

  /** 设置最大心率（用户改设置时调用）。 */
  setMaxHr(config: MaxHrConfig): void {
    this.maxHr = config;
  }

  /**
   * 开始记录。
   *
   * 已经有一场在记时不重复开始，直接返回当前元数据；重复点「连接」不会
   * 把上一场的样本冲掉。
   *
   * @throws Error 没有桥接层、或连接失败。
   */
  async start(device?: BleHeartRateDeviceDto): Promise<HeartRateSessionMeta> {
    if (this.activeMeta !== null) {
      return this.activeMeta;
    }
    if (this.bridge === null) {
      throw new Error("这个构建没有蓝牙心率桥接层");
    }
    const target = device ?? this.bridge.status().device ?? null;
    if (target === null || target.id.trim() === "") {
      throw new Error("还没有选择心率设备");
    }
    await this.bridge.connect(target.id);
    this.bridgeError = null;
    this.samples = [];
    this.lastFlushAtMs = this.now();
    this.lastFlushCount = 0;
    this.activeMeta = {
      id: this.idFactory(),
      deviceId: target.id,
      deviceName: target.name ?? null,
      startedAtMs: this.now(),
      endedAtMs: this.now(),
      savedAtMs: this.now(),
      // 摘要要等有样本才算得出来；先放一个「零」占位，finish 时必定重算。
      summary: zeroSummary(this.now(), this.maxHr),
      workoutItemId: null,
    };
    await this.writeActive();
    try {
      await this.bridge.beginNative?.(this.activeMeta.id);
    } catch {
      // 原生后台落盘不可用时不阻塞记录。
    }
    return this.activeMeta;
  }

  /**
   * 拉取一次新样本（界面每秒调用一次即可）。
   *
   * @returns 新增样本数与丢弃数。桥接层报错时返回 `{added:0, dropped:0}`，
   * 错误在 `status()` 里可见，不抛——心率断了不该打断计时器。
   */
  async poll(): Promise<{ added: number; dropped: number }> {
    if (this.bridge === null || this.activeMeta === null) {
      return { added: 0, dropped: 0 };
    }
    let rows: readonly unknown[];
    try {
      rows = await this.bridge.drain();
    } catch (error) {
      this.bridgeError = messageOf(error);
      return { added: 0, dropped: 0 };
    }
    this.bridgeError = null;
    let added = 0;
    let dropped = 0;
    for (const row of rows) {
      const sample = toHeartRateSample(row);
      if (sample === null) {
        dropped += 1;
        continue;
      }
      if (appendSample(this.samples, sample)) {
        added += 1;
      } else {
        dropped += 1;
      }
    }
    if (
      added > 0 &&
      (this.now() - this.lastFlushAtMs >= this.flushIntervalMs ||
        this.samples.length - this.lastFlushCount >= 30)
    ) {
      await this.flush();
    }
    return { added, dropped };
  }

  /** 立即把当前样本与元数据写盘。 */
  async flush(): Promise<void> {
    if (this.storage === null || this.activeMeta === null || this.samples.length === 0) {
      return;
    }
    try {
      const summary = summarize(this.samples, this.maxHr);
      if (summary === null) {
        return;
      }
      const meta: HeartRateSessionMeta = {
        ...this.activeMeta,
        endedAtMs: summary.endedAtMs,
        savedAtMs: this.now(),
        summary,
      };
      this.activeMeta = meta;
      await this.storage.setItem(sessionKey(meta.id), encodeSamples(this.samples));
      await this.storage.setItem(ACTIVE_KEY, JSON.stringify({ v: 1, meta } satisfies ActiveDoc));
      this.lastFlushAtMs = this.now();
      this.lastFlushCount = this.samples.length;
      this.storageError = null;
    } catch (error) {
      // 写盘失败（配额、权限）不丢内存里的样本：下一次 flush 还会再试。
      this.storageError = messageOf(error);
    }
  }

  /**
   * 结束记录并把它并入历史。
   *
   * @param workoutItemId 训练结果落库后拿到的日程条目 id；没有时传 null。
   * @returns 保存下来的元数据；一条可测样本都没有时返回 null（空训练不进历史）。
   */
  async finish(workoutItemId: string | null = null): Promise<HeartRateSessionMeta | null> {
    const active = this.activeMeta;
    if (active === null) {
      return null;
    }
    const summary = summarize(this.samples, this.maxHr);
    if (summary === null || this.samples.length === 0) {
      await this.discard();
      return null;
    }
    const meta: HeartRateSessionMeta = {
      ...active,
      endedAtMs: summary.endedAtMs,
      savedAtMs: this.now(),
      summary,
      workoutItemId,
    };
    this.activeMeta = meta;
    try {
      if (this.storage !== null) {
        await this.storage.setItem(sessionKey(meta.id), encodeSamples(this.samples));
        const index = await this.readIndex();
        const next = [meta, ...index.filter((entry) => entry.id !== meta.id)];
        await this.writeIndex(next.slice(0, this.maxSessions));
        await this.prune(next.slice(this.maxSessions));
        await this.storage.removeItem(ACTIVE_KEY);
      }
      this.storageError = null;
    } catch (error) {
      this.storageError = messageOf(error);
      // 落盘失败仍然返回 meta：训练摘要会随 `workout.heart_rate` 走服务端，
      // 用户至少不会看到「练完了但心率没了」。
      return meta;
    } finally {
      this.activeMeta = null;
      this.samples = [];
      this.lastFlushCount = 0;
      try {
        await this.bridge?.disconnect();
      } catch {
        // 断开失败不影响已保存的数据。
      }
    }
    return meta;
  }

  /** 放弃当前记录（用户取消、一场没有可测样本）。 */
  async discard(): Promise<void> {
    this.activeMeta = null;
    this.samples = [];
    this.lastFlushCount = 0;
    try {
      await this.storage?.removeItem(ACTIVE_KEY);
    } catch (error) {
      this.storageError = messageOf(error);
    }
    try {
      await this.bridge?.disconnect();
    } catch {
      // 同上。
    }
  }

  /**
   * 启动时调用：把上次进程被回收时留下的半场记录并入历史。
   *
   * 不做「自动续记」：用户可能已经换了一天，把旧样本接到新一场里会得到
   * 一条时间跨度荒诞的曲线。只保存，不续。
   */
  async recover(): Promise<HeartRateSessionMeta | null> {
    if (this.storage === null) {
      return null;
    }
    try {
      const raw = await this.storage.getItem(ACTIVE_KEY);
      if (raw === null) {
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      const meta = isRecord(parsed) ? parseMeta(parsed.meta) : null;
      if (meta === null) {
        await this.storage.removeItem(ACTIVE_KEY);
        return null;
      }
      const wire = await this.storage.getItem(sessionKey(meta.id));
      let samples: HeartRateSample[] = [];
      if (wire !== null) {
        try {
          samples = decodeSamples(wire);
        } catch {
          samples = [];
        }
      }
      // 原生后台文件可能比 JS Storage 更新（进程在后台被杀时 JS 没机会 flush）：
      // 合并两边样本，按时间排序，不重复。
      try {
        const nativeRows = (await this.bridge?.readNative?.(meta.id)) ?? [];
        if (nativeRows.length > 0) {
          const seen = new Set(samples.map((sample) => `${sample.atMs}:${sample.bpm}`));
          const merged = samples.slice();
          for (const row of nativeRows) {
            if (!Number.isFinite(row.at_ms) || row.at_ms <= 0) continue;
            if (!Number.isFinite(row.bpm)) continue;
            const key = `${row.at_ms}:${row.bpm}`;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push({
              atMs: row.at_ms,
              bpm: row.bpm,
              contact: typeof row.contact === "boolean" ? row.contact : undefined,
              rrMs: typeof row.rr_ms === "number" ? row.rr_ms : undefined,
            });
          }
          samples = merged.sort((left, right) => left.atMs - right.atMs);
        }
      } catch {
        // 原生读取失败不影响 JS Storage 中的已有样本。
      }
      const summary = summarize(samples, this.maxHr);
      if (summary === null) {
        await this.storage.removeItem(ACTIVE_KEY);
        return null;
      }
      const recovered: HeartRateSessionMeta = {
        ...meta,
        endedAtMs: summary.endedAtMs,
        savedAtMs: this.now(),
        summary,
      };
      const index = await this.readIndex();
      const next = [recovered, ...index.filter((entry) => entry.id !== recovered.id)];
      await this.writeIndex(next.slice(0, this.maxSessions));
      await this.prune(next.slice(this.maxSessions));
      await this.storage.removeItem(ACTIVE_KEY);
      return recovered;
    } catch (error) {
      this.storageError = messageOf(error);
      return null;
    }
  }

  /** 历史（最近的在前）。索引坏了返回空数组。 */
  async history(): Promise<readonly HeartRateSessionMeta[]> {
    return this.readIndex();
  }

  /** 读一场完整记录，用于回看折线图。 */
  async load(id: string): Promise<HeartRateSessionDetail | null> {
    if (this.storage === null) {
      return null;
    }
    try {
      const index = await this.readIndex();
      const meta = index.find((entry) => entry.id === id);
      if (meta === undefined) {
        return null;
      }
      const wire = await this.storage.getItem(sessionKey(id));
      if (wire === null) {
        return null;
      }
      return { meta, samples: decodeSamples(wire) };
    } catch (error) {
      this.storageError = messageOf(error);
      return null;
    }
  }

  /** 删除一场记录（隐私入口）。 */
  async remove(id: string): Promise<void> {
    if (this.storage === null) {
      return;
    }
    const index = await this.readIndex();
    await this.writeIndex(index.filter((entry) => entry.id !== id));
    await this.storage.removeItem(sessionKey(id));
  }

  private async readIndex(): Promise<HeartRateSessionMeta[]> {
    if (this.storage === null) {
      return [];
    }
    try {
      return parseIndex(await this.storage.getItem(INDEX_KEY));
    } catch (error) {
      this.storageError = messageOf(error);
      return [];
    }
  }

  private async writeIndex(sessions: readonly HeartRateSessionMeta[]): Promise<void> {
    if (this.storage === null) {
      return;
    }
    await this.storage.setItem(INDEX_KEY, JSON.stringify({ v: 1, sessions } satisfies IndexDoc));
  }

  private async writeActive(): Promise<void> {
    if (this.storage === null || this.activeMeta === null) {
      return;
    }
    try {
      await this.storage.setItem(
        ACTIVE_KEY,
        JSON.stringify({ v: 1, meta: this.activeMeta } satisfies ActiveDoc),
      );
      this.storageError = null;
    } catch (error) {
      this.storageError = messageOf(error);
    }
  }

  private async prune(dropped: readonly HeartRateSessionMeta[]): Promise<void> {
    if (this.storage === null || dropped.length === 0) {
      return;
    }
    for (const meta of dropped) {
      await this.storage.removeItem(sessionKey(meta.id));
    }
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function zeroSummary(atMs: number, maxHr: MaxHrConfig): HeartRateSummary {
  const resolved = resolveMaxHr(maxHr);
  return {
    sampleCount: 0,
    startedAtMs: atMs,
    endedAtMs: atMs,
    minBpm: 0,
    maxBpm: 0,
    avgBpm: 0,
    maxHrBpm: resolved.bpm,
    maxHrSource: resolved.source,
    zoneSeconds: [0, 0, 0, 0, 0],
    gapSeconds: 0,
    contactLostSamples: 0,
  };
}

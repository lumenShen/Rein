// 真实跑步桥接：把 `rein-run` nshm 的 `RunTracker` 适配成 `RunBridge`。
//
// 只在 nshm 已启用、并且宿主有 dataDir 时可用；否则返回 null，App 退回
// 回放/无定位模式。所有 JSON 解析都在这里做一次，UI 只认类型。
//
// 注意：nshm 的 `pollLive()` 是实时快照；`pollPoints()` 是增量点。两者都
// 由 Rust 引擎算出，TSX **不再**计算距离/配速。

import process from "process";
import { Storage } from "nsh";
import { RunTracker } from "rein-run";

import { runSummaryFromWire, type RunPoint, type RunSummary } from "../lib/run";
import {
  toRunPoint,
  type RunBridge,
  type RunLiveDto,
  type RunLocationFix,
  type RunRecoveryDto,
  type RunStartOptions,
  type RunStatusDto,
} from "./run";

interface NativeError {
  readonly error?: string;
}

function parse<T>(raw: string): T {
  const value = JSON.parse(raw) as T & NativeError;
  if (typeof value.error === "string") {
    throw new Error(value.error);
  }
  return value;
}

class NativeRunBridge implements RunBridge {
  private readonly tracker = new RunTracker();
  private runId = "";
  private trackId = "";
  private weightKg = 70;

  async start(options: RunStartOptions): Promise<void> {
    const dir = process.dataDir ?? "";
    this.weightKg = options.weight_kg ?? 70;
    const stamp = Date.now();
    this.runId = `run_${stamp}`;
    this.trackId = "";
    const started = parse<{ ok: boolean; location_error?: string | null }>(
      this.tracker.startRun(
        dir,
        this.runId,
        this.trackId,
        options.auto_pause !== false,
      ),
    );
    if (started.ok !== true) {
      throw new Error("跑步引擎没有开始");
    }
    if (typeof started.location_error === "string" && started.location_error.length > 0) {
      this.tracker.cancelRun();
      throw new Error(started.location_error);
    }
  }

  async pause(): Promise<void> {
    this.tracker.setPausedState(true);
  }

  async resume(): Promise<void> {
    this.tracker.setPausedState(false);
  }

  poll(): RunLiveDto {
    return parse<RunLiveDto>(this.tracker.pollLive());
  }

  async points(sinceTMs: number): Promise<readonly RunPoint[]> {
    const rows = parse<unknown[]>(this.tracker.pollPoints(sinceTMs));
    const points: RunPoint[] = [];
    for (const row of rows) {
      const point = toRunPoint(row);
      if (point !== null) points.push(point);
    }
    return points;
  }

  async finish(): Promise<RunSummary> {
    const summary = runSummaryFromWire(parse<unknown>(this.tracker.finishRun(this.weightKg)));
    if (summary === null) {
      throw new Error("跑步结算返回了不完整的摘要");
    }
    return summary;
  }

  async cancel(): Promise<void> {
    parse(this.tracker.cancelRun());
  }

  async recover(): Promise<RunRecoveryDto | null> {
    const dir = process.dataDir ?? "";
    const result = parse<
      | { recovered: false }
      | {
          recovered: true;
          run_id: string;
          track_id: string;
          points: number;
          distance_m: number;
          elapsed_ms: number;
        }
    >(this.tracker.recoverRun(dir));
    if (!result.recovered) return null;
    this.runId = result.run_id;
    this.trackId = result.track_id;
    return {
      run_id: result.run_id,
      track_id: result.track_id,
      points: result.points,
      distance_m: result.distance_m,
      elapsed_ms: result.elapsed_ms,
    };
  }

  status(): RunStatusDto {
    const state = parse<{ active?: boolean; supported?: boolean }>(this.tracker.state());
    return {
      state: state.active === true ? "running" : "idle",
      location_granted: true,
      notification_granted: true,
      foreground: false,
      message: state.supported === false ? "当前平台没有定位" : null,
    };
  }

  async locate(): Promise<{ readonly fix: RunLocationFix | null; readonly error: string | null }> {
    const trackerAny = this.tracker as unknown as {
      requestLocation?: () => string;
      pollLocation?: () => string;
    };
    if (typeof trackerAny.requestLocation !== "function" || typeof trackerAny.pollLocation !== "function") {
      return { fix: null, error: "当前构建未包含单次定位接口" };
    }
    type PollLocDto = {
      pending?: boolean;
      lat?: number | null;
      lon?: number | null;
      acc_m?: number | null;
      t_ms?: number;
      error?: string | null;
    };
    const toResult = (dto: PollLocDto) => {
      if (typeof dto.lat === "number" && Number.isFinite(dto.lat) && typeof dto.lon === "number" && Number.isFinite(dto.lon)) {
        return {
          fix: {
            lat: dto.lat,
            lon: dto.lon,
            accM: typeof dto.acc_m === "number" && Number.isFinite(dto.acc_m) ? dto.acc_m : null,
            tMs: typeof dto.t_ms === "number" ? dto.t_ms : Date.now(),
          },
          error: null,
        };
      }
      return { fix: null, error: typeof dto.error === "string" ? dto.error : null };
    };
    let dto = parse<PollLocDto>(trackerAny.requestLocation());
    const deadline = Date.now() + 8_000;
    while (dto.pending === true && Date.now() < deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
      dto = parse<PollLocDto>(trackerAny.pollLocation());
    }
    if (dto.pending === true) {
      return { fix: null, error: "定位超时，请确认系统定位已开启" };
    }
    return toResult(dto);
  }

  async audioMetronomeStart(bpm: number, beatsPerBar: number): Promise<boolean> {
    try {
      const trackerAny = this.tracker as unknown as {
        startMetronome?: (bpm: number, beats: number) => string;
      };
      if (typeof trackerAny.startMetronome !== "function") return false;
      const result = parse<{ ok?: boolean }>(trackerAny.startMetronome(bpm, beatsPerBar));
      return result.ok === true;
    } catch {
      return false;
    }
  }

  async audioMetronomeStop(): Promise<void> {
    try {
      const trackerAny = this.tracker as unknown as { stopMetronome?: () => string };
      if (typeof trackerAny.stopMetronome === "function") {
        parse(trackerAny.stopMetronome());
      }
    } catch {
      // native 不支持/失败时忽略，JS 侧已停止排程。
    }
  }

  async audioPlayCue(kind: string, volume: number): Promise<boolean> {
    try {
      const trackerAny = this.tracker as unknown as {
        playCue?: (kind: string, volume: number) => string;
      };
      if (typeof trackerAny.playCue !== "function") return false;
      const result = parse<{ ok?: boolean }>(trackerAny.playCue(kind, volume));
      return result.ok === true;
    } catch {
      return false;
    }
  }

  async audioSpeak(text: string): Promise<boolean> {
    try {
      const trackerAny = this.tracker as unknown as { speak?: (text: string) => string };
      if (typeof trackerAny.speak !== "function") return false;
      const result = parse<{ ok?: boolean }>(trackerAny.speak(text));
      return result.ok === true;
    } catch {
      return false;
    }
  }

  async audioScheduleInterval(
    cues: readonly { readonly atMs: number; readonly kind: string; readonly text?: string }[],
  ): Promise<boolean> {
    try {
      const trackerAny = this.tracker as unknown as {
        scheduleInterval?: (cuesJson: string) => string;
      };
      if (typeof trackerAny.scheduleInterval !== "function") return false;
      const parsedJson = parse<{ ok?: boolean; scheduled?: number }>(
        trackerAny.scheduleInterval(
          JSON.stringify(cues.map((cue) => ({ at_ms: cue.atMs, kind: cue.kind, text: cue.text ?? "" }))),
        ),
      );
      return parsedJson.ok === true;
    } catch {
      return false;
    }
  }

  async audioCancelInterval(): Promise<void> {
    try {
      const trackerAny = this.tracker as unknown as { cancelInterval?: () => string };
      if (typeof trackerAny.cancelInterval === "function") {
        parse(trackerAny.cancelInterval());
      }
    } catch {
      // 忽略。
    }
  }

  async exportGpx(): Promise<{ readonly path: string | null; readonly error: string | null }> {
    try {
      const trackerAny = this.tracker as unknown as { exportGpx?: () => string };
      if (typeof trackerAny.exportGpx !== "function") {
        return { path: null, error: "当前构建不支持 GPX 导出" };
      }
      const result = parse<{ ok?: boolean; path?: string | null; error?: string | null }>(
        trackerAny.exportGpx(),
      );
      return {
        path: result.ok === true && typeof result.path === "string" ? result.path : null,
        error: typeof result.error === "string" ? result.error : result.ok === true ? null : "GPX 导出失败",
      };
    } catch (error) {
      return { path: null, error: String(error) };
    }
  }

  /** 回放/测试用：直接灌一条 IMU 样本（线性加速度 + 陀螺）。 */
  injectImu(
    tMs: number,
    ax: number,
    ay: number,
    az: number,
    gx: number,
    gy: number,
    gz: number,
  ): boolean {
    try {
      const trackerAny = this.tracker as unknown as {
        injectImu?: (
          t: number,
          ax: number,
          ay: number,
          az: number,
          gx: number,
          gy: number,
          gz: number,
        ) => string;
      };
      if (typeof trackerAny.injectImu !== "function") return false;
      const result = parse<{ ok?: boolean }>(
        trackerAny.injectImu(tMs, ax, ay, az, gx, gy, gz),
      );
      return result.ok === true;
    } catch {
      return false;
    }
  }

  /** 回放/测试用：直接灌一个 fix。 */
  inject(
    tMs: number,
    lat: number,
    lon: number,
    accM: number,
    altM: number | null = null,
    altAccM: number | null = null,
  ): boolean {
    return this.tracker.inject(tMs, lat, lon, accM, altM, altAccM);
  }
}

let cached: RunBridge | null | undefined;
/** 最近一次构造失败的原因；成功为 null。UI 诊断用。 */
export let nativeRunError: string | null = null;

/**
 * 单例；构造失败（平台/权限/未启用）返回 null。
 *
 * 这里不抛错：跑步页必须能在没有原生前缀的情况下打开，只是开始按钮会走
 * 回放/无定位路径。
 */
export function nativeRunBridge(): RunBridge | null {
  if (cached !== undefined) return cached;
  try {
    if (process.platform !== "windows" && process.platform !== "android") {
      nativeRunError = `平台 ${process.platform} 没有跑步原生模块`;
      cached = null;
      return null;
    }
    cached = new NativeRunBridge();
    nativeRunError = null;
  } catch (error) {
    nativeRunError = String(error);
    console.warn("跑步原生桥接不可用：", error);
    cached = null;
  }
  return cached;
}

/** 把桥接层挂到全局，`host/run.ts` 的 `runBridge()` 会取到它。 */
export function installNativeRunBridge(): void {
  const bridge = nativeRunBridge();
  if (bridge !== null) {
    (globalThis as unknown as { __REIN_RUN__?: RunBridge }).__REIN_RUN__ = bridge;
  }
}

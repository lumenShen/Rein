// 真实蓝牙心率桥接：把 `rein-ble` nshm 的 `HeartRateNative` 适配成 `BleHeartRateBridge`。
//
// 与 `runNative.ts` 同一套做法：
// - 只在支持的平台（Windows / Android / macOS / Linux）构造单例；
// - 所有 JSON 解析与错误提取集中在这里，UI 只认强类型 `BleHeartRateBridge`；
// - 构造失败不抛错，回退为 null（心率卡显示「未接入」）。

import process from "process";
import { HeartRateNative } from "rein-ble";

import {
  normalizeStatus,
  type BleHeartRateBridge,
  type BleHeartRateDeviceDto,
  type BleHeartRateSampleDto,
  type BleHeartRateState,
  type BleHeartRateStatusDto,
} from "./ble";

interface NativeError {
  readonly error?: string;
}

function parseJson<T>(raw: string): T {
  const value = JSON.parse(raw) as T & NativeError;
  if (value !== null && typeof value === "object" && typeof value.error === "string") {
    throw new Error(value.error);
  }
  return value;
}

class NativeBleHeartRateBridge implements BleHeartRateBridge {
  private readonly native = new HeartRateNative();
  private transientState: BleHeartRateState | null = null;
  private lastError: string | null = null;

  constructor() {
    const dir = process.dataDir;
    if (typeof dir === "string" && dir.length > 0) {
      try {
        this.native.open(`${dir}/hr`);
      } catch {
        // 目录打开失败不阻断实时读数；TSX 侧 Storage 仍会保存。
      }
    }
  }

  async scan(timeoutMs: number): Promise<readonly BleHeartRateDeviceDto[]> {
    this.transientState = "scanning";
    this.lastError = null;
    try {
      const devices = parseJson<BleHeartRateDeviceDto[]>(
        this.native.scan(Math.max(500, Math.min(15_000, Math.round(timeoutMs)))),
      );
      return Array.isArray(devices) ? devices : [];
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.transientState = null;
    }
  }

  async connect(deviceId: string): Promise<void> {
    this.transientState = "connecting";
    this.lastError = null;
    try {
      parseJson<BleHeartRateDeviceDto>(this.native.connect(deviceId));
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.transientState = null;
    }
  }

  async disconnect(): Promise<void> {
    this.transientState = null;
    this.lastError = null;
    try {
      this.native.disconnect();
    } catch {
      // 断开失败不阻塞上层收尾。
    }
  }

  status(): BleHeartRateStatusDto {
    if (this.transientState === "scanning") {
      return { state: "scanning", device: null, message: "正在搜索心率带…" };
    }
    if (this.transientState === "connecting") {
      return { state: "connecting", device: null, message: "正在连接心率带…" };
    }
    try {
      const parsed = normalizeStatus(JSON.parse(this.native.status()));
      if (parsed.state !== "connected" && this.lastError !== null) {
        return { ...parsed, state: "error", message: this.lastError };
      }
      return parsed;
    } catch (error) {
      return {
        state: "error",
        device: null,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async drain(): Promise<readonly BleHeartRateSampleDto[]> {
    const rows = parseJson<BleHeartRateSampleDto[]>(this.native.drain());
    return Array.isArray(rows) ? rows : [];
  }

  async battery(): Promise<number | null> {
    const level = this.native.battery();
    return level >= 0 && level <= 100 ? level : null;
  }

  async beginNative(sessionId: string): Promise<void> {
    try {
      const native = this.native as unknown as { begin?: (id: string) => string };
      if (typeof native.begin !== "function") return;
      parseJson(native.begin(sessionId));
    } catch {
      // 原生后台落盘失败不阻塞实时记录；TS 侧 Storage 仍会保存。
    }
  }

  async readNative(sessionId: string): Promise<readonly BleHeartRateSampleDto[]> {
    try {
      const native = this.native as unknown as { readSession?: (id: string) => string };
      if (typeof native.readSession !== "function") return [];
      const rows = parseJson<BleHeartRateSampleDto[]>(native.readSession(sessionId));
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }
}

let cached: BleHeartRateBridge | null | undefined;
/** 最近一次构造失败原因；成功为 null。 */
export let nativeBleError: string | null = null;

export function nativeBleBridge(): BleHeartRateBridge | null {
  if (cached !== undefined) return cached;
  try {
    cached = new NativeBleHeartRateBridge();
    nativeBleError = null;
  } catch (error) {
    nativeBleError = String(error);
    console.warn("蓝牙心率原生桥接不可用：", error);
    cached = null;
  }
  return cached;
}

/** 把桥接层挂到全局，`host/ble.ts` 的 `heartRateBridge()` 会取到它。 */
export function installNativeBleBridge(): void {
  const bridge = nativeBleBridge();
  if (bridge !== null) {
    (globalThis as unknown as { __REIN_HR__?: BleHeartRateBridge }).__REIN_HR__ = bridge;
  }
}

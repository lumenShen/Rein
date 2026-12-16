// 蓝牙心率桥接层的**形状**，不是实现。
//
// 运行时没有 `navigator.bluetooth`；唯一能同时覆盖 Windows 桌面与 Android 装包的
// 路径是应用自带的 Rust nshm（`apps/nsh-shell/ext/rein-ble`，在 `nsh.json` 的
// dependencies 里以 `features = ["nsh", "ble"]` 声明），它通过
// `globalThis.__REIN_HR__` 把自己的类实例交给 TSX（注入点见 `host/bleNative.ts`）。
//
// 这里**不做静态 import**：`nsh check` / `nsh run` 在没有 nshm 时也要能过，
// 桥接层缺失时壳显示「未接入」，而不是白屏。启用步骤见
// `docs/design/heart-rate.md` §3。
//
// 桥接层契约（Rust 侧按此实现）：
// - 所有方法都可能抛错；错误信息是给人看的短句，壳直接显示，不解析；
// - `drain()` 返回「上次调用之后」的新样本，原生侧负责环形缓冲，壳不重放；
// - 设备标识只在「重连同一台设备」时使用，不做账号级身份。

/** 原生侧上报的一个样本（线上字段名保持 snake_case，与 Rust 结构体一致）。 */
export interface BleHeartRateSampleDto {
  readonly at_ms: number;
  readonly bpm: number;
  readonly contact?: boolean | null;
  readonly rr_ms?: number | null;
}

/** 扫描到的心率设备。 */
export interface BleHeartRateDeviceDto {
  /** 平台设备标识（Android 是 MAC，Windows 是设备 Id）。 */
  readonly id: string;
  readonly name?: string | null;
  /** GATT Body Sensor Location（0 其它 / 1 胸 / 2 腕 / …）。 */
  readonly sensor_location?: number | null;
  /** 信号强度，设备不报时为 null。 */
  readonly rssi?: number | null;
}

/** 连接状态。`unsupported` 表示这台设备/这个构建根本没有桥接层。 */
export type BleHeartRateState =
  | "unsupported"
  | "idle"
  | "scanning"
  /** 扫描结束，附近没有标准心率设备。与 `error`（连上了但失败）分开说。 */
  | "not-found"
  | "connecting"
  | "connected"
  | "error";

/** 桥接层当前状态。 */
export interface BleHeartRateStatusDto {
  readonly state: BleHeartRateState;
  readonly device?: BleHeartRateDeviceDto | null;
  /** 出错时的可读原因（例如「蓝牙未开启」「没有权限」）。 */
  readonly message?: string | null;
}

/** 应用自带的 Rust nshm 暴露给 TSX 的接口。 */
export interface BleHeartRateBridge {
  /** 扫描带心率服务的设备；`timeoutMs` 到期就返回已经找到的。 */
  scan(timeoutMs: number): Promise<readonly BleHeartRateDeviceDto[]>;
  /** 连接并开始接收心率测量值。重复连接同一台设备应当是幂等的。 */
  connect(deviceId: string): Promise<void>;
  /** 断开；没有连接时也应当成功。 */
  disconnect(): Promise<void>;
  /** 当前状态；`connected` 时 `device` 必须有值。 */
  status(): BleHeartRateStatusDto;
  /** 上次调用之后的新样本；没有新样本时返回空数组。 */
  drain(): Promise<readonly BleHeartRateSampleDto[]>;
  /** 设备电量（0–100）；设备不报时返回 null。 */
  battery?(): Promise<number | null>;
  /** 开始原生后台落盘会话（Android BLE 回调直接写文件，不依赖 JS 轮询）；可选。 */
  beginNative?(sessionId: string): Promise<void>;
  /** 读取原生已落盘的整场样本，用于进程被杀后的恢复补全；可选。 */
  readNative?(sessionId: string): Promise<readonly BleHeartRateSampleDto[]>;
}

interface BridgeGlobal {
  __REIN_HR__?: BleHeartRateBridge;
}

const STATES: readonly BleHeartRateState[] = [
  "unsupported",
  "idle",
  "scanning",
  "not-found",
  "connecting",
  "connected",
  "error",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asDevice(value: unknown): BleHeartRateDeviceDto | null {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.trim() === "") {
    return null;
  }
  const name = typeof value.name === "string" ? value.name : null;
  const sensor = typeof value.sensor_location === "number" ? value.sensor_location : null;
  const rssi = typeof value.rssi === "number" && Number.isFinite(value.rssi) ? value.rssi : null;
  return { id: value.id, name, sensor_location: sensor, rssi };
}

/**
 * 取注入的桥接层。
 *
 * 校验到方法不齐就返回 `null`，不返回半个对象：调用方少写一个 `try/catch`
 * 就会在训练中途炸掉，而心率不是主流程，不能让它带崩计时器。
 */
export function heartRateBridge(): BleHeartRateBridge | null {
  const injected = (globalThis as unknown as BridgeGlobal).__REIN_HR__;
  if (!isRecord(injected)) {
    return null;
  }
  for (const method of ["scan", "connect", "disconnect", "status", "drain"]) {
    if (typeof (injected as unknown as Record<string, unknown>)[method] !== "function") {
      return null;
    }
  }
  return injected as unknown as BleHeartRateBridge;
}

/** 规范化桥接层给的状态；未知状态按 `error` 处理。 */
export function normalizeStatus(status: unknown): BleHeartRateStatusDto {
  if (!isRecord(status) || typeof status.state !== "string") {
    return { state: "unsupported", device: null, message: "桥接层没有返回状态" };
  }
  const state = STATES.find((candidate) => candidate === status.state) ?? "error";
  const device = asDevice(status.device);
  const message = typeof status.message === "string" ? status.message : null;
  return { state, device, message };
}

/** 桥接层的状态是不是「可以读数」。 */
export function isLive(state: BleHeartRateState): boolean {
  return state === "connected";
}

/** 把桥接层样本转成壳侧样本；形状不对的返回 `null`。 */
export function toHeartRateSample(value: unknown): {
  atMs: number;
  bpm: number;
  contact?: boolean;
  rrMs?: number;
} | null {
  if (!isRecord(value)) {
    return null;
  }
  const at = value.at_ms;
  const bpm = value.bpm;
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) {
    return null;
  }
  if (typeof bpm !== "number" || !Number.isFinite(bpm)) {
    return null;
  }
  const contact = typeof value.contact === "boolean" ? value.contact : undefined;
  const rr = typeof value.rr_ms === "number" && value.rr_ms > 0 ? value.rr_ms : undefined;
  return { atMs: Math.round(at), bpm: Math.round(bpm), contact, rrMs: rr };
}

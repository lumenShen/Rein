// 传输层的错误类型与解码小工具。
//
// 从 http.ts 拆出：这些函数不依赖实例状态，只做形状校验与错误构造，
// 被 ./methods/ 下的各域方法共用。
//
// `toError` 在文件末尾——它把 HTTP 响应映射成 HostApiError，
// 和上面的形状校验不属于同一类，但体量太小，不值得再开一个文件。

import type { ConnectorView } from "./types.ts";

export class HostApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterMs?: number;

  constructor(code: string, status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "HostApiError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export const MIN_POLL_INTERVAL_MS = 250;
export const DEFAULT_POLL_INTERVAL_MS = 1000;
/** 默认请求超时：半开连接/不可达主机上不能让界面无限等。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
/** 探活超时：探测界面需要快速给出结论。 */
export const PROBE_TIMEOUT_MS = 8_000;

/** 响应形状守卫：线上数据只按 TS 类型信任是不够的，畸形响应必须报 BAD_RESPONSE 而不是让页面崩。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function badResponse(path: string, detail: string): HostApiError {
  return new HostApiError("BAD_RESPONSE", 200, `服务端响应格式异常（${path}）：${detail}`);
}

export function expectArray(value: unknown, field: string, path: string): unknown[] {
  if (!isRecord(value)) {
    throw badResponse(path, "响应不是对象");
  }
  const raw = value[field];
  if (!Array.isArray(raw)) {
    throw badResponse(path, `缺少数组字段 ${field}`);
  }
  return raw;
}

export function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 连接器响应的形状清洗：坏条目不能带着 undefined 进入界面。 */
export function sanitizeConnector(raw: unknown): ConnectorView {
  const entry = isRecord(raw) ? raw : {};
  const id = typeof entry.id === "string" ? entry.id : "";
  return {
    id,
    name: typeof entry.name === "string" ? entry.name : id,
    description: typeof entry.description === "string" ? entry.description : "",
    icon: typeof entry.icon === "string" ? entry.icon : "plugin",
    is_loop: entry.is_loop === true,
    source: typeof entry.source === "string" ? entry.source : "library",
    installed: entry.installed === true,
    enabled: entry.enabled === true,
    default_installed: entry.default_installed === true,
    tools: (Array.isArray(entry.tools) ? entry.tools : [])
      .filter(isRecord)
      .filter((tool) => typeof tool.name === "string")
      .map((tool) => ({
        name: String(tool.name),
        summary: typeof tool.summary === "string" ? tool.summary : "",
        risk: typeof tool.risk === "string" ? tool.risk : "",
        needs_approval: tool.needs_approval === true,
        registered: tool.registered !== false,
      })),
  };
}

interface TimedSignal {
  readonly signal: AbortSignal | undefined;
  readonly timedOut: () => boolean;
  readonly clear: () => void;
}

/**
 * 给一次请求装一个「到点就 abort」的信号。
 *
 * 计时器覆盖整次请求（包括读响应体），读完必须在 `finally` 里 `clear()`。
 * 没有 AbortController 的旧运行时退化为不设超时，而不是抛错启动不了。
 */
export function createTimedSignal(timeoutMs: number): TimedSignal {
  if (!(timeoutMs > 0) || typeof AbortController !== "function") {
    return { signal: undefined, timedOut: () => false, clear: () => undefined };
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer: ReturnType<typeof setTimeout> = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, Math.floor(timeoutMs)));
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    clear: () => clearTimeout(timer),
  };
}

export function timeoutLabel(timeoutMs: number): string {
  return timeoutMs >= 1000 ? `${Math.round(timeoutMs / 100) / 10} 秒` : `${Math.max(1, Math.round(timeoutMs))} ms`;
}

/**
 * 与作业宿主通信的薄传输层。
 *
 * 不做本地缓存：日程与会话的权威数据在服务端，壳只负责展示与触发；
 * 缓存会让「另一台设备改了状态」在壳里看不到，而这正是同步功能存在的理由。
 */

export function toError(status: number, body: string): HostApiError {
  // 服务端的错误体形如 `{ "error": { "code": "...", "retry_after_ms": 123 } }`。
  // 解析失败时退回状态码，绝不让「解析错误」盖掉「真正的错误」。
  let code = `HTTP_${status}`;
  let retryAfterMs: number | undefined;
  try {
    // 服务端实际返回的是 `{ "error": "CODE", "message": "..." }`（字符串），
    // 早期实现按 `{ error: { code } }` 解析，导致壳把每个 4xx/5xx 都显示成
    // `HTTP_<status>`，真正的错误码从未到达界面。两种形状都接受，避免旧版服务端
    // 或代理层包装把错误码吃掉。
    const parsed = JSON.parse(body) as {
      error?: string | { code?: string; retry_after_ms?: number };
      retry_after_ms?: number;
    };
    const error = parsed?.error;
    if (typeof error === "string" && error.length > 0) {
      code = error;
    } else if (error && typeof error === "object" && typeof error.code === "string") {
      code = error.code;
    }
    const retry =
      (typeof error === "object" && error !== null ? error.retry_after_ms : undefined) ??
      parsed?.retry_after_ms;
    if (typeof retry === "number") {
      retryAfterMs = retry;
    }
  } catch {
    // 保留 HTTP_<status>
  }
  return new HostApiError(code, status, body.slice(0, 200), retryAfterMs);
}

/**
 * 52 个业务方法按域挂在 prototype 上（见 ./http/methods/）。
 *
 * 同名 interface 合并让这些方法在类型上属于 HttpHostApi；实现靠下面的
 * Object.assign 在模块加载时注入。这样每个方法都能用 `this` 访问
 * baseUrl / headers / query / request 等实例状态，又不必挤在同一个文件里。
 */

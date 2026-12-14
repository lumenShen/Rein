// Host API 的 WebSocket 实现：把 `run:<id>` 流接到回调上。
//
// # 为什么这个文件存在
//
// `http.ts` 的模块注释曾写着「NSH 只提供 fetch，没有 WebSocket」，于是 AI 回复走轮询
// （每轮 300ms、最多 60 轮）。那句话是错的：`nsh` 的类型里明确声明了 `WebSocket`
// （`declare class WebSocket extends EventTarget`，受网络能力表约束），
// `docs/verification/2026-12-10-http-and-nsh-network.md` 第 25 节也专门纠正过。
// 轮询的后果是**回复到 18 秒就被当成结束**（还会往正文里追加一句「（回复尚未结束）」），
// 那是伪造内容，不是流式。
//
// # 边界（与 `http.ts` 一致）
// - 只做传输：不判断权限、不做重试策略、不碰 UI 状态；
// - 账号身份来自宿主配置，不由页面声明；
// - 所有错误都通过回调交出去，由调用方决定是否提示用户。
//
// # 一条不能妥协的规则
//
// **没有"到点就收尾"这回事。** 生成多久就等多久。唯一的超时是**存活判定**：
// 连续 `idleTimeoutMs` 收不到任何帧才认为连接死了，并且只报错，不编造正文。
// 轮询路径（降级用）同理——它只限制"多久算死"，不限制"多久算完"。

import type { HostApiConfig } from "./http";
import { APP_VERSION } from "../lib/appVersion";

/** Run 流的终态。与服务端 `derive_run_status` 的取值一致。 */
export type RunStreamStatus = "completed" | "interrupted";

/** 订阅回调。 */
export interface RunStreamHandlers {
  /** 增量文本（`run.delta`）。 */
  onDelta?: (text: string) => void;
  /** 全量替换（`run.snapshot`）；收到后应丢弃此前累积的文本。 */
  onSnapshot?: (text: string) => void;
  /** 工具步骤开始（`step.started`）。 */
  onStepStarted?: (step: { title: string; tool: string }) => void;
  /** 工具步骤结束（`step.completed`）。 */
  onStepCompleted?: (step: { tool: string; ok: boolean; summary: string }) => void;
  /** 终态。`text` 是服务端下发的权威全文，`null` 表示"用你已累积的内容"。 */
  onEnded: (status: RunStreamStatus, text: string | null, reason: string | null) => void;
  /** 连接层错误（无法建立、握手被拒、空闲超时）。终态由调用方决定。 */
  onError?: (error: Error) => void;
}

/** 订阅句柄。调用它会关掉连接；重复调用幂等。 */
export interface RunStreamHandle {
  cancel: () => void;
}

interface RunStreamOptions {
  /**
   * 空闲多久算连接已死（毫秒）。默认 120 秒。
   *
   * 这是**存活判定**，不是回复上限：只要还有帧进来，计时器就重置，一条跑 10 分钟的
   * 回复不会被它打断。120 秒是"模型/网络真的卡住了"与"模型在长思考"之间的折中，
   * 可以按供应商的首字延迟调整。
   */
  idleTimeoutMs?: number;
  /** 心跳间隔（毫秒）。服务端在 `welcome.heartbeat_interval_ms` 里会给，缺省 20 秒。 */
  pingIntervalMs?: number;
}

/** 服务端帧的最小形状（只声明用到的字段）。 */
interface ServerFrame {
  type: string;
  /** `event` 帧 */
  kind?: string;
  seq?: number;
  payload?: unknown;
  /** `subscription_ready` / `welcome` */
  state?: string;
  cursor?: number;
  heartbeat_interval_ms?: number;
  /** `error` 帧 */
  code?: string;
  message?: string;
}

const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_PING_INTERVAL_MS = 20_000;
const RECONNECT_LIMIT = 3;

/** `http(s)://host:port` → `ws(s)://host:port`。 */
function toWsBase(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  if (base.startsWith("https://")) return `wss://${base.slice("https://".length)}`;
  if (base.startsWith("http://")) return `ws://${base.slice("http://".length)}`;
  // 已经是 ws(s):// 的注入值原样使用：调用方比我更清楚它要给什么协议。
  return base;
}

/**
 * 订阅一条 Run 的事件流。
 *
 * 返回值立刻可用：内部自己建连、握手、订阅、重连（最多 3 次）、心跳与空闲判定。
 * 终态只会回调**一次**（`onEnded`），之后连接关闭。
 *
 * 调用方必须负责在组件/会话结束时调用 `handle.cancel()`——否则连接会活到进程退出。
 */
export function subscribeRun(
  config: HostApiConfig,
  runId: string,
  handlers: RunStreamHandlers,
  options: RunStreamOptions = {},
): RunStreamHandle {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;

  let socket: WebSocket | null = null;
  let closed = false;
  let ended = false;
  let attempts = 0;
  let cursor = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;

  const cleanup = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (socket !== null) {
      // onclose 会再进一次 cleanup；这里先把引用摘掉，避免重入。
      const current = socket;
      socket = null;
      try {
        current.close(1000, "client done");
      } catch {
        // 关闭一个已经不在的 socket 不是错误。
      }
    }
  };

  const finish = (status: RunStreamStatus, text: string | null, reason: string | null) => {
    if (ended) return;
    ended = true;
    cleanup();
    handlers.onEnded(status, text, reason);
  };

  const fail = (error: Error) => {
    if (ended) return;
    ended = true;
    cleanup();
    handlers.onError?.(error);
  };

  /** 重置空闲计时器：收到任何帧都算"还活着"。 */
  const touch = () => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      // 只报错，不编造正文：调用方据此显示"连接中断，可重试"。
      fail(new Error(`run 流 ${idleTimeoutMs}ms 内没有任何帧，判定连接已死`));
    }, idleTimeoutMs);
  };

  const send = (frame: Record<string, unknown>) => {
    if (socket === null || socket.readyState !== 1) return;
    socket.send(JSON.stringify(frame));
  };

  const subscribe = () => {
    send({
      type: "subscribe",
      request_id: `sub_run_${runId}`,
      subscriptions: [{ channel: `run:${runId}`, kind: "run", cursor }],
    });
  };

  const handleFrame = (frame: ServerFrame) => {
    switch (frame.type) {
      case "welcome": {
        if (typeof frame.heartbeat_interval_ms === "number" && frame.heartbeat_interval_ms > 0) {
          if (pingTimer !== null) clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            send({ type: "ping", client_send_ts: Date.now() });
          }, Math.max(pingIntervalMs, frame.heartbeat_interval_ms));
        }
        subscribe();
        return;
      }
      case "subscription_ready": {
        if (frame.state === "resync_required") {
          // 游标已淘汰：对 Run 流来说等价于"这段历史补不回来了"。
          // 不假装成功——交给调用方决定重新拉取还是提示用户。
          fail(new Error("run 流的游标已淘汰（resync_required）"));
          return;
        }
        if (typeof frame.cursor === "number") cursor = frame.cursor;
        return;
      }
      case "event": {
        if (typeof frame.seq === "number") cursor = frame.seq;
        const payload = (frame.payload ?? null) as
          | {
              text?: unknown;
              text_append?: unknown;
              reason?: unknown;
              title?: unknown;
              tool?: unknown;
              ok?: unknown;
              summary?: unknown;
            }
          | null;
        switch (frame.kind) {
          case "step.started": {
            const tool = typeof payload?.tool === "string" ? payload.tool : "";
            const title = typeof payload?.title === "string" ? payload.title : tool;
            if (tool.length > 0 || title.length > 0) {
              handlers.onStepStarted?.({ title, tool });
            }
            return;
          }
          case "step.completed": {
            const tool = typeof payload?.tool === "string" ? payload.tool : "";
            const ok = payload?.ok === true;
            const summary = typeof payload?.summary === "string" ? payload.summary : "";
            if (tool.length > 0) {
              handlers.onStepCompleted?.({ tool, ok, summary });
            }
            return;
          }
          case "run.delta": {
            const chunk = payload?.text_append ?? payload?.text;
            if (typeof chunk === "string" && chunk.length > 0) handlers.onDelta?.(chunk);
            return;
          }
          case "run.snapshot": {
            const text = payload?.text;
            if (typeof text === "string") handlers.onSnapshot?.(text);
            return;
          }
          case "run.completed": {
            const text = payload?.text;
            finish("completed", typeof text === "string" ? text : null, null);
            return;
          }
          case "run.interrupted": {
            const reason = payload?.reason;
            finish("interrupted", null, typeof reason === "string" ? reason : null);
            return;
          }
          default:
            return;
        }
      }
      case "error": {
        fail(new Error(`run 流被拒绝：${frame.code ?? "UNKNOWN"} ${frame.message ?? ""}`.trim()));
        return;
      }
      default:
        // pong / ack / capabilities_changed 等与本次订阅无关，忽略。
        return;
    }
  };

  const open = () => {
    if (closed || ended) return;
    const url = `${toWsBase(config.baseUrl)}/v1/ws${
      config.ticket ? `?ticket=${encodeURIComponent(config.ticket)}` : ""
    }`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (error) {
      fail(new Error(`无法建立 WebSocket：${String(error)}`));
      return;
    }
    socket = ws;
    touch();

    ws.onopen = () => {
      attempts = 0;
      touch();
      send({
        type: "hello",
        device_id: config.deviceId ?? "dev_local_shell",
        client_version: APP_VERSION,
        protocol_version: 1,
        requested_account_id: config.accountId ?? "",
        known_capability_version: 0,
      });
    };

    ws.onmessage = (event: { data: string | ArrayBuffer | Blob }) => {
      touch();
      if (typeof event.data !== "string") return;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(event.data) as ServerFrame;
      } catch {
        return;
      }
      handleFrame(frame);
    };

    ws.onerror = () => {
      // 具体错误由 onclose 统一处理：浏览器/运行时对 onerror 给的细节都不足以定位，
      // 在这里再 fail 一次会让同一次失败回调两遍。
    };

    ws.onclose = () => {
      if (closed || ended) return;
      if (attempts < RECONNECT_LIMIT) {
        attempts += 1;
        // 线性退避：0.5s / 1s / 1.5s。这里不需要抖动——单客户端、单连接，
        // 抖动是为"大量客户端同时重连"准备的。
        const delay = 500 * attempts;
        setTimeout(() => {
          if (closed || ended) return;
          open();
        }, delay);
        return;
      }
      fail(new Error("run 流连接已断开，重连 3 次仍失败"));
    };
  };

  open();

  return {
    cancel: () => {
      if (closed) return;
      closed = true;
      ended = true;
      cleanup();
    },
  };
}

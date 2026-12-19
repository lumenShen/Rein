// Host API 的 HTTP 实现（设备列表已接 GET /v1/devices）。
//
// 传输有两条：命令与查询走 HTTP（本文件），**实时事件走 WebSocket**（见 `ws.ts`）。
//
// 关于历史注释的纠正：这里曾写着「NSH 只提供 fetch，没有 WebSocket」，因此 AI 回复
// 走轮询（每轮 300ms × 最多 60 轮 ≈ 18 秒）。那句话是错的——NSH 的类型里声明了
// `WebSocket`，`docs/verification/2026-12-10-http-and-nsh-network.md` 第 25 节也专门
// 纠正过。轮询现在只作为 **WS 连不上时的降级**，并且它限制的是"多久算死"，
// 不是"多久算完"：一条跑 5 分钟的回复不该被截断，也不该被追加「（回复尚未结束）」。
//
// 边界：
// - 本文件只做传输，不做权限判断、不做缓存、不做重试策略（由调用方决定）；
// - 账号身份来自宿主配置，不由页面自行声明；
// - 所有错误都抛 `HostApiError`，带可读的 `code` 与 `status`，页面据此决定是否提示用户。

// DTO 类型已按域拆到 ./http/types/（ai / agenda / timer / run / server / plugins）。
// 这里只转出，外部仍从 "…/host/http" 取类型。
export * from "./http/types.ts";
export * from "./http/helpers.ts";

import {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MIN_POLL_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  HostApiError,
  createTimedSignal,
  isRecord,
  timeoutLabel,
  toError,
} from "./http/helpers.ts";

import { conversationMethods } from "./http/methods/conversation.ts";
import type { ConversationMethods } from "./http/methods/conversation.ts";
import { agendaMethods } from "./http/methods/agenda.ts";
import type { AgendaMethods } from "./http/methods/agenda.ts";
import { runMethods } from "./http/methods/run.ts";
import type { RunMethods } from "./http/methods/run.ts";
import { modelMethods } from "./http/methods/model.ts";
import type { ModelMethods } from "./http/methods/model.ts";
import { approvalMethods } from "./http/methods/approval.ts";
import type { ApprovalMethods } from "./http/methods/approval.ts";
import { deviceMethods } from "./http/methods/device.ts";
import type { DeviceMethods } from "./http/methods/device.ts";
import { pluginMethods } from "./http/methods/plugin.ts";
import type { PluginMethods } from "./http/methods/plugin.ts";

import type {
  AgendaItemDto,
  AgendaItemInput,
  AgendaSnapshot,
  AgendaWriteResult,
  ApprovalRequestView,
  ConnectorView,
  ConnectorsResponse,
  ConversationList,
  ConversationRow,
  DeviceDto,
  DeviceList,
  DeviceRevokeResult,
  HostApiConfig,
  HostApiTestResponseDto,
  InstallPluginRequestDto,
  MemoriesResponse,
  MemoryEntryView,
  MessageDto,
  MessagePage,
  MessageSearchHit,
  MessageSearchResult,
  PatchPluginRequestDto,
  PluginListResponseDto,
  PluginViewDto,
  ProfileResponse,
  ProviderModelView,
  ProviderView,
  ProvidersResponse,
  ReflectResponse,
  RegisteredToolView,
  RunCreated,
  RunPage,
  RunTrackPointDto,
  ServerHealthDto,
  ServerProbeResult,
  ServerProtocolDto,
  StandingApprovalView,
  StandingApprovalsResponse,
  TimerConfigDto,
  TimerPlanDto,
  TimerPlanRoundDto,
  TimerSnapshot,
  TimerWriteResult,
} from "./http/types.ts";

export class HttpHostApi {
  readonly baseUrl: string;
  readonly headers: Record<string, string>;
  readonly query: string;
  readonly pollIntervalMs: number;
  /** insecure-dev 模式下的账号 id；删除账号时作为 `?confirm=` 的值。 */
  readonly accountId: string | null;
  readonly deviceId: string | null;
  readonly mode: "ticket" | "insecure-dev";
  readonly requestTimeoutMs: number;

  constructor(config: HostApiConfig) {
    const base = config.baseUrl.replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) {
      throw new HostApiError("CONFIG_INVALID", 0, `baseUrl 必须是 http(s) 地址，收到 ${config.baseUrl}`);
    }
    this.baseUrl = base;
    this.accountId = config.accountId ?? null;
    this.deviceId = config.deviceId ?? null;
    this.headers = { "content-type": "application/json" };
    if (config.ticket) {
      // ticket 模式：票据走查询参数（与服务端 /v1/ws 的约定一致）。
      this.mode = "ticket";
      this.query = `?ticket=${encodeURIComponent(config.ticket)}`;
    } else if (config.accountId) {
      // insecure-dev 模式：服务端每次都会打 warn，因为任何能连到端口的人都能冒充账号。
      this.mode = "insecure-dev";
      this.headers["x-rein-account"] = config.accountId;
      this.accountId = config.accountId;
      this.query = "";
    } else {
      throw new HostApiError("CONFIG_INVALID", 0, "必须提供 ticket 或 accountId");
    }
    const raw = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.pollIntervalMs = Math.max(MIN_POLL_INTERVAL_MS, Math.floor(raw));
    const rawTimeout = config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.requestTimeoutMs =
      typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout >= 0
        ? Math.floor(rawTimeout)
        : DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /** 当前连接绑定的服务器根地址。 */
  get baseUrlValue(): string {
    return this.baseUrl;
  }

  /** 当前连接的认证模式。 */
  get authKind(): "ticket" | "insecure-dev" {
    return this.mode;
  }

  /** 当前连接绑定的设备 id。 */
  get boundDeviceId(): string | null {
    return this.deviceId;
  }

  /**
   * 当前连接绑定的账号 id。
   *
   * `insecure-dev` 下来自 `x-rein-account` 配置；ticket 模式下票据里虽然有账号，
   * 但壳不解码也不验签（那是服务端的事），所以这里返回 `null`——界面据此显示
   * 「账号未知」，而不是编一个看起来像真的 id。
   */
  get boundAccountId(): string | null {
    return this.accountId;
  }

  /**
   * 探测任意 Rein 服务器的存活与协议自述（无需认证：`GET /healthz` + `GET /v1/protocol`）。
   *
   * 用于在「服务器连接」界面测试本机服或个人自托管服务器是否可达、认证模式是什么、
   * 存储是否持久化，以及给出真实往返延迟。
   */
  static async probeServer(rawBaseUrl: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<ServerProbeResult> {
    const base = rawBaseUrl.trim().replace(/\/+$/, "");
    const started = Date.now();
    if (!/^https?:\/\//.test(base)) {
      return {
        ok: false,
        baseUrl: base,
        latencyMs: 0,
        health: null,
        protocol: null,
        error: "服务器地址必须以 http:// 或 https:// 开头",
      };
    }
    const timed = createTimedSignal(timeoutMs);
    try {
      const [healthRes, protoRes] = await Promise.all([
        fetch(`${base}/healthz`, { method: "GET", signal: timed.signal }),
        fetch(`${base}/v1/protocol`, { method: "GET", signal: timed.signal }).catch(() => null),
      ]);
      const latencyMs = Math.max(1, Date.now() - started);
      if (!healthRes.ok) {
        const body = await healthRes.text().catch(() => "");
        return {
          ok: false,
          baseUrl: base,
          latencyMs,
          health: null,
          protocol: null,
          error: `服务端健康检查返回 HTTP ${healthRes.status}${body ? `：${body.slice(0, 120)}` : ""}`,
        };
      }
      let health: ServerHealthDto;
      try {
        health = (await healthRes.json()) as ServerHealthDto;
      } catch {
        return {
          ok: false,
          baseUrl: base,
          latencyMs,
          health: null,
          protocol: null,
          error: "服务端健康检查返回了非 JSON 响应",
        };
      }
      if (!isRecord(health) || typeof health.status !== "string") {
        return {
          ok: false,
          baseUrl: base,
          latencyMs,
          health: null,
          protocol: null,
          error: "服务端健康检查响应格式异常",
        };
      }
      let protocol: ServerProtocolDto | null = null;
      if (protoRes && protoRes.ok) {
        const parsed = await protoRes.json().catch(() => null);
        protocol = isRecord(parsed) ? (parsed as unknown as ServerProtocolDto) : null;
      }
      return {
        ok: true,
        baseUrl: base,
        latencyMs,
        health,
        protocol,
      };
    } catch (cause) {
      const latencyMs = Math.max(0, Date.now() - started);
      const rawMsg = timed.timedOut()
        ? `请求超时（${timeoutLabel(timeoutMs)}）`
        : String(cause);
      const blockedHint = /capability|whitelist|allow|denied|forbidden/i.test(rawMsg)
        ? "（当前宿主网络白名单未放行该主机，请在 nsh.json 的 capabilities.network.http 中添加该主机）"
        : "";
      return {
        ok: false,
        baseUrl: base,
        latencyMs,
        health: null,
        protocol: null,
        error: `无法连接 ${base}：${rawMsg}${blockedHint}`,
      };
    } finally {
      timed.clear();
    }
  }

  /** 创建会话，返回 `conv_` 开头的 id。 */

  /**
   * 发送用户消息。
   *
   * `idempotencyKey` 用于「网络断了但服务端已写入」的重发：同一个 key 重发不会产生第二条消息。
   * 调用方应把它持久化（例如存在草稿里），而不是每次重试都换新的。
   */

  /** 按游标读取消息；`afterSeq = 0` 表示从头。 */

  /**
   * 取某个动作的重量建议。
   *
   * 无状态端点：历史组记录由壳送来（它已经有数据），服务端只跑移植过来的算法。
   * 这样壳不必为了一个建议多读一次日程。
   */

  /**
   * 新建或更新日程。
   *
   * 同一个 `item_id` 再提交就是更新（服务端会把 `revision` 加一）。
   * `idempotencyKey` 用于网络重试：同一个 key 重发不会产生第二条事件。
   */

  /** 删除日程。条目不存在时服务端是幂等的，不会报错。 */
  /**
   * 读取日程。
   *
   * 不带 `afterSeq` 时服务端返回**折叠后的当前状态**（`items`）；带 `afterSeq` 时返回
   * 增量事件。壳只关心当前状态，所以这里只用快照形态。
   */
  /**
   * 发起一次 AI Run。
   *
   * 返回的 `status` 只代表**创建时刻**；真正的内容要从 `getRun` 轮询。
   */

  /** 按游标读取 Run 的事件；`status` 由整条流推导，不只反映本页。 */

  /**
   * 请求取消一条仍在生成的 Run。
   *
   * **幂等**：重复取消、取消一条已结束的 Run 都返回成功；服务端对未知 Run 也回 202
   * （否则这个端点会变成 Run 枚举器）。真正的终态由后台任务写入，客户端靠
   * `run.interrupted` 事件感知——**不要在这里本地伪造结束**，否则界面显示"已停止"
   * 而服务端还在生成。
   */
  /**
   * 全文搜索当前账号的消息。
   *
   * 服务端已经做过百分号解码与中文边界处理，`snippet` 里的 `[命中词]` 直接用于高亮。
   */
  /**
   * 读当前配置的模型服务商。
   *
   * 服务端**每次请求都重新读环境**，所以改完配置刷新一次即可看到，不需要重启进程。
   */
  /**
   * 新增或更新一个服务商。校验失败时抛出，`message` 是给人看的一句话（点明是哪一项）。
   */

  /** 删除一个服务商（幂等）。 */

  /** 切换当前使用的模型。传空串表示交回默认选择。 */

  /**
   * 连通性测试：打一次 `{base}/models`。
   *
   * 注意：接口本身成功返回（HTTP 200），**结果在 body 里**——`ok=false` 表示
   * "上游不可用"，不是"服务端出错"。这样界面可以把上游原文直接显示给用户。
   */
  /** 这次 Run 当前等着用户点头的步骤。 */

  /**
   * 交一个审批决定。
   *
   * `always` 的语义是**账号级**：这个工具以后任何操作都不再询问。界面必须先弹确认。
   */
  /** 读本账号的记忆。 */

  /** 手动记一条。 */

  /** 读用户画像（每次聊天完整注入的个人资料）。 */

  /** 保存用户画像。成功返回服务端实际保存的内容与时间。 */

  /** 删除一条记忆。 */

  /** 手动触发一次每日 reflect；`force=true` 可在当天已运行过时强制重跑。 */

  /** 列出当前账号的自动放行规则与已注册工具清单。 */

  /** 撤销指定工具的账号级自动放行（幂等）。 */

  /** 列出 AI 连接器库以及本账号的导入/开关状态。 */

  /** 导入 / 卸载 / 开关一个连接器。 */



  /**
   * 运行中插话：在下一个步边界进入这次回答，不打断当前模型调用或工具执行。
   * Run 已经结束时服务端返回 409 `run_not_running`，调用方应改为发新消息。
   */
  /**
   * 读取番茄钟状态。
   *
   * `remaining_ms` 与 `server_now_ms` 都由服务端算：客户端时钟不可信，
   * 倒计时应以 `ends_at_server_ms` 为准，而不是把本机时间当权威。
   */
  /**
   * 列出会话，按 `updated_at` 降序。
   *
   * 服务端在 `POST /v1/conversations` 与发消息时维护索引表，所以这里能直接列出——
   * 不需要客户端本地保存一份（NSH 壳也没有可靠的本地存储）。
   */

  /**
   * 列出当前账号的设备（含已撤销）。
   *
   * 账号由连接的认证方式决定（insecure-dev 的 `x-rein-account` 头 / ticket 模式的票据），
   * 请求里不接受账号参数——服务端按账号隔离，壳不可能读到别人的设备。
   *
   * 空列表是**真实状态**（这个账号还没配对过设备），调用方必须显示「暂无设备」，
   * 不能退回演示数据；读取失败则抛 `HostApiError`，由界面显示错误与重试。
   */

  /**
   * 撤销当前账号下的一台设备（落盘持久化，后续该设备的新连接握手会被拒）。
   * 注意：已建立的 WebSocket 会话不会被强制踢下线，详见服务端 `devices.rs`。
   */


  /**
   * 取一份专注计划（智能 / 到点 / 按颗数）。
   *
   * 排程规则在服务端（`rein_domain::focus`）：它要读**服务端的**日程与当前时刻，
   * 壳自己算一份必然会与服务端不一致。本方法只把参数拼出去、把结果拿回来。
   */

  /**
   * 删除本账号的全部业务数据（不可逆）。
   *
   * `confirm` 必须是账号 id 本身——服务端要求逐字匹配，所以这里从连接配置里取，
   * 不做任何推导。调用方（设置页）负责**二次确认**，本方法只负责发请求。
   */

  /**
   * 导出本账号的全部数据，返回 NDJSON 原文。
   *
   * 不走 `request`：那个方法假定响应是 JSON。导出是每行一个 JSON 对象，
   * `JSON.parse` 整段会直接失败。
   */

  /** 发送番茄钟命令；`config` 只在 `update_config` 时可带。 */
  /**
   * 按一份计划起跑（`start_plan`）。
   *
   * 颗列表原样来自 `GET /v1/timer/plan`：服务端算好、服务端执行，壳只做搬运。
   * 在壳里再排一次会出现「预览 3 颗、跑 2 颗」。
   */

  /** 进入正计时（`start_count_up`）：不倒数，由用户主动结束。 */


  /** 上传轨迹（幂等覆盖）；另一台设备用 {@link downloadRunTrack} 拉。 */

  /** 拉取轨迹；404 抛 `HostApiError`。 */

  /** 列出当前账号的跨设备活动会话与租约状态（ADR 0004 §6）。 */

  /** 发送活动会话心跳（执行端续租 / 观看端报到）。 */

  /** 幂等停止活动会话（执行端自停或代管端停止，带 lease_epoch fencing）。 */

  /**
   * 轮询新消息，返回取消函数。
   *
   * 串行而不是并发：上一次请求没回来就跳过这一轮。并发轮询在弱网下会让服务端
   * 同时处理多个重叠请求，既浪费又可能乱序覆盖游标。
   */

  /** 列出当前账号的全部插件（内置 + 已安装扩展）、四态、能力、配置与插槽。 */

  /** 更新插件的启用/授权开关、能力授权或配置项。 */

  /** 安装/注册一个新的自定义插件清单。 */

  /** 卸载自定义插件（内置插件不可卸载）。 */

  /** 实时执行一次服务端 `rein-plugin-host` Host API 鉴权探测。 */

  async request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    timeoutMs?: number,
  ): Promise<T> {
    // 把 ticket 查询串拼到 path 上：path 自身可能已带 `?`（例如 listMessages）。
    const separator = path.includes("?") ? "&" : "?";
    const url =
      this.query.length === 0
        ? `${this.baseUrl}${path}`
        : `${this.baseUrl}${path}${separator}${this.query.slice(1)}`;

    const init: RequestInit = {
      method,
      headers: { ...this.headers, ...(extraHeaders ?? {}) },
    };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }

    const effectiveTimeout = timeoutMs ?? this.requestTimeoutMs;
    const timed = createTimedSignal(effectiveTimeout);
    try {
      let response: Response;
      let text: string;
      try {
        // 超时信号覆盖连接与读取响应体的全过程：半开连接上不会永远挂起。
        response = await fetch(url, { ...init, signal: timed.signal });
        text = await response.text();
      } catch (cause) {
        if (timed.timedOut()) {
          throw new HostApiError(
            "NETWORK",
            0,
            `请求超时（${timeoutLabel(effectiveTimeout)}）：${method} ${path}`,
          );
        }
        // 网络层失败与「服务端拒绝」必须区分：前者可重试，后者重试也没用。
        throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
      }

      if (!response.ok) {
        throw toError(response.status, text);
      }
      if (text.length === 0) {
        return undefined as T;
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new HostApiError("BAD_RESPONSE", response.status, "服务端返回了非 JSON 响应");
      }
    } finally {
      timed.clear();
    }
  }
}

export interface HttpHostApi
  extends ConversationMethods,
    AgendaMethods,
    RunMethods,
    ModelMethods,
    ApprovalMethods,
    DeviceMethods,
    PluginMethods {}

Object.assign(
  HttpHostApi.prototype,
  conversationMethods,
  agendaMethods,
  runMethods,
  modelMethods,
  approvalMethods,
  deviceMethods,
  pluginMethods,
);

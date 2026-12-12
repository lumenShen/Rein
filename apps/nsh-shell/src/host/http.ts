// Host API 的 HTTP 实现（设备列表已接 GET /v1/devices）。
//
// 为什么是轮询而不是 WebSocket：NSH 运行时只提供 `fetch`（见官方「网络」文档），
// 没有 WebSocket。服务端的实时通道是 WS，因此壳侧唯一能用的接收方式是 HTTP 轮询。
// 这不是「更好的方案」，是当前运行时能力下的唯一方案；轮询间隔与游标语义在下面写清。
//
// 边界：
// - 本文件只做传输，不做权限判断、不做缓存、不做重试策略（由调用方决定）；
// - 账号身份来自宿主配置，不由页面自行声明；
// - 所有错误都抛 `HostApiError`，带可读的 `code` 与 `status`，页面据此决定是否提示用户。

export interface HostApiConfig {
  /** 形如 `http://127.0.0.1:8080`，结尾斜杠可有可无。 */
  baseUrl: string;
  /** insecure-dev 模式下用于 `x-rein-account` 头。 */
  accountId?: string;
  /** ticket 模式下用于 `?ticket=`。与 accountId 二选一。 */
  ticket?: string;
  /** 轮询间隔，默认 1000ms。低于 250ms 会被夹到 250ms，避免把服务端限流打满。 */
  pollIntervalMs?: number;
}

export interface MessageDto {
  message_id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  text: string;
  seq: number;
  created_at: number;
}

export interface AgendaItemDto {
  item_id: string;
  title: string;
  /** UTC 毫秒。 */
  start_at_utc: number;
  /** UTC 毫秒。 */
  end_at_utc: number;
  /** `proposed` / `confirmed` / `cancelled`。 */
  status: string;
  all_day: boolean;
  revision: number;
  source_plugin?: string | null;
  action_route?: string | null;
  /**
   * `low` / `normal` / `high` / `urgent`。
   *
   * 服务端从 v3 的第一版起就在 `item_view` 里返回它，只是壳的类型没声明，
   * 于是「迁来的优先级」在界面上一直不可见——数据在库里，用户看不到。
   */
  priority?: string | null;
  /** 备注正文。v2 的 `todos.notes` 迁到这里；`null` 表示没有备注。 */
  note?: string | null;
  /** 关联的另一条日程（例如专注块指向它服务的待办）。 */
  related_item_id?: string | null;
  /** 训练明细（仅当这条日程代表一次训练时存在）。 */
  /** 三重得分（派生值，只有带训练明细的条目才有）。 */
  score?: {
    total?: number;
    muscle?: number;
    exercise?: number;
    equipment?: number;
    weakest?: string | null;
    notes?: readonly string[];
    groups?: readonly { key?: string; label?: string; sets?: number }[];
  } | null;
  workout?: {
    exercises?: readonly {
      name?: string;
      sets?: readonly { weight_kg?: number | null; reps?: number | null; warmup?: boolean }[];
    }[];
  } | null;
}

export interface TimerConfigDto {
  focus_ms: number;
  short_break_ms: number;
  long_break_ms: number;
  cycles_before_long_break: number;
}

export interface TimerSnapshot {
  revision: number;
  status: string;
  mode: string;
  config: TimerConfigDto;
  cycle_index: number;
  started_at_server_ms: number | null;
  ends_at_server_ms: number | null;
  remaining_ms: number | null;
  server_now_ms: number;
  updated_by: string | null;
  cursor: number;
}

export interface TimerWriteResult {
  revision: number;
  status: string;
  ends_at_server_ms: number | null;
  remaining_ms: number | null;
  seq: number;
}

/** 计划里的一颗：专注多久、结束后休多久。 */
export interface TimerPlanRoundDto {
  focus_ms: number;
  /** 这颗结束后进入的休息；`null` = 计划到此结束，不排收尾休息。 */
  break_after_ms: number | null;
  long_break: boolean;
}

/** 智能排程命中的时间窗。 */
export interface TimerPlanWindowDto {
  item_id: string;
  title: string;
  start_at_ms: number;
  end_at_ms: number;
}

/**
 * `GET /v1/timer/plan` 的响应。
 *
 * `kind` 与 `buffer_ms` 只在 `mode=smart` 时有值：到点与按颗数既不读日程，
 * 也就没有「情形」与「空档缓冲」，服务端对此返回 `null` 而不是编一个默认值。
 */
export interface TimerPlanDto {
  now_ms: number;
  mode: string;
  kind: string | null;
  available_ms: number;
  buffer_ms: number | null;
  deadline_ms: number | null;
  chosen: TimerPlanWindowDto | null;
  covered: readonly TimerPlanWindowDto[];
  next: TimerPlanWindowDto | null;
  cycles_done: number;
  config: TimerConfigDto;
  plan: {
    source: string;
    focus_ms: number;
    break_ms: number;
    total_focus_ms: number;
    total_ms: number;
    start_at_ms: number;
    ends_at_ms: number;
    deadline_ms: number | null;
    linked_item_id: string | null;
    last_focus_ms: number | null;
    fallback: boolean;
    rounds: readonly TimerPlanRoundDto[];
  } | null;
  /** 内部诊断字段（不属于协议契约）。 */
  source: string;
}
export interface ConversationRow {
  conversation_id: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  /** 服务端若实现了预览才会出现；没有这个字段时侧栏不要编造。 */
  last_message_preview?: string;
}

export interface ConversationList {
  conversations: ConversationRow[];
  has_more: boolean;
}

/**
 * `GET /v1/devices` 的一行设备。
 *
 * 字段名照抄服务端 `apps/server/src/devices.rs::device_json`：`platform` 是小写单词
 * （`windows` / `android` / `web`），时间是毫秒整数。
 *
 * 注意这里**没有 `online`**：服务端没有心跳，只保存 `last_seen_at`（注册或上报能力时
 * 写入，之后不随请求更新）与 `revoked_at`。所以壳不能声称任何设备「在线/离线」——
 * 那会是一句没有数据来源的断言，正是「看起来像真的假数据」的来源。
 */
export interface DeviceDto {
  device_id: string;
  platform: string;
  device_name: string;
  app_version: string;
  protocol_version: number;
  capabilities: string[];
  capability_version: number;
  last_seen_at: number;
  /** 非空表示已撤销；撤销不删除记录，列表里仍会出现。 */
  revoked_at: number | null;
}

export interface DeviceList {
  devices: DeviceDto[];
}
export interface RunCreated {
  run_id: string;
  conversation_id: string;
  status: string;
}

export interface RunEvent {
  kind: string;
  seq: number;
  payload: unknown;
}

export interface RunPage {
  run_id: string;
  events: RunEvent[];
  cursor: number;
  has_more: boolean;
  status: string;
}
export interface AgendaItemInput {
  title: string;
  start_at_utc: number;
  end_at_utc: number;
  all_day?: boolean;
  status?: string;
  priority?: string;
  source_plugin?: string;
  source_entity_id?: string;
  time_zone?: string | null;
  action_route?: string | null;
  /**
   * 备注正文。`null` 表示清空，「没有备注」只有这一种表示。
   */
  note?: string | null;
  /** 省略表示新建；给定表示更新。 */
  item_id?: string | null;
  /**
   * 训练明细（动作 → 组）。只有「从沉浸模式保存一场训练」时才带。
   *
   * 服务端写路径已经支持这个字段：PATCH 未提供时会保留旧明细，
   * 所以改标题不会把练过的组冲掉。
   */
  workout?: {
    exercises: readonly {
      name: string;
      sets: readonly { weight_kg: number | null; reps: number | null; warmup: boolean }[];
    }[];
  } | null;
}

export interface AgendaWriteResult {
  item_id: string;
  revision: number;
  seq: number;
}
export interface AgendaSnapshot {
  items: AgendaItemDto[];
  cursor: number;
  has_more: boolean;
}
export interface MessagePage {
  messages: MessageDto[];
  cursor: number;
  has_more: boolean;
}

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

const MIN_POLL_INTERVAL_MS = 250;
const DEFAULT_POLL_INTERVAL_MS = 1000;

/**
 * 与作业宿主通信的薄传输层。
 *
 * 不做本地缓存：日程与会话的权威数据在服务端，壳只负责展示与触发；
 * 缓存会让「另一台设备改了状态」在壳里看不到，而这正是同步功能存在的理由。
 */
export class HttpHostApi {
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly query: string;
  private readonly pollIntervalMs: number;
  /** insecure-dev 模式下的账号 id；删除账号时作为 `?confirm=` 的值。 */
  private readonly accountId: string | null;

  constructor(config: HostApiConfig) {
    const base = config.baseUrl.replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) {
      throw new HostApiError("CONFIG_INVALID", 0, `baseUrl 必须是 http(s) 地址，收到 ${config.baseUrl}`);
    }
    this.baseUrl = base;
    this.accountId = config.accountId ?? null;
    this.headers = { "content-type": "application/json" };
    if (config.ticket) {
      // ticket 模式：票据走查询参数（与服务端 /v1/ws 的约定一致）。
      this.query = `?ticket=${encodeURIComponent(config.ticket)}`;
    } else if (config.accountId) {
      // insecure-dev 模式：服务端每次都会打 warn，因为任何能连到端口的人都能冒充账号。
      this.headers["x-rein-account"] = config.accountId;
      this.accountId = config.accountId;
      this.query = "";
    } else {
      throw new HostApiError("CONFIG_INVALID", 0, "必须提供 ticket 或 accountId");
    }
    const raw = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.pollIntervalMs = Math.max(MIN_POLL_INTERVAL_MS, Math.floor(raw));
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

  /** 创建会话，返回 `conv_` 开头的 id。 */
  async createConversation(title?: string): Promise<string> {
    const body = title === undefined ? {} : { title };
    const result = await this.request<{ conversation_id: string }>(
      "POST",
      "/v1/conversations",
      body,
    );
    return result.conversation_id;
  }

  /**
   * 发送用户消息。
   *
   * `idempotencyKey` 用于「网络断了但服务端已写入」的重发：同一个 key 重发不会产生第二条消息。
   * 调用方应把它持久化（例如存在草稿里），而不是每次重试都换新的。
   */
  async sendMessage(
    conversationId: string,
    text: string,
    idempotencyKey?: string,
  ): Promise<MessageDto> {
    const extra: Record<string, string> = {};
    if (idempotencyKey) {
      extra["idempotency-key"] = idempotencyKey;
    }
    return this.request<MessageDto>(
      "POST",
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages`,
      { text, role: "user" },
      extra,
    );
  }

  /** 按游标读取消息；`afterSeq = 0` 表示从头。 */
  async listMessages(
    conversationId: string,
    afterSeq: number,
    limit = 200,
  ): Promise<MessagePage> {
    const path =
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages` +
      `?after_seq=${Math.max(0, Math.floor(afterSeq))}&limit=${Math.max(1, Math.floor(limit))}`;
    return this.request<MessagePage>("GET", path);
  }

  /**
   * 取某个动作的重量建议。
   *
   * 无状态端点：历史组记录由壳送来（它已经有数据），服务端只跑移植过来的算法。
   * 这样壳不必为了一个建议多读一次日程。
   */
  async requestAdvice(input: {
    readonly exercises: readonly string[];
    readonly history: readonly {
      readonly date: string;
      readonly name: string;
      readonly weight_kg: number | null;
      readonly reps: number | null;
      readonly workout_id: number;
    }[];
  }): Promise<{
    summary?: string;
    per_exercise?: readonly {
      name?: string;
      has_history?: boolean;
      suggested_weight?: number | null;
      suggested_reps?: number | null;
      suggested_sets?: number | null;
      last_weight?: number | null;
      last_reps?: number | null;
      last_date?: string | null;
      /** 近几次训练 e1RM 的加权基线：状态板上的「个人 1RM」 */
      baseline_e1rm?: number | null;
      rationale?: readonly string[];
    }[];
    heatmap?: {
      average?: number;
      summary?: string;
      trained?: number;
      total?: number;
      groups?: readonly {
        key?: string;
        label?: string;
        score?: number;
        level?: number;
        band?: string;
        sets?: number;
      }[];
    };
  }> {
    const response = await fetch(`${this.baseUrl}/v1/training/advice`, {
      method: "POST",
      headers: { ...this.headers, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      throw new HostApiError("ADVICE_FAILED", response.status, await response.text());
    }
    return (await response.json()) as never;
  }

  /**
   * 新建或更新日程。
   *
   * 同一个 `item_id` 再提交就是更新（服务端会把 `revision` 加一）。
   * `idempotencyKey` 用于网络重试：同一个 key 重发不会产生第二条事件。
   */
  async saveAgendaItem(
    input: AgendaItemInput,
    idempotencyKey?: string,
  ): Promise<AgendaWriteResult> {
    const extra: Record<string, string> = {};
    if (idempotencyKey) {
      extra["idempotency-key"] = idempotencyKey;
    }
    return this.request<AgendaWriteResult>("POST", "/v1/agenda", input, extra);
  }

  /** 删除日程。条目不存在时服务端是幂等的，不会报错。 */
  async deleteAgendaItem(itemId: string): Promise<void> {
    await this.request<void>("DELETE", `/v1/agenda/${encodeURIComponent(itemId)}`);
  }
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
  async createRun(conversationId: string, prompt: string): Promise<RunCreated> {
    return this.request<RunCreated>("POST", "/v1/runs", {
      conversation_id: conversationId,
      prompt,
    });
  }

  /** 按游标读取 Run 的事件；`status` 由整条流推导，不只反映本页。 */
  async getRun(runId: string, afterSeq = 0): Promise<RunPage> {
    const path = `/v1/runs/${encodeURIComponent(runId)}?after_seq=${Math.max(0, Math.floor(afterSeq))}`;
    return this.request<RunPage>("GET", path);
  }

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
  async listConversations(limit = 200): Promise<ConversationList> {
    return this.request<ConversationList>(
      "GET",
      `/v1/conversations?limit=${Math.max(1, Math.floor(limit))}`,
    );
  }

  /**
   * 列出当前账号的设备（含已撤销）。
   *
   * 账号由连接的认证方式决定（insecure-dev 的 `x-rein-account` 头 / ticket 模式的票据），
   * 请求里不接受账号参数——服务端按账号隔离，壳不可能读到别人的设备。
   *
   * 空列表是**真实状态**（这个账号还没配对过设备），调用方必须显示「暂无设备」，
   * 不能退回演示数据；读取失败则抛 `HostApiError`，由界面显示错误与重试。
   */
  async listDevices(): Promise<DeviceList> {
    return this.request<DeviceList>("GET", "/v1/devices");
  }

  async getTimer(): Promise<TimerSnapshot> {
    return this.request<TimerSnapshot>("GET", "/v1/timer");
  }

  /**
   * 取一份专注计划（智能 / 到点 / 按颗数）。
   *
   * 排程规则在服务端（`rein_domain::focus`）：它要读**服务端的**日程与当前时刻，
   * 壳自己算一份必然会与服务端不一致。本方法只把参数拼出去、把结果拿回来。
   */
  async getTimerPlan(query: string): Promise<TimerPlanDto> {
    const suffix = query.length === 0 ? "" : `?${query}`;
    return this.request<TimerPlanDto>("GET", `/v1/timer/plan${suffix}`);
  }

  /**
   * 删除本账号的全部业务数据（不可逆）。
   *
   * `confirm` 必须是账号 id 本身——服务端要求逐字匹配，所以这里从连接配置里取，
   * 不做任何推导。调用方（设置页）负责**二次确认**，本方法只负责发请求。
   */
  async deleteAccount(): Promise<{ deleted: boolean; events: number; conversations: number }> {
    const account = this.accountId;
    if (!account) {
      throw new HostApiError("BAD_REQUEST", 0, "当前连接没有账号 id，无法删除");
    }
    return this.request<{ deleted: boolean; events: number; conversations: number }>(
      "DELETE",
      `/v1/account?confirm=${encodeURIComponent(account)}`,
    );
  }

  /**
   * 导出本账号的全部数据，返回 NDJSON 原文。
   *
   * 不走 `request`：那个方法假定响应是 JSON。导出是每行一个 JSON 对象，
   * `JSON.parse` 整段会直接失败。
   */
  async exportAccount(): Promise<string> {
    const separator = this.query.length === 0 ? "" : `?${this.query.slice(1)}`;
    const url = `${this.baseUrl}/v1/export${separator}`;
    let response: Response;
    try {
      response = await fetch(url, { method: "GET", headers: this.headers });
    } catch (cause) {
      throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
    }
    const text = await response.text();
    if (!response.ok) {
      throw toError(response.status, text);
    }
    return text;
  }

  /** 发送番茄钟命令；`config` 只在 `update_config` 时可带。 */
  async sendTimerCommand(
    command: string,
    config?: TimerConfigDto,
    idempotencyKey?: string,
  ): Promise<TimerWriteResult> {
    const body: { command: string; config?: TimerConfigDto } = { command };
    if (config) {
      body.config = config;
    }
    const extra: Record<string, string> = {};
    if (idempotencyKey) {
      extra["idempotency-key"] = idempotencyKey;
    }
    return this.request<TimerWriteResult>("POST", "/v1/timer", body, extra);
  }

  async listAgenda(from?: number, to?: number, offset?: number): Promise<AgendaSnapshot> {
    const params: string[] = [];
    if (from !== undefined) {
      params.push(`from=${Math.floor(from)}`);
    }
    if (to !== undefined) {
      params.push(`to=${Math.floor(to)}`);
    }
    // 服务端默认每页 200 条、上限 500。不传 `offset` 就只能拿到第一页——
    // 数据一多，后面的日期在界面上永远看不到（2026-12-11 在真实库里发现）。
    if (offset !== undefined && offset > 0) {
      params.push(`offset=${Math.floor(offset)}`);
    }
    const query = params.length > 0 ? `?${params.join("&")}` : "";
    return this.request<AgendaSnapshot>("GET", `/v1/agenda${query}`);
  }
  /**
   * 轮询新消息，返回取消函数。
   *
   * 串行而不是并发：上一次请求没回来就跳过这一轮。并发轮询在弱网下会让服务端
   * 同时处理多个重叠请求，既浪费又可能乱序覆盖游标。
   */
  pollMessages(
    conversationId: string,
    fromSeq: number,
    onPage: (page: MessagePage) => void,
    onError?: (error: unknown) => void,
  ): () => void {
    let cursor = fromSeq;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;

    const tick = async () => {
      if (stopped || inFlight) {
        return;
      }
      inFlight = true;
      try {
        const page = await this.listMessages(conversationId, cursor);
        if (stopped) {
          return;
        }
        cursor = page.cursor;
        if (page.messages.length > 0) {
          onPage(page);
        }
      } catch (error) {
        if (!stopped && onError) {
          onError(error);
        }
      } finally {
        inFlight = false;
        if (!stopped) {
          timer = setTimeout(tick, this.pollIntervalMs);
        }
      }
    };

    timer = setTimeout(tick, this.pollIntervalMs);

    return () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }

  private async request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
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

    let response: Response;
    try {
      response = await fetch(url, init);
    } catch (cause) {
      // 网络层失败与「服务端拒绝」必须区分：前者可重试，后者重试也没用。
      throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
    }

    const text = await response.text();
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
  }
}

function toError(status: number, body: string): HostApiError {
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

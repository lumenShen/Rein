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

export interface HostApiConfig {
  /** 形如 `http://127.0.0.1:8080`，结尾斜杠可有可无。 */
  baseUrl: string;
  /** insecure-dev 模式下用于 `x-rein-account` 头。 */
  accountId?: string;
/**
   * 设备 ID（WS `hello` 帧用）。`insecure-dev` 下由客户端自报；
   * ticket 模式下必须与票据里的设备一致，否则握手被拒。
   */
  deviceId?: string;
  /** ticket 模式下用于 `?ticket=`。与 accountId 二选一。 */
  ticket?: string;
  /** 轮询间隔，默认 1000ms。低于 250ms 会被夹到 250ms，避免把服务端限流打满。 */
  pollIntervalMs?: number;
  /**
   * 单次 HTTP 请求的超时上限（毫秒），默认 15000。
   *
   * 设为 `0` 表示不设超时（仅测试或特殊嵌入场景使用）。超时按 `NETWORK` 错误上报，
   * 这样断网容错层（`ResilientHostApi`）会照常退回本机，而不是让界面永远转圈。
   */
  requestTimeoutMs?: number;
}

/**
 * 消息的一部分。形状与服务端 `rein_domain::message::MessagePart` 一致。
 *
 * `kind` 是判别式：**未知 kind 必须整条跳过**，不能退化成正文渲染——
 * 否则新服务端加了新 part，旧壳会把"工具调用"当成一段话念给用户。
 */
export type MessagePartDto =
  | { kind: "text"; text: string; format?: "plain" | "markdown" }
  | { kind: "step"; title: string; tool: string; status: "running" | "completed" | "failed" }
  | {
      kind: "approval";
      grant_id: string;
      name: string;
      risk: "read_only" | "writes_own_data" | "destructive";
      state: "pending" | "granted" | "denied" | "expired";
    }
  | {
      kind: "card";
      card: { kind: string; title: string; body: string; route?: string };
    }
  | {
      kind: "attachment";
      attachment: { kind: "image" | "file" | "voice" | "other"; name: string; size: number };
    };

/** 一条搜索命中。 */
export interface MessageSearchHit {
  message_id: string;
  conversation_id: string;
  role: string;
  /** 命中词被 `[]` 包着——直接按它高亮，不要再自己找一遍。 */
  snippet: string;
}

/** 搜索响应。`truncated` 为真表示"会话太多，只搜了一部分"。 */
export interface MessageSearchResult {
  hits: readonly MessageSearchHit[];
  scanned_conversations: number;
  truncated: boolean;
}

/** 一个模型（服务端 `/v1/providers` 的视图，不是配置本体）。 */
export interface ProviderModelView {
  id: string;
  display_name: string;
  deployment: string | null;
  /** 上下文长度（token）。`null` 表示服务商没声明。 */
  max_tokens: number | null;
  supports_tools: boolean;
  capabilities: string[];
}

/** 一个模型服务商。`api_key` 永远是打码后的值。 */
export interface ProviderView {
  id: string;
  name: string;
  base_url: string;
  enabled: boolean;
  has_key: boolean;
  api_key: string;
  models: ProviderModelView[];
}

/**
 * `/v1/providers` 的响应。
 *
 * `warnings` 是被忽略的配置条目（写错的 `+`、未知能力标签）。界面**必须**显示它——
 * 静默吞掉等于让用户配错了也不知道。
 */
/** 一条记忆（AI 记住的事实）。 */
export interface MemoryEntryView {
  memory_id: string;
  kind: string;
  content: string;
  /** `user_explicit` / `imported` / `model_candidate`。 */
  source: string;
  confidence: number;
  created_at: number;
}

/** `GET /v1/memories` 的响应。 */
export interface MemoriesResponse {
  memories: MemoryEntryView[];
  /** 记忆文件位置——用户想手改或核对时要能找到它。 */
  config_path: string;
  /** 解析失败的行数。>0 必须显示：那意味着"有些记忆读不出来了"。 */
  corrupt_lines: number;
}
/** 一条等待用户点头的步骤。 */
export interface ApprovalRequestView {
  request_id: string;
  tool: string;
  title: string;
  /** `read_only` / `writes_own_data` / `destructive`。 */
  risk: string;
}

/** `POST /v1/reflect` 的响应。 */
export interface ReflectResponse {
  memory_ids: string[];
  skipped: number;
  material_count: number;
  already_ran_today?: boolean;
  written?: number;
}

/** 一条账号级「以后都不用问」放行记录。 */
export interface StandingApprovalView {
  tool: string;
  title: string;
  risk: string;
  created_at_ms: number;
}

/** 服务端已注册的 AI 工具摘要。 */
export interface RegisteredToolView {
  name: string;
  summary: string;
  risk: string;
}

/** `GET /v1/approvals/standing` 的响应。 */
export interface StandingApprovalsResponse {
  standing: StandingApprovalView[];
  tools: RegisteredToolView[];
}

/** 用户画像（每次聊天完整注入的个人资料）。 */
export interface ProfileResponse {
  profile: string;
  config_path: string;
  updated_at_ms: number;
}

/** 连接器里的一个工具。 */
export interface ConnectorToolView {
  name: string;
  summary: string;
  risk: string;
  needs_approval: boolean;
  registered: boolean;
}

/** 一个 AI 连接器（工具分组）。 */
export interface ConnectorView {
  id: string;
  name: string;
  description: string;
  icon: string;
  /** “目标循环”等 loop 能力会标出来。 */
  is_loop: boolean;
  source: string;
  installed: boolean;
  enabled: boolean;
  default_installed: boolean;
  tools: ConnectorToolView[];
}

export interface ConnectorsResponse {
  connectors: ConnectorView[];
  config_path: string;
}

export interface PluginConfigOptionDto {
  value: string;
  label: string;
}

export interface PluginConfigFieldDto {
  key: string;
  label: string;
  description: string;
  kind: "boolean" | "select" | "number" | "string";
  default_value: unknown;
  options?: PluginConfigOptionDto[];
  min?: number;
  max?: number;
  unit?: string;
}

export interface PluginCapabilityDto {
  id: string;
  label: string;
  risk: "read" | "write" | "sensitive_read" | "high_risk_write";
  granted: boolean;
}

export interface PluginSlotDto {
  id: string;
  kind:
    | "nav_entry"
    | "agenda_projection"
    | "agenda_detail_slot"
    | "shell_dock"
    | "overlay_immersive"
    | "sync_stream"
    | "host_api";
  label: string;
  target: string;
  description: string;
  mounted: boolean;
  status_reason: string;
  config_key?: string | null;
  route?: string | null;
}

export interface HostApiSummaryDto {
  name: string;
  capability: string;
  version: number;
  timeout_ms: number;
  max_payload_bytes: number;
  authorized: boolean;
}

export interface PluginViewDto {
  id: string;
  name: string;
  description: string;
  icon: string;
  version: string;
  builtin: boolean;
  host_api: number;
  min_app_version: string;
  platforms: string[];
  entry: string;
  routes: string[];
  sync_streams: string[];
  states: {
    installed: boolean;
    enabled: boolean;
    entitled: boolean;
    supported: boolean;
  };
  active: boolean;
  blockers: string[];
  capabilities: PluginCapabilityDto[];
  slots: PluginSlotDto[];
  config_schema: PluginConfigFieldDto[];
  config: Record<string, unknown>;
  host_apis: HostApiSummaryDto[];
}

export interface PluginListResponseDto {
  plugins: PluginViewDto[];
  config_path: string;
  host_api_version: number;
  app_version: string;
  platform: string;
}

export interface PatchPluginRequestDto {
  enabled?: boolean;
  entitled?: boolean;
  capabilities?: Record<string, boolean>;
  revoke_all_capabilities?: boolean;
  config?: Record<string, unknown>;
}

export interface InstallPluginRequestDto {
  manifest: Record<string, unknown>;
  name?: string;
  description?: string;
  icon?: string;
}

export interface HostApiTestResponseDto {
  allowed: boolean;
  plugin_id: string;
  api_name: string;
  required_capability: string | null;
  code: string;
  message: string;
  timeout_ms: number | null;
  max_payload_bytes: number | null;
}
export interface ProvidersResponse {
  configured: boolean;
  providers: ProviderView[];
  active: { provider: string; model: string; requested_missing: string | null } | null;
  warnings: string[];
  /** 配置文件位置：用户手改时要知道它在哪。 */
  config_path: string;
}

export interface MessageDto {
  message_id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  /** 纯文本投影。`parts` 存在时以 `parts` 为准（同一份内容的旧视图）。 */
  text: string;
  /** 结构化内容。只有正文的老消息可能没有它。 */
  parts?: MessagePartDto[];
  state?: "streaming" | "final" | "failed" | "stopped";
  run_id?: string | null;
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
  /** `proposed` / `confirmed` / `cancelled` / `in_progress` / `completed`。 */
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
  /** 来源实体 ID：投影键的第二段，插件用它把自己的业务实体对上来。 */
  source_entity_id?: string | null;
  /** 系列标识：同一重复系列的多条 occurrence 共享它。 */
  series_id?: string | null;
  /** 原始 IANA 时区；`null` 表示按查看者本地时区显示。 */
  time_zone?: string | null;
  /** 重复规则（服务端已按它展开过 occurrence；这里只用于展示与编辑）。 */
  recurrence?: AgendaRecurrenceDto | null;
  /** 自定义位置。 */
  location?: string | null;
  /** 附件元数据。 */
  attachments?: readonly AgendaAttachmentDto[] | null;
  /** 打卡状态；`null` / 缺省 = 这条日程不支持打卡。 */
  check_in?: AgendaCheckInDto | null;
  /** 来源插件填写的详情插槽。 */
  detail?: AgendaDetailDto | null;
  /** 生效的字段归属（服务端已按来源推导）；缺省时壳自己推导。 */
  sync_mode?: string | null;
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
      sets?: readonly {
        weight_kg?: number | null;
        reps?: number | null;
        warmup?: boolean;
        /** 负重读法（stack/side/total/hand/assist/band/bw） */
        load_basis?: string | null;
        /** 这一组只覆盖一侧（单臂 / 单腿） */
        unilateral?: boolean | null;
      }[];
    }[];
    heart_rate?: HeartRateSummaryDto | null;
    /** 跑步摘要；与 heart_rate 同一约定：没有就不写。 */
    run?: RunSummaryDto | null;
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
  /**
   * 正计时已累计毫秒；其它模式为 `null`。
   *
   * 与 `remaining_ms` 互斥：正计时没有「还剩」，读数只能从这里来。少这个字段的结果是
   * 正计时页永远显示配置时长，看起来像「没开始」。
   */
  elapsed_ms: number | null;
  /**
   * 正在执行的计划（颗列表 + 当前第几颗）；没有计划为 `null`。
   *
   * 有它，页面上的「第 2 颗 / 共 3 颗」说的就是**真正在跑的那份**计划；没有它，只能拿
   * 「如果现在开始会怎么排」的预览去凑，于是跑 3 颗的计划会显示成「共 4 颗」。
   */
  plan: { rounds: TimerPlanRoundDto[]; index: number } | null;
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

/** `start_plan` 里的一颗（毫秒，与领域层的 `FocusRound` 同形）。 */
export interface TimerPlanRoundDto {
  focus_ms: number;
  break_after_ms: number | null;
  long_break: boolean;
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
  /**
   * 夜间终点（本地 22:00，由壳换算成 UTC 毫秒后传上去）：智能排程的计划终点不晚于它。
   * `null` = 这次没设（老客户端 / 显式模式）。
   */
  cutoff_ms: number | null;
  /**
   * 规则性拒绝的原因：`past_night_cutoff` = 会排进夜里（或已过终点）。
   * 与「时间太短」不同——后者换个数就能排，前者要用户自己用「到点」选时间。
   */
  blocked: string | null;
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

export interface DeviceRevokeResult {
  revoked: boolean;
  device_id: string;
  already?: boolean;
  revoked_at: number;
  already_connected?: boolean;
  disconnected?: boolean;
}

export interface ServerHealthDto {
  status: string;
  service: string;
  version: string;
  protocol_version: number;
  uptime_ms: number;
}

export interface ServerProtocolDto {
  protocol_version: number;
  min_supported_version: number;
  auth_mode: string;
  env: string;
  server_store: string;
  tls_mode: string;
  features?: {
    realtime?: string;
    persistence?: string;
    ai_runs?: string;
  };
}

export interface ServerProbeResult {
  ok: boolean;
  baseUrl: string;
  latencyMs: number;
  health: ServerHealthDto | null;
  protocol: ServerProtocolDto | null;
  error?: string;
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
/**
 * 日程附件（元数据）。`uri` 可以是 `https://`、`file://` 或插件路由，
 * 壳原样交给系统打开——解析前缀只会让未知协议变成打不开的附件。
 */
export interface AgendaAttachmentDto {
  id: string;
  name: string;
  mime?: string | null;
  size_bytes?: number | null;
  uri: string;
}

/** 打卡状态：`count` 已打卡、`need` 目标次数。 */
export interface AgendaCheckInDto {
  count: number;
  need: number;
  last_completed_at?: number | null;
}

/** 来源插件插槽里的一个只读字段。 */
export interface AgendaDetailFieldDto {
  key: string;
  label: string;
  value: string;
  tone?: string | null;
}

/** 来源插件插槽里的一个深链。 */
export interface AgendaDetailLinkDto {
  label: string;
  route: string;
}

/** 来源插件填写的详情插槽；壳不解释字段内容。 */
export interface AgendaDetailDto {
  summary?: string | null;
  fields?: readonly AgendaDetailFieldDto[] | null;
  links?: readonly AgendaDetailLinkDto[] | null;
}

/** 重复规则（与 Rust `RecurrenceRule` 的 serde 形状一致，`weekdays` 用 ISO 1..7）。 */
export interface AgendaRecurrenceDto {
  interval_weeks: number;
  weekdays: readonly number[];
  until?: number | null;
}

export interface AgendaItemInput {
  title: string;
  start_at_utc: number;
  end_at_utc: number;
  all_day?: boolean;
  status?: string;
  priority?: string;
  source_plugin?: string;
  source_entity_id?: string | null;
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
    /** 这次训练的心率摘要；没有设备或没有读数时省略。 */
    heart_rate?: HeartRateSummaryDto | null;
    /** 跑步摘要（与心率并存或二选一）。 */
    run?: RunSummaryDto | null;
  } | null;
  /**
   * 重复规则。带上它就必须同时带 `series_id`（领域校验：单次实例不能冒充系列）。
   * `null` = 取消重复。
   */
  recurrence?: AgendaRecurrenceDto | null;
  /** 系列标识；换重复方式时保持同一个值，改系列才换。 */
  series_id?: string | null;
  /** 自定义位置；`null` = 清空。 */
  location?: string | null;
  /** 附件元数据；`[]` = 清空。 */
  attachments?: readonly AgendaAttachmentDto[];
  /** 打卡状态；`null` = 关掉打卡。 */
  check_in?: AgendaCheckInDto | null;
  /** 插件插槽（通常只由插件写入，壳编辑时不应改写）。 */
  detail?: AgendaDetailDto | null;
  /** 生效的字段归属；一般由服务端按来源推导，壳只在需要时显式声明。 */
  sync_mode?: string | null;
  /** 关联的另一条日程。 */
  related_item_id?: string | null;
}

export interface HeartRateSummaryDto {
  sample_count: number;
  started_at_ms: number;
  ended_at_ms: number;
  min_bpm: number;
  max_bpm: number;
  avg_bpm: number;
  max_hr_bpm: number;
  max_hr_source: string;
  zone_seconds: readonly number[];
  gap_seconds: number;
  contact_lost_samples: number;
}

/** 跑步摘要的线上形状（与 Rust RunSummary 一致）。 */
export interface RunSummaryDto {
  distance_m: number;
  duration_s: number;
  moving_s: number;
  paused_s: number;
  auto_paused_s: number;
  auto_pause_count: number;
  avg_pace_s_per_km: number | null;
  best_pace_s_per_km: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  kcal: number | null;
  kcal_source: string | null;
  splits: readonly {
    index: number;
    distance_m: number;
    duration_s: number;
    pace_s_per_km: number | null;
    ascent_m: number | null;
    suspect: boolean;
  }[];
  gaps: { count: number; seconds: number; meters: number };
  track: {
    id: string;
    points: number;
    encoding: string;
    distance_m: number;
    synced: boolean;
    bytes: number | null;
  };
  goal:
    | { kind: "open" }
    | { kind: "time"; target_s: number }
    | { kind: "distance"; target_m: number };
  goal_achieved: boolean | null;
  source: string;
  algorithm: string;
  started_at_ms: number;
  ended_at_ms: number;
}

export interface RunTrackPointDto {
  t_ms: number;
  lat: number;
  lon: number;
  acc_m: number;
  alt_m: number | null;
  alt_acc_m: number | null;
  brk: boolean;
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
/** 默认请求超时：半开连接/不可达主机上不能让界面无限等。 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
/** 探活超时：探测界面需要快速给出结论。 */
export const PROBE_TIMEOUT_MS = 8_000;

/** 响应形状守卫：线上数据只按 TS 类型信任是不够的，畸形响应必须报 BAD_RESPONSE 而不是让页面崩。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badResponse(path: string, detail: string): HostApiError {
  return new HostApiError("BAD_RESPONSE", 200, `服务端响应格式异常（${path}）：${detail}`);
}

function expectArray(value: unknown, field: string, path: string): unknown[] {
  if (!isRecord(value)) {
    throw badResponse(path, "响应不是对象");
  }
  const raw = value[field];
  if (!Array.isArray(raw)) {
    throw badResponse(path, `缺少数组字段 ${field}`);
  }
  return raw;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** 连接器响应的形状清洗：坏条目不能带着 undefined 进入界面。 */
function sanitizeConnector(raw: unknown): ConnectorView {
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
function createTimedSignal(timeoutMs: number): TimedSignal {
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

function timeoutLabel(timeoutMs: number): string {
  return timeoutMs >= 1000 ? `${Math.round(timeoutMs / 100) / 10} 秒` : `${Math.max(1, Math.round(timeoutMs))} ms`;
}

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
  private readonly deviceId: string | null;
  private readonly mode: "ticket" | "insecure-dev";
  private readonly requestTimeoutMs: number;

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
    const raw: unknown = await this.request<MessagePage>("GET", path);
    const body = isRecord(raw) ? raw : {};
    const messages: MessageDto[] = expectArray(raw, "messages", path)
      .filter(isRecord)
      .filter((message) => typeof message.message_id === "string")
      .map((message) => ({
        ...(message as unknown as MessageDto),
        text: typeof message.text === "string" ? message.text : "",
        role:
          message.role === "assistant" || message.role === "system"
            ? message.role
            : "user",
      }));
    return {
      ...(body as unknown as MessagePage),
      messages,
      cursor: finiteNumber(body.cursor, 0),
      has_more: body.has_more === true,
    };
  }

  /**
   * 取某个动作的重量建议。
   *
   * 无状态端点：历史组记录由壳送来（它已经有数据），服务端只跑移植过来的算法。
   * 这样壳不必为了一个建议多读一次日程。
   */
  async requestAdvice(input: {
    readonly exercises: readonly string[];
    /**
     * 动作名 → 动作库英文 target。
     *
     * 服务端用它定主攻肌群：比从中文名猜准，「器械推肩」这类口语名只能靠它。
     */
    readonly targets?: Readonly<Record<string, string>>;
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
      /** measured / transferred / first */
      confidence?: string;
      transfer_from?: string | null;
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
        /** 该组本周目标区间的下限 / 最佳 / 上限（MEV / MAV / MRV） */
        mev?: number | null;
        mav?: number | null;
        mrv?: number | null;
      }[];
    };
  }> {
    const timed = createTimedSignal(this.requestTimeoutMs);
    try {
      let response: Response;
      let text: string;
      try {
        response = await fetch(`${this.baseUrl}/v1/training/advice`, {
          method: "POST",
          headers: { ...this.headers, "content-type": "application/json" },
          body: JSON.stringify(input),
          signal: timed.signal,
        });
        text = await response.text();
      } catch (cause) {
        if (timed.timedOut()) {
          throw new HostApiError(
            "NETWORK",
            0,
            `请求超时（${timeoutLabel(this.requestTimeoutMs)}）：POST /v1/training/advice`,
          );
        }
        throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
      }
      if (!response.ok) {
        throw new HostApiError("ADVICE_FAILED", response.status, text);
      }
      try {
        return JSON.parse(text) as never;
      } catch {
        throw badResponse("/v1/training/advice", "返回了非 JSON 响应");
      }
    } finally {
      timed.clear();
    }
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
  async upsertProvider(draft: {
    id: string;
    name: string;
    baseUrl: string;
    /** 留空表示不改动已有的密钥。 */
    apiKey: string;
    modelList: string;
  }): Promise<ProvidersResponse> {
    return this.request<ProvidersResponse>("POST", "/v1/providers", {
      id: draft.id,
      name: draft.name,
      base_url: draft.baseUrl,
      api_key: draft.apiKey,
      model_list: draft.modelList,
    });
  }

  /** 删除一个服务商（幂等）。 */
  async deleteProvider(id: string): Promise<ProvidersResponse> {
    return this.request<ProvidersResponse>(
      "DELETE",
      `/v1/providers/${encodeURIComponent(id)}`,
    );
  }

  /** 切换当前使用的模型。传空串表示交回默认选择。 */
  async setActiveModel(model: string): Promise<ProvidersResponse> {
    return this.request<ProvidersResponse>("POST", "/v1/providers/active", { model });
  }

  /**
   * 连通性测试：打一次 `{base}/models`。
   *
   * 注意：接口本身成功返回（HTTP 200），**结果在 body 里**——`ok=false` 表示
   * "上游不可用"，不是"服务端出错"。这样界面可以把上游原文直接显示给用户。
   */
  async testProvider(id: string): Promise<{
    ok: boolean;
    status?: number;
    model_count?: number;
    message: string;
  }> {
    // 连通性测试要等上游模型服务响应，允许比普通请求更久。
    return this.request("POST", "/v1/providers/test", { id }, undefined, Math.max(this.requestTimeoutMs, 45_000));
  }
  /** 这次 Run 当前等着用户点头的步骤。 */
  async listApprovals(runId: string): Promise<ApprovalRequestView[]> {
    const path = `/v1/runs/${encodeURIComponent(runId)}/approvals`;
    const result: unknown = await this.request<{ approvals: ApprovalRequestView[] }>("GET", path);
    return expectArray(result, "approvals", path).filter(
      (entry): entry is ApprovalRequestView =>
        isRecord(entry) &&
        typeof entry.request_id === "string" &&
        typeof entry.tool === "string",
    );
  }

  /**
   * 交一个审批决定。
   *
   * `always` 的语义是**账号级**：这个工具以后任何操作都不再询问。界面必须先弹确认。
   */
  async decideApproval(
    runId: string,
    requestId: string,
    decision: "once" | "always" | "deny",
  ): Promise<void> {
    await this.request<unknown>(
      "POST",
      `/v1/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(requestId)}`,
      { decision },
    );
  }
  /** 读本账号的记忆。 */
  async listMemories(): Promise<MemoriesResponse> {
    const raw: unknown = await this.request<MemoriesResponse>("GET", "/v1/memories");
    const body = isRecord(raw) ? raw : {};
    const memories = expectArray(raw, "memories", "/v1/memories").filter(
      (entry): entry is MemoryEntryView =>
        isRecord(entry) && typeof entry.memory_id === "string" && typeof entry.content === "string",
    );
    return {
      ...(body as unknown as MemoriesResponse),
      memories,
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      corrupt_lines: finiteNumber(body.corrupt_lines, 0),
    };
  }

  /** 手动记一条。 */
  async createMemory(content: string): Promise<{ memory_id: string }> {
    return this.request("POST", "/v1/memories", { content });
  }

  /** 读用户画像（每次聊天完整注入的个人资料）。 */
  async getProfile(): Promise<ProfileResponse> {
    const raw: unknown = await this.request<ProfileResponse>("GET", "/v1/profile");
    const body = isRecord(raw) ? raw : {};
    return {
      profile: typeof body.profile === "string" ? body.profile : "",
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      updated_at_ms: finiteNumber(body.updated_at_ms, 0),
    };
  }

  /** 保存用户画像。成功返回服务端实际保存的内容与时间。 */
  async saveProfile(profile: string): Promise<ProfileResponse> {
    return this.request<ProfileResponse>("PUT", "/v1/profile", { profile });
  }

  /** 删除一条记忆。 */
  async deleteMemory(memoryId: string): Promise<void> {
    await this.request<unknown>(
      "DELETE",
      `/v1/memories/${encodeURIComponent(memoryId)}`,
    );
  }

  /** 手动触发一次每日 reflect；`force=true` 可在当天已运行过时强制重跑。 */
  async runReflect(force = false): Promise<ReflectResponse> {
    // reflect 可能要调用模型，给足时间；超时仍然会落到 NETWORK 而不是无限等待。
    return this.request<ReflectResponse>(
      "POST",
      force ? "/v1/reflect?force=true" : "/v1/reflect",
      {},
      undefined,
      Math.max(this.requestTimeoutMs, 60_000),
    );
  }

  /** 列出当前账号的自动放行规则与已注册工具清单。 */
  async listStandingApprovals(): Promise<StandingApprovalsResponse> {
    const path = "/v1/approvals/standing";
    const raw: unknown = await this.request<StandingApprovalsResponse>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as StandingApprovalsResponse),
      standing: expectArray(raw, "standing", path).filter(
        (entry): entry is StandingApprovalView => isRecord(entry) && typeof entry.tool === "string",
      ),
      tools: expectArray(raw, "tools", path).filter(
        (entry): entry is RegisteredToolView => isRecord(entry) && typeof entry.name === "string",
      ),
    };
  }

  /** 撤销指定工具的账号级自动放行（幂等）。 */
  async revokeStandingApproval(toolName: string): Promise<{ tool: string; revoked: boolean }> {
    return this.request<{ tool: string; revoked: boolean }>(
      "DELETE",
      `/v1/approvals/standing/${encodeURIComponent(toolName)}`,
    );
  }

  /** 列出 AI 连接器库以及本账号的导入/开关状态。 */
  async listConnectors(): Promise<ConnectorsResponse> {
    const path = "/v1/ai/connectors";
    const raw: unknown = await this.request<ConnectorsResponse>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as ConnectorsResponse),
      connectors: expectArray(raw, "connectors", path)
        .filter(isRecord)
        .filter((entry) => typeof entry.id === "string")
        .map(sanitizeConnector),
      config_path: typeof body.config_path === "string" ? body.config_path : "",
    };
  }

  /** 导入 / 卸载 / 开关一个连接器。 */
  async patchConnector(
    connectorId: string,
    patch: { installed?: boolean; enabled?: boolean },
  ): Promise<ConnectorView> {
    const raw: unknown = await this.request<{ connector: ConnectorView }>(
      "PATCH",
      `/v1/ai/connectors/${encodeURIComponent(connectorId)}`,
      patch,
    );
    const body = isRecord(raw) ? raw : {};
    if (!isRecord(body.connector) || typeof body.connector.id !== "string") {
      throw new HostApiError("INVALID_RESPONSE", 0, "连接器响应格式异常");
    }
    return sanitizeConnector(body.connector);
  }
  async getProviders(): Promise<ProvidersResponse> {
    const path = "/v1/providers";
    const raw: unknown = await this.request<ProvidersResponse>("GET", path);
    const body = isRecord(raw) ? raw : {};
    const providers: ProviderView[] = expectArray(raw, "providers", path)
      .filter(isRecord)
      .filter((provider) => typeof provider.id === "string" && provider.id.length > 0)
      .map((provider) => {
        const id = String(provider.id);
        const models: ProviderModelView[] = (Array.isArray(provider.models) ? provider.models : [])
          .filter(isRecord)
          .filter((model) => typeof model.id === "string" && model.id.length > 0)
          .map((model) => ({
            ...(model as unknown as ProviderModelView),
            id: String(model.id),
            display_name: typeof model.display_name === "string" ? model.display_name : String(model.id),
            deployment: typeof model.deployment === "string" ? model.deployment : null,
            max_tokens: typeof model.max_tokens === "number" && Number.isFinite(model.max_tokens) ? model.max_tokens : null,
            supports_tools: model.supports_tools === true,
            capabilities: Array.isArray(model.capabilities)
              ? model.capabilities.filter((item): item is string => typeof item === "string")
              : [],
          }));
        return {
          ...(provider as unknown as ProviderView),
          id,
          name: typeof provider.name === "string" ? provider.name : id,
          base_url: typeof provider.base_url === "string" ? provider.base_url : "",
          enabled: provider.enabled === true,
          has_key: provider.has_key === true,
          api_key: typeof provider.api_key === "string" ? provider.api_key : "",
          models,
        };
      });
    const activeRaw = isRecord(body.active) ? body.active : null;
    const active =
      activeRaw !== null &&
      typeof activeRaw.provider === "string" &&
      typeof activeRaw.model === "string"
        ? {
            provider: activeRaw.provider,
            model: activeRaw.model,
            requested_missing:
              typeof activeRaw.requested_missing === "string" ? activeRaw.requested_missing : null,
          }
        : null;
    return {
      configured: body.configured === true,
      providers,
      active,
      warnings: Array.isArray(body.warnings)
        ? body.warnings.filter((entry): entry is string => typeof entry === "string")
        : [],
      config_path: typeof body.config_path === "string" ? body.config_path : "",
    };
  }

  async searchMessages(
    query: string,
    options: { conversationId?: string; limit?: number } = {},
  ): Promise<MessageSearchResult> {
    const params = new URLSearchParams({ q: query });
    if (options.conversationId) params.set("conversation_id", options.conversationId);
    if (options.limit) params.set("limit", String(options.limit));
    const path = `/v1/messages/search?${params.toString()}`;
    const raw: unknown = await this.request<MessageSearchResult>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as MessageSearchResult),
      hits: expectArray(raw, "hits", path).filter(
        (entry): entry is MessageSearchHit =>
          isRecord(entry) &&
          typeof entry.message_id === "string" &&
          typeof entry.snippet === "string",
      ),
      scanned_conversations: finiteNumber(body.scanned_conversations, 0),
      truncated: body.truncated === true,
    };
  }

  async cancelRun(runId: string): Promise<void> {
    await this.request<unknown>(
      "POST",
      `/v1/runs/${encodeURIComponent(runId)}/cancel`,
      {},
    );
  }

  /**
   * 运行中插话：在下一个步边界进入这次回答，不打断当前模型调用或工具执行。
   * Run 已经结束时服务端返回 409 `run_not_running`，调用方应改为发新消息。
   */
  async steerRun(runId: string, text: string): Promise<{ queued: number }> {
    return this.request<{ queued: number }>(
      "POST",
      `/v1/runs/${encodeURIComponent(runId)}/steer`,
      { text },
    );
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
    const path = `/v1/conversations?limit=${Math.max(1, Math.floor(limit))}`;
    const raw: unknown = await this.request<ConversationList>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as ConversationList),
      conversations: expectArray(raw, "conversations", path).filter(
        (row): row is ConversationRow =>
          isRecord(row) && typeof row.conversation_id === "string",
      ),
      has_more: body.has_more === true,
    };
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
    const path = "/v1/devices";
    const raw: unknown = await this.request<DeviceList>("GET", path);
    return {
      devices: expectArray(raw, "devices", path).filter(
        (entry): entry is DeviceDto => isRecord(entry) && typeof entry.device_id === "string",
      ),
    };
  }

  /**
   * 撤销当前账号下的一台设备（落盘持久化，后续该设备的新连接握手会被拒）。
   * 注意：已建立的 WebSocket 会话不会被强制踢下线，详见服务端 `devices.rs`。
   */
  async revokeDevice(deviceId: string): Promise<DeviceRevokeResult> {
    return this.request<DeviceRevokeResult>(
      "POST",
      `/v1/devices/${encodeURIComponent(deviceId)}/revoke`,
      {},
    );
  }

  async getTimer(): Promise<TimerSnapshot> {
    const path = "/v1/timer";
    const raw: unknown = await this.request<TimerSnapshot>("GET", path);
    if (!isRecord(raw) || !isRecord(raw.config)) {
      throw badResponse(path, "缺少 config 对象");
    }
    const config = raw.config;
    for (const key of ["focus_ms", "short_break_ms", "long_break_ms", "cycles_before_long_break"] as const) {
      if (typeof config[key] !== "number" || !Number.isFinite(config[key])) {
        throw badResponse(path, `config.${key} 不是合法数字`);
      }
    }
    if (typeof raw.status !== "string" || typeof raw.mode !== "string") {
      throw badResponse(path, "status / mode 缺失");
    }
    let plan: TimerSnapshot["plan"] = null;
    if (raw.plan !== null && raw.plan !== undefined) {
      if (!isRecord(raw.plan) || !Array.isArray(raw.plan.rounds)) {
        throw badResponse(path, "plan.rounds 不是数组");
      }
      plan = {
        index: finiteNumber(raw.plan.index, 0),
        rounds: raw.plan.rounds
          .filter(isRecord)
          .filter((round) => typeof round.focus_ms === "number" && Number.isFinite(round.focus_ms))
          .map((round) => ({
            focus_ms: round.focus_ms as number,
            break_after_ms:
              typeof round.break_after_ms === "number" && Number.isFinite(round.break_after_ms)
                ? round.break_after_ms
                : null,
            long_break: round.long_break === true,
          })),
      };
    }
    return { ...(raw as unknown as TimerSnapshot), plan };
  }

  /**
   * 取一份专注计划（智能 / 到点 / 按颗数）。
   *
   * 排程规则在服务端（`rein_domain::focus`）：它要读**服务端的**日程与当前时刻，
   * 壳自己算一份必然会与服务端不一致。本方法只把参数拼出去、把结果拿回来。
   */
  async getTimerPlan(query: string): Promise<TimerPlanDto> {
    const suffix = query.length === 0 ? "" : `?${query}`;
    const path = `/v1/timer/plan${suffix}`;
    const raw: unknown = await this.request<TimerPlanDto>("GET", path);
    if (!isRecord(raw)) {
      throw badResponse(path, "响应不是对象");
    }
    let plan: TimerPlanDto["plan"] = null;
    if (raw.plan !== null && raw.plan !== undefined) {
      if (!isRecord(raw.plan) || !Array.isArray(raw.plan.rounds)) {
        throw badResponse(path, "plan.rounds 不是数组");
      }
      plan = {
        ...(raw.plan as unknown as NonNullable<TimerPlanDto["plan"]>),
        rounds: raw.plan.rounds
          .filter(isRecord)
          .filter((round) => typeof round.focus_ms === "number" && Number.isFinite(round.focus_ms))
          .map((round) => ({
            focus_ms: round.focus_ms as number,
            break_after_ms:
              typeof round.break_after_ms === "number" && Number.isFinite(round.break_after_ms)
                ? round.break_after_ms
                : null,
            long_break: round.long_break === true,
          })),
      };
    }
    return {
      ...(raw as unknown as TimerPlanDto),
      plan,
      covered: Array.isArray(raw.covered) ? (raw.covered as TimerPlanDto["covered"]) : [],
    };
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
    const timed = createTimedSignal(this.requestTimeoutMs);
    try {
      let response: Response;
      let text: string;
      try {
        response = await fetch(url, { method: "GET", headers: this.headers, signal: timed.signal });
        text = await response.text();
      } catch (cause) {
        if (timed.timedOut()) {
          throw new HostApiError(
            "NETWORK",
            0,
            `请求超时（${timeoutLabel(this.requestTimeoutMs)}）：GET /v1/export`,
          );
        }
        throw new HostApiError("NETWORK", 0, `无法连接 ${this.baseUrl}：${String(cause)}`);
      }
      if (!response.ok) {
        throw toError(response.status, text);
      }
      return text;
    } finally {
      timed.clear();
    }
  }

  /** 发送番茄钟命令；`config` 只在 `update_config` 时可带。 */
  /**
   * 按一份计划起跑（`start_plan`）。
   *
   * 颗列表原样来自 `GET /v1/timer/plan`：服务端算好、服务端执行，壳只做搬运。
   * 在壳里再排一次会出现「预览 3 颗、跑 2 颗」。
   */
  async startTimerPlan(rounds: readonly TimerPlanRoundDto[]): Promise<TimerWriteResult> {
    return this.request<TimerWriteResult>("POST", "/v1/timer", {
      command: "start_plan",
      rounds,
    });
  }

  /** 进入正计时（`start_count_up`）：不倒数，由用户主动结束。 */
  async startTimerCountUp(): Promise<TimerWriteResult> {
    return this.request<TimerWriteResult>("POST", "/v1/timer", { command: "start_count_up" });
  }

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

  /** 上传轨迹（幂等覆盖）；另一台设备用 {@link downloadRunTrack} 拉。 */
  async uploadRunTrack(
    trackId: string,
    points: readonly RunTrackPointDto[],
  ): Promise<{ track_id: string; points: number; bytes: number }> {
    return this.request(
      "PUT",
      `/v1/run-tracks/${encodeURIComponent(trackId)}`,
      { points },
    );
  }

  /** 拉取轨迹；404 抛 `HostApiError`。 */
  async downloadRunTrack(
    trackId: string,
  ): Promise<{ track_id: string; points: RunTrackPointDto[] }> {
    return this.request("GET", `/v1/run-tracks/${encodeURIComponent(trackId)}`);
  }

  /** 列出当前账号的跨设备活动会话与租约状态（ADR 0004 §6）。 */
  async listActiveSessions(): Promise<{
    server_now_ms: number;
    sessions: import("../lib/remoteSessions").ActiveSessionDto[];
  }> {
    return this.request("GET", "/v1/active-sessions");
  }

  /** 发送活动会话心跳（执行端续租 / 观看端报到）。 */
  async heartbeatActiveSession(
    sessionId: string,
    payload: {
      device_id: string;
      role: "owner" | "viewer";
      kind?: string;
      title?: string;
      lease_epoch?: number;
      ttl_ms?: number;
    },
  ): Promise<{
    server_now_ms: number;
    session: import("../lib/remoteSessions").ActiveSessionDto;
  }> {
    return this.request(
      "POST",
      `/v1/active-sessions/${encodeURIComponent(sessionId)}/heartbeat`,
      payload,
    );
  }

  /** 幂等停止活动会话（执行端自停或代管端停止，带 lease_epoch fencing）。 */
  async stopActiveSession(
    sessionId: string,
    payload: {
      device_id: string;
      expected_epoch?: number;
      reason?: string;
    },
  ): Promise<{
    ok: boolean;
    session_id: string;
    already_stopped: boolean;
    lease_epoch: number;
    server_now_ms: number;
  }> {
    return this.request(
      "POST",
      `/v1/active-sessions/${encodeURIComponent(sessionId)}/stop`,
      payload,
    );
  }

  async listAgenda(from?: number, to?: number, offset?: number, limit?: number): Promise<AgendaSnapshot> {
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
    // 调用方明确要更大的页（如启动全量拉取）时传 `limit`：服务端会把超过 500 的
    // 值收敛到上限，这里不额外放大。页数减半 = 往返与快照折叠次数减半。
    if (limit !== undefined && limit > 0) {
      params.push(`limit=${Math.floor(limit)}`);
    }
    const query = params.length > 0 ? `?${params.join("&")}` : "";
    const path = `/v1/agenda${query}`;
    const raw: unknown = await this.request<AgendaSnapshot>("GET", path);
    const body = isRecord(raw) ? raw : {};
    const items: AgendaItemDto[] = expectArray(raw, "items", path)
      .filter(isRecord)
      .filter((item) => typeof item.item_id === "string")
      .map((item) => ({
        ...(item as unknown as AgendaItemDto),
        title: typeof item.title === "string" ? item.title : "",
      }));
    return {
      ...(body as unknown as AgendaSnapshot),
      items,
      cursor: finiteNumber(body.cursor, 0),
      has_more: body.has_more === true,
    };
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

  /** 列出当前账号的全部插件（内置 + 已安装扩展）、四态、能力、配置与插槽。 */
  async listPlugins(platform?: "web" | "windows" | "android"): Promise<PluginListResponseDto> {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : "";
    const path = `/v1/plugins${query}`;
    const raw: unknown = await this.request<PluginListResponseDto>("GET", path);
    const body = isRecord(raw) ? raw : {};
    return {
      ...(body as unknown as PluginListResponseDto),
      // 单个插件的字段清洗由 `lib/plugins.ts` 的 sanitize 负责（避免 host 层依赖 UI 模型）。
      plugins: expectArray(raw, "plugins", path).filter(isRecord) as unknown as PluginViewDto[],
      config_path: typeof body.config_path === "string" ? body.config_path : "",
      host_api_version: finiteNumber(body.host_api_version, 1),
      app_version: typeof body.app_version === "string" ? body.app_version : "",
      platform: typeof body.platform === "string" ? body.platform : platform ?? "windows",
    };
  }

  /** 更新插件的启用/授权开关、能力授权或配置项。 */
  async patchPlugin(
    pluginId: string,
    patch: PatchPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : "";
    return this.request<{ plugin: PluginViewDto }>(
      "PATCH",
      `/v1/plugins/${encodeURIComponent(pluginId)}${query}`,
      patch,
    );
  }

  /** 安装/注册一个新的自定义插件清单。 */
  async installPlugin(
    input: InstallPluginRequestDto,
    platform?: "web" | "windows" | "android",
  ): Promise<{ plugin: PluginViewDto }> {
    const query = platform ? `?platform=${encodeURIComponent(platform)}` : "";
    return this.request<{ plugin: PluginViewDto }>("POST", `/v1/plugins${query}`, input);
  }

  /** 卸载自定义插件（内置插件不可卸载）。 */
  async uninstallPlugin(pluginId: string): Promise<{ uninstalled: boolean; plugin_id: string }> {
    return this.request<{ uninstalled: boolean; plugin_id: string }>(
      "DELETE",
      `/v1/plugins/${encodeURIComponent(pluginId)}`,
    );
  }

  /** 实时执行一次服务端 `rein-plugin-host` Host API 鉴权探测。 */
  async testPluginHostApi(
    pluginId: string,
    api: string,
    platform?: "web" | "windows" | "android",
  ): Promise<HostApiTestResponseDto> {
    return this.request<HostApiTestResponseDto>(
      "POST",
      `/v1/plugins/${encodeURIComponent(pluginId)}/host-api-test`,
      { api, platform },
    );
  }

  private async request<T>(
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

// 服务端 DTO 类型（按域拆分，由 ../types.ts 统一转出）。
//
// 这些是「服务端说 JSON 长什么样」的唯一事实来源：解码、校验、投影都以它们为准，
// 不要在页面里另写一份形状。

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
  /* ── AI-Bulter 模型级设置（旧服务端缺省时不返回，由前端按名称推断兜底） ── */
  enabled?: boolean;
  supports_reasoning?: boolean;
  reasoning_dialect?: string;
  reasoning_effort?: string | null;
  reasoning_levels?: string[];
  reasoning_param_name?: string | null;
  input_types?: string[];
  context_window?: number | null;
  max_output_tokens?: number | null;
  temperature?: number | null;
}

/** 一个模型服务商。`api_key` 永远是打码后的值。 */

/** 服务商自定义固定请求头。 */
export interface ProviderCustomHeader {
  key: string;
  value: string;
  /** 停用的请求头保留在配置里但不随请求发送；缺省视为启用。 */
  enabled?: boolean;
}

export interface ProviderView {
  id: string;
  name: string;
  base_url: string;
  enabled: boolean;
  has_key: boolean;
  api_key: string;
  /** 协议格式：`chat`（/chat/completions）或 `responses`（/responses）。 */
  api_format?: string;
  /** 是否为可免 Key 的本机/局域网模型。 */
  is_local?: boolean;
  reasoning_dialect?: string;
  reasoning_effort?: string;
  custom_headers?: ProviderCustomHeader[];
  /** 供应商预设 id（如 `openai` / `deepseek` / `custom`）。 */
  preset_id?: string | null;
  /** 供应商级默认上下文窗口（模型未单独设置时继承）。 */
  context_window?: number;
  /** 供应商级默认最大输出 token。 */
  max_tokens?: number | null;
  /** 供应商级默认采样温度。 */
  temperature?: number;
  models: ProviderModelView[];
}

/** 服务端内置服务商预设（`GET /v1/providers` 的 `presets` 字段）。 */
export interface ProviderPresetView {
  id: string;
  label: string;
  base_url: string;
  model: string;
  context_window: number | null;
  reasoning_dialect: string;
  reasoning_effort: string;
  api_format: string;
  local: boolean;
}

/** 上游 `/models` 拉取到的一条模型信息。 */
export interface RemoteProviderModel {
  id: string;
  context_window: number | null;
  supports_tools: boolean;
}

/** 聊天过程配置（思考摘要策略 / 摘要模型 / 摘要行常驻）。字段与 AI-Bulter `ChatProcessSettings` 对齐（snake_case）。 */
export interface ChatProcessSettingsView {
  summary_model_config_id: string | null;
  summary_model: string | null;
  thinking_summary_strategy: "none" | "end_only" | "realtime";
  thinking_summary_interval_ms: number;
  thinking_summary_window_ms: number;
  min_summary_show_ms: number;
  hide_summary_immediately_on_round_end: boolean;
  keep_summary_bar_after_round_end: boolean;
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

/** 一次记忆检索命中（`POST /v1/memories/search`）。 */
export interface MemorySearchHitView {
  memory_id: string;
  content: string;
  score: number;
}

export interface MemorySearchResponse {
  query: string;
  mode: "tool" | "preinject";
  count: number;
  results: MemorySearchHitView[];
  recall_block: string | null;
}

/** 记忆词嵌入模型配置草稿（`PUT /v1/memories/embedding`）。 */
export interface MemoryEmbeddingConfigInput {
  source: "local" | "remote";
  provider_id?: string | null;
  model?: string | null;
}

/** 记忆向量模型状态快照（`GET /v1/memories/embedding`）。 */
export interface MemoryEmbeddingStatusView {
  source: "local" | "remote";
  active_backend: "local_onnx" | "remote_api" | "local_hash_fallback";
  state: "not_loaded" | "loading" | "ready" | "failed";
  model: string;
  dim: number;
  cache_dir: string;
  cache_ready: boolean;
  phase: "idle" | "downloading" | "loading";
  files_done: number;
  files_total: number;
  downloaded_bytes: number;
  total_bytes: number;
  overall_downloaded_bytes: number;
  overall_total_bytes: number;
  overall_percent: number;
  current_file: string | null;
  error: string | null;
  provider_id: string | null;
  provider_name: string | null;
  local_state: "not_loaded" | "loading" | "ready" | "failed";
  local_model: string;
  local_dim: number;
  local_error: string | null;
  total_memory_count: number;
  cached_vectors: number;
}

/** 记忆词嵌入连通性测试结果（`POST /v1/memories/embedding/test`）。 */
export interface MemoryEmbeddingTestResult {
  ok: boolean;
  message: string;
  latency_ms: number;
  dim: number | null;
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


export interface HostApiSummaryDto {
  name: string;
  capability: string;
  version: number;
  timeout_ms: number;
  max_payload_bytes: number;
  authorized: boolean;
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
  /** 内置预设列表（本机存储模式可缺省，前端有同名内置预设）。 */
  presets?: ProviderPresetView[];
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


export interface MessagePage {
  messages: MessageDto[];
  cursor: number;
  has_more: boolean;
}

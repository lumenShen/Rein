// 服务端 DTO 类型（按域拆分，由 ../types.ts 统一转出）。
//
// 这些是「服务端说 JSON 长什么样」的唯一事实来源：解码、校验、投影都以它们为准，
// 不要在页面里另写一份形状。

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

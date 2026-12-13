//! `rein-server` 服务端子模块：consts

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::router::*;

/// 服务名，出现在 `/healthz` 与日志里。
pub const SERVICE_NAME: &str = "rein-server";

/// 仅本机开发模式：账号由客户端 `hello` 声明，服务端不做认证。
///
/// 客户端看到这个值必须明白数据**不隔离**、不可当作安全服务使用：任何能连到端口的人
/// 都可以声明任意账号并读走该账号的历史事件。生产部署必须使用
/// [`auth::TICKET_AUTH_MODE`]。
pub const INSECURE_DEV_AUTH_MODE: &str = "insecure-dev";

/// `/v1/protocol` 的 `features.ai_runs`：**这一份进程配置**实际走哪条路径。
///
/// - `echo`：没有配置模型，Run 端点把 prompt 原样切块吐回（链路验证用）；
/// - `model:<id>`：配置了 `REIN_AI_BASE_URL`，走真实模型。
///
/// 为什么不用 `available`：`available` 描述的是"经过发布门槛验证的能力"，
/// 而这里只描述"本进程接的是谁"。把两者混为一谈，运维就无法从这一个字段判断
/// 线上到底有没有接模型。
#[must_use]
pub fn ai_runs_feature() -> String {
    let base_url = std::env::var("REIN_AI_BASE_URL").unwrap_or_default();
    if base_url.trim().is_empty() {
        return "echo".to_owned();
    }
    let model = std::env::var("REIN_AI_MODEL")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "unknown-model".to_owned());
    format!("model:{model}")
}

/// 服务端要求的心跳周期（毫秒），通过 [`Welcome`] 下发给客户端。
pub const HEARTBEAT_INTERVAL_MS: u64 = 25_000;

/// 每会话推送队列容量（事件条数）。
///
/// 与 [`rein_server_sync::DEFAULT_MAILBOX_CAPACITY`] 保持一致：容量是“这条连接能落后多少条”，
/// 不是“允许多少条丢失”。
pub const SESSION_QUEUE_CAPACITY: usize = rein_server_sync::DEFAULT_MAILBOX_CAPACITY;

/// 单次订阅补发最多返回的事件数（必须落在 `1..=1000` 内）。
///
/// 一次补发全部历史会把内存与带宽打成尖峰；客户端按 `subscription_ready.cursor` 继续请求。
pub const REPLAY_PAGE_LIMIT: usize = 200;

/// 单轮出队最多发送的事件数：把一次写回拆成可控批次，避免长时间占住连接。
pub const DRAIN_BATCH: usize = 64;

/// 客户端帧类型（规范 4.2）。顺序即 `/v1/protocol` 的返回顺序。
pub(crate) const CLIENT_FRAMES: [&str; 6] = [
    "hello",
    "subscribe",
    "unsubscribe",
    "command",
    "ping",
    "resume",
];

/// 服务端帧类型（规范 4.2），`ServerFrame` 变体的 snake_case 线上名。
pub(crate) const SERVER_FRAMES: [&str; 9] = [
    "welcome",
    "ack",
    "event",
    "snapshot",
    "subscription_ready",
    "resync_required",
    "capabilities_changed",
    "error",
    "pong",
];

/// 全部统一错误码（规范 6.2 的 21 个 + 2 个已登记的扩展码）。
///
/// 这里显式列举而不是从 `serde` 反射：错误码是**对外契约**，新增时必须同步
/// `docs/protocol` 与客户端动作，让编译期提醒开发者回来登记比自动发现更安全。
pub(crate) const ALL_ERROR_CODES: [ErrorCode; 23] = [
    ErrorCode::AuthExpired,
    ErrorCode::DeviceRevoked,
    ErrorCode::AccountMismatch,
    ErrorCode::PermissionDenied,
    ErrorCode::FeatureDisabled,
    ErrorCode::PluginIncompatible,
    ErrorCode::CapabilityRevoked,
    ErrorCode::RateLimited,
    ErrorCode::DuplicateOp,
    ErrorCode::RevisionConflict,
    ErrorCode::SequenceGap,
    ErrorCode::ResyncRequired,
    ErrorCode::SnapshotExpired,
    ErrorCode::RunNotActive,
    ErrorCode::RunInterrupted,
    ErrorCode::DeviceOffline,
    ErrorCode::ApprovalRequired,
    ErrorCode::ApprovalExpired,
    ErrorCode::ActionDenied,
    ErrorCode::PayloadTooLarge,
    ErrorCode::InternalRetryable,
    ErrorCode::ProtocolUpgradeRequired,
    ErrorCode::ProtocolInvalidFrame,
];

/// `/metrics` 的 `Content-Type`，与 Prometheus 抓取端约定的 exposition format 一致。
pub(crate) const METRICS_CONTENT_TYPE: &str = "text/plain; version=0.0.4; charset=utf-8";

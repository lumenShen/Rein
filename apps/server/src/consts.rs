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

/// `/v1/protocol` 的 `features.ai_runs` 取值（启动摘要也用同一个常量）。
///
/// Run 端点是 **dev 回显**（prompt 原样切块发回），不是模型调用，所以即使声明
/// `REIN_ENV=production` 也**不得**改成 `available`：`env` 描述的是“这份配置走过哪些
/// 发布门槛”，不是“能力已就绪”。抽成常量是为了让启动摘要与协议自述不可能互相矛盾。
pub const AI_RUNS_FEATURE: &str = "not_implemented";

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

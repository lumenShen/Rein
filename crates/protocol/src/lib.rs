//! # Rein 协议层
//!
//! 客户端与服务端共享的帧、事件、错误码与版本兼容规则（见规范 4.2 / 6.2）。
//!
//! 约定：
//!
//! - 所有帧都带 `v`（协议主版本），缺省为 [`PROTOCOL_VERSION`]，便于旧客户端省略。
//! - 客户端可忽略未知字段；新增字段不得让老实现对整帧解析失败。
//! - `seq` 只由服务端按 stream 分配，客户端与插件不得生成。
//! - 错误只暴露 [`error::ErrorCode`] 与安全消息，不携带 SQL、堆栈或其他账号是否存在的信息。
//! - 未知且无法安全忽略的 `kind` 返回协议升级提示，不得按成功处理。
//!
//! 这里只定义数据形状与校验；I/O、鉴权、事务定序属于 server-sync / client-sync 与存储层。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod ack;
pub mod channel;
pub mod error;
pub mod event;
pub mod frame;
mod serde_ids;
pub mod version;

pub use ack::{Ack, AckStatus};
pub use channel::{ChannelKind, Subscription};
pub use error::{ErrorCode, ProtocolError, ServerError};
pub use event::{EventEnvelope, EventKind};
pub use frame::{
    CapabilitiesChanged, ClientFrame, Command, Hello, Ping, Pong, ReadyState, Resume, ResyncReason,
    ResyncRequired, ServerFrame, Snapshot, StreamCursor, Subscribe, SubscriptionReady, Unsubscribe,
    Welcome,
};
pub use version::ensure_supported;

/// 当前协议主版本。主版本变化意味着帧形状不兼容，必须同时提升 `MIN_SUPPORTED_VERSION`。
pub const PROTOCOL_VERSION: u16 = 1;

/// 仍可接受的最低协议主版本。低于它的客户端必须升级后才能连接。
pub const MIN_SUPPORTED_VERSION: u16 = 1;

/// 帧缺省版本：省略 `v` 时按当前主版本处理（见规范 4.2）。
pub(crate) const fn default_v() -> u16 {
    PROTOCOL_VERSION
}

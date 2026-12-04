//! # Rein 客户端同步
//!
//! 连接状态机与退避重连（规范 4.3 / 4.5）：
//!
//! - [`error`]：状态机错误，非法迁移显式暴露 from/to；
//! - [`backoff`]：指数退避 + 抖动，纯计算、可复现，任何输入都不会返回 0 或超过上限；
//! - [`session`]：`Disconnected → Connecting → Handshaking → Subscribing → Ready` 状态机，
//!   失败进入 `Backoff`，重连只恢复当前订阅并携带各自 cursor。
//!
//! 约束：
//! - 本 crate 不持有 socket，也不重发 outbox：它只回答“现在允许做什么迁移、下次等多久”。
//!   帧收发、心跳与 pending_ops 重发由连接层驱动（重发必须保持原 `op_id`）；
//! - 重连不恢复历史所有页面，只恢复当前路由与后台必需订阅；
//! - `Closed` 是终态，恢复连接必须新建会话，避免旧订阅与旧 cursor 泄漏到新连接。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod backoff;
pub mod error;
pub mod session;

pub use backoff::{Backoff, BackoffConfig};
pub use error::SyncError;
pub use session::{SyncPhase, SyncSession};

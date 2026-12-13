//! # Rein 领域层
//!
//! 只包含纯领域类型、值对象与业务规则。允许依赖：`serde`、`serde_json`（仅用于
//! 解析插件清单等静态声明）、`thiserror`、`uuid`。
//!
//! 禁止依赖（CI 由 `scripts/check-layering.mjs` 强制）：
//! - UI：NSH、TSX 运行时、任何渲染类型
//! - 平台：Win32、Android、WebView、JS bridge
//! - 基础设施：SQLite、PostgreSQL、HTTP、WebSocket、Tokio/Axum
//!
//! 这里的规则是同步、确定性、可单测的；网络与数据库事务属于应用服务与适配层。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod agenda;
pub mod clock;
pub mod error;
pub mod focus;
pub mod heart_rate;
pub mod ids;
pub mod message;
pub mod plugin;
pub mod run;
pub mod schedule;
pub mod task;
pub mod time;
pub mod timer;
pub mod version;
pub mod workout;

#[cfg(test)]
pub(crate) mod test_support;

pub use error::DomainError;

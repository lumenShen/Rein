//! # Rein 存储接口
//!
//! 只定义 Repository trait、通用存储错误与迁移描述，不绑定任何具体数据库引擎。
//! 允许依赖：`rein-domain`、`rein-protocol`、`serde`、`serde_json`、`thiserror`。
//!
//! 禁止依赖（见规范 2.3）：
//! - 具体数据库：SQLite、PostgreSQL、IndexedDB、SQLx
//! - 网络与运行时：HTTP、WebSocket、Tokio/Axum
//! - UI 与平台类型：NSH、Win32、Android、WebView
//!
//! 实现方：
//! - `rein-storage-sqlite`：Windows/Android 本地库。
//! - Web 的 IndexedDB 桥接与服务端 PostgreSQL 使用同一组 trait。
//!
//! 事件应用的事务边界由 [`repo::EventStore::apply_event`] 定义：业务投影、`applied_ops`
//! 与 stream cursor 必须同事务提交，禁止先写 UI 再写库（见规范 3.4）。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod error;
pub mod migrations;
pub mod repo;

pub use error::StorageError;
pub use migrations::{Migration, validate_migrations};
pub use repo::{
    AgendaRepository, AppliedOpStore, ApplyOutcome, CONVERSATION_TITLE_MAX_LEN,
    ConversationRepository, ConversationView, CursorStore, EventStore, MESSAGE_PAGE_MAX_LIMIT,
    MessageRepository, MessageRole, MessageView, OutboxStore, PendingOp, PendingOpState,
    ProjectionSync, RunRepository, RunView, TaskRepository, TimerRepository,
};

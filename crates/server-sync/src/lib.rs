//! # Rein 服务端同步
//!
//! 把 [`rein_server_core::command::CommandService`] 的写路径落到具体结构上：
//!
//! - [`outbox`]：事务 outbox 条目，发布采用至少一次语义；
//! - [`memory`]：六 port 的内存实现，兼作集成测试替身（含保留窗口与快照存储）；
//! - [`hub`]：进程内订阅表，按“同账号 + 同频道”扇出，并为每个会话持有有界队列；
//! - [`replay`]：保留窗口、增量补发与快照的类型定义（规范 4.5）；
//! - [`mailbox`]：每会话有界队列与慢客户端背压（终态不可静默丢弃）。
//!
//! 生产适配层（PostgreSQL）必须替换 [`memory::InMemoryBackend`]，但端口与
//! 事务顺序保持不变：分配 `seq`、写事件、写 outbox、写幂等记录在**同一事务**内提交。
//!
//! 约束：
//! - 扇出只按账号 + 频道，跨账号推送属于安全事故；
//! - 会话归属只能显式登记（[`memory::InMemoryBackend::register_conversation`]）：
//!   写路径不会自动创建会话，自动创建等于“第一个写入者即所有者”；
//! - 事件已提交但没投递成功时，客户端靠 cursor 补发，不依赖在线推送；
//! - 增量补发只在保留窗口内成立：窗口外的请求必须改发快照，不能返回残缺历史；
//! - 队列满时 `Critical` 事件宁可断开连接也不静默丢弃，普通事件丢弃后必须重快照。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod hub;
pub mod mailbox;
pub mod memory;
pub mod outbox;
pub mod replay;

pub use hub::{DEFAULT_MAILBOX_CAPACITY, Hub, PublishOutcome, PublishReport};
pub use mailbox::{BoundedMailbox, DeliveryClass, EnqueueOutcome, MailboxError};
pub use memory::{ConversationRegistrationError, InMemoryBackend};
pub use outbox::OutboxEntry;
pub use replay::{
    MAX_REPLAY_LIMIT, MIN_REPLAY_LIMIT, ReplayGapReason, ReplayOutcome, RetentionPolicy,
    StreamSnapshot,
};

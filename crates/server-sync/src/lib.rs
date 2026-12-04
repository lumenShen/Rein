//! # Rein 服务端同步
//!
//! 把 [`rein_server_core::command::CommandService`] 的写路径落到具体结构上：
//!
//! - [`outbox`]：事务 outbox 条目，发布采用至少一次语义；
//! - [`memory`]：五 port 的内存实现，兼作集成测试替身；
//! - [`hub`]：进程内订阅表，按“同账号 + 同频道”扇出。
//!
//! 生产适配层（PostgreSQL）必须替换 [`memory::InMemoryBackend`]，但端口与
//! 事务顺序保持不变：分配 `seq`、写事件、写 outbox、写幂等记录在**同一事务**内提交。
//!
//! 约束：
//! - 扇出只按账号 + 频道，跨账号推送属于安全事故；
//! - 事件已提交但没投递成功时，客户端靠 cursor 补发，不依赖在线推送；
//! - 这里不做快照与保留窗口淘汰，那属于存储层与订阅补发逻辑。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod hub;
pub mod memory;
pub mod outbox;

pub use hub::Hub;
pub use memory::InMemoryBackend;
pub use outbox::OutboxEntry;

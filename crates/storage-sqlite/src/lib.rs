//! # Rein SQLite 本地存储
//!
//! Windows/Android 本地库实现（Web 使用 IndexedDB 桥接，服务端使用 PostgreSQL）。
//! 设计约束（见规范 3.4）：
//!
//! - 客户端本地库是离线缓存与待同步队列，不是第二权威源。
//! - 事件应用必须在单个事务内完成“业务投影 + `applied_ops` + stream cursor”，
//!   任何失败都回滚，cursor 不前进。
//! - cursor 按 `account_id + stream_id` 独立保存，不使用全账号共享序号。
//! - 迁移只向前：`PRAGMA user_version` 记录已执行版本，重复调用 `migrate` 幂等。
//!
//! 线程模型：内部是 `std::sync::Mutex<rusqlite::Connection>`，接口保持同步；
//! 调用方负责把数据库操作放到 UI 线程之外（规范 2.4 禁止在 UI 线程执行数据库操作）。
//! 同一进程内多条线程共享一个 [`SqliteStore`] 即可，跨进程并发依赖 SQLite 自身的锁。
//!
//! # 模块划分
//!
//! 本 crate 曾经是单个 3000 行的 `lib.rs`，按“一份职责一个文件”拆开后：
//!
//! | 模块 | 职责 |
//! | --- | --- |
//! | [`imports`] | 共享的外部 `use` 列表 |
//! | [`migrations`] | 全部 `CREATE TABLE` 迁移脚本与 [`MIGRATIONS`] 表 |
//! | [`sql`] | 运行期 SQL 语句常量 |
//! | [`store`] | [`SqliteStore`] 本体：打开/内存模式/迁移/加锁 |
//! | [`convert`] | 行值 ↔ 领域对象的解析与错误映射 |
//! | [`projection`] | 事件应用到业务投影的公共步骤（任务/日程） |
//! | [`task_repo`] | [`TaskRepository`] 实现 |
//! | [`agenda_repo`] | [`AgendaRepository`] 实现 |
//! | [`timer_repo`] | [`TimerRepository`] 实现与番茄钟投影 |
//! | [`run_repo`] | [`RunRepository`] 实现与 Run 投影 |
//! | [`conversation_repo`] | [`ConversationRepository`] 实现 |
//! | [`message_repo`] | [`MessageRepository`] 实现与消息投影 |
//! | [`sync_repo`] | cursor / outbox / applied_ops / 事件应用事务 |
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

mod imports;

mod agenda_repo;
mod conversation_repo;
mod convert;
mod message_repo;
mod migrations;
mod projection;
mod run_repo;
mod sql;
mod store;
mod sync_repo;
mod task_repo;
mod timer_repo;

// 子模块之间互相调用同一批内部工具函数与常量：每个子模块统一
// `use crate::imports::*;` + 同级模块 glob 导入，互不依赖导入顺序。

pub use migrations::MIGRATIONS;
pub use store::SqliteStore;

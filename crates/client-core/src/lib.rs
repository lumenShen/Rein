//! # Rein 客户端核心
//!
//! 客户端应用服务层：把用户操作变成“本地乐观写入 + 待同步写操作”，
//! 再把服务端的权威事件按 stream 序号应用到本地（规范 3.4 / 4.4）。
//!
//! - [`error`]：客户端错误模型，保留领域 / 存储 / 协议 / 账号四类可区分性；
//! - [`agenda`]：日程的乐观创建、outbox 入队与权威事件应用。
//!
//! 约束：
//! - 账号只来自已认证会话，不接收 UI 传入的账号做临时切换；
//! - 本地 cursor 必须持久化，禁止用 UI 全局状态代替（规范 3.4）；
//! - 乐观投影与 outbox 入队必须原子；被拒绝的 ACK 必须撤销乐观投影；
//! - 未被服务端接受的操作只存在于 outbox，不得混入权威事件表；
//! - 层内不做网络 I/O：发送、重连与背压属于 `rein-client-sync`。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod agenda;
pub mod error;

pub use agenda::{AgendaService, CreatedItem, KIND_AGENDA_ITEM_UPSERTED, NewAgendaItem};
pub use error::ClientError;

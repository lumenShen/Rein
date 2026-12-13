//! 存储仓储接口。
//!
//! 所有接口都是同步的：具体后端（SQLite、IndexedDB 桥接、PostgreSQL）由调用方安排在
//! 专用执行线程或阻塞线程池上，接口本身不引入 async runtime，从而让同一套用例代码
//! 在三端复用（见规范 3.4）。实现类型必须是 `Send + Sync`，由各自用互斥锁等机制提供
//! 内部可变性，保证可以跨线程共享同一个仓储实例。
//!
//! 分表职责：
//! - [`TaskRepository`]：任务实体读写，以及“任务 → 日程投影”的同步记账；改期必须先
//!   删旧投影再写新投影，不能靠投影键幂等覆盖（详见 [`TaskRepository`]）。
//! - [`AgendaRepository`]：日程投影的增删改查，投影键幂等；乐观创建与 outbox 入队
//!   必须原子完成。
//! - [`TimerRepository`]：番茄钟状态文档（锚点 + revision）的读写；乐观更新与 outbox
//!   入队必须原子完成。
//! - [`RunRepository`]：AI Run 投影（状态 + 已累积文本），是“B 中途打开会话还能继续
//!   看到同一段回答”的唯一本地依据。
//! - [`ConversationRepository`] / [`MessageRepository`]：会话归属与消息正文投影。会话行
//!   是“这条 `conv:` 流属于哪个账号”的本地权威记录，消息行保存可重放的对话正文。
//! - [`CursorStore`]：按 `account_id + stream_id` 保存事件流 cursor。
//! - [`OutboxStore`]：待同步写操作队列，重连后按原 `op_id` 重发（见规范 4.5）。
//! - [`EventStore`]：事件应用事务，业务数据、`applied_ops` 与 cursor 同事务提交。
//! - [`AppliedOpStore`]：已应用事件记录查询（事件级去重与排查，不是 op 级幂等）。
#![allow(unused_imports)]

pub(crate) use rein_domain::agenda::AgendaItem;
pub(crate) use rein_domain::ids::{
    AccountId, ConversationId, EntityId, MessageId, OpId, RunId, StreamId,
};
pub(crate) use rein_domain::message::{MessagePart, MessageState};
pub(crate) use rein_domain::task::Task;
pub(crate) use rein_domain::time::Timestamp;
pub(crate) use rein_domain::timer::TimerDoc;
pub(crate) use rein_protocol::EventEnvelope;
pub(crate) use serde::{Deserialize, Serialize};

pub(crate) use crate::error::StorageError;
// 本文件原来是 838 行的单文件接口定义，按聚合拆成子模块后仍从 `crate::repo` 导出同一批名字。

mod agenda;
mod conversation;
mod message;
mod run;
mod sync;
mod task;
mod timer;
mod types;

pub use agenda::*;
pub use conversation::*;
pub use message::*;
pub use run::*;
pub use sync::*;
pub use task::*;
pub use timer::*;
pub use types::*;

#[cfg(test)]
mod tests;

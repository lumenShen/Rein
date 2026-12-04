//! # Rein 服务端核心
//!
//! 服务端应用服务层：把“已认证的命令”变成“带序号的权威事件”。
//!
//! - [`error`]：内部错误模型，只在边界折叠为协议错误码（规范 6.2）；
//! - [`ports`]：写路径端口，真实实现走同一数据库事务（规范 4.4）；
//! - [`command`]：幂等提交、revision 校验、定序与事件构造。
//!
//! 约束：
//! - 账号只来自已认证会话，禁止从 `payload` 或客户端声明读取；
//! - `seq` 只由服务端按 stream 分配，重复 `op_id` 不重复分配；
//! - 不在此层做 I/O，事务边界由存储适配层（`rein_server_sync` / PostgreSQL）持有。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod command;
pub mod error;
pub mod ports;

pub use command::{CommandContext, CommandService, Submission};
pub use error::ServerError;
pub use ports::{
    CommandPorts, EventSink, IdempotencyStore, OutboxQueue, RevisionStore, Sequencer, StoredOp,
};

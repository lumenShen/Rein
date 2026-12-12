//! # Rein 服务端核心
//!
//! 服务端应用服务层：把“已认证的命令”变成“带序号的权威事件”。
//!
//! - [`error`]：内部错误模型，只在边界折叠为协议错误码（规范 6.2）；
//! - [`ports`]：写路径端口，真实实现走同一数据库事务（规范 4.4）；
//! - [`policy`]：命令白名单与最小形状校验（拒绝不可投影事件落库）；
//! - [`command`]：幂等提交、revision 校验、定序与事件构造；
//! - [`run`]：AI Run 的服务端发布路径（Worker 产出 → 定序 → `run.*` 事件）。
//!
//! 约束：
//! - 账号只来自已认证会话，禁止从 `payload` 或客户端声明读取；
//! - `conv:` 流的归属只能查 [`ports::ConversationPort`]：未登记的会话一律拒绝写入；
//! - `seq` 只由服务端按 stream 分配，重复 `op_id` 不重复分配；
//! - 不在此层做 I/O，事务边界由存储适配层（`rein_server_sync` / PostgreSQL）持有。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod command;
pub mod error;
pub mod policy;
pub mod ports;
pub mod run;

pub use command::{CommandContext, CommandService, Submission};
pub use error::ServerError;
pub use policy::{CommandPolicy, PolicyViolation};
pub use ports::{
    CommandPorts, ConversationPort, EventSink, IdempotencyStore, OutboxQueue, RevisionStore,
    Sequencer, StoredOp,
};
pub use run::{MAX_REASON_CHARS, RunPublisher};

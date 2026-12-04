//! 写路径的端口（规范 4.4）。
//!
//! 应用服务只依赖这些窄接口，真实实现（PostgreSQL + 事务 outbox）与内存测试替身
//! （`rein_server_sync::InMemoryBackend`）都来实现它们。接口刻意按“一次写入”拆分：
//!
//! ```text
//! Sequencer        分配 stream 内序号（UPDATE streams ... RETURNING last_seq）
//! IdempotencyStore 幂等记录（idempotent_ops 唯一约束 + request_hash 校验）
//! EventSink        权威事件落库（events 对 (account_id, stream_id, seq) 唯一）
//! OutboxQueue      事务 outbox 入队（与事件同事务提交）
//! RevisionStore    文档类流的当前 revision（乐观并发控制）
//! ```
//!
//! 五者由 [`CommandPorts`] 组合。真实实现在**同一数据库事务**里调用它们；
//! trait 本身不表达事务边界，事务由适配层持有。

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;

use crate::error::ServerError;

/// 按 stream 分配单调递增序号。
///
/// 只保证“同账号同 stream 内”的递增，不承诺跨 stream 的全局顺序（规范 4.4）。
pub trait Sequencer {
    /// 返回下一个序号，从 1 开始。
    ///
    /// # Errors
    ///
    /// 存储故障或序号溢出时返回 [`ServerError::Backend`]。
    fn next_seq(&mut self, account_id: AccountId, stream_id: &StreamId)
    -> Result<u64, ServerError>;
}

/// 幂等记录：一次已接受命令的权威结果。
///
/// `request_hash` 用于识别“同一 `op_id`、不同请求体”的协议错误；
/// `seq` / `server_ts` / `stream_id` / `event` / `revision` 让重复提交能拿回第一次的
/// ACK（规范 4.4）。**必须保存完整事件**：客户端 ACK 丢失后只能靠重放恢复本地状态，
/// 只回 `seq` 而无事件会让乐观数据永远停留在 pending。
#[derive(Debug, Clone)]
pub struct StoredOp {
    pub account_id: AccountId,
    pub device_id: DeviceId,
    pub op_id: OpId,
    pub request_hash: String,
    pub stream_id: StreamId,
    pub seq: u64,
    pub server_ts: Timestamp,
    /// 首次处理产生的权威事件；重放时原样返回，不得重新定序或改写。
    pub event: EventEnvelope,
    /// 首次处理后的文档 revision；流未建立 revision 时为 `None`。
    pub revision: Option<u64>,
    /// 命令种类（例如 `message.created`），便于审计与回放。
    pub kind: String,
    /// 原始命令载荷，用于需要重建权威结果时使用。
    pub payload: serde_json::Value,
}

/// 幂等存储。唯一键是 `(account_id, device_id, op_id)`。
pub trait IdempotencyStore {
    /// 查询该设备该操作是否已处理过。
    ///
    /// # Errors
    ///
    /// 存储故障时返回 [`ServerError::Backend`]。
    fn lookup(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        op_id: OpId,
    ) -> Result<Option<StoredOp>, ServerError>;

    /// 记录一次已接受命令。
    ///
    /// # Errors
    ///
    /// 存储故障，或与已有记录冲突（同 `op_id` 不同 `request_hash`）时返回错误。
    fn record(&mut self, op: StoredOp) -> Result<(), ServerError>;
}

/// 权威事件落库。
pub trait EventSink {
    /// 追加一条事件。`(account_id, stream_id, seq)` 必须唯一。
    ///
    /// # Errors
    ///
    /// 存储故障或唯一约束冲突时返回错误。
    fn append(&mut self, event: &EventEnvelope) -> Result<(), ServerError>;
}

/// 事务 outbox。入队必须与事件写入同事务，发布由异步发布器完成（至少一次语义）。
pub trait OutboxQueue {
    /// 入队一条待投递事件。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    fn enqueue(&mut self, event: &EventEnvelope) -> Result<(), ServerError>;
}

/// 文档类流的 revision 读取。
pub trait RevisionStore {
    /// 当前 revision；流尚未建立时返回 `None`。
    ///
    /// # Errors
    ///
    /// 存储故障时返回 [`ServerError::Backend`]。
    fn revision(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, ServerError>;
}

/// 写路径所需的全部端口。
///
/// 只作为组合约束使用：任何同时实现五个 port 的类型自动获得实现，
/// 因此测试替身与真实适配层都不需要额外样板代码。
pub trait CommandPorts:
    Sequencer + IdempotencyStore + EventSink + OutboxQueue + RevisionStore
{
}

impl<T> CommandPorts for T where
    T: Sequencer + IdempotencyStore + EventSink + OutboxQueue + RevisionStore
{
}

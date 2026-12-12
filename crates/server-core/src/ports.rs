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
//! ConversationPort 会话归属（conv:<id> 流的权威所有者）
//! ```
//!
//! 六者由 [`CommandPorts`] 组合。前五个参与写入事务；[`ConversationPort`] 是只读的归属
//! 查询，不参与事务，但同样并入组合约束——写 `conv:` 流时必须在分配 `seq` 之前回答
//! “这会话属于谁”。真实实现在**同一数据库事务**里调用前五者；trait 本身不表达事务
//! 边界，事务由适配层持有。

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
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

/// 会话归属：`conv:` 流的权威所有者。
///
/// 会话流的**流名里不带账号**（`conv:conv_<uuid>`），账号归属只能来自权威记录。
/// 没有这层查询，任何已认证账号都能往别人的会话里写消息，再借扇出与补发把内容投给
/// 受害者——这比“直接拒绝所有 `conv:` 写入”危险得多，因此写路径在放开 `conv:` 之前
/// 必须先能回答归属问题。
pub trait ConversationPort: Send + Sync {
    /// 返回会话的权威所有者；会话不存在时返回 `None`。
    ///
    /// **`None` 表示“会话不存在”，调用方必须拒绝写入**，绝不能当成“无主可写”：
    /// 允许写不存在的会话等于让客户端凭空创建会话并绕过归属登记，归属记录立刻失去意义
    /// （同一个 `conv:` 流变成“谁先写谁占”）。为什么不是 `Result`：归属查询在真实实现里
    /// 是单表主键读，读不到就是“不存在”这一个确定答案；存储故障必须由适配层在更外层
    /// 处理（fail closed），不能退化成 `None` 让写入被误判为“会话不存在”。
    fn conversation_owner(&self, conversation_id: ConversationId) -> Option<AccountId>;
}

/// 写路径所需的全部端口。
///
/// 只作为组合约束使用：任何同时实现六个 port 的类型自动获得实现，
/// 因此测试替身与真实适配层都不需要额外样板代码。
pub trait CommandPorts:
    Sequencer + IdempotencyStore + EventSink + OutboxQueue + RevisionStore + ConversationPort
{
}

impl<T> CommandPorts for T where
    T: Sequencer + IdempotencyStore + EventSink + OutboxQueue + RevisionStore + ConversationPort
{
}

/// 增量补发的保留窗口（规范 4.5）。
///
/// 连接层在补发前需要回答两个问题：“这个流现在到哪了”和“从哪一条开始还可以增量补”。
/// 只有两者都在保留窗口内才允许返回增量；否则必须改发快照，不能让客户端把裁剪后的
/// 残段当成完整历史。真实实现从 `streams.last_seq` 与保留策略元数据读取，
/// 内存替身直接读进程内水位。
pub trait ReplayWindow {
    /// 仍可增量补发的最小 `seq`；`1` 表示从未淘汰任何事件。
    ///
    /// # Errors
    ///
    /// 存储故障时返回 [`ServerError::Backend`]。
    fn retained_from(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, ServerError>;

    /// 该流当前的高水位 `seq`；流从未建立时为 0。
    ///
    /// # Errors
    ///
    /// 存储故障时返回 [`ServerError::Backend`]。
    fn high_water(&self, account_id: AccountId, stream_id: &StreamId) -> Result<u64, ServerError>;
}

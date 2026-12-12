//! 存储仓储接口的子模块：sync

#[allow(unused_imports)]
use super::types::*;
#[allow(unused_imports)]
use super::*;

/// 事件流 cursor 存取。
///
/// cursor 必须持久化，不得用 UI 全局状态代替（见规范 3.4）。
pub trait CursorStore: Send + Sync {
    /// 读取某条流的 cursor；从未同步过时返回 `None`。
    fn cursor(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, StorageError>;

    /// 写入某条流的 cursor。
    fn set_cursor(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
        cursor: u64,
    ) -> Result<(), StorageError>;
}

/// outbox 队列。
pub trait OutboxStore: Send + Sync {
    /// 入队一条待同步写操作；同一 `op_id` 重复入队保持幂等。
    fn enqueue_pending(&mut self, op: &PendingOp) -> Result<(), StorageError>;

    /// 列出仍需发送的操作（`pending` / `sending`），按入队时间升序。
    fn pending_ops(&self, account_id: AccountId) -> Result<Vec<PendingOp>, StorageError>;

    /// 读取单条 outbox 记录（无论当前状态）。
    ///
    /// ACK 处理需要回溯原始请求体（例如 `Rejected` 时撤销本地乐观投影），而
    /// [`OutboxStore::pending_ops`] 只暴露待发送记录，因此单独提供按 `op_id` 的查询；
    /// 记录不存在时返回 `None`，由调用方按“ACK 重放”处理。
    fn pending_op(
        &self,
        account_id: AccountId,
        op_id: OpId,
    ) -> Result<Option<PendingOp>, StorageError>;

    /// 更新一条待同步操作的状态与最近错误。
    ///
    /// 记录不存在时视为幂等成功：ACK 可能被重复投递，或 pending 记录已被清理，
    /// 此时不得返回 [`StorageError::NotFound`] 打断重放流程。
    fn update_pending_state(
        &mut self,
        account_id: AccountId,
        op_id: OpId,
        state: PendingOpState,
        last_error: Option<&str>,
    ) -> Result<(), StorageError>;
}

/// 事件应用仓储。
pub trait EventStore: Send + Sync {
    /// 在单个本地事务内应用一条服务端事件。
    ///
    /// 实现必须保证：重复事件不重复生效、序外事件不写任何表、任何失败都回滚
    /// cursor（见规范 3.4 的事件应用事务顺序）。
    ///
    /// `seq == 0`（表示尚未分配）与“本端尚未实现的 `kind`”必须返回
    /// [`StorageError::Unsupported`]：未知且无法安全忽略的事件不得静默推进 cursor
    /// （规范 4.2），后续实现对应投影时再把该 `kind` 加入白名单。
    fn apply_event(&mut self, envelope: &EventEnvelope) -> Result<ApplyOutcome, StorageError>;
}

/// 已应用事件记录查询。
///
/// 与规范 3.4 的 `applied_ops(account_id, actor_device_id, op_id)` 表不同，本地实现按
/// `(account_id, stream_id, seq)` 记录**事件**：op 级幂等由服务端 `idempotent_ops` 与
/// 客户端 `pending_ops` / ACK 保证；本表只用于事件级去重与“事件已应用但 cursor 缺失”
/// 的排查。
pub trait AppliedOpStore: Send + Sync {
    /// 该账号是否应用过携带这个 `op_id` 的事件。
    ///
    /// 这是事件级记录（同一 op 的多个事件各占一行），不代表该操作只应用过一次。
    fn is_applied(&self, account_id: AccountId, op_id: OpId) -> Result<bool, StorageError>;
}

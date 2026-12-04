//! 存储仓储接口。
//!
//! 所有接口都是同步的：具体后端（SQLite、IndexedDB 桥接、PostgreSQL）由调用方安排在
//! 专用执行线程或阻塞线程池上，接口本身不引入 async runtime，从而让同一套用例代码
//! 在三端复用（见规范 3.4）。实现类型必须是 `Send + Sync`，由各自用互斥锁等机制提供
//! 内部可变性，保证可以跨线程共享同一个仓储实例。
//!
//! 分表职责：
//! - [`AgendaRepository`]：日程投影的增删改查，投影键幂等；乐观创建与 outbox 入队
//!   必须原子完成。
//! - [`CursorStore`]：按 `account_id + stream_id` 保存事件流 cursor。
//! - [`OutboxStore`]：待同步写操作队列，重连后按原 `op_id` 重发（见规范 4.5）。
//! - [`EventStore`]：事件应用事务，业务数据、`applied_ops` 与 cursor 同事务提交。
//! - [`AppliedOpStore`]：已应用事件记录查询（事件级去重与排查，不是 op 级幂等）。

use rein_domain::agenda::AgendaItem;
use rein_domain::ids::{AccountId, EntityId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use serde::{Deserialize, Serialize};

use crate::error::StorageError;

/// 待同步写操作的状态机。
///
/// 状态只向前推进：`Pending -> Sending -> Accepted | Rejected`；
/// 网络中断时 `Sending` 回到 `Pending` 并保留原 `op_id`，由服务端幂等去重。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PendingOpState {
    /// 等待发送。
    Pending,
    /// 已发往服务端，等待 ACK。
    Sending,
    /// 服务端已接受，可从可见队列移除。
    Accepted,
    /// 服务端拒绝（鉴权、校验或版本冲突），需要用户干预。
    Rejected,
}

/// 一条待同步写操作（outbox 记录）。
///
/// `payload` 保留原始命令 JSON，重发时不得重新生成：同一 `op_id` 必须对应同一请求体，
/// 否则服务端会按协议错误拒绝（见规范 4.4）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PendingOp {
    /// 所属账号，本地库按账号隔离。
    pub account_id: AccountId,
    /// 客户端生成的幂等操作 ID。
    pub op_id: OpId,
    /// 目标事件流。
    pub stream_id: StreamId,
    /// 命令种类，例如 `agenda.item.upsert`。
    pub kind: String,
    /// 原始命令载荷。
    pub payload: serde_json::Value,
    /// 当前状态。
    pub state: PendingOpState,
    /// 入队时间（UTC 毫秒），用于按入队顺序重发。
    pub created_at: Timestamp,
    /// 已尝试发送次数，用于退避与告警。
    pub retry_count: u32,
    /// 最近一次失败原因，成功后清空。
    pub last_error: Option<String>,
}

/// 事件应用结果。
///
/// 只有 [`ApplyOutcome::Applied`] 代表业务数据、`applied_ops` 和 cursor 已提交；
/// 其余两种结果都保证没有写入任何表，调用方可以安全地请求补发或去重确认。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyOutcome {
    /// 事件已按序应用，cursor 前进到 `cursor`。
    Applied {
        /// 应用后的流 cursor（等于事件 `seq`）。
        cursor: u64,
    },
    /// 事件序号不高于当前 cursor，视为重复投递，`cursor` 保持不变。
    Duplicate {
        /// 当前流 cursor。
        cursor: u64,
    },
    /// 中间缺少事件，`got` 是收到但无法应用的序号，`cursor` 保持不变。
    Gap {
        /// 当前流 cursor。
        cursor: u64,
        /// 实际收到的序号。
        got: u64,
    },
}

/// 日程投影仓储。
///
/// 投影唯一键是 `source_plugin + source_entity_id + occurrence_key`（见规范 3.3），
/// 同一投影重复写入必须幂等覆盖；不同 `id` 抢占同一投影键属于数据冲突。
pub trait AgendaRepository: Send + Sync {
    /// 写入或覆盖一条日程投影。
    fn upsert_agenda_item(&mut self, item: &AgendaItem) -> Result<(), StorageError>;

    /// 读取单条日程投影。
    fn get_agenda_item(
        &self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<Option<AgendaItem>, StorageError>;

    /// 列出与 `[from, to)` 有交集的日程投影，按开始时间升序。
    fn list_agenda_between(
        &self,
        account_id: AccountId,
        from: Timestamp,
        to: Timestamp,
    ) -> Result<Vec<AgendaItem>, StorageError>;

    /// 删除一条日程投影，返回是否真的删除了记录。
    fn delete_agenda_item(
        &mut self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<bool, StorageError>;

    /// 在同一本地事务内写入乐观投影，并把对应的写操作入队 outbox。
    ///
    /// 乐观写入与 outbox 入队必须原子（规范 3.4 / 4.4）：
    /// - 投影写成功而入队失败，会在 UI 留下一颗永远不会同步的幽灵条目；
    /// - 入队成功而投影失败，会让用户以为操作已生效。
    ///
    /// 实现要求：
    /// - 两步在同一事务内完成，任一步失败整体回滚；
    /// - 已存在同一 `op_id` 时返回 [`StorageError::Conflict`]，不得用新请求体覆盖
    ///   已入队记录（同一 `op_id` 必须对应同一请求体）；
    /// - `item.account_id` 与 `op.account_id` 不一致时返回 [`StorageError::Conflict`]。
    fn create_agenda_item_with_pending(
        &mut self,
        item: &AgendaItem,
        op: &PendingOp,
    ) -> Result<(), StorageError>;
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_op_state_serializes_as_snake_case() {
        let cases = [
            (PendingOpState::Pending, "\"pending\""),
            (PendingOpState::Sending, "\"sending\""),
            (PendingOpState::Accepted, "\"accepted\""),
            (PendingOpState::Rejected, "\"rejected\""),
        ];
        for (state, expected) in cases {
            assert_eq!(serde_json::to_string(&state).unwrap(), expected);
            assert_eq!(
                serde_json::from_str::<PendingOpState>(expected).unwrap(),
                state
            );
        }
    }

    #[test]
    fn pending_op_round_trips_through_json() {
        let op = PendingOp {
            account_id: AccountId::new(),
            op_id: OpId::new(),
            stream_id: StreamId::timer(),
            kind: "timer.start".to_owned(),
            payload: serde_json::json!({ "expected_revision": 3 }),
            state: PendingOpState::Sending,
            created_at: Timestamp::from_millis(1_796_340_000_000),
            retry_count: 2,
            last_error: Some("timeout".to_owned()),
        };
        let json = serde_json::to_string(&op).unwrap();
        let back: PendingOp = serde_json::from_str(&json).unwrap();
        assert_eq!(back, op);
    }

    #[test]
    fn apply_outcome_distinguishes_duplicate_and_gap() {
        assert_ne!(
            ApplyOutcome::Applied { cursor: 3 },
            ApplyOutcome::Duplicate { cursor: 3 }
        );
        assert_eq!(
            ApplyOutcome::Gap { cursor: 1, got: 3 },
            ApplyOutcome::Gap { cursor: 1, got: 3 }
        );
    }
}

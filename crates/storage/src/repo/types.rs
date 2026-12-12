//! 存储仓储接口的子模块：types

#[allow(unused_imports)]
use super::task::*;
#[allow(unused_imports)]
use super::*;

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
    /// 客户端发送命令时看到的文档 revision。
    ///
    /// 服务端用它与当前 revision 比对实现乐观并发控制；不一致时返回
    /// `REVISION_CONFLICT`，客户端必须放弃本地乐观结果后重试。首次写入时为 `None`
    /// （服务端没有 revision 记录，不构成冲突）。
    ///
    /// 该字段必须与 `payload` 一起固定下来：同一 `op_id` 重发时不能改变期望 revision，
    /// 否则服务端会把同一次操作判成两次不同的请求。
    pub expected_revision: Option<u64>,
    /// 串联日志、AI Run 或设备任务的关联标识。
    pub correlation_id: Option<String>,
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

/// 任务投影同步结果。
///
/// 只描述 `agenda_items` 发生了什么，调用方据此决定是否要刷新时间轴、是否要提示
/// “已取消”或“无需同步”。它**不**描述 outbox：入队与否由
/// [`TaskRepository::create_task_with_pending`] 单独说明。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectionSync {
    /// 有新投影写入：首次投影，或改期后的新 occurrence（旧行已按旧键删除）。
    Projected,
    /// 任务取消或无截止时间，本地旧投影已被删除，时间轴上不再有这条任务。
    Removed,
    /// 投影键与内容都没有变化，本次没有写 `agenda_items`。
    ///
    /// `reason` 是静态文案，用来区分“本来就不需要投影”与“投影已经是最新”，
    /// 两者都不该被调用方当成失败。
    Unchanged {
        /// 未变化的静态原因。
        reason: &'static str,
    },
}

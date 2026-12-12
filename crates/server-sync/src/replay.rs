//! 保留窗口、增量补发与快照（规范 4.5）。
//!
//! 三条不能破坏的不变量：
//!
//! 1. **残缺历史不能冒充完整补发**。客户端请求的起点一旦落在保留窗口之外（按条数或按时间
//!    淘汰），就必须返回 [`ReplayOutcome::SnapshotRequired`]。返回“裁剪剩下的那一段”会让
//!    客户端把一个中间有洞的历史当成完整状态，之后所有 `seq` 判断都建立在错误前提上。
//!    “洞”不只在窗口边界：**流中段的缺口**（定序成功但追加失败、或曾经的裁剪切掉了中间一条）
//!    同样不可增量恢复——因此补发必须逐条校验 `seq == 前一条 + 1`，而不只看首条。
//!    一批事件里只要有一处跳号，就必须整批放弃、改发快照：客户端按 `seq == cursor + 1`
//!    逐条应用，跳号处必然判 `Gap`，而服务端若已用 `cursor` 宣称补到了更远的位置，
//!    客户端就再也说不清自己缺了什么。
//!    中段空洞复用 [`ReplayGapReason::Trimmed`]（语义含“流中间存在空洞”）：协议层的
//!    重同步原因映射只有 `cursor_expired` / `local_state_unusable` 两种语义，新增变体不会
//!    带来新的客户端行为，只会让映射表多一条同义分支。
//! 2. **快照高水位与流 cursor 必须一致**。[`StreamSnapshot::seq`] 必须等于生成快照时该流的
//!    当前 cursor，之后的事件才可以从 `seq + 1` 开始补发；两者撕裂会导致事件被重复应用或
//!    整段漏应用（规范 4.4 “快照与 cursor 的一致性”）。
//! 3. **分页只切分，不改变语义**。`limit` 只限制单次返回条数，[`ReplayOutcome::Events`] 的
//!    `has_more` 明确告诉调用方还有后续；`limit` 越界属于调用方编程错误，返回错误而不是 panic，
//!    避免一次坏请求把整个连接（甚至进程）带下去。
//!
//! 保留窗口只裁剪**头部连续前缀**：绝不跨过空洞继续裁剪，否则会在流中间制造新的洞，
//! 让本来合法的增量补发变成 `SnapshotRequired`。

use std::fmt;

use rein_domain::ids::{AccountId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_server_core::ServerError;
use serde_json::Value;

/// 单次补发允许的最小事件数。
pub const MIN_REPLAY_LIMIT: usize = 1;

/// 单次补发允许的最大事件数。
///
/// 上限存在的意义是保护内存与带宽：客户端应按 `has_more` 继续分页，而不是一次索取全部历史。
pub const MAX_REPLAY_LIMIT: usize = 1000;

/// 保留窗口策略（规范 4.5）。
///
/// 两个维度任一超限都要重新快照：
/// - `max_events_per_stream`：每个流最多保留多少条增量（容量水位）；
/// - `max_age_ms`：增量最多保留多久（时间水位）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetentionPolicy {
    /// 每流保留的最大事件条数，至少为 1。
    pub max_events_per_stream: usize,
    /// 每流保留的最大时长（毫秒），必须大于 0。
    pub max_age_ms: i64,
}

impl RetentionPolicy {
    /// 构造策略；不做校验，写入存储前必须调用 [`RetentionPolicy::validate`]。
    #[must_use]
    pub const fn new(max_events_per_stream: usize, max_age_ms: i64) -> Self {
        Self {
            max_events_per_stream,
            max_age_ms,
        }
    }

    /// 校验策略是否可用。
    ///
    /// 条数为 0 意味着“任何补发都要快照”，时间非正意味着“立刻淘汰”，两者都更像是调用方
    /// 写错了参数。宁可报错，也不要在不知情的情况下删掉客户端唯一能恢复的历史。
    ///
    /// # Errors
    ///
    /// 条数为 0 或时长非正时返回 [`ServerError::Backend`]。
    pub fn validate(&self) -> Result<(), ServerError> {
        if self.max_events_per_stream == 0 {
            return Err(ServerError::Backend(
                "保留策略非法: max_events_per_stream 必须 >= 1".to_owned(),
            ));
        }
        if self.max_age_ms <= 0 {
            return Err(ServerError::Backend(format!(
                "保留策略非法: max_age_ms 必须 > 0，实际 {}",
                self.max_age_ms
            )));
        }
        Ok(())
    }
}

impl Default for RetentionPolicy {
    /// 默认保留 1000 条 / 24 小时：足够覆盖一次短时断网，又不会无限占内存。
    fn default() -> Self {
        Self::new(MAX_REPLAY_LIMIT, 24 * 60 * 60 * 1000)
    }
}

/// 某个流在某个高水位上的快照。
///
/// `payload` 是**调用方给出的业务快照**：同步层不猜业务字段，也不从事件反推文档状态。
#[derive(Debug, Clone, PartialEq)]
pub struct StreamSnapshot {
    /// 快照所属账号；跨账号取快照属于安全事故，必须由存储层按账号隔离校验。
    pub account_id: AccountId,
    /// 快照所属流。
    pub stream_id: StreamId,
    /// 快照覆盖到的最后一个 `seq`，必须等于生成时该流的当前 cursor。
    pub seq: u64,
    /// 业务快照内容，由调用方（业务层）生成，同步层原样保存与下发。
    pub payload: Value,
    /// 快照生成时间，用于观测与过期判断。
    pub created_at: Timestamp,
}

impl StreamSnapshot {
    /// 构造快照。`seq == 0` 表示“空流快照”，对从未写入过的流是合法的。
    #[must_use]
    pub fn new(
        account_id: AccountId,
        stream_id: StreamId,
        seq: u64,
        payload: Value,
        created_at: Timestamp,
    ) -> Self {
        Self {
            account_id,
            stream_id,
            seq,
            payload,
            created_at,
        }
    }
}

/// 为什么不能增量补发、必须重新快照。
///
/// 变体集合刻意保持精简：协议层的重同步原因只有“cursor 过期”与“本地状态不可信”两种语义，
/// 新增变体不会改变客户端行为，只会让映射多一条同义分支。因此**流中段空洞**也归入
/// [`ReplayGapReason::Trimmed`]——它描述的是“客户端要的连续前缀在服务端已经不可得”。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReplayGapReason {
    /// 请求的补发区间长度超过保留容量（或客户端 cursor 超过服务端高水位）。
    WindowExceeded,
    /// 需要的事件已经被保留窗口淘汰，**或流中间存在空洞**（无法给出连续前缀）。
    Trimmed,
    /// 客户端声称自己已经有这段历史，但服务端从未建立该流。
    UnknownStream,
}

impl fmt::Display for ReplayGapReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::WindowExceeded => "window_exceeded",
            Self::Trimmed => "trimmed",
            Self::UnknownStream => "unknown_stream",
        })
    }
}

/// 一次补发请求的结果。
#[derive(Debug, Clone, PartialEq)]
pub enum ReplayOutcome {
    /// 增量可用：`events` 按 `seq` 升序、从 `after_seq + 1` 开始且连续无洞。
    ///
    /// 实现方必须**逐条**校验连续性（而不只是首条），因为中段空洞同样会让客户端判 `Gap`；
    /// 一旦发现跳号，应当返回 [`ReplayOutcome::SnapshotRequired`] 而不是这一批事件。
    Events {
        /// 本次返回的事件。
        events: Vec<EventEnvelope>,
        /// 本次补发到的位置：最后一条事件的 `seq`；没有事件时等于请求的 cursor。
        cursor: u64,
        /// 是否还有后续事件（调用方按 `cursor` 继续分页）。
        has_more: bool,
    },
    /// 增量不可用：客户端必须丢弃本地状态、重新取快照。
    SnapshotRequired {
        /// 服务端当前高水位，调用方据此告诉客户端“快照至少覆盖到这里”。
        cursor: u64,
        /// 为什么不能补发。
        reason: ReplayGapReason,
    },
}

impl ReplayOutcome {
    /// 快照要求所需的 cursor 与原因；增量可用时返回 `None`。
    #[must_use]
    pub fn snapshot_requirement(&self) -> Option<(u64, ReplayGapReason)> {
        match self {
            Self::Events { .. } => None,
            Self::SnapshotRequired { cursor, reason } => Some((*cursor, *reason)),
        }
    }
}

/// 校验分页大小。
///
/// # Errors
///
/// `limit` 不在 `MIN_REPLAY_LIMIT..=MAX_REPLAY_LIMIT` 内时返回 [`ServerError::Backend`]。
pub fn validate_limit(limit: usize) -> Result<(), ServerError> {
    if (MIN_REPLAY_LIMIT..=MAX_REPLAY_LIMIT).contains(&limit) {
        Ok(())
    } else {
        Err(ServerError::Backend(format!(
            "补发分页大小越界，必须在 {MIN_REPLAY_LIMIT}..={MAX_REPLAY_LIMIT} 之间，实际 {limit}"
        )))
    }
}

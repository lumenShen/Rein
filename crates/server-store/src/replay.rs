//! 增量补发的类型与分页校验。
//!
//! 这些类型在语义上**逐字段对齐** `rein_server_sync::replay` 的 `ReplayOutcome` /
//! `ReplayGapReason` / `MIN_REPLAY_LIMIT` / `MAX_REPLAY_LIMIT`。之所以在本 crate 里重复
//! 定义而不是 `use` 过来：分层依赖表（`scripts/check-layering.mjs`）不允许
//! `rein-server-store → rein-server-sync`，而 `server-sync` 也不应该为此反向依赖存储。
//! 两者的转换是 1:1 的字段搬运，装配层（`apps/server`）负责映射；**任何改动都必须同时
//! 改两边**，否则同一份补发结果在两条通路上会给出不同的客户端行为。
//!
//! 不变量（与内存实现完全相同）：
//!
//! - 残缺历史不能冒充完整补发：起点不可用、请求窗口超限、**中段缺号**都必须返回
//!   [`ReplayOutcome::SnapshotRequired`]；
//! - 返回的 [`ReplayOutcome::Events`] 必须从 `after_seq + 1` 开始、逐条 `seq + 1` 连续；
//! - 分页只切分：`has_more` 告诉调用方还有后续，`cursor` 是本次补发到的位置。

use std::fmt;

use rein_protocol::EventEnvelope;

use crate::error::StoreError;

/// 单次补发允许的最小事件数。
pub const MIN_REPLAY_LIMIT: usize = 1;

/// 单次补发允许的最大事件数（保护内存与带宽，客户端应按 `has_more` 继续分页）。
pub const MAX_REPLAY_LIMIT: usize = 1000;

/// 为什么不能增量补发、必须重新快照。
///
/// 变体集合与 `rein_server_sync::ReplayGapReason` 一致。**流中段空洞**同样归入
/// [`ReplayGapReason::Trimmed`]：协议层的重同步原因只有“cursor 过期”与“本地状态不可信”
/// 两种语义，新增变体不会改变客户端行为，只会让映射多一条同义分支。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ReplayGapReason {
    /// 请求区间超过保留容量，或客户端 cursor 超过服务端高水位。
    WindowExceeded,
    /// 需要的事件不可得（保留窗口淘汰，或流中间存在空洞）。
    Trimmed,
    /// 客户端声称已有历史，但服务端从未建立该流。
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
    Events {
        /// 本次返回的事件。
        events: Vec<EventEnvelope>,
        /// 本次补发到的位置：最后一条事件的 `seq`；没有事件时等于请求的 cursor。
        cursor: u64,
        /// 是否还有后续事件。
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
/// 越界属于调用方编程错误：返回错误而不是 panic，避免一次坏请求把连接（甚至进程）带下去。
pub(crate) fn validate_limit(limit: usize) -> Result<(), StoreError> {
    if (MIN_REPLAY_LIMIT..=MAX_REPLAY_LIMIT).contains(&limit) {
        Ok(())
    } else {
        Err(StoreError::Backend(format!(
            "补发分页大小越界，必须在 {MIN_REPLAY_LIMIT}..={MAX_REPLAY_LIMIT} 之间，实际 {limit}"
        )))
    }
}

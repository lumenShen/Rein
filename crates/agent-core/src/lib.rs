//! # Rein 智能体核心
//!
//! 服务端与客户端共享的智能体状态规则：
//! - [`run`]：AI Run 状态机（queued/running/终态）；
//! - [`approval`]：高风险操作的一次性审批令牌与参数摘要；
//! - [`memory`]：AI 长记忆的统一元数据、校验与账号/作用域可见性。
//!
//! 这些规则纯同步、确定性、可单测；模型调用、网络与数据库事务属于应用服务。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod approval;
pub mod error;
pub mod memory;
pub mod run;

pub use approval::{ApprovalGrant, digest_parameters};
pub use error::AgentError;
pub use memory::{MemoryItem, MemoryKind, MemorySensitivity, MemorySource, MemoryStatus};
pub use run::{RunRecord, RunStatus};

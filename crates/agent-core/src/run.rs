//! AI Run 状态机（见规范 4.7）。
//!
//! ```text
//! queued → running → completed
//!                  → failed
//!                  → interrupted
//!                  → cancelled
//! ```
//!
//! 约束：
//! - 终态不可回到 `running`；继续生成创建新 Run 或新 attempt，由产品语义决定。
//! - 取消是幂等命令，重复取消成功；同一终态重复写入也视为幂等成功。
//! - 中断不得伪装成正常完成：`interrupted` 保留已生成文本，`error` 由调用方填写。
//! - 最终消息持久化成功后才广播正常完成；本模块只维护状态，不触碰消息存储。

use rein_domain::ids::{ConversationId, RunId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

use crate::error::AgentError;

/// Run 生命周期状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunStatus {
    /// 已创建，等待 Worker 领取。
    Queued,
    /// Worker 已领取并开始生成。
    Running,
    /// 正常完成，最终消息已持久化。
    Completed,
    /// 失败，无法继续。
    Failed,
    /// 中断（Worker 崩溃、模型断流或超时），保留部分输出。
    Interrupted,
    /// 用户取消或服务端调度取消。
    Cancelled,
}

impl RunStatus {
    /// 协议与日志中的规范字符串形式。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Interrupted => "interrupted",
            Self::Cancelled => "cancelled",
        }
    }

    /// 是否为终态。终态只能幂等重复写入，不能回到运行中。
    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Interrupted | Self::Cancelled
        )
    }
}

/// 一次逻辑 Run 的状态记录。
///
/// `attempt` 记录逻辑 Run 内的执行尝试序号：新建 Run 从第 1 次尝试开始，
/// 真正需要重试时由编排层自增（状态机本身不允许终态回到运行中，续接或重试
/// 的产品语义由上层决定）。
#[derive(Debug, Clone)]
pub struct RunRecord {
    pub run_id: RunId,
    pub conversation_id: ConversationId,
    pub status: RunStatus,
    pub attempt: u16,
    pub created_at: Timestamp,
    pub started_at: Option<Timestamp>,
    pub ended_at: Option<Timestamp>,
    /// 失败/中断原因。正常完成与取消时保持 `None`。
    pub error: Option<String>,
}

impl RunRecord {
    /// 创建处于 `queued` 的新 Run。
    #[must_use]
    pub fn new(run_id: RunId, conversation_id: ConversationId, created_at: Timestamp) -> Self {
        Self {
            run_id,
            conversation_id,
            status: RunStatus::Queued,
            attempt: 1,
            created_at,
            started_at: None,
            ended_at: None,
            error: None,
        }
    }

    /// 是否已处于终态。
    #[must_use]
    pub const fn is_terminal(&self) -> bool {
        self.status.is_terminal()
    }

    /// 执行一次状态迁移。
    ///
    /// 允许的迁移：
    /// - `queued → running | cancelled | failed`
    /// - `running → completed | failed | interrupted | cancelled`
    /// - 终态 → 相同终态：幂等成功（不覆盖首次时间戳）
    /// - 终态 → 其它：[`AgentError::TerminalImmutable`]
    ///
    /// 进入 `running` 时设置 `started_at`（已有值保留，重试不重置首次开始时间）；
    /// 进入终态时设置 `ended_at`（已有值保留）。`error` 字段由调用方在失败/中断
    /// 时填写，本方法不推断原因。
    pub fn transition(&mut self, next: RunStatus, now: Timestamp) -> Result<(), AgentError> {
        if self.status.is_terminal() {
            if self.status == next {
                return Ok(());
            }
            return Err(AgentError::TerminalImmutable {
                status: self.status.as_str(),
            });
        }

        let allowed = match self.status {
            RunStatus::Queued => matches!(
                next,
                RunStatus::Running | RunStatus::Cancelled | RunStatus::Failed
            ),
            RunStatus::Running => matches!(
                next,
                RunStatus::Completed
                    | RunStatus::Failed
                    | RunStatus::Interrupted
                    | RunStatus::Cancelled
            ),
            // 终态已在上方处理。
            RunStatus::Completed
            | RunStatus::Failed
            | RunStatus::Interrupted
            | RunStatus::Cancelled => false,
        };
        if !allowed {
            return Err(AgentError::InvalidTransition {
                from: self.status.as_str(),
                to: next.as_str(),
            });
        }

        if next == RunStatus::Running && self.started_at.is_none() {
            self.started_at = Some(now);
        }
        if next.is_terminal() && self.ended_at.is_none() {
            self.ended_at = Some(now);
        }
        self.status = next;
        Ok(())
    }

    /// 便捷失败：迁移到 `failed` 并记录原因。
    ///
    /// 已经是 `failed` 时保持幂等成功且不覆盖首次错误；其它终态返回
    /// [`AgentError::TerminalImmutable`]。
    pub fn fail(&mut self, message: impl Into<String>, now: Timestamp) -> Result<(), AgentError> {
        let already_failed = self.status == RunStatus::Failed;
        self.transition(RunStatus::Failed, now)?;
        if !already_failed {
            self.error = Some(message.into());
        }
        Ok(())
    }
}

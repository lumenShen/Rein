//! 智能体核心错误。
//!
//! Run 状态机、一次性审批与记忆访问控制都返回这里的结构化错误；
//! 不携带模型输出或用户内容，避免在日志中泄漏敏感信息。

/// Run / 审批 / 记忆的可恢复错误。
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum AgentError {
    /// 状态机不存在的迁移。
    #[error("Run 状态迁移非法: {from} -> {to}")]
    InvalidTransition {
        from: &'static str,
        to: &'static str,
    },

    /// 终态不可回到运行中或另一个终态。
    #[error("终态不可变更: {status}")]
    TerminalImmutable { status: &'static str },

    /// 审批绑定的账号与当前执行账号不一致。
    #[error("审批账号不匹配")]
    ApprovalAccountMismatch,

    /// 审批已过期。
    #[error("审批已过期")]
    ApprovalExpired,

    /// 审批已使用；一次性令牌不能重放。
    #[error("审批已使用")]
    ApprovalAlreadyUsed,

    /// 审批绑定的设备与当前执行设备不一致。
    #[error("审批设备不匹配")]
    ApprovalDeviceMismatch,

    /// 审批绑定的动作与当前请求不一致。
    #[error("审批动作不匹配")]
    ApprovalActionMismatch,

    /// 审批绑定的参数摘要与当前请求不一致。
    #[error("审批参数摘要不匹配")]
    ApprovalDigestMismatch,

    /// 记忆的作用域不允许当前调用方访问。
    #[error("记忆作用域拒绝访问")]
    MemoryScopeDenied,

    /// 记忆内容或标识为空。
    #[error("记忆内容不能为空")]
    EmptyMemory,

    /// 置信度必须位于 `0.0..=1.0`。
    #[error("记忆置信度越界: {0}")]
    InvalidConfidence(f32),
}

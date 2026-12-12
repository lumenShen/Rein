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
    ///
    /// 注意：`MemoryIndex::insert` 遇到“id 属于其它账号”时**不**返回这个变体，而是统一
    /// 返回 [`AgentError::MemoryNotFound`]，避免错误类型被用来探测别的账号是否持有某条记忆。
    /// 本变体保留给调用方已经确认资源归属、确实需要区分“越权”与“不存在”的场景
    /// （例如后续的跨账号导入审核）。
    #[error("记忆作用域拒绝访问")]
    MemoryScopeDenied,

    /// 记忆内容或标识为空。
    #[error("记忆内容不能为空")]
    EmptyMemory,

    /// 置信度必须位于 `0.0..=1.0`。
    #[error("记忆置信度越界: {0}")]
    InvalidConfidence(f32),

    /// Run 已不在运行中：已进入终态，不能继续生成或再次中断。
    ///
    /// 单独成变体而不是复用 [`AgentError::TerminalImmutable`]：Worker 与调用方
    /// 需要区分“状态迁移非法”（状态机拒绝）与“这条 Run 已经结束了”（业务终止）。
    #[error("Run 已不在运行中")]
    RunNotRunning,

    /// 检索/查询参数非法（例如置信度阈值不是 `0.0..=1.0` 内的有限数）。
    #[error("非法查询参数: {0}")]
    InvalidQuery(&'static str),

    /// 指定的记忆不存在、不属于该账号，或已被删除。
    ///
    /// “属于别人”与“不存在”共用同一个错误，避免通过错误码探测其它账号的
    /// `memory_id` 是否存在。
    #[error("记忆不存在")]
    MemoryNotFound,
}

//! 同步状态机错误。
//!
//! 状态机把“不该发生的迁移”当成编程错误显式暴露，而不是静默吞掉：
//! 连接层收到乱序或不匹配的帧时，调用方必须能看到 from/to，才能定位是协议问题
//! 还是本端状态维护问题（见规范 4.3 / 4.5）。

use thiserror::Error;

/// 同步层错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum SyncError {
    /// 当前阶段不允许该迁移；`Closed` 是终态，任何重新连接都必须新建会话。
    #[error("非法的同步状态迁移：{from} → {to}")]
    InvalidTransition {
        /// 迁移前阶段（[`crate::session::SyncPhase::as_str`]）。
        from: &'static str,
        /// 被请求迁移到、但当前不允许的阶段。
        to: &'static str,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_transition_reports_both_phases() {
        let error = SyncError::InvalidTransition {
            from: "disconnected",
            to: "subscribing",
        };
        assert_eq!(
            error.to_string(),
            "非法的同步状态迁移：disconnected → subscribing"
        );
        assert_eq!(error, error);
    }
}

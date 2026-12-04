//! 客户端应用服务错误。
//!
//! 服务层不丢弃底层分类：领域校验失败、存储失败、协议错误与账号串号必须可区分，
//! 由 UI 决定是提示用户、重试还是重新登录（见规范 6.2）。
//!
//! 约束：
//! - 不把存储错误折叠成字符串，保留 [`StorageError::is_retryable`] 的判断能力；
//! - 账号不一致是安全事故，必须单独成类，不能当成普通校验失败静默忽略。

use rein_domain::DomainError;
use rein_domain::ids::AccountId;
use rein_storage::StorageError;
use thiserror::Error;

/// 客户端应用服务错误。
#[derive(Debug, Error)]
pub enum ClientError {
    /// 领域校验失败（例如标题为空、时间区间非法）。
    #[error("领域校验失败：{0}")]
    Domain(#[from] DomainError),

    /// 本地存储失败。
    #[error("本地存储失败：{0}")]
    Storage(#[from] StorageError),

    /// 本端构造的协议数据非法；参数是固定的安全描述，不携带载荷内容。
    #[error("协议数据非法：{0}")]
    Protocol(&'static str),

    /// 事件或命令所属账号与本端会话不一致，必须拒绝应用（防串号）。
    #[error("账号不一致：expected={expected} got={got}")]
    AccountMismatch {
        /// 本端会话账号。
        expected: AccountId,
        /// 实际收到数据声明的账号。
        got: AccountId,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_mismatch_keeps_both_ids_for_diagnostics() {
        let expected = AccountId::new();
        let got = AccountId::new();
        let error = ClientError::AccountMismatch { expected, got };
        let text = error.to_string();
        assert!(text.contains(&expected.to_string()));
        assert!(text.contains(&got.to_string()));
    }

    #[test]
    fn domain_and_storage_errors_convert_without_losing_kind() {
        let domain = ClientError::from(DomainError::EmptyTitle);
        assert!(matches!(
            domain,
            ClientError::Domain(DomainError::EmptyTitle)
        ));

        let storage = ClientError::from(StorageError::Conflict("unique".to_owned()));
        assert!(matches!(
            storage,
            ClientError::Storage(StorageError::Conflict(_))
        ));

        let protocol = ClientError::Protocol("载荷不是合法日程投影");
        assert_eq!(protocol.to_string(), "协议数据非法：载荷不是合法日程投影");
    }
}

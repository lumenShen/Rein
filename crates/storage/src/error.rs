//! 存储层统一错误。
//!
//! 存储接口不泄露具体数据库引擎的错误类型：上层只依赖这里的分区，
//! 以便 SQLite、IndexedDB、PostgreSQL 三种实现共享同一套应用服务错误映射。
//! 需要区分“可重试”与“不可重试”时使用 [`StorageError::is_retryable`]，
//! 不得靠字符串匹配判断错误类别。

use thiserror::Error;

/// 存储层错误。
///
/// 分区约定（见规范 3.4）：
/// - [`StorageError::NotFound`]：调用方引用了不存在的数据，通常对应 404。
/// - [`StorageError::Conflict`]：唯一键或权威版本冲突，不能静默覆盖。
/// - [`StorageError::Unavailable`]：锁竞争、连接不可用等临时故障。
/// - [`StorageError::Corrupt`]：本地库内容与 schema 不匹配，必须走修复/重建流程。
/// - [`StorageError::Serialization`]：JSON 文档与实体类型不匹配。
/// - [`StorageError::Unsupported`]：当前后端不支持的接口能力，或本端尚未实现、
///   无法安全忽略的数据（例如未实现投影的事件种类），这类错误不得被当成成功。
/// - [`StorageError::Backend`]：其它后端错误，保留原始上下文供日志排查。
#[derive(Debug, Error)]
pub enum StorageError {
    /// 期望的记录不存在。参数是记录种类的静态名称，避免把主键拼进日志。
    #[error("记录不存在：{0}")]
    NotFound(&'static str),

    /// 唯一键或版本冲突。参数是可直接展示给开发者的冲突说明。
    #[error("数据冲突：{0}")]
    Conflict(String),

    /// 存储暂不可用，可安全重试。
    #[error("存储暂不可用：{0}")]
    Unavailable(String),

    /// 本地数据损坏，重试不会恢复。
    #[error("本地数据损坏：{0}")]
    Corrupt(String),

    /// 序列化或反序列化失败。
    #[error("序列化失败：{0}")]
    Serialization(String),

    /// 当前后端不支持的操作，或本端尚未实现且无法安全忽略的数据。
    ///
    /// 参数是可直接展示给开发者的说明（事件种类等运行时信息也允许写入）。
    #[error("不支持的操作：{0}")]
    Unsupported(String),

    /// 其它后端错误。
    #[error("存储后端错误：{0}")]
    Backend(String),
}

impl StorageError {
    /// 是否值得原样重试。
    ///
    /// 只有锁竞争/连接抖动（`Unavailable`）与后端临时故障（`Backend`）可以重试；
    /// 冲突、损坏和序列化错误重试只会重复失败。
    #[must_use]
    pub const fn is_retryable(&self) -> bool {
        matches!(self, Self::Unavailable(_) | Self::Backend(_))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_transient_errors_are_retryable() {
        assert!(StorageError::Unavailable("busy".to_owned()).is_retryable());
        assert!(StorageError::Backend("io".to_owned()).is_retryable());
        assert!(!StorageError::Conflict("unique".to_owned()).is_retryable());
        assert!(!StorageError::NotFound("agenda_item").is_retryable());
        assert!(!StorageError::Corrupt("schema".to_owned()).is_retryable());
        assert!(!StorageError::Serialization("json".to_owned()).is_retryable());
        assert!(!StorageError::Unsupported("indexeddb".to_owned()).is_retryable());
    }
}

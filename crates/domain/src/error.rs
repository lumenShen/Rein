//! 结构化领域错误。
//!
//! 领域错误不携带堆栈、SQL 或账号是否存在等信息；跨进程的错误上下文由协议层
//! `rein_protocol::error::ErrorCode` 映射，避免把内部实现泄漏给客户端。

use thiserror::Error;

/// 领域层可恢复错误。
#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum DomainError {
    #[error("非法的 {kind} 标识: {value}")]
    InvalidId { kind: &'static str, value: String },

    #[error("非法的 IANA 时区标识: {0}")]
    InvalidTimeZone(String),

    #[error("时间区间非法: start={start} end={end}（要求 end > start）")]
    InvalidTimeRange { start: i64, end: i64 },

    #[error("日程标题不能为空")]
    EmptyTitle,

    #[error("重复规则非法: {0}")]
    InvalidRecurrence(&'static str),

    #[error("数值溢出: {0}")]
    Overflow(&'static str),

    #[error("番茄钟配置非法: {0}")]
    InvalidTimerConfig(&'static str),

    #[error("番茄钟状态迁移非法: from={from} command={command}")]
    InvalidTimerTransition {
        from: &'static str,
        command: &'static str,
    },

    #[error("版本号非法: {0}")]
    InvalidVersion(String),

    #[error("插件清单非法: {0}")]
    InvalidManifest(String),

    #[error("能力标识非法: {0}")]
    InvalidCapability(String),

    #[error("未知平台: {0}")]
    UnknownPlatform(String),

    #[error("该能力在当前构建中不可用: {0}")]
    Unsupported(&'static str),
}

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

    /// 实体状态机拒绝的迁移。`from` / `to` 用稳定字符串（`"todo"`、`"done"` 等），
    /// 便于日志与审计比对，不用 `Debug` 输出，避免改名后日志不可检索。
    #[error("状态迁移非法: from={from} to={to}")]
    InvalidTransition { from: String, to: String },

    #[error("消息非法: {0}")]
    InvalidMessage(&'static str),

    /// 时间区间或区间类参数不满足“正长度 / 顺序”约束。
    ///
    /// 与 `InvalidTimeRange` 的区别：后者携带具体起止毫秒，用于日程条目的边界错误；
    /// 本变体用于区间值对象与结构性时间关系，`reason` 只说明违反的规则。
    #[error("时间区间非法: {reason}")]
    InvalidInterval { reason: &'static str },

    /// 日程扩展字段（位置 / 附件 / 打卡 / 插件详情）越界。
    ///
    /// 单独一个变体而不是复用 `InvalidRecurrence`：后者被复用过一次「action_route 过长」，
    /// 结果 400 文案把调用方引向完全无关的字段。扩展字段的错误必须能指名。
    #[error("日程扩展字段非法: {0}")]
    InvalidAgendaExtras(&'static str),
}

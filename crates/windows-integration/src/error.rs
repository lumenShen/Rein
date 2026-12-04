//! Windows 适配层的可恢复错误。
//!
//! 错误只描述失败类别与逻辑参数，不携带窗口句柄、显示器句柄或原始 Win32 错误码；
//! 原生错误码到这里的映射在 M0/M3 接入 Win32 时补齐（当前未调用 Win32）。

use thiserror::Error;

/// Windows 薄原生适配错误。
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum WindowsError {
    /// 当前平台、构建或适配阶段尚不支持该能力。
    #[error("当前不支持该 Windows 能力: {0}")]
    Unsupported(&'static str),

    /// 保存或请求的窗口位置非法（例如宽高为 0）。
    #[error("窗口位置非法: {0}")]
    InvalidPlacement(String),

    /// 没有可用的显示器，无法恢复或放置窗口。
    #[error("没有可用显示器: {0}")]
    DisplayUnavailable(String),

    /// 全局热键已被其他进程或本进程占用。
    #[error("全局热键冲突: {0}")]
    HotkeyConflict(String),

    /// 在非 Windows 平台调用了 Windows 专属能力。
    #[error("当前运行环境不是 Windows")]
    NotWindows,
}

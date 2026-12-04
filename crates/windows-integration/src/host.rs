//! Windows 原生宿主端口与占位实现。
//!
//! [`DesktopHost`] 只描述"做什么"，不暴露 `HWND`、`HMONITOR` 等原生句柄；真实实现
//! 由 windows-rs 在 M0 验证后接入，M3 再补齐热键、桌面层与输入注入。当前
//! [`UnavailableDesktopHost`] 统一返回 [`WindowsError::Unsupported`]，**未调用
//! Win32、未真机验证**。

use crate::error::WindowsError;
use crate::window::{DisplayInfo, WindowPlacement};

/// 占位实现的统一原因文案，便于上层区分"平台不支持"与"尚未接入"。
pub const UNSUPPORTED_REASON: &str = "Win32 适配尚未实现（M0 验证后接入）";

/// Windows 原生宿主端口。
///
/// 方法都是同步的：调用方（NSH 主壳）负责把可能阻塞的调用放到 UI 线程之外。实现
/// 必须把原生错误映射为本模块的 [`WindowsError`]，不向上泄漏 Win32 错误码或句柄。
pub trait DesktopHost {
    /// 枚举显示器；约定的第一个元素是该会话的首选/主显示器。
    fn list_displays(&self) -> Result<Vec<DisplayInfo>, WindowsError>;

    /// 应用窗口放置。真实实现使用 `SetWindowPos` 等 API，并按 per-monitor DPI 换算。
    fn apply_placement(&mut self, placement: &WindowPlacement) -> Result<(), WindowsError>;

    /// 注册全局热键；被占用或格式非法时返回 [`WindowsError::HotkeyConflict`]。
    fn register_hotkey(&mut self, accelerator: &str) -> Result<(), WindowsError>;
}

/// Win32 接入前的占位宿主：所有能力都返回
/// [`WindowsError::Unsupported`]（`UNSUPPORTED_REASON`）。
#[derive(Debug, Clone, Copy, Default)]
pub struct UnavailableDesktopHost;

impl DesktopHost for UnavailableDesktopHost {
    fn list_displays(&self) -> Result<Vec<DisplayInfo>, WindowsError> {
        Err(WindowsError::Unsupported(UNSUPPORTED_REASON))
    }

    fn apply_placement(&mut self, _placement: &WindowPlacement) -> Result<(), WindowsError> {
        Err(WindowsError::Unsupported(UNSUPPORTED_REASON))
    }

    fn register_hotkey(&mut self, _accelerator: &str) -> Result<(), WindowsError> {
        Err(WindowsError::Unsupported(UNSUPPORTED_REASON))
    }
}

/// 当前编译目标是否为 Windows。
///
/// 只是编译期判断，不代表 Win32 实现已接入；在非 Windows 平台上返回 `false`，
/// 调用方应改用对应的平台适配层。
#[must_use]
pub fn platform_supported() -> bool {
    cfg!(windows)
}

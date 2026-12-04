//! # Rein Windows 薄原生适配
//!
//! 本 crate 只承载 Windows 专属能力：窗口与多显示器放置、桌面层、全局热键，以及
//! 设备能力目录的静态声明（见规范 5.6）。它**不复制领域规则**，也**不向共享层泄漏
//! `HWND`、`HMONITOR`、Win32 消息等原生类型**；跨平台的窗口模型、路由与持久化由
//! 共享 Rust 核心（NSH）负责。
//!
//! 当前阶段是**可编译骨架**：
//! - [`window`] 只做纯 Rust 的放置计算：逻辑坐标、显示器标识回收与 `revision` 递增；
//! - [`capabilities`] 只声明设备"能执行"什么，不代表用户已授权 AI 使用；
//! - [`host`] 定义原生宿主端口，[`host::UnavailableDesktopHost`] 在 Win32 接入前统一
//!   返回 [`WindowsError::Unsupported`]。
//!
//! 尚未实现：全局热键注册、WorkerW/壁纸层、其他应用窗口枚举与焦点、键鼠注入、屏幕
//! 捕获、开机启动与协议唤起。这些能力需要真实 Win32 调用（windows-rs），计划在 M0
//! 验证后、M3 桌面能力阶段接入。本 crate 目前**未调用 Win32、未真机验证**，测试全部
//! 运行在纯 Rust 模型上。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod capabilities;
pub mod error;
pub mod host;
pub mod window;

pub use capabilities::{CAPABILITIES, CapabilityCatalog, CapabilityRisk, DesktopCapability};
pub use error::WindowsError;
pub use host::{DesktopHost, UnavailableDesktopHost, platform_supported};
pub use window::{
    DisplayInfo, Rect, WindowMode, WindowPlacement, default_placement, recover_placement,
};

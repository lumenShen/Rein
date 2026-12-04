//! Windows 设备能力目录（规范 3.2、5.5）。
//!
//! 目录只描述设备**能执行**什么；capability 不等于用户已授权 AI 使用。授权、
//! 一次性审批与审计在 `agent-core` / `server-core`，本 crate 只提供静态声明与风险
//! 等级，供设备注册、远程任务选择与 UI 提示读取。
//!
//! 当前为纯数据骨架，**未调用 Win32、未真机验证**：`windows.screen.capture`、
//! `windows.input.text` 等能力对应的原生实现将在 M3 接入。

/// 能力风险等级：复用领域层定义（`Read` / `Write` / `SensitiveRead` /
/// `HighRiskWrite`，serde 为 snake_case，`Copy`），避免设备能力与插件能力出现两个
/// 不能直接比较的同名枚举。
pub use rein_domain::plugin::CapabilityRisk;

/// 设备能力声明。
///
/// `id` 使用 `windows.` 前缀与点分段；`version` 是能力主版本，不兼容变更时递增
/// 版本或改用新 id（规范 3.2）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DesktopCapability {
    /// 能力标识，例如 `windows.app.launch`。
    pub id: &'static str,
    /// 风险等级，决定是否需要逐项审批。
    pub risk: CapabilityRisk,
    /// 能力主版本。
    pub version: u16,
}

/// Windows 桌面能力静态目录。
///
/// 新增能力必须同时声明风险等级与主版本；高风险能力默认逐项确认（规范 5.5）。
/// 目录本身不授予任何调用方权限。
pub const CAPABILITIES: &[DesktopCapability] = &[
    DesktopCapability {
        id: "windows.app.launch",
        risk: CapabilityRisk::Write,
        version: 1,
    },
    DesktopCapability {
        id: "windows.window.focus",
        risk: CapabilityRisk::Write,
        version: 1,
    },
    DesktopCapability {
        id: "windows.screen.capture",
        risk: CapabilityRisk::SensitiveRead,
        version: 1,
    },
    DesktopCapability {
        id: "windows.input.text",
        risk: CapabilityRisk::HighRiskWrite,
        version: 1,
    },
    DesktopCapability {
        id: "windows.hotkey.register",
        risk: CapabilityRisk::Write,
        version: 1,
    },
];

/// 能力目录查询入口（与 [`CAPABILITIES`] 同源，只读）。
#[derive(Debug, Clone, Copy, Default)]
pub struct CapabilityCatalog;

impl CapabilityCatalog {
    /// 全部能力，顺序与静态表声明一致，便于文档与测试断言。
    #[must_use]
    pub fn all() -> &'static [DesktopCapability] {
        CAPABILITIES
    }

    /// 按 id 精确查找能力；未知 id 返回 `None`。
    #[must_use]
    pub fn lookup(id: &str) -> Option<&'static DesktopCapability> {
        CAPABILITIES.iter().find(|capability| capability.id == id)
    }

    /// 所有高风险能力（风险为 [`CapabilityRisk::HighRiskWrite`]），保持静态表顺序。
    #[must_use]
    pub fn high_risk() -> Vec<&'static DesktopCapability> {
        CAPABILITIES
            .iter()
            .filter(|capability| capability.risk == CapabilityRisk::HighRiskWrite)
            .collect()
    }
}

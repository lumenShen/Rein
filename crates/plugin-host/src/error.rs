//! 插件宿主的可恢复错误。
//!
//! 错误只暴露插件 ID、能力名与限制值，不携带包路径或宿主内部状态；
//! 面向 UI 的提示文案由上层决定，日志与审计另行记录。

use rein_domain::DomainError;
use rein_domain::ids::PluginId;
use rein_domain::version::Version;

/// 插件注册、激活与 Host API 授权错误。
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PluginError {
    /// 注册表或授权表中没有该插件。
    #[error("未知插件: {0}")]
    UnknownPlugin(PluginId),

    /// 同一插件同一版本重复安装。
    #[error("插件重复安装: {0}")]
    DuplicatePlugin(PluginId),

    /// 同一插件尝试安装更低版本；降级会破坏新版本写入的数据与迁移，必须拒绝。
    #[error("插件不允许降级: current={current} incoming={incoming}")]
    DowngradeNotAllowed { current: Version, incoming: Version },

    /// 清单结构非法（由领域层返回）。
    #[error("插件清单非法: {0}")]
    Manifest(#[from] DomainError),

    /// Host API 名称不在静态目录中。
    #[error("未知 Host API: {0}")]
    HostApiNotFound(String),

    /// 插件未被授予该 API 所需 capability。
    #[error("插件 {plugin_id} 缺少能力授权: {capability}")]
    CapabilityNotGranted {
        plugin_id: PluginId,
        capability: String,
    },

    /// 插件已被整体撤销，所有 Host API 句柄立即失效。
    #[error("插件已被撤销: {0}")]
    PluginRevoked(PluginId),

    /// 请求负载超过该 API 的上限。
    #[error("请求负载超限: limit={limit} got={got}")]
    PayloadTooLarge { limit: usize, got: usize },
}

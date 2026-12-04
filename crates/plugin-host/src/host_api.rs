//! Host API 静态目录与插件授权表。
//!
//! 插件只能通过具名命令、查询与订阅访问宿主（见规范 5.2）：
//!
//! ```text
//! host.call("agenda.query", range)
//! host.call("agenda.project", projection)
//! host.call("fitness.add_workout", input)
//! host.post("notification.request", input)
//! ```
//!
//! 每个 API 固定声明名称、主版本、所需 capability、超时与负载上限。宿主在**每次**
//! 调用时都重新检查授权：不能只在插件加载时检查一次，否则撤销权限后旧句柄仍可
//! 继续写数据。插件传入的 `account`、`device` 与资源归属字段一律不可信，由宿主
//! 按当前连接绑定并验证，插件的声明只作为请求意图。

use std::collections::{BTreeMap, BTreeSet};

use rein_domain::ids::{AccountId, PluginId};
use rein_domain::plugin::Capability;

use crate::error::PluginError;

/// 所有 Host API 统一的负载上限（128 KiB）。
///
/// 超限请求在进入领域逻辑前就被拒绝，避免插件异常或超大对象拖垮主壳。
pub const MAX_PAYLOAD_BYTES: usize = 128 * 1024;

/// Host API 的元数据。`name` 与 `capability` 都来自编译期静态表，因此用
/// `&'static str` 保存，调用路径上不需要分配。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HostApi {
    /// 对插件暴露的 API 名称，例如 `agenda.query`。
    pub name: &'static str,
    /// 调用该 API 必须具备的 capability，例如 `agenda.read`。
    pub capability: &'static str,
    /// API 主版本。只在主版本内兼容；不兼容时新增名称而不是悄悄改语义。
    pub version: u16,
    /// 单次调用超时（毫秒）。
    pub timeout_ms: u64,
    /// 单次请求负载上限（字节）。
    pub max_payload_bytes: usize,
}

/// Host API 静态目录。
///
/// 这是一张只读表：新增 API 必须同时声明 capability、超时与负载上限，并在
/// 授权检查中生效；目录本身不授权任何插件。
pub static HOST_APIS: &[HostApi] = &[
    HostApi {
        name: "agenda.query",
        capability: "agenda.read",
        version: 1,
        timeout_ms: 3_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "agenda.project",
        capability: "agenda.project",
        version: 1,
        timeout_ms: 3_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "agenda.write",
        capability: "agenda.write",
        version: 1,
        timeout_ms: 5_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "notification.request",
        capability: "notification.schedule",
        version: 1,
        timeout_ms: 1_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "plugin.data_read",
        capability: "plugin.data.read",
        version: 1,
        timeout_ms: 3_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "plugin.data_write",
        capability: "plugin.data.write",
        version: 1,
        timeout_ms: 3_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "fitness.add_workout",
        capability: "fitness.write",
        version: 1,
        timeout_ms: 5_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
    HostApi {
        name: "timetable.query",
        capability: "timetable.read",
        version: 1,
        timeout_ms: 3_000,
        max_payload_bytes: MAX_PAYLOAD_BYTES,
    },
];

/// Host API 目录查询入口。
#[derive(Debug, Clone, Copy, Default)]
pub struct HostApiCatalog;

impl HostApiCatalog {
    /// 全部 API，顺序稳定（与静态表声明一致），便于文档与测试断言。
    #[must_use]
    pub fn all() -> &'static [HostApi] {
        HOST_APIS
    }

    /// 按名称查找 API；未知名称返回 `None`，由调用方映射为
    /// [`PluginError::HostApiNotFound`]。
    #[must_use]
    pub fn lookup(name: &str) -> Option<&'static HostApi> {
        HOST_APIS.iter().find(|api| api.name == name)
    }
}

/// 插件授权表：按 `(account, plugin)` 维度保存 capability 集合与整体撤销标记。
///
/// 规范要求“一个账号一个权威命名空间”（见规范 3.3、5.2）：同一插件在不同账号下
/// 的授权完全独立。切换账号时必须使用独立的 `GrantTable` 实例或显式传入账号维度，
/// **禁止跨账号继承授权**；这里所有查询都必须提供 `account_id`，不会回退到其它账号。
///
/// 语义：
/// - 授权按 `(account, plugin)` 粒度由上层决定后写入本表；这里只保存结果。
/// - [`GrantTable::authorize`] 每次调用都检查，`revoke_all` 之后立即生效，
///   不需要等待插件重载，且只影响被撤销的那个账号。
/// - 撤销是硬开关：`revoke_all` 清空该账号下已授予能力并标记已撤销，直到上层重新
///   授权（`grant` 视为一次新的授权决定，会清除该账号的撤销标记）。
#[derive(Debug, Default)]
pub struct GrantTable {
    grants: BTreeMap<(AccountId, PluginId), BTreeSet<Capability>>,
    revoked: BTreeSet<(AccountId, PluginId)>,
}

impl GrantTable {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 在指定账号下授予单个 capability。该调用代表上层已完成用户确认或策略判断。
    pub fn grant(&mut self, account_id: AccountId, plugin_id: PluginId, capability: Capability) {
        self.revoked.remove(&(account_id, plugin_id.clone()));
        self.grants
            .entry((account_id, plugin_id))
            .or_default()
            .insert(capability);
    }

    /// 撤销该账号下该插件的全部授权，并标记为已撤销。
    ///
    /// 其它账号的授权不受影响。已发放的 Host API 句柄无需逐个回收：下一次调用会
    /// 在授权检查处失败。
    pub fn revoke_all(&mut self, account_id: AccountId, plugin_id: PluginId) {
        let key = (account_id, plugin_id);
        self.grants.remove(&key);
        self.revoked.insert(key);
    }

    /// 指定账号下是否持有某 capability（已撤销的插件恒为 `false`）。
    #[must_use]
    pub fn is_granted(
        &self,
        account_id: AccountId,
        plugin_id: &PluginId,
        capability: &Capability,
    ) -> bool {
        let key = (account_id, plugin_id.clone());
        if self.revoked.contains(&key) {
            return false;
        }
        self.grants
            .get(&key)
            .is_some_and(|capabilities| capabilities.contains(capability))
    }

    /// 授权检查：解析 API 名称并确认插件在**当前账号**下持有其所需 capability。
    ///
    /// 检查顺序固定为 未知 API → 已撤销 → 缺少 capability，保证错误稳定可测。
    /// 授权不跨账号继承：换个账号调用同一插件会重新从空授权开始。
    /// 注意：通过本检查只代表插件被允许调用该 API；请求中的账号、设备与资源
    /// 归属仍由宿主绑定，不能信任插件传入的值。
    pub fn authorize(
        &self,
        account_id: AccountId,
        plugin_id: &PluginId,
        api_name: &str,
    ) -> Result<&'static HostApi, PluginError> {
        let api = HostApiCatalog::lookup(api_name)
            .ok_or_else(|| PluginError::HostApiNotFound(api_name.to_owned()))?;
        let key = (account_id, plugin_id.clone());
        if self.revoked.contains(&key) {
            return Err(PluginError::PluginRevoked(plugin_id.clone()));
        }
        let granted = self.grants.get(&key).is_some_and(|capabilities| {
            capabilities
                .iter()
                .any(|capability| capability.as_str() == api.capability)
        });
        if granted {
            Ok(api)
        } else {
            Err(PluginError::CapabilityNotGranted {
                plugin_id: plugin_id.clone(),
                capability: api.capability.to_owned(),
            })
        }
    }
}

/// 单次调用的预算：超时毫秒与负载上限字节。
#[must_use]
pub fn budget_for(api: &HostApi) -> (u64, usize) {
    (api.timeout_ms, api.max_payload_bytes)
}

/// 在进入领域逻辑前检查负载大小。
///
/// 超限立即失败，避免序列化/反序列化大对象造成内存峰值或阻塞主壳。
pub fn check_payload(api: &HostApi, len: usize) -> Result<(), PluginError> {
    if len > api.max_payload_bytes {
        return Err(PluginError::PayloadTooLarge {
            limit: api.max_payload_bytes,
            got: len,
        });
    }
    Ok(())
}

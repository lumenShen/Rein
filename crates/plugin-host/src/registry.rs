//! 插件注册表与四态判定。
//!
//! 注册表只保存清单与四个独立开关的本地快照（见规范 5.1）：
//!
//! ```text
//! installed：包是否存在且兼容
//! enabled：用户是否在当前账号/设备启用
//! entitled：账号或服务器是否允许该功能
//! supported：当前平台与宿主是否提供所需能力（由清单与运行时计算）
//! ```
//!
//! 四个开关同时满足才进入活跃状态。本模块的判定只用于 UI 展示与本地资源调度；
//! 隐藏 UI 不是权限控制，真正的数据访问仍由服务端与 Host API 授权检查逐次决定。

use std::cmp::Ordering;
use std::collections::BTreeMap;

use rein_domain::ids::PluginId;
use rein_domain::plugin::{Platform, PluginActivation, PluginManifest, PluginRoute, PluginStates};
use rein_domain::version::Version;

use crate::error::PluginError;

/// 一条插件注册记录：清单本体与本地四态快照。
///
/// `states.supported` 是上一次判定时的快照，实际调用 [`PluginRegistry::activation`]
/// 时会按当前平台、Host API 与 app 版本重新计算，不依赖这里的旧值。
#[derive(Debug, Clone)]
pub struct PluginRecord {
    pub manifest: PluginManifest,
    pub states: PluginStates,
}

/// 内存插件注册表。
///
/// 注册表不负责包签名、下载或数据迁移，只维护“有哪些插件、当前开关是什么”。
/// 持久化由上层把它们写入账号/设备配置。
#[derive(Debug, Default)]
pub struct PluginRegistry {
    records: BTreeMap<PluginId, PluginRecord>,
}

impl PluginRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 登记清单。
    ///
    /// - 同 ID 同版本：视为重复安装，返回 [`PluginError::DuplicatePlugin`]。
    /// - 同 ID 更高版本：视为升级，替换清单但保留已有开关状态，避免升级后把
    ///   用户已启用的插件悄悄重置为禁用。
    /// - 同 ID 更低版本：拒绝降级并返回 [`PluginError::DowngradeNotAllowed`]，
    ///   防止旧包覆盖新版本写入的数据、同步流与迁移结果。
    /// - 新 ID：登记为已安装（`installed = true`），其余开关默认关闭，等待用户
    ///   启用与账号授权。
    ///
    /// 包校验失败或安装被回滚时，上层应调用 [`PluginRegistry::set_installed`]。
    pub fn install(&mut self, manifest: PluginManifest) -> Result<(), PluginError> {
        let plugin_id = manifest.id.clone();
        if let Some(record) = self.records.get_mut(&plugin_id) {
            let current = record.manifest.version;
            return match manifest.version.cmp(&current) {
                Ordering::Equal => Err(PluginError::DuplicatePlugin(plugin_id)),
                Ordering::Less => Err(PluginError::DowngradeNotAllowed {
                    current,
                    incoming: manifest.version,
                }),
                Ordering::Greater => {
                    record.manifest = manifest;
                    Ok(())
                }
            };
        }
        let states = PluginStates {
            installed: true,
            ..PluginStates::default()
        };
        self.records
            .insert(plugin_id, PluginRecord { manifest, states });
        Ok(())
    }

    /// 设置“包是否存在且兼容”。
    pub fn set_installed(
        &mut self,
        plugin_id: PluginId,
        installed: bool,
    ) -> Result<(), PluginError> {
        self.update_states(plugin_id, |states| states.installed = installed)
    }

    /// 设置“用户是否在当前账号/设备启用”。
    pub fn set_enabled(&mut self, plugin_id: PluginId, enabled: bool) -> Result<(), PluginError> {
        self.update_states(plugin_id, |states| states.enabled = enabled)
    }

    /// 设置“账号或服务器是否允许该功能”。
    pub fn set_entitled(&mut self, plugin_id: PluginId, entitled: bool) -> Result<(), PluginError> {
        self.update_states(plugin_id, |states| states.entitled = entitled)
    }

    fn update_states(
        &mut self,
        plugin_id: PluginId,
        apply: impl FnOnce(&mut PluginStates),
    ) -> Result<(), PluginError> {
        if let Some(record) = self.records.get_mut(&plugin_id) {
            apply(&mut record.states);
            Ok(())
        } else {
            Err(PluginError::UnknownPlugin(plugin_id))
        }
    }

    /// 查询注册记录；未登记返回 `None`。
    #[must_use]
    pub fn record(&self, plugin_id: &PluginId) -> Option<&PluginRecord> {
        self.records.get(plugin_id)
    }

    /// 结合当前平台、Host API 与 app 版本计算激活结果与阻塞原因。
    ///
    /// 返回的 `states.supported` 是本次计算结果，不写回注册表。
    pub fn activation(
        &self,
        plugin_id: &PluginId,
        platform: Platform,
        host_api: u16,
        app_version: Version,
    ) -> Result<PluginActivation, PluginError> {
        let record = self
            .record(plugin_id)
            .ok_or_else(|| PluginError::UnknownPlugin(plugin_id.clone()))?;
        Ok(record.manifest.evaluate(
            record.states.installed,
            record.states.enabled,
            record.states.entitled,
            platform,
            host_api,
            app_version,
        ))
    }

    /// 四态是否全部满足。
    pub fn active(
        &self,
        plugin_id: &PluginId,
        platform: Platform,
        host_api: u16,
        app_version: Version,
    ) -> Result<bool, PluginError> {
        Ok(self
            .activation(plugin_id, platform, host_api, app_version)?
            .active)
    }

    /// 当前平台上所有活跃插件的可用路由。
    ///
    /// 结果按插件 ID 升序（`BTreeMap` 顺序），只包含四态满足且路由声明了当前
    /// 平台的条目。宿主据此注册导航入口，未激活插件的路由不会出现在 UI 中。
    #[must_use]
    pub fn active_routes(
        &self,
        platform: Platform,
        host_api: u16,
        app_version: Version,
    ) -> Vec<(&PluginId, &PluginRoute)> {
        let mut routes = Vec::new();
        for (plugin_id, record) in &self.records {
            let activation = record.manifest.evaluate(
                record.states.installed,
                record.states.enabled,
                record.states.entitled,
                platform,
                host_api,
                app_version,
            );
            if !activation.active {
                continue;
            }
            for route in &record.manifest.routes {
                if route.platforms.contains(&platform) {
                    routes.push((plugin_id, route));
                }
            }
        }
        routes
    }

    /// 移除插件注册，返回是否确实存在。
    ///
    /// 这里只移除清单与开关状态：业务数据、同步流与日程投影**不会**被删除，
    /// 是否清理由上层在用户明确选择后按插件数据生命周期处理，避免静默丢数据。
    /// 不存在的插件返回 `Ok(false)`，重复卸载可安全重试。
    pub fn uninstall(&mut self, plugin_id: &PluginId) -> Result<bool, PluginError> {
        Ok(self.records.remove(plugin_id).is_some())
    }
}

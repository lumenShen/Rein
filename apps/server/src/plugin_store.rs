//! 插件管理存储：内置插件目录、账号级四态开关、能力授权、配置项、插槽投影与自定义插件安装。
//!
//! # 设计原则
//!
//! 1. **按账号隔离**：每个 `AccountId` 独立保存启用开关、账号授权、capability grant、插件配置与
//!    自定义安装的插件清单，不跨账号继承。
//! 2. **四态由领域层判定**：所有内置与自定义插件都通过 `rein_domain::plugin::PluginManifest::evaluate`
//!    计算 `active` 与 `blockers`，不另写一套判定逻辑。
//! 3. **Host API 鉴权走 `rein-plugin-host`**：实时探测接口直接构造 `GrantTable` 调用
//!    `GrantTable::authorize`，保证界面演示与真实授权检查一致。
//! 4. **落盘透明**：持久化到 `<REIN_CONFIG_DIR>/plugins.json`（内存模式或未配置时默认 `.rein/plugins.json`），
//!    并将路径如实返回给界面。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use rein_domain::ids::{AccountId, PluginId};
use rein_domain::plugin::{ActivationBlocker, Capability, Platform, PluginManifest};
use rein_domain::version::Version;
use rein_plugin_host::{GrantTable, HostApiCatalog, PluginError};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

/// 当前服务端/宿主实现的 Host API 版本。
pub const HOST_API_VERSION: u16 = 1;
/// 当前应用版本（用于 `min_app_version` 兼容性校验）。
pub const CURRENT_APP_VERSION: Version = Version::new(2, 0, 0);

/// 插件存储操作错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PluginStoreError {
    /// 插件不存在。
    NotFound(String),
    /// 请求非法（清单解析失败、配置类型不符、尝试卸载内置插件等）。
    BadRequest(String),
    /// 磁盘落盘失败。
    Io(String),
}

/// 插件配置字段的可选项（`select` 类型使用）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConfigOption {
    pub value: String,
    pub label: String,
}

/// 插件配置项 Schema 描述。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PluginConfigFieldView {
    pub key: String,
    pub label: String,
    pub description: String,
    /// `boolean` | `select` | `number` | `string`
    pub kind: String,
    pub default_value: Value,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<ConfigOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// 单个能力（capability）的展示视图。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginCapabilityView {
    pub id: String,
    pub label: String,
    /// `read` | `write` | `sensitive_read` | `high_risk_write`
    pub risk: String,
    pub granted: bool,
}

/// 插件占用的一个 UI / 系统插槽视图。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginSlotView {
    pub id: String,
    /// `nav_entry` | `agenda_projection` | `agenda_detail_slot` | `shell_dock` | `overlay_immersive` | `sync_stream` | `host_api`
    pub kind: String,
    pub label: String,
    pub target: String,
    pub description: String,
    pub mounted: bool,
    pub status_reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
}

/// Host API 通道摘要。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostApiSummaryView {
    pub name: String,
    pub capability: String,
    pub version: u16,
    pub timeout_ms: u64,
    pub max_payload_bytes: usize,
    pub authorized: bool,
}

/// 四态快照视图。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PluginStatesView {
    pub installed: bool,
    pub enabled: bool,
    pub entitled: bool,
    pub supported: bool,
}

/// 单个插件的完整管理视图（`GET /v1/plugins` 的元素）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PluginView {
    pub id: String,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub version: String,
    pub builtin: bool,
    pub host_api: u16,
    pub min_app_version: String,
    pub platforms: Vec<String>,
    pub entry: String,
    pub routes: Vec<String>,
    pub sync_streams: Vec<String>,
    pub states: PluginStatesView,
    pub active: bool,
    pub blockers: Vec<String>,
    pub capabilities: Vec<PluginCapabilityView>,
    pub slots: Vec<PluginSlotView>,
    pub config_schema: Vec<PluginConfigFieldView>,
    pub config: Map<String, Value>,
    pub host_apis: Vec<HostApiSummaryView>,
}

/// `GET /v1/plugins` 的完整响应体。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PluginListResponse {
    pub plugins: Vec<PluginView>,
    pub config_path: String,
    pub host_api_version: u16,
    pub app_version: String,
    pub platform: String,
}

/// `PATCH /v1/plugins/{plugin_id}` 的请求体。
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PatchPluginRequest {
    pub enabled: Option<bool>,
    pub entitled: Option<bool>,
    /// 按 capability 名逐项授予/撤销。
    pub capabilities: Option<BTreeMap<String, bool>>,
    /// 一键撤销全部能力授权。
    pub revoke_all_capabilities: Option<bool>,
    /// 插件配置局部更新（merge 进现有配置）。
    pub config: Option<Map<String, Value>>,
}

/// `POST /v1/plugins` 的请求体：安装/注册扩展插件。
#[derive(Debug, Clone, Deserialize)]
pub struct InstallPluginRequest {
    /// 符合 `PluginManifest` 规范的 JSON 对象。
    pub manifest: Value,
    /// 可选展示名（缺省取插件 ID 末段）。
    pub name: Option<String>,
    /// 可选简介。
    pub description: Option<String>,
    /// 可选图标名（如 `plugin` / `grid` / `calendar` / `dumbbell` / `bowl` / `chat` / `timer`）。
    pub icon: Option<String>,
}

/// `POST /v1/plugins/{plugin_id}/host-api-test` 的响应体。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HostApiTestResponse {
    pub allowed: bool,
    pub plugin_id: String,
    pub api_name: String,
    pub required_capability: Option<String>,
    pub code: String,
    pub message: String,
    pub timeout_ms: Option<u64>,
    pub max_payload_bytes: Option<usize>,
}

/// 单个插件的账号级持久化状态。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct AccountPluginOverride {
    enabled: bool,
    entitled: bool,
    granted_capabilities: BTreeSet<String>,
    #[serde(default)]
    config: Map<String, Value>,
}

/// 用户自行安装的扩展插件记录。
#[derive(Debug, Clone, Serialize, Deserialize)]
struct CustomPluginRecord {
    manifest_json: String,
    name: String,
    description: String,
    icon: String,
}

/// 单个账号的完整插件数据。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct AccountPluginsData {
    #[serde(default)]
    overrides: BTreeMap<String, AccountPluginOverride>,
    #[serde(default)]
    custom_plugins: BTreeMap<String, CustomPluginRecord>,
}

/// 落盘文件顶层结构。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedPluginsFile {
    #[serde(default)]
    accounts: BTreeMap<String, AccountPluginsData>,
}

/// 内置插件静态元信息。
#[derive(Debug, Clone)]
struct BuiltinPluginSpec {
    manifest: PluginManifest,
    name: &'static str,
    description: &'static str,
    icon: &'static str,
    default_enabled: bool,
    default_entitled: bool,
    config_schema: Vec<PluginConfigFieldView>,
}

/// 插件管理存储（线程安全由外层 `Mutex` 保障）。
#[derive(Debug)]
pub struct PluginStore {
    builtins: Vec<BuiltinPluginSpec>,
    data: PersistedPluginsFile,
    path: Option<PathBuf>,
}

impl PluginStore {
    /// 按环境变量 `REIN_CONFIG_DIR` 装载（默认 `.rein/plugins.json`）。
    #[must_use]
    pub fn load_from_env() -> Self {
        let dir = std::env::var("REIN_CONFIG_DIR")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| ".rein".to_owned());
        Self::load_from_path(Path::new(&dir).join("plugins.json"))
    }

    /// 从指定路径装载；文件不存在时以空覆盖表启动，不报错。
    #[must_use]
    pub fn load_from_path(path: PathBuf) -> Self {
        let data = match std::fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|error| {
                tracing::warn!(path = %path.display(), error = %error, "插件配置解析失败，按默认状态启动");
                PersistedPluginsFile::default()
            }),
            Err(_) => PersistedPluginsFile::default(),
        };
        Self {
            builtins: builtin_specs(),
            data,
            path: Some(path),
        }
    }

    /// 纯内存模式（用于隔离的单元测试）。
    #[must_use]
    pub fn in_memory() -> Self {
        Self {
            builtins: builtin_specs(),
            data: PersistedPluginsFile::default(),
            path: None,
        }
    }

    /// 配置文件路径说明。
    #[must_use]
    pub fn location(&self) -> String {
        self.path
            .as_ref()
            .map_or_else(|| "in-memory".to_owned(), |path| path.display().to_string())
    }

    /// 列出指定账号下全部插件（内置 + 该账号已安装的自定义插件）。
    #[must_use]
    pub fn list(&self, account_id: AccountId, platform: Platform) -> PluginListResponse {
        let account_key = account_id.to_string();
        let account_data = self.data.accounts.get(&account_key);

        let mut plugins = Vec::new();
        for spec in &self.builtins {
            let state = self.effective_override_for_builtin(spec, account_data);
            plugins.push(build_plugin_view(
                &spec.manifest,
                spec.name,
                spec.description,
                spec.icon,
                true,
                &spec.config_schema,
                &state,
                platform,
            ));
        }
        if let Some(account) = account_data {
            for custom in account.custom_plugins.values() {
                if let Ok(manifest) = PluginManifest::parse(&custom.manifest_json) {
                    let schema = custom_config_schema(&manifest);
                    let state =
                        self.effective_override_for_custom(&manifest, &schema, account_data);
                    plugins.push(build_plugin_view(
                        &manifest,
                        &custom.name,
                        &custom.description,
                        &custom.icon,
                        false,
                        &schema,
                        &state,
                        platform,
                    ));
                }
            }
        }

        PluginListResponse {
            plugins,
            config_path: self.location(),
            host_api_version: HOST_API_VERSION,
            app_version: CURRENT_APP_VERSION.to_string(),
            platform: platform.as_str().to_owned(),
        }
    }

    /// 更新某插件的开关、能力授权或配置项，并立即落盘。
    pub fn patch(
        &mut self,
        account_id: AccountId,
        plugin_id: &str,
        req: PatchPluginRequest,
        platform: Platform,
    ) -> Result<PluginView, PluginStoreError> {
        let account_key = account_id.to_string();
        let target = self.resolve_plugin_def(&account_key, plugin_id)?;

        let mut current =
            self.effective_override_from_def(&target, self.data.accounts.get(&account_key));

        if let Some(enabled) = req.enabled {
            current.enabled = enabled;
        }
        if let Some(entitled) = req.entitled {
            current.entitled = entitled;
        }
        if req.revoke_all_capabilities == Some(true) {
            current.granted_capabilities.clear();
        }
        if let Some(cap_updates) = req.capabilities {
            let declared: BTreeSet<&str> = target
                .manifest
                .capabilities
                .iter()
                .map(Capability::as_str)
                .collect();
            for (cap, grant) in cap_updates {
                if !declared.contains(cap.as_str()) {
                    return Err(PluginStoreError::BadRequest(format!(
                        "插件 {plugin_id} 未声明能力 {cap}"
                    )));
                }
                if grant {
                    current.granted_capabilities.insert(cap);
                } else {
                    current.granted_capabilities.remove(&cap);
                }
            }
        }
        if let Some(config_updates) = req.config {
            for (key, value) in config_updates {
                if let Some(field) = target.config_schema.iter().find(|f| f.key == key) {
                    validate_config_value(field, &value)?;
                    current.config.insert(key, value);
                } else {
                    return Err(PluginStoreError::BadRequest(format!(
                        "插件 {plugin_id} 不存在配置项 {key}"
                    )));
                }
            }
        }

        let view = build_plugin_view(
            &target.manifest,
            &target.name,
            &target.description,
            &target.icon,
            target.builtin,
            &target.config_schema,
            &current,
            platform,
        );

        self.data
            .accounts
            .entry(account_key)
            .or_default()
            .overrides
            .insert(plugin_id.to_owned(), current);
        self.save()?;

        Ok(view)
    }

    /// 安装或升级一个自定义插件（按 `PluginManifest::parse` 严格校验）。
    pub fn install(
        &mut self,
        account_id: AccountId,
        req: InstallPluginRequest,
        platform: Platform,
    ) -> Result<PluginView, PluginStoreError> {
        let raw = serde_json::to_string(&req.manifest)
            .map_err(|error| PluginStoreError::BadRequest(format!("清单序列化失败：{error}")))?;
        let manifest = PluginManifest::parse(&raw)
            .map_err(|error| PluginStoreError::BadRequest(format!("清单校验失败：{error}")))?;
        let plugin_id = manifest.id.as_str().to_owned();

        if self
            .builtins
            .iter()
            .any(|spec| spec.manifest.id.as_str() == plugin_id)
        {
            return Err(PluginStoreError::BadRequest(format!(
                "插件 {plugin_id} 是内置插件，不能重复安装"
            )));
        }

        let name = req
            .name
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                plugin_id
                    .rsplit('.')
                    .next()
                    .unwrap_or(&plugin_id)
                    .to_owned()
            });
        let description = req
            .description
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| format!("通过清单安装的扩展插件（{plugin_id}）"));
        let icon = req
            .icon
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "plugin".to_owned());

        let schema = custom_config_schema(&manifest);
        let account_key = account_id.to_string();
        let entry = self.data.accounts.entry(account_key).or_default();

        // 已存在同 ID 插件时拒绝降级，保持与 PluginRegistry 一致的升级语义。
        if let Some(existing) = entry.custom_plugins.get(&plugin_id) {
            if let Ok(existing_manifest) = PluginManifest::parse(&existing.manifest_json) {
                if manifest.version < existing_manifest.version {
                    return Err(PluginStoreError::BadRequest(format!(
                        "不允许降级：当前版本 {}，传入版本 {}",
                        existing_manifest.version, manifest.version
                    )));
                }
            }
        }

        entry.custom_plugins.insert(
            plugin_id.clone(),
            CustomPluginRecord {
                manifest_json: raw,
                name: name.clone(),
                description: description.clone(),
                icon: icon.clone(),
            },
        );

        let state = entry
            .overrides
            .entry(plugin_id)
            .or_insert_with(|| AccountPluginOverride {
                enabled: true,
                entitled: true,
                granted_capabilities: manifest
                    .capabilities
                    .iter()
                    .map(|cap| cap.as_str().to_owned())
                    .collect(),
                config: default_config_map(&schema),
            })
            .clone();

        let view = build_plugin_view(
            &manifest,
            &name,
            &description,
            &icon,
            false,
            &schema,
            &state,
            platform,
        );
        self.save()?;
        Ok(view)
    }

    /// 卸载自定义插件（内置插件不可卸载）。
    pub fn uninstall(
        &mut self,
        account_id: AccountId,
        plugin_id: &str,
    ) -> Result<(), PluginStoreError> {
        if self
            .builtins
            .iter()
            .any(|spec| spec.manifest.id.as_str() == plugin_id)
        {
            return Err(PluginStoreError::BadRequest(
                "内置插件不可卸载，可通过开关停用或在配置中隐藏入口".to_owned(),
            ));
        }
        let account_key = account_id.to_string();
        let Some(account) = self.data.accounts.get_mut(&account_key) else {
            return Err(PluginStoreError::NotFound(plugin_id.to_owned()));
        };
        if account.custom_plugins.remove(plugin_id).is_none() {
            return Err(PluginStoreError::NotFound(plugin_id.to_owned()));
        }
        account.overrides.remove(plugin_id);
        self.save()?;
        Ok(())
    }

    /// 使用 `rein-plugin-host` 的 `HostApiCatalog` + `GrantTable` 实时测试一次 Host API 鉴权。
    pub fn test_host_api(
        &self,
        account_id: AccountId,
        plugin_id: &str,
        api_name: &str,
        platform: Platform,
    ) -> Result<HostApiTestResponse, PluginStoreError> {
        let account_key = account_id.to_string();
        let target = self.resolve_plugin_def(&account_key, plugin_id)?;
        let current =
            self.effective_override_from_def(&target, self.data.accounts.get(&account_key));

        let activation = target.manifest.evaluate(
            true,
            current.enabled,
            current.entitled,
            platform,
            HOST_API_VERSION,
            CURRENT_APP_VERSION,
        );
        let catalog_api = HostApiCatalog::lookup(api_name);

        if !activation.active {
            let blockers = describe_blockers(&activation.blockers).join("；");
            return Ok(HostApiTestResponse {
                allowed: false,
                plugin_id: plugin_id.to_owned(),
                api_name: api_name.to_owned(),
                required_capability: catalog_api.map(|api| api.capability.to_owned()),
                code: "PLUGIN_INACTIVE".to_owned(),
                message: format!("插件未激活，Host API 调用被拦截（{blockers}）"),
                timeout_ms: catalog_api.map(|api| api.timeout_ms),
                max_payload_bytes: catalog_api.map(|api| api.max_payload_bytes),
            });
        }

        let mut grant_table = GrantTable::new();
        let parsed_plugin_id = PluginId::parse(plugin_id)
            .map_err(|error| PluginStoreError::BadRequest(error.to_string()))?;
        for cap_str in &current.granted_capabilities {
            if let Ok(cap) = Capability::parse(cap_str) {
                grant_table.grant(account_id, parsed_plugin_id.clone(), cap);
            }
        }

        match grant_table.authorize(account_id, &parsed_plugin_id, api_name) {
            Ok(api) => Ok(HostApiTestResponse {
                allowed: true,
                plugin_id: plugin_id.to_owned(),
                api_name: api.name.to_owned(),
                required_capability: Some(api.capability.to_owned()),
                code: "OK".to_owned(),
                message: format!(
                    "鉴权通过：v{} · 超时 {}ms · 负载上限 {} KiB",
                    api.version,
                    api.timeout_ms,
                    api.max_payload_bytes / 1024
                ),
                timeout_ms: Some(api.timeout_ms),
                max_payload_bytes: Some(api.max_payload_bytes),
            }),
            Err(PluginError::HostApiNotFound(name)) => Ok(HostApiTestResponse {
                allowed: false,
                plugin_id: plugin_id.to_owned(),
                api_name: name,
                required_capability: None,
                code: "HOST_API_NOT_FOUND".to_owned(),
                message: "未在 Host API 静态目录中注册该接口".to_owned(),
                timeout_ms: None,
                max_payload_bytes: None,
            }),
            Err(PluginError::CapabilityNotGranted { capability, .. }) => Ok(HostApiTestResponse {
                allowed: false,
                plugin_id: plugin_id.to_owned(),
                api_name: api_name.to_owned(),
                required_capability: Some(capability.clone()),
                code: "CAPABILITY_NOT_GRANTED".to_owned(),
                message: format!("拒绝调用：当前账号未授予能力 `{capability}`"),
                timeout_ms: catalog_api.map(|api| api.timeout_ms),
                max_payload_bytes: catalog_api.map(|api| api.max_payload_bytes),
            }),
            Err(other) => Ok(HostApiTestResponse {
                allowed: false,
                plugin_id: plugin_id.to_owned(),
                api_name: api_name.to_owned(),
                required_capability: catalog_api.map(|api| api.capability.to_owned()),
                code: "PERMISSION_DENIED".to_owned(),
                message: other.to_string(),
                timeout_ms: catalog_api.map(|api| api.timeout_ms),
                max_payload_bytes: catalog_api.map(|api| api.max_payload_bytes),
            }),
        }
    }

    fn resolve_plugin_def(
        &self,
        account_key: &str,
        plugin_id: &str,
    ) -> Result<ResolvedPluginDef, PluginStoreError> {
        if let Some(spec) = self
            .builtins
            .iter()
            .find(|spec| spec.manifest.id.as_str() == plugin_id)
        {
            return Ok(ResolvedPluginDef {
                manifest: spec.manifest.clone(),
                name: spec.name.to_owned(),
                description: spec.description.to_owned(),
                icon: spec.icon.to_owned(),
                builtin: true,
                default_enabled: spec.default_enabled,
                default_entitled: spec.default_entitled,
                config_schema: spec.config_schema.clone(),
            });
        }
        if let Some(custom) = self
            .data
            .accounts
            .get(account_key)
            .and_then(|account| account.custom_plugins.get(plugin_id))
        {
            let manifest = PluginManifest::parse(&custom.manifest_json)
                .map_err(|error| PluginStoreError::BadRequest(error.to_string()))?;
            let config_schema = custom_config_schema(&manifest);
            return Ok(ResolvedPluginDef {
                manifest,
                name: custom.name.clone(),
                description: custom.description.clone(),
                icon: custom.icon.clone(),
                builtin: false,
                default_enabled: true,
                default_entitled: true,
                config_schema,
            });
        }
        Err(PluginStoreError::NotFound(plugin_id.to_owned()))
    }

    fn effective_override_for_builtin(
        &self,
        spec: &BuiltinPluginSpec,
        account_data: Option<&AccountPluginsData>,
    ) -> AccountPluginOverride {
        let mut defaults = AccountPluginOverride {
            enabled: spec.default_enabled,
            entitled: spec.default_entitled,
            granted_capabilities: spec
                .manifest
                .capabilities
                .iter()
                .map(|cap| cap.as_str().to_owned())
                .collect(),
            config: default_config_map(&spec.config_schema),
        };
        if let Some(saved) =
            account_data.and_then(|account| account.overrides.get(spec.manifest.id.as_str()))
        {
            defaults.enabled = saved.enabled;
            defaults.entitled = saved.entitled;
            defaults.granted_capabilities = saved.granted_capabilities.clone();
            for (k, v) in &saved.config {
                defaults.config.insert(k.clone(), v.clone());
            }
        }
        defaults
    }

    fn effective_override_for_custom(
        &self,
        manifest: &PluginManifest,
        schema: &[PluginConfigFieldView],
        account_data: Option<&AccountPluginsData>,
    ) -> AccountPluginOverride {
        let mut defaults = AccountPluginOverride {
            enabled: true,
            entitled: true,
            granted_capabilities: manifest
                .capabilities
                .iter()
                .map(|cap| cap.as_str().to_owned())
                .collect(),
            config: default_config_map(schema),
        };
        if let Some(saved) =
            account_data.and_then(|account| account.overrides.get(manifest.id.as_str()))
        {
            defaults.enabled = saved.enabled;
            defaults.entitled = saved.entitled;
            defaults.granted_capabilities = saved.granted_capabilities.clone();
            for (k, v) in &saved.config {
                defaults.config.insert(k.clone(), v.clone());
            }
        }
        defaults
    }

    fn effective_override_from_def(
        &self,
        def: &ResolvedPluginDef,
        account_data: Option<&AccountPluginsData>,
    ) -> AccountPluginOverride {
        let mut defaults = AccountPluginOverride {
            enabled: def.default_enabled,
            entitled: def.default_entitled,
            granted_capabilities: def
                .manifest
                .capabilities
                .iter()
                .map(|cap| cap.as_str().to_owned())
                .collect(),
            config: default_config_map(&def.config_schema),
        };
        if let Some(saved) =
            account_data.and_then(|account| account.overrides.get(def.manifest.id.as_str()))
        {
            defaults.enabled = saved.enabled;
            defaults.entitled = saved.entitled;
            defaults.granted_capabilities = saved.granted_capabilities.clone();
            for (k, v) in &saved.config {
                defaults.config.insert(k.clone(), v.clone());
            }
        }
        defaults
    }

    fn save(&self) -> Result<(), PluginStoreError> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|error| PluginStoreError::Io(format!("创建目录失败：{error}")))?;
            }
        }
        let encoded = serde_json::to_string_pretty(&self.data)
            .map_err(|error| PluginStoreError::Io(format!("序列化插件配置失败：{error}")))?;
        static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
        std::fs::write(&tmp, encoded)
            .map_err(|error| PluginStoreError::Io(format!("写入临时文件失败：{error}")))?;
        if let Err(error) = std::fs::rename(&tmp, path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(PluginStoreError::Io(format!(
                "替换插件配置文件失败：{error}"
            )));
        }
        Ok(())
    }
}

struct ResolvedPluginDef {
    manifest: PluginManifest,
    name: String,
    description: String,
    icon: String,
    builtin: bool,
    default_enabled: bool,
    default_entitled: bool,
    config_schema: Vec<PluginConfigFieldView>,
}

fn default_config_map(schema: &[PluginConfigFieldView]) -> Map<String, Value> {
    let mut map = Map::new();
    for field in schema {
        map.insert(field.key.clone(), field.default_value.clone());
    }
    map
}

fn validate_config_value(
    field: &PluginConfigFieldView,
    value: &Value,
) -> Result<(), PluginStoreError> {
    match field.kind.as_str() {
        "boolean" => {
            if !value.is_boolean() {
                return Err(PluginStoreError::BadRequest(format!(
                    "配置项 `{}` 需要布尔值",
                    field.key
                )));
            }
        }
        "number" => {
            let Some(num) = value.as_f64() else {
                return Err(PluginStoreError::BadRequest(format!(
                    "配置项 `{}` 需要数值",
                    field.key
                )));
            };
            if let Some(min) = field.min {
                if num < min {
                    return Err(PluginStoreError::BadRequest(format!(
                        "配置项 `{}` 不能小于 {min}",
                        field.key
                    )));
                }
            }
            if let Some(max) = field.max {
                if num > max {
                    return Err(PluginStoreError::BadRequest(format!(
                        "配置项 `{}` 不能大于 {max}",
                        field.key
                    )));
                }
            }
        }
        "select" => {
            let Some(text) = value.as_str() else {
                return Err(PluginStoreError::BadRequest(format!(
                    "配置项 `{}` 需要字符串选项",
                    field.key
                )));
            };
            if !field.options.iter().any(|opt| opt.value == text) {
                return Err(PluginStoreError::BadRequest(format!(
                    "配置项 `{}` 的值 `{text}` 不在允许选项内",
                    field.key
                )));
            }
        }
        _ => {
            if !value.is_string() {
                return Err(PluginStoreError::BadRequest(format!(
                    "配置项 `{}` 需要字符串",
                    field.key
                )));
            }
        }
    }
    Ok(())
}

fn describe_blockers(blockers: &[ActivationBlocker]) -> Vec<String> {
    blockers
        .iter()
        .map(|blocker| match blocker {
            ActivationBlocker::NotInstalled => "插件包未安装".to_owned(),
            ActivationBlocker::Disabled => "用户已停用该插件".to_owned(),
            ActivationBlocker::NotEntitled => "当前账号未授予该插件授权".to_owned(),
            ActivationBlocker::UnsupportedPlatform => "当前运行平台不在插件支持列表中".to_owned(),
            ActivationBlocker::HostApiMismatch { declared, host } => {
                format!("Host API 版本不匹配（需要 v{declared}，宿主为 v{host}）")
            }
            ActivationBlocker::AppTooOld { min, current } => {
                format!("应用版本过低（最低要求 {min}，当前 {current}）")
            }
        })
        .collect()
}

fn capability_meta(cap: &str) -> (&'static str, &'static str) {
    match cap {
        "agenda.read" => ("读取日程时间轴", "sensitive_read"),
        "agenda.project" => ("向日程时间轴投影条目", "write"),
        "agenda.write" => ("直接写入/修改日程", "high_risk_write"),
        "fitness.read" => ("读取训练与跑步记录", "read"),
        "fitness.write" => ("写入训练与跑步记录", "write"),
        "nutrition.read" => ("读取餐次与饮水记录", "read"),
        "nutrition.write" => ("写入餐次与饮水记录", "write"),
        "focus.read" => ("读取专注与番茄钟状态", "read"),
        "focus.write" => ("控制番茄钟并写入专注记录", "write"),
        "timetable.read" => ("读取课表与课程安排", "read"),
        "timetable.write" => ("写入/同步课表数据", "write"),
        "ai.chat" => ("发起 AI 对话与流式生成", "write"),
        "ai.memory.read" => ("检索账号长期记忆", "sensitive_read"),
        "notification.schedule" => ("发送系统提醒与通知", "high_risk_write"),
        "plugin.data.read" => ("读取插件私有数据", "read"),
        "plugin.data.write" => ("写入插件私有数据", "write"),
        _ if cap.ends_with(".read") || cap.ends_with(".query") => ("只读数据访问", "read"),
        _ if cap.ends_with(".write") || cap.ends_with(".delete") => ("写入数据访问", "write"),
        _ => ("扩展能力权限", "write"),
    }
}

fn bool_cfg(config: &Map<String, Value>, key: &str, default: bool) -> bool {
    config.get(key).and_then(Value::as_bool).unwrap_or(default)
}

#[allow(clippy::too_many_arguments)]
fn build_plugin_view(
    manifest: &PluginManifest,
    name: &str,
    description: &str,
    icon: &str,
    builtin: bool,
    config_schema: &[PluginConfigFieldView],
    state: &AccountPluginOverride,
    platform: Platform,
) -> PluginView {
    let activation = manifest.evaluate(
        true,
        state.enabled,
        state.entitled,
        platform,
        HOST_API_VERSION,
        CURRENT_APP_VERSION,
    );
    let blockers = describe_blockers(&activation.blockers);

    let capabilities: Vec<PluginCapabilityView> = manifest
        .capabilities
        .iter()
        .map(|cap| {
            let cap_id = cap.as_str();
            let (label, risk) = capability_meta(cap_id);
            PluginCapabilityView {
                id: cap_id.to_owned(),
                label: label.to_owned(),
                risk: risk.to_owned(),
                granted: state.granted_capabilities.contains(cap_id),
            }
        })
        .collect();

    let slots = build_slots(
        manifest,
        &state.granted_capabilities,
        &state.config,
        activation.active,
    );

    let host_apis: Vec<HostApiSummaryView> = HostApiCatalog::all()
        .iter()
        .map(|api| HostApiSummaryView {
            name: api.name.to_owned(),
            capability: api.capability.to_owned(),
            version: api.version,
            timeout_ms: api.timeout_ms,
            max_payload_bytes: api.max_payload_bytes,
            authorized: activation.active && state.granted_capabilities.contains(api.capability),
        })
        .collect();

    PluginView {
        id: manifest.id.as_str().to_owned(),
        name: name.to_owned(),
        description: description.to_owned(),
        icon: icon.to_owned(),
        version: manifest.version.to_string(),
        builtin,
        host_api: manifest.host_api,
        min_app_version: manifest.min_app_version.to_string(),
        platforms: manifest
            .platforms
            .iter()
            .map(|p| p.as_str().to_owned())
            .collect(),
        entry: manifest.entry.clone(),
        routes: manifest.routes.iter().map(|r| r.path.clone()).collect(),
        sync_streams: manifest
            .sync_streams
            .iter()
            .map(|s| s.as_str().to_owned())
            .collect(),
        states: PluginStatesView {
            installed: activation.states.installed,
            enabled: activation.states.enabled,
            entitled: activation.states.entitled,
            supported: activation.states.supported,
        },
        active: activation.active,
        blockers,
        capabilities,
        slots,
        config_schema: config_schema.to_vec(),
        config: state.config.clone(),
        host_apis,
    }
}

fn build_slots(
    manifest: &PluginManifest,
    granted: &BTreeSet<String>,
    config: &Map<String, Value>,
    active: bool,
) -> Vec<PluginSlotView> {
    let mut slots = Vec::new();
    let plugin_id = manifest.id.as_str();

    // 1. 导航入口插槽（侧栏 Rail + 底部 Tab Bar）
    if let Some(route) = manifest.routes.first() {
        let show_nav = bool_cfg(config, "show_in_nav", true);
        let mounted = active && show_nav;
        let reason = if !active {
            "插件未激活，入口已从侧栏与底栏卸载".to_owned()
        } else if !show_nav {
            "已在插件配置中关闭导航入口显示".to_owned()
        } else {
            format!("已挂载到侧栏与底部导航（{}）", route.path)
        };
        slots.push(PluginSlotView {
            id: format!("{plugin_id}:nav"),
            kind: "nav_entry".to_owned(),
            label: "导航入口槽位".to_owned(),
            target: format!("侧栏 / Tab Bar · {}", route.path),
            description: "在桌面端侧栏与移动端底部胶囊栏注册主视图入口".to_owned(),
            mounted,
            status_reason: reason,
            config_key: Some("show_in_nav".to_owned()),
            route: Some(route.path.clone()),
        });
    }

    // 2. 日程时间轴投影插槽 & 详情插槽
    let declares_project = manifest
        .capabilities
        .iter()
        .any(|c| c.as_str() == "agenda.project");
    if declares_project {
        let has_cap = granted.contains("agenda.project");
        let show_agenda = bool_cfg(config, "show_in_agenda", true);
        let mounted = active && has_cap && show_agenda;
        let reason = if !active {
            "插件未激活，日程投影已暂停".to_owned()
        } else if !has_cap {
            "未授予 agenda.project 能力，投影已拦截".to_owned()
        } else if !show_agenda {
            "已在配置中关闭日程时间轴投影".to_owned()
        } else {
            "已挂载到日程日/周/月/四象限时间轴".to_owned()
        };
        slots.push(PluginSlotView {
            id: format!("{plugin_id}:agenda-projection"),
            kind: "agenda_projection".to_owned(),
            label: "日程时间轴投影槽位".to_owned(),
            target: "日程页 · /agenda".to_owned(),
            description: "将插件产生的事件/习惯/记录投影到统一日程时间轴".to_owned(),
            mounted,
            status_reason: reason,
            config_key: Some("show_in_agenda".to_owned()),
            route: Some("/agenda".to_owned()),
        });

        slots.push(PluginSlotView {
            id: format!("{plugin_id}:agenda-detail"),
            kind: "agenda_detail_slot".to_owned(),
            label: "日程详情扩展插槽".to_owned(),
            target: "ItemSheet · detail.fields / links".to_owned(),
            description: "在日程详情面板中渲染插件专属字段卡片与快捷跳转按钮".to_owned(),
            mounted: active && has_cap,
            status_reason: if !active {
                "插件未激活".to_owned()
            } else if !has_cap {
                "缺少 agenda.project 能力".to_owned()
            } else {
                "已挂载到日程详情面板".to_owned()
            },
            config_key: None,
            route: Some("/agenda".to_owned()),
        });
    }

    // 3. 专属壳级插槽（AI 底部停靠栏、沉浸式浮层）
    if plugin_id == "rein.ai-chat" {
        let show_dock = bool_cfg(config, "show_dock", true);
        let has_chat = granted.contains("ai.chat");
        let mounted = active && show_dock && has_chat;
        slots.push(PluginSlotView {
            id: "rein.ai-chat:dock".to_owned(),
            kind: "shell_dock".to_owned(),
            label: "底部常驻 AI 输入槽位".to_owned(),
            target: "AppShell · AiDock".to_owned(),
            description: "在各个页面底部悬浮常驻 AI 输入框，支持随时唤起对话".to_owned(),
            mounted,
            status_reason: if !active {
                "AI 插件未激活，底部输入栏已隐藏".to_owned()
            } else if !has_chat {
                "未授予 ai.chat 能力".to_owned()
            } else if !show_dock {
                "已在配置中隐藏底部常驻输入栏".to_owned()
            } else {
                "已挂载到应用壳底部".to_owned()
            },
            config_key: Some("show_dock".to_owned()),
            route: Some("/ai".to_owned()),
        });
    }

    if plugin_id == "rein.fitness" {
        slots.push(PluginSlotView {
            id: "rein.fitness:overlay".to_owned(),
            kind: "overlay_immersive".to_owned(),
            label: "沉浸训练与跑步浮层槽位".to_owned(),
            target: "AppShell · overlay (Session / Run)".to_owned(),
            description: "在壳根部全屏挂载力量训练状态机、心率曲线与跑步 GPS 地图".to_owned(),
            mounted: active,
            status_reason: if active {
                "已就绪，可随时从运动页拉起沉浸浮层".to_owned()
            } else {
                "插件未激活，沉浸浮层不可用".to_owned()
            },
            config_key: None,
            route: Some("/fitness".to_owned()),
        });
    }

    if plugin_id == "rein.focus" {
        slots.push(PluginSlotView {
            id: "rein.focus:overlay".to_owned(),
            kind: "overlay_immersive".to_owned(),
            label: "专注悬浮条与沉浸层槽位".to_owned(),
            target: "AppShell · overlay (FocusFloatBar / FocusImmersive)".to_owned(),
            description: "在跨页面切走时保持专注倒计时浮条，支持两级沉浸模式".to_owned(),
            mounted: active,
            status_reason: if active {
                "已就绪，计时运行后自动挂载悬浮条".to_owned()
            } else {
                "插件未激活".to_owned()
            },
            config_key: None,
            route: Some("/timer".to_owned()),
        });
    }

    // 4. 独立同步流槽位
    if !manifest.sync_streams.is_empty() {
        let streams = manifest
            .sync_streams
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        slots.push(PluginSlotView {
            id: format!("{plugin_id}:sync"),
            kind: "sync_stream".to_owned(),
            label: "独立同步流槽位".to_owned(),
            target: format!("Stream · {streams}"),
            description: "声明插件私有的事件/文档同步频道，按账号独立维护游标".to_owned(),
            mounted: active,
            status_reason: if active {
                format!("已订阅同步流：{streams}")
            } else {
                "插件未激活，同步订阅已暂停".to_owned()
            },
            config_key: None,
            route: None,
        });
    }

    slots
}

fn custom_config_schema(manifest: &PluginManifest) -> Vec<PluginConfigFieldView> {
    let mut schema = Vec::new();
    if !manifest.routes.is_empty() {
        schema.push(PluginConfigFieldView {
            key: "show_in_nav".to_owned(),
            label: "在导航栏显示入口".to_owned(),
            description: "开启后将该扩展插件挂载到侧栏与移动端底部导航栏".to_owned(),
            kind: "boolean".to_owned(),
            default_value: json!(true),
            options: Vec::new(),
            min: None,
            max: None,
            unit: None,
        });
    }
    if manifest
        .capabilities
        .iter()
        .any(|c| c.as_str() == "agenda.project")
    {
        schema.push(PluginConfigFieldView {
            key: "show_in_agenda".to_owned(),
            label: "投影到日程时间轴".to_owned(),
            description: "允许该插件产生的条目出现在日程日/周/月/四象限视图中".to_owned(),
            kind: "boolean".to_owned(),
            default_value: json!(true),
            options: Vec::new(),
            min: None,
            max: None,
            unit: None,
        });
    }
    schema
}

#[allow(clippy::expect_used)]
fn builtin_specs() -> Vec<BuiltinPluginSpec> {
    vec![
        BuiltinPluginSpec {
            manifest: PluginManifest::parse(
                r#"{
                    "id": "rein.fitness",
                    "version": "2.0.0",
                    "host_api": 1,
                    "min_app_version": "2.0.0",
                    "entry": "ui/App.tsx",
                    "platforms": ["web", "windows", "android"],
                    "capabilities": ["agenda.project", "fitness.read", "fitness.write", "notification.schedule"],
                    "routes": [{ "path": "/fitness", "platforms": ["web", "windows", "android"] }],
                    "sync_streams": ["fitness"],
                    "migration_version": 1
                }"#,
            )
            .expect("内置 rein.fitness 清单应合法"),
            name: "运动",
            description: "力量训练课程、肌肉热力图、心率采集与 GPS 跑步追踪，并自动投影到日程时间轴。",
            icon: "dumbbell",
            default_enabled: true,
            default_entitled: true,
            config_schema: vec![
                PluginConfigFieldView {
                    key: "show_in_nav".to_owned(),
                    label: "在导航栏显示「运动」入口".to_owned(),
                    description: "关闭后将从侧栏与底栏隐藏入口，但仍保留历史数据".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "show_in_agenda".to_owned(),
                    label: "在日程时间轴显示运动记录".to_owned(),
                    description: "控制 rein.fitness 产生的训练/跑步条目是否显示在日程页".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "default_rest_sec".to_owned(),
                    label: "默认组间休息时长".to_owned(),
                    description: "力量训练完成一组后的默认倒计时休息秒数".to_owned(),
                    kind: "number".to_owned(),
                    default_value: json!(90),
                    options: Vec::new(),
                    min: Some(15.0),
                    max: Some(300.0),
                    unit: Some("秒".to_owned()),
                },
                PluginConfigFieldView {
                    key: "weight_unit".to_owned(),
                    label: "负重显示单位".to_owned(),
                    description: "用于训练处方与组记录的默认重量单位".to_owned(),
                    kind: "select".to_owned(),
                    default_value: json!("kg"),
                    options: vec![
                        ConfigOption { value: "kg".to_owned(), label: "千克 (kg)".to_owned() },
                        ConfigOption { value: "lb".to_owned(), label: "磅 (lb)".to_owned() },
                    ],
                    min: None,
                    max: None,
                    unit: None,
                },
            ],
        },
        BuiltinPluginSpec {
            manifest: PluginManifest::parse(
                r#"{
                    "id": "rein.nutrition",
                    "version": "2.0.0",
                    "host_api": 1,
                    "min_app_version": "2.0.0",
                    "entry": "ui/App.tsx",
                    "platforms": ["web", "windows", "android"],
                    "capabilities": ["agenda.project", "nutrition.read", "nutrition.write"],
                    "routes": [{ "path": "/nutrition", "platforms": ["web", "windows", "android"] }],
                    "sync_streams": ["nutrition"],
                    "migration_version": 1
                }"#,
            )
            .expect("内置 rein.nutrition 清单应合法"),
            name: "营养",
            description: "餐次记录、饮水习惯打卡与营养回顾，以统一条目投影到日程流。",
            icon: "bowl",
            default_enabled: true,
            default_entitled: true,
            config_schema: vec![
                PluginConfigFieldView {
                    key: "show_in_nav".to_owned(),
                    label: "在导航栏显示「营养」入口".to_owned(),
                    description: "控制侧栏与移动端底部 Tab Bar 是否挂载营养页面".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "show_in_agenda".to_owned(),
                    label: "在日程时间轴显示餐次与饮水".to_owned(),
                    description: "控制 rein.nutrition 的条目是否参与日程展示".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "daily_water_cups".to_owned(),
                    label: "每日饮水目标".to_owned(),
                    description: "全天饮水打卡习惯的默认目标杯数".to_owned(),
                    kind: "number".to_owned(),
                    default_value: json!(8),
                    options: Vec::new(),
                    min: Some(1.0),
                    max: Some(20.0),
                    unit: Some("杯".to_owned()),
                },
            ],
        },
        BuiltinPluginSpec {
            manifest: PluginManifest::parse(
                r#"{
                    "id": "rein.focus",
                    "version": "2.0.0",
                    "host_api": 1,
                    "min_app_version": "2.0.0",
                    "entry": "ui/App.tsx",
                    "platforms": ["web", "windows", "android"],
                    "capabilities": ["agenda.project", "agenda.read", "focus.read", "focus.write"],
                    "routes": [{ "path": "/timer", "platforms": ["web", "windows", "android"] }],
                    "sync_streams": ["timer"],
                    "migration_version": 1
                }"#,
            )
            .expect("内置 rein.focus 清单应合法"),
            name: "番茄钟",
            description: "跨设备锚点同步的番茄钟、智能专注排程、两级沉浸层与专注记录投影。",
            icon: "timer",
            default_enabled: true,
            default_entitled: true,
            config_schema: vec![
                PluginConfigFieldView {
                    key: "show_in_nav".to_owned(),
                    label: "在导航栏显示「番茄钟」入口".to_owned(),
                    description: "控制侧栏与底栏是否显示番茄钟入口".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "show_in_agenda".to_owned(),
                    label: "在日程时间轴显示专注记录".to_owned(),
                    description: "控制已完成的专注块是否投影到日程时间轴".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "default_focus_min".to_owned(),
                    label: "默认专注时长".to_owned(),
                    description: "快速开始一颗番茄时的默认分钟数".to_owned(),
                    kind: "number".to_owned(),
                    default_value: json!(25),
                    options: Vec::new(),
                    min: Some(5.0),
                    max: Some(90.0),
                    unit: Some("分钟".to_owned()),
                },
                PluginConfigFieldView {
                    key: "auto_start_break".to_owned(),
                    label: "专注结束后自动进入休息".to_owned(),
                    description: "倒计时归零后自动衔接短休息/长休息阶段".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(false),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
            ],
        },
        BuiltinPluginSpec {
            manifest: PluginManifest::parse(
                r#"{
                    "id": "rein.ai-chat",
                    "version": "2.0.0",
                    "host_api": 1,
                    "min_app_version": "2.0.0",
                    "entry": "ui/App.tsx",
                    "platforms": ["web", "windows", "android"],
                    "capabilities": ["ai.chat", "ai.memory.read"],
                    "routes": [{ "path": "/ai", "platforms": ["web", "windows", "android"] }],
                    "sync_streams": ["ai_chat"],
                    "migration_version": 1
                }"#,
            )
            .expect("内置 rein.ai-chat 清单应合法"),
            name: "AI 助手",
            description: "多服务商流式对话、工具审批、长期记忆与每日 Reflect，提供全局底部常驻输入槽位。",
            icon: "chat",
            default_enabled: true,
            default_entitled: true,
            config_schema: vec![
                PluginConfigFieldView {
                    key: "show_in_nav".to_owned(),
                    label: "在导航栏显示「AI」入口".to_owned(),
                    description: "控制侧栏与底栏是否挂载 AI 对话页".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "show_dock".to_owned(),
                    label: "显示全局底部常驻 AI 输入栏".to_owned(),
                    description: "在日程/运动/番茄钟等页面底部悬浮快捷输入栏".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "allow_agenda_tools".to_owned(),
                    label: "允许 AI 读取/建议日程".to_owned(),
                    description: "决定 AI 助手是否可以向日程工具发起调用请求".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
            ],
        },
        BuiltinPluginSpec {
            manifest: PluginManifest::parse(
                r#"{
                    "id": "rein.timetable",
                    "version": "2.0.0",
                    "host_api": 1,
                    "min_app_version": "2.0.0",
                    "entry": "ui/App.tsx",
                    "platforms": ["web", "windows", "android"],
                    "capabilities": ["agenda.project", "timetable.read", "timetable.write"],
                    "routes": [{ "path": "/timetable", "platforms": ["web", "windows", "android"] }],
                    "sync_streams": ["timetable"],
                    "migration_version": 1
                }"#,
            )
            .expect("内置 rein.timetable 清单应合法"),
            name: "课表",
            description: "高校教务适配同步（内置桂林电子科技大学、广西科技大学）、周课表、考试倒计时与课程/考试自动日程投影。",
            icon: "grid",
            default_enabled: true,
            default_entitled: true,
            config_schema: vec![
                PluginConfigFieldView {
                    key: "show_in_nav".to_owned(),
                    label: "在导航栏显示「课表」入口".to_owned(),
                    description: "控制侧栏与移动端底栏是否挂载独立的课表页面".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "show_in_agenda".to_owned(),
                    label: "在日程时间轴显示课程与考试".to_owned(),
                    description: "控制课表课程与考试是否投影到日程页日/周/月视图".to_owned(),
                    kind: "boolean".to_owned(),
                    default_value: json!(true),
                    options: Vec::new(),
                    min: None,
                    max: None,
                    unit: None,
                },
                PluginConfigFieldView {
                    key: "week_mode".to_owned(),
                    label: "单双周显示策略".to_owned(),
                    description: "控制课表视图与投影中的单双周课程筛选方式".to_owned(),
                    kind: "select".to_owned(),
                    default_value: json!("all"),
                    options: vec![
                        ConfigOption { value: "all".to_owned(), label: "全部周次".to_owned() },
                        ConfigOption { value: "odd".to_owned(), label: "仅单周".to_owned() },
                        ConfigOption { value: "even".to_owned(), label: "仅双周".to_owned() },
                    ],
                    min: None,
                    max: None,
                    unit: None,
                },
            ],
        },
    ]
}

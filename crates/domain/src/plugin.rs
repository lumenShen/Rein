//! 插件清单与激活判定。
//!
//! 清单随包分发，声明插件 ID、版本、宿主 API、目标平台、capability、路由与同步流。
//! 领域层只做结构解析与“四态”判定（installed / enabled / entitled / supported）；
//! 包签名、账号 entitlement、Host API 句柄与数据访问授权属于服务端与可信宿主。

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

use crate::error::DomainError;
use crate::ids::{PluginId, StreamId};
use crate::version::Version;

/// 插件可运行的目标平台。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    /// Web 端（浏览器 / WebView）。
    Web,
    /// Windows 桌面。
    Windows,
    /// Android。
    Android,
}

impl Platform {
    /// 清单与协议中的规范字符串形式。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::Windows => "windows",
            Self::Android => "android",
        }
    }
}

impl fmt::Display for Platform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Platform {
    type Err = DomainError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "web" => Ok(Self::Web),
            "windows" => Ok(Self::Windows),
            "android" => Ok(Self::Android),
            other => Err(DomainError::UnknownPlatform(other.to_owned())),
        }
    }
}

/// 细分到 action 的能力标识，形如 `agenda.project`、`fitness.add_workout`。
///
/// 规则：至少 `namespace.action` 两段，用 `.` 分隔；每段非空且只含小写字母、
/// 数字与下划线；总长不超过 [`Capability::MAX_LEN`]。更细的授权在 Host API 调用时
/// 由服务端与可信宿主按账号 grant 再次检查。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Capability(String);

impl Capability {
    pub const MAX_LEN: usize = 64;

    /// 解析并校验能力标识。
    pub fn parse(raw: impl Into<String>) -> Result<Self, DomainError> {
        let raw = raw.into();
        let mut segments = raw.split('.');
        let valid = raw.len() <= Self::MAX_LEN
            && match (segments.next(), segments.next()) {
                (Some(namespace), Some(action)) => {
                    is_capability_segment(namespace)
                        && is_capability_segment(action)
                        && segments.all(is_capability_segment)
                }
                _ => false,
            };
        if valid {
            Ok(Self(raw))
        } else {
            Err(DomainError::InvalidCapability(raw))
        }
    }

    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

fn is_capability_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

impl fmt::Display for Capability {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl FromStr for Capability {
    type Err = DomainError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::parse(s)
    }
}

/// 能力风险等级，供安装确认与授权提示使用；不参与运行时判权。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityRisk {
    /// 只读查询。
    Read,
    /// 写入插件自有的数据。
    Write,
    /// 读取账号敏感数据（日程、消息等），需要额外确认。
    SensitiveRead,
    /// 高风险写入（删除、批量修改、对外通知），授权与审计更严格。
    HighRiskWrite,
}

/// 插件页面路由声明。宿主只按声明的路径与平台注册导航入口。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PluginRoute {
    pub path: String,
    pub platforms: Vec<Platform>,
}

/// 插件清单（`plugin.json`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PluginManifest {
    pub id: PluginId,
    pub version: Version,
    /// 清单所针对的 Host API 版本，必须与宿主完全一致，否则拒绝激活。
    pub host_api: u16,
    pub min_app_version: Version,
    /// UI 模块入口，相对于包根目录。
    pub entry: String,
    pub platforms: Vec<Platform>,
    #[serde(default)]
    pub capabilities: Vec<Capability>,
    #[serde(default)]
    pub routes: Vec<PluginRoute>,
    /// 插件自有同步流。桌面/移动端插件使用简单流名（如 `fitness`），无需频道前缀。
    #[serde(default)]
    pub sync_streams: Vec<StreamId>,
    #[serde(default)]
    pub migration_version: u64,
}

impl PluginManifest {
    /// 解析 JSON 清单。只做结构校验；签名、来源与授权由宿主完成。
    ///
    /// 除 JSON 结构外还校验路径安全：
    /// - `entry` 必须是非空相对路径、长度不超过 [`MAX_ENTRY_LEN`] 字节，不得以
    ///   `/` 或 `\` 开头、不得包含盘符/冒号/反斜杠、不得出现 `.` 或 `..` 段；
    /// - `routes[].path` 必须以 `/` 开头且不得包含 `..`。
    ///
    /// # Errors
    ///
    /// JSON 语法错误、未知平台、字段缺失或类型不符、路径非法时返回
    /// [`DomainError::InvalidManifest`]。
    pub fn parse(raw: &str) -> Result<Self, DomainError> {
        let manifest: Self = serde_json::from_str(raw)
            .map_err(|err| DomainError::InvalidManifest(err.to_string()))?;
        manifest.validate_paths()?;
        Ok(manifest)
    }

    /// 校验清单中的路径字段，防止插件通过 `entry` 或路由跳出包根目录。
    fn validate_paths(&self) -> Result<(), DomainError> {
        validate_entry(&self.entry)?;
        for route in &self.routes {
            validate_route_path(&route.path)?;
        }
        Ok(())
    }

    /// 结合本机状态计算插件激活结果。
    ///
    /// `supported` 由平台列表、Host API 版本与最低应用版本共同决定；
    /// 四态全为 `true` 才算激活。阻塞原因按
    /// `NotInstalled`、`Disabled`、`NotEntitled`、`UnsupportedPlatform`、
    /// `HostApiMismatch`、`AppTooOld` 的固定顺序记录，便于 UI 稳定展示。
    ///
    /// 注意：这里的判定只用于 UI 展示与本地资源调度（是否加载 UI 模块、是否建立
    /// 订阅）。**隐藏 UI 不是权限控制**：真正的授权由服务端/可信宿主在每次调用时
    /// 用当前 entitlement、设备 capability 与插件 grant 重新检查；客户端不得凭
    /// 本结果直接访问数据或绕过 Host API。
    #[must_use]
    pub fn evaluate(
        &self,
        installed: bool,
        enabled: bool,
        entitled: bool,
        platform: Platform,
        host_api: u16,
        app_version: Version,
    ) -> PluginActivation {
        let platform_supported = self.platforms.contains(&platform);
        let host_api_matches = host_api == self.host_api;
        let app_supported = app_version >= self.min_app_version;
        let supported = platform_supported && host_api_matches && app_supported;

        let mut blockers = Vec::new();
        if !installed {
            blockers.push(ActivationBlocker::NotInstalled);
        }
        if !enabled {
            blockers.push(ActivationBlocker::Disabled);
        }
        if !entitled {
            blockers.push(ActivationBlocker::NotEntitled);
        }
        if !platform_supported {
            blockers.push(ActivationBlocker::UnsupportedPlatform);
        }
        if !host_api_matches {
            blockers.push(ActivationBlocker::HostApiMismatch {
                declared: self.host_api,
                host: host_api,
            });
        }
        if !app_supported {
            blockers.push(ActivationBlocker::AppTooOld {
                min: self.min_app_version,
                current: app_version,
            });
        }

        let states = PluginStates {
            installed,
            enabled,
            entitled,
            supported,
        };
        let active = states.installed && states.enabled && states.entitled && states.supported;
        PluginActivation {
            states,
            active,
            blockers,
        }
    }
}

/// UI 模块入口路径的最大长度（字节）。
const MAX_ENTRY_LEN: usize = 256;

/// 构造统一的清单错误，消息使用中文并说明具体原因。
fn invalid_manifest(reason: impl Into<String>) -> DomainError {
    DomainError::InvalidManifest(reason.into())
}

/// 校验 `entry`：只允许包根目录内的安全相对路径。
fn validate_entry(entry: &str) -> Result<(), DomainError> {
    if entry.is_empty() {
        return Err(invalid_manifest("entry 不能为空"));
    }
    if entry.len() > MAX_ENTRY_LEN {
        return Err(invalid_manifest(format!(
            "entry 长度不得超过 {MAX_ENTRY_LEN} 字节"
        )));
    }
    if entry.starts_with('/') || entry.starts_with('\\') {
        return Err(invalid_manifest(
            "entry 必须是相对路径，不能以 '/' 或 '\\' 开头",
        ));
    }
    if entry.contains('\\') {
        return Err(invalid_manifest(
            "entry 不得包含反斜杠，路径分隔符统一使用 '/'",
        ));
    }
    if entry.contains(':') {
        return Err(invalid_manifest("entry 不得包含盘符或冒号"));
    }
    if entry
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(invalid_manifest(
            "entry 不得包含空路径段、'.' 或 '..' 路径段",
        ));
    }
    Ok(())
}

/// 校验路由路径：必须是宿主可挂载的绝对路径，且不能包含 `..`。
fn validate_route_path(path: &str) -> Result<(), DomainError> {
    if !path.starts_with('/') {
        return Err(invalid_manifest(format!("路由路径必须以 '/' 开头: {path}")));
    }
    if path.contains("..") {
        return Err(invalid_manifest(format!("路由路径不得包含 '..': {path}")));
    }
    Ok(())
}

/// 四个独立开关的当前取值。默认全为 `false`（未安装、未启用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PluginStates {
    pub installed: bool,
    pub enabled: bool,
    pub entitled: bool,
    pub supported: bool,
}

/// 阻止插件激活的原因。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActivationBlocker {
    /// 包不存在或与本机不兼容。
    NotInstalled,
    /// 用户在当前账号/设备关闭了插件。
    Disabled,
    /// 账号或服务端未授权该功能。
    NotEntitled,
    /// 当前平台不在清单声明中。
    UnsupportedPlatform,
    /// 清单声明的 Host API 与宿主不一致。
    HostApiMismatch { declared: u16, host: u16 },
    /// 应用版本低于清单要求。
    AppTooOld { min: Version, current: Version },
}

/// 插件激活结果：四态快照、是否活跃与阻塞原因。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PluginActivation {
    pub states: PluginStates,
    pub active: bool,
    pub blockers: Vec<ActivationBlocker>,
}

#[cfg(test)]
mod tests {
    use super::*;

    const REFERENCE_MANIFEST: &str = r#"{
        "id": "rein.fitness",
        "version": "2.0.0",
        "host_api": 1,
        "min_app_version": "2.0.0",
        "entry": "ui/App.tsx",
        "platforms": ["web", "windows", "android"],
        "capabilities": [
            "agenda.project",
            "fitness.read",
            "fitness.write",
            "notification.schedule"
        ],
        "routes": [
            { "path": "/fitness", "platforms": ["web", "windows", "android"] }
        ],
        "sync_streams": ["fitness"],
        "migration_version": 3
    }"#;

    fn manifest() -> PluginManifest {
        PluginManifest::parse(REFERENCE_MANIFEST).expect("示例清单应可解析")
    }

    fn manifest_with_entry(entry: &str) -> String {
        serde_json::json!({
            "id": "rein.fitness",
            "version": "2.0.0",
            "host_api": 1,
            "min_app_version": "2.0.0",
            "entry": entry,
            "platforms": ["web"],
        })
        .to_string()
    }

    fn manifest_with_route(path: &str) -> String {
        serde_json::json!({
            "id": "rein.fitness",
            "version": "2.0.0",
            "host_api": 1,
            "min_app_version": "2.0.0",
            "entry": "ui/App.tsx",
            "platforms": ["web"],
            "routes": [{ "path": path, "platforms": ["web"] }],
        })
        .to_string()
    }

    fn version(raw: &str) -> Version {
        Version::parse(raw).expect("测试版本号应合法")
    }

    fn windows_only_manifest() -> PluginManifest {
        let mut manifest = manifest();
        manifest.platforms = vec![Platform::Windows];
        manifest
    }

    #[test]
    fn parses_reference_manifest_with_all_sections() {
        let manifest = manifest();
        assert_eq!(manifest.id.as_str(), "rein.fitness");
        assert_eq!(manifest.version, Version::new(2, 0, 0));
        assert_eq!(manifest.host_api, 1);
        assert_eq!(manifest.min_app_version, Version::new(2, 0, 0));
        assert_eq!(manifest.entry, "ui/App.tsx");
        assert_eq!(
            manifest.platforms,
            vec![Platform::Web, Platform::Windows, Platform::Android]
        );
        assert_eq!(manifest.capabilities.len(), 4);
        assert_eq!(manifest.capabilities[0].as_str(), "agenda.project");
        assert_eq!(manifest.routes.len(), 1);
        assert_eq!(manifest.routes[0].path, "/fitness");
        assert_eq!(manifest.routes[0].platforms.len(), 3);
        assert_eq!(
            manifest.sync_streams,
            vec![StreamId::parse("fitness").unwrap()]
        );
        assert_eq!(manifest.migration_version, 3);
    }

    #[test]
    fn optional_sections_default_to_empty_and_zero() {
        let json = r#"{
            "id": "rein.minimal",
            "version": "1.0.0",
            "host_api": 1,
            "min_app_version": "1.0.0",
            "entry": "ui/App.tsx",
            "platforms": ["web"]
        }"#;
        let manifest = PluginManifest::parse(json).expect("最小清单应可解析");
        assert!(manifest.capabilities.is_empty());
        assert!(manifest.routes.is_empty());
        assert!(manifest.sync_streams.is_empty());
        assert_eq!(manifest.migration_version, 0);
    }

    #[test]
    fn rejects_unknown_platform() {
        let json = REFERENCE_MANIFEST.replacen("\"android\"", "\"ios\"", 1);
        match PluginManifest::parse(&json) {
            Err(DomainError::InvalidManifest(message)) => {
                assert!(message.contains("unknown variant"), "{message}");
            }
            other => panic!("未知平台应被拒绝: {other:?}"),
        }
        assert!(matches!(
            "ios".parse::<Platform>(),
            Err(DomainError::UnknownPlatform(value)) if value == "ios"
        ));
    }

    #[test]
    fn rejects_manifest_without_host_api() {
        let json = REFERENCE_MANIFEST.replacen("\"host_api\": 1,", "", 1);
        match PluginManifest::parse(&json) {
            Err(DomainError::InvalidManifest(message)) => {
                assert!(message.contains("host_api"), "{message}");
            }
            other => panic!("缺少 host_api 应被拒绝: {other:?}"),
        }
    }

    #[test]
    fn rejects_malformed_json() {
        assert!(matches!(
            PluginManifest::parse("{ not json"),
            Err(DomainError::InvalidManifest(_))
        ));
    }

    #[test]
    fn entry_must_be_relative_and_stay_inside_package() {
        for bad in [
            "../evil",
            "/abs",
            "C:\\x",
            "a/../b",
            "ui\\App.tsx",
            "ui//App.tsx",
            ".",
            "",
        ] {
            match PluginManifest::parse(&manifest_with_entry(bad)) {
                Err(DomainError::InvalidManifest(message)) => {
                    assert!(message.contains("entry"), "错误信息应说明 entry: {message}");
                }
                other => panic!("entry {bad:?} 应被拒绝: {other:?}"),
            }
        }

        let too_long = "a".repeat(MAX_ENTRY_LEN + 1);
        assert!(matches!(
            PluginManifest::parse(&manifest_with_entry(&too_long)),
            Err(DomainError::InvalidManifest(_))
        ));

        for good in ["ui/App.tsx", "dist/index.js", "a.b/c"] {
            assert!(
                PluginManifest::parse(&manifest_with_entry(good)).is_ok(),
                "entry {good:?} 应为合法相对路径"
            );
        }
    }

    #[test]
    fn route_paths_must_be_rooted_and_safe() {
        for bad in ["fitness", "/a/../b", "../x", ""] {
            match PluginManifest::parse(&manifest_with_route(bad)) {
                Err(DomainError::InvalidManifest(message)) => {
                    assert!(message.contains("路由"), "错误信息应说明路由: {message}");
                }
                other => panic!("route {bad:?} 应被拒绝: {other:?}"),
            }
        }
        for good in ["/fitness", "/fitness/settings"] {
            assert!(
                PluginManifest::parse(&manifest_with_route(good)).is_ok(),
                "route {good:?} 应为合法路由"
            );
        }
    }

    #[test]
    fn capabilities_require_namespace_and_action() {
        assert!(Capability::parse("agenda.project").is_ok());
        assert!(Capability::parse("fitness.add_workout").is_ok());
        assert!(Capability::parse("a.b.c").is_ok());
        assert_eq!(
            Capability::parse("agenda.project").unwrap().as_str(),
            "agenda.project"
        );
        assert_eq!(
            Capability::parse("fitness.read").unwrap().to_string(),
            "fitness.read"
        );

        for bad in [
            "agenda",
            ".project",
            "agenda.",
            "Agenda.Project",
            "agenda project",
            "",
        ] {
            assert!(
                Capability::parse(bad).is_err(),
                "应拒绝非法能力标识 {bad:?}"
            );
        }
        assert!(Capability::parse(format!("a.{}", "b".repeat(Capability::MAX_LEN))).is_err());
    }

    #[test]
    fn platform_parses_and_displays_canonical_names() {
        for (text, platform) in [
            ("web", Platform::Web),
            ("windows", Platform::Windows),
            ("android", Platform::Android),
        ] {
            assert_eq!(text.parse::<Platform>().unwrap(), platform);
            assert_eq!(platform.to_string(), text);
            assert_eq!(
                serde_json::to_string(&platform).unwrap(),
                format!("\"{text}\"")
            );
            assert_eq!(
                serde_json::from_str::<Platform>("\"web\"").unwrap(),
                Platform::Web
            );
        }
        assert!(serde_json::from_str::<Platform>("\"ios\"").is_err());
    }

    #[test]
    fn plugin_states_default_to_all_false() {
        let states = PluginStates::default();
        assert!(!states.installed);
        assert!(!states.enabled);
        assert!(!states.entitled);
        assert!(!states.supported);
    }

    #[test]
    fn each_switch_off_blocks_activation() {
        let manifest = manifest();
        let app = version("2.0.0");

        let active = manifest.evaluate(true, true, true, Platform::Web, 1, app);
        assert!(active.active);
        assert!(active.blockers.is_empty());
        assert!(active.states.supported);

        let cases = [
            (0, ActivationBlocker::NotInstalled),
            (1, ActivationBlocker::Disabled),
            (2, ActivationBlocker::NotEntitled),
        ];
        for (index, blocker) in cases {
            let mut flags = [true, true, true];
            flags[index] = false;
            let activation = manifest.evaluate(flags[0], flags[1], flags[2], Platform::Web, 1, app);
            assert!(!activation.active, "开关 {index} 关闭时不应激活");
            assert_eq!(activation.blockers, vec![blocker]);
            assert_eq!(activation.states.installed, flags[0]);
            assert_eq!(activation.states.enabled, flags[1]);
            assert_eq!(activation.states.entitled, flags[2]);
        }
    }

    #[test]
    fn unsupported_platform_blocks_activation() {
        let manifest = windows_only_manifest();
        let activation = manifest.evaluate(true, true, true, Platform::Web, 1, version("2.0.0"));
        assert!(!activation.active);
        assert!(!activation.states.supported);
        assert_eq!(
            activation.blockers,
            vec![ActivationBlocker::UnsupportedPlatform]
        );

        let supported = manifest.evaluate(true, true, true, Platform::Windows, 1, version("2.0.0"));
        assert!(supported.active);
    }

    #[test]
    fn host_api_mismatch_blocks_activation() {
        let manifest = manifest();
        let activation = manifest.evaluate(true, true, true, Platform::Web, 2, version("2.0.0"));
        assert!(!activation.active);
        assert!(!activation.states.supported);
        assert_eq!(
            activation.blockers,
            vec![ActivationBlocker::HostApiMismatch {
                declared: 1,
                host: 2
            }]
        );
    }

    #[test]
    fn outdated_app_blocks_activation() {
        let manifest = manifest();
        let activation = manifest.evaluate(true, true, true, Platform::Web, 1, version("1.9.9"));
        assert!(!activation.active);
        assert!(!activation.states.supported);
        assert_eq!(
            activation.blockers,
            vec![ActivationBlocker::AppTooOld {
                min: version("2.0.0"),
                current: version("1.9.9")
            }]
        );
    }

    #[test]
    fn blockers_follow_documented_order() {
        let manifest = windows_only_manifest();
        let activation = manifest.evaluate(false, false, false, Platform::Web, 2, version("1.0.0"));
        assert!(!activation.active);
        assert_eq!(
            activation.blockers,
            vec![
                ActivationBlocker::NotInstalled,
                ActivationBlocker::Disabled,
                ActivationBlocker::NotEntitled,
                ActivationBlocker::UnsupportedPlatform,
                ActivationBlocker::HostApiMismatch {
                    declared: 1,
                    host: 2
                },
                ActivationBlocker::AppTooOld {
                    min: version("2.0.0"),
                    current: version("1.0.0")
                },
            ]
        );
    }

    #[test]
    fn fully_supported_plugin_is_active_without_blockers() {
        let manifest = manifest();
        let activation =
            manifest.evaluate(true, true, true, Platform::Android, 1, version("2.3.1"));
        assert!(activation.active);
        assert!(activation.blockers.is_empty());
        assert_eq!(
            activation.states,
            PluginStates {
                installed: true,
                enabled: true,
                entitled: true,
                supported: true
            }
        );
    }
}

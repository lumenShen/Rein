//! 插件宿主集成测试：清单、四态矩阵、路由与 Host API 授权。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeSet;

use rein_domain::ids::{AccountId, PluginId};
use rein_domain::plugin::{ActivationBlocker, Capability, Platform, PluginManifest, PluginRoute};
use rein_domain::version::Version;
use rein_plugin_host::host_api::{HostApiCatalog, MAX_PAYLOAD_BYTES, budget_for, check_payload};
use rein_plugin_host::registry::PluginRegistry;
use rein_plugin_host::{GrantTable, PluginError};

const TIMETABLE_MANIFEST: &str = include_str!("../../../plugins/timetable/manifest.json");
const NUTRITION_MANIFEST: &str = include_str!("../../../plugins/nutrition/manifest.json");
const FITNESS_MANIFEST: &str = include_str!("../../../plugins/fitness/manifest.json");
const AI_CHAT_MANIFEST: &str = include_str!("../../../plugins/ai-chat/manifest.json");

fn version(raw: &str) -> Version {
    Version::parse(raw).expect("测试版本号应合法")
}

fn demo_manifest(id: &str, platforms: Vec<Platform>, routes: Vec<PluginRoute>) -> PluginManifest {
    PluginManifest {
        id: PluginId::parse(id).expect("测试插件 ID 应合法"),
        version: Version::new(2, 0, 0),
        host_api: 1,
        min_app_version: Version::new(2, 0, 0),
        entry: "ui/App.tsx".to_owned(),
        platforms,
        capabilities: vec![Capability::parse("agenda.read").expect("能力标识应合法")],
        routes,
        sync_streams: Vec::new(),
        migration_version: 1,
    }
}

fn route(path: &str, platforms: Vec<Platform>) -> PluginRoute {
    PluginRoute {
        path: path.to_owned(),
        platforms,
    }
}

#[test]
fn bundled_manifests_parse_with_unique_ids() {
    let raws = [
        TIMETABLE_MANIFEST,
        NUTRITION_MANIFEST,
        FITNESS_MANIFEST,
        AI_CHAT_MANIFEST,
    ];
    let mut ids = BTreeSet::new();
    for raw in raws {
        let manifest = PluginManifest::parse(raw).expect("打包清单应可解析");
        assert!(
            !manifest.platforms.is_empty(),
            "插件 {} 应至少声明一个平台",
            manifest.id
        );
        assert!(
            manifest.host_api >= 1,
            "插件 {} 的 host_api 应为正整数",
            manifest.id
        );
        assert!(ids.insert(manifest.id.clone()), "插件 ID 必须唯一");
    }
    assert_eq!(ids.len(), 4);
}

#[test]
fn four_state_matrix_reports_blockers() {
    let manifest = demo_manifest(
        "rein.demo",
        vec![Platform::Web, Platform::Windows],
        vec![route("/demo", vec![Platform::Web, Platform::Windows])],
    );
    let plugin_id = manifest.id.clone();
    let mut registry = PluginRegistry::new();
    registry.install(manifest).expect("首次安装应成功");

    let activation = registry
        .activation(&plugin_id, Platform::Web, 1, version("2.0.0"))
        .expect("已安装插件应有激活结果");
    assert!(!activation.active);
    assert_eq!(
        activation.blockers,
        vec![ActivationBlocker::Disabled, ActivationBlocker::NotEntitled],
        "刚安装的插件默认未启用且未授权"
    );

    registry
        .set_enabled(plugin_id.clone(), true)
        .expect("启用应成功");
    registry
        .set_entitled(plugin_id.clone(), true)
        .expect("授权应成功");
    let activation = registry
        .activation(&plugin_id, Platform::Web, 1, version("2.0.0"))
        .expect("已安装插件应有激活结果");
    assert!(activation.active, "四态满足时应激活");
    assert!(activation.blockers.is_empty());

    // 未安装
    registry
        .set_installed(plugin_id.clone(), false)
        .expect("修改安装状态应成功");
    let activation = registry
        .activation(&plugin_id, Platform::Web, 1, version("2.0.0"))
        .expect("记录仍在，应返回 blocker");
    assert!(!activation.active);
    assert_eq!(activation.blockers, vec![ActivationBlocker::NotInstalled]);
    registry
        .set_installed(plugin_id.clone(), true)
        .expect("恢复安装状态应成功");

    // 禁用
    registry
        .set_enabled(plugin_id.clone(), false)
        .expect("禁用应成功");
    let activation = registry
        .activation(&plugin_id, Platform::Web, 1, version("2.0.0"))
        .expect("已安装插件应有激活结果");
    assert!(!activation.active);
    assert_eq!(activation.blockers, vec![ActivationBlocker::Disabled]);
    registry
        .set_enabled(plugin_id.clone(), true)
        .expect("重新启用应成功");

    // 未授权
    registry
        .set_entitled(plugin_id.clone(), false)
        .expect("取消授权应成功");
    let activation = registry
        .activation(&plugin_id, Platform::Web, 1, version("2.0.0"))
        .expect("已安装插件应有激活结果");
    assert!(!activation.active);
    assert_eq!(activation.blockers, vec![ActivationBlocker::NotEntitled]);
    registry
        .set_entitled(plugin_id.clone(), true)
        .expect("恢复授权应成功");

    // 平台不支持
    let activation = registry
        .activation(&plugin_id, Platform::Android, 1, version("2.0.0"))
        .expect("已安装插件应有激活结果");
    assert!(!activation.active);
    assert_eq!(
        activation.blockers,
        vec![ActivationBlocker::UnsupportedPlatform]
    );

    // Host API 不匹配
    let activation = registry
        .activation(&plugin_id, Platform::Web, 2, version("2.0.0"))
        .expect("已安装插件应有激活结果");
    assert!(!activation.active);
    assert_eq!(
        activation.blockers,
        vec![ActivationBlocker::HostApiMismatch {
            declared: 1,
            host: 2
        }]
    );

    // app 版本过低
    let activation = registry
        .activation(&plugin_id, Platform::Web, 1, version("1.9.9"))
        .expect("已安装插件应有激活结果");
    assert!(!activation.active);
    assert_eq!(
        activation.blockers,
        vec![ActivationBlocker::AppTooOld {
            min: Version::new(2, 0, 0),
            current: version("1.9.9")
        }]
    );

    // 四态同时满足时 active() 与 activation() 一致
    assert!(
        registry
            .active(&plugin_id, Platform::Windows, 1, version("2.1.0"))
            .expect("已安装插件应有激活结果")
    );

    // 未知插件
    let missing = PluginId::parse("rein.missing").expect("测试插件 ID 应合法");
    assert!(matches!(
        registry.activation(&missing, Platform::Web, 1, version("2.0.0")),
        Err(PluginError::UnknownPlugin(ref id)) if id == &missing
    ));
    assert!(matches!(
        registry.set_enabled(missing.clone(), true),
        Err(PluginError::UnknownPlugin(ref id)) if id == &missing
    ));
}

#[test]
fn active_routes_only_include_current_platform() {
    let alpha = demo_manifest(
        "rein.alpha",
        vec![Platform::Web, Platform::Windows],
        vec![
            route("/alpha", vec![Platform::Web, Platform::Windows]),
            route("/alpha-settings", vec![Platform::Windows]),
        ],
    );
    let beta = demo_manifest(
        "rein.beta",
        vec![Platform::Web],
        vec![route("/beta", vec![Platform::Web])],
    );
    let alpha_id = alpha.id.clone();
    let beta_id = beta.id.clone();

    let mut registry = PluginRegistry::new();
    registry.install(alpha).expect("安装 alpha 应成功");
    registry.install(beta).expect("安装 beta 应成功");
    for id in [&alpha_id, &beta_id] {
        registry.set_enabled(id.clone(), true).expect("启用应成功");
        registry.set_entitled(id.clone(), true).expect("授权应成功");
    }

    let web_routes: Vec<(&str, &str)> = registry
        .active_routes(Platform::Web, 1, version("2.0.0"))
        .into_iter()
        .map(|(id, route)| (id.as_str(), route.path.as_str()))
        .collect();
    assert_eq!(
        web_routes,
        vec![("rein.alpha", "/alpha"), ("rein.beta", "/beta")]
    );

    let windows_routes: Vec<(&str, &str)> = registry
        .active_routes(Platform::Windows, 1, version("2.0.0"))
        .into_iter()
        .map(|(id, route)| (id.as_str(), route.path.as_str()))
        .collect();
    assert_eq!(
        windows_routes,
        vec![("rein.alpha", "/alpha"), ("rein.alpha", "/alpha-settings")]
    );

    // 禁用 beta 后其路由立即消失；未激活插件的路由不应出现在导航中。
    registry
        .set_enabled(beta_id.clone(), false)
        .expect("禁用应成功");
    let web_routes: Vec<&str> = registry
        .active_routes(Platform::Web, 1, version("2.0.0"))
        .into_iter()
        .map(|(_, route)| route.path.as_str())
        .collect();
    assert_eq!(web_routes, vec!["/alpha"]);

    // 卸载只移除注册，重复卸载返回 false。
    assert!(registry.uninstall(&alpha_id).expect("卸载已存在插件应成功"));
    assert!(!registry.uninstall(&alpha_id).expect("重复卸载应成功"));
    assert!(registry.record(&alpha_id).is_none());
}

#[test]
fn install_treats_new_version_as_upgrade_and_keeps_states() {
    let manifest = demo_manifest(
        "rein.upgrade",
        vec![Platform::Web],
        vec![route("/v1", vec![Platform::Web])],
    );
    let plugin_id = manifest.id.clone();
    let mut registry = PluginRegistry::new();
    registry.install(manifest).expect("首次安装应成功");
    registry
        .set_enabled(plugin_id.clone(), true)
        .expect("启用应成功");
    registry
        .set_entitled(plugin_id.clone(), true)
        .expect("授权应成功");

    // 同 ID 同版本重复安装被拒绝。
    let duplicate = demo_manifest(
        "rein.upgrade",
        vec![Platform::Web],
        vec![route("/v1", vec![Platform::Web])],
    );
    assert!(matches!(
        registry.install(duplicate),
        Err(PluginError::DuplicatePlugin(ref id)) if id == &plugin_id
    ));

    // 同 ID 新版本视为升级：替换清单，保留用户开关。
    let mut upgraded = demo_manifest(
        "rein.upgrade",
        vec![Platform::Web],
        vec![route("/v2", vec![Platform::Web])],
    );
    upgraded.version = Version::new(2, 1, 0);
    registry.install(upgraded).expect("升级应成功");
    let record = registry.record(&plugin_id).expect("升级后记录应存在");
    assert_eq!(record.manifest.version, Version::new(2, 1, 0));
    assert_eq!(record.manifest.routes[0].path, "/v2");
    assert!(
        record.states.installed && record.states.enabled && record.states.entitled,
        "升级不应重置开关状态"
    );
    assert!(
        registry
            .active(&plugin_id, Platform::Web, 1, version("2.0.0"))
            .expect("已安装插件应有激活结果")
    );
    let routes: Vec<&str> = registry
        .active_routes(Platform::Web, 1, version("2.0.0"))
        .into_iter()
        .map(|(_, route)| route.path.as_str())
        .collect();
    assert_eq!(routes, vec!["/v2"]);

    // 同 ID 更低版本视为降级：拒绝，且不得改动现有清单或开关。
    let downgraded = demo_manifest(
        "rein.upgrade",
        vec![Platform::Web],
        vec![route("/v1", vec![Platform::Web])],
    );
    assert!(matches!(
        registry.install(downgraded),
        Err(PluginError::DowngradeNotAllowed { current, incoming })
            if current == Version::new(2, 1, 0) && incoming == Version::new(2, 0, 0)
    ));
    let record = registry.record(&plugin_id).expect("降级失败后记录应仍在");
    assert_eq!(record.manifest.version, Version::new(2, 1, 0));
    assert_eq!(record.manifest.routes[0].path, "/v2");
    assert!(
        record.states.installed && record.states.enabled && record.states.entitled,
        "降级失败不得重置开关状态"
    );
}

#[test]
fn grant_table_checks_every_call() {
    let account = AccountId::new();
    let plugin_id = PluginId::parse("rein.timetable").expect("测试插件 ID 应合法");
    let capability = Capability::parse("agenda.read").expect("能力标识应合法");
    let mut grants = GrantTable::new();

    // 未授权
    assert!(matches!(
        grants.authorize(account, &plugin_id, "agenda.query"),
        Err(PluginError::CapabilityNotGranted {
            plugin_id: ref denied,
            ref capability,
        }) if denied == &plugin_id && capability == "agenda.read"
    ));
    assert!(!grants.is_granted(account, &plugin_id, &capability));

    // 未知 API 优先报错
    assert!(matches!(
        grants.authorize(account, &plugin_id, "unknown.api"),
        Err(PluginError::HostApiNotFound(ref name)) if name == "unknown.api"
    ));

    // 授权后成功
    grants.grant(account, plugin_id.clone(), capability.clone());
    assert!(grants.is_granted(account, &plugin_id, &capability));
    let api = grants
        .authorize(account, &plugin_id, "agenda.query")
        .expect("已授权时应成功");
    assert_eq!(api.name, "agenda.query");
    assert_eq!(api.capability, "agenda.read");
    assert_eq!(api.timeout_ms, 3_000);
    assert_eq!(budget_for(api), (3_000, MAX_PAYLOAD_BYTES));

    // 撤销立即生效
    grants.revoke_all(account, plugin_id.clone());
    assert!(!grants.is_granted(account, &plugin_id, &capability));
    assert!(matches!(
        grants.authorize(account, &plugin_id, "agenda.query"),
        Err(PluginError::PluginRevoked(ref revoked)) if revoked == &plugin_id
    ));

    // 重新授权是一次新的授权决定，撤销标记被清除。
    grants.grant(account, plugin_id.clone(), capability.clone());
    assert!(
        grants
            .authorize(account, &plugin_id, "agenda.query")
            .is_ok()
    );

    // 负载上限
    let api = HostApiCatalog::lookup("agenda.query").expect("目录应包含 agenda.query");
    check_payload(api, MAX_PAYLOAD_BYTES).expect("恰好等于上限应允许");
    assert!(matches!(
        check_payload(api, MAX_PAYLOAD_BYTES + 1),
        Err(PluginError::PayloadTooLarge { limit, got })
            if limit == MAX_PAYLOAD_BYTES && got == MAX_PAYLOAD_BYTES + 1
    ));
}

#[test]
fn grant_table_isolates_accounts() {
    let account_a = AccountId::new();
    let account_b = AccountId::new();
    let plugin_id = PluginId::parse("rein.timetable").expect("测试插件 ID 应合法");
    let capability = Capability::parse("agenda.read").expect("能力标识应合法");
    let mut grants = GrantTable::new();

    // 账号 A 的授权不得在账号 B 下生效。
    grants.grant(account_a, plugin_id.clone(), capability.clone());
    assert!(grants.is_granted(account_a, &plugin_id, &capability));
    assert!(
        !grants.is_granted(account_b, &plugin_id, &capability),
        "账号 B 不得继承账号 A 的授权"
    );
    assert!(
        grants
            .authorize(account_a, &plugin_id, "agenda.query")
            .is_ok()
    );
    assert!(matches!(
        grants.authorize(account_b, &plugin_id, "agenda.query"),
        Err(PluginError::CapabilityNotGranted {
            plugin_id: ref denied,
            ref capability,
        }) if denied == &plugin_id && capability == "agenda.read"
    ));

    // 两个账号各自授权后，撤销 A 只影响 A。
    grants.grant(account_b, plugin_id.clone(), capability.clone());
    assert!(
        grants
            .authorize(account_b, &plugin_id, "agenda.query")
            .is_ok()
    );
    grants.revoke_all(account_a, plugin_id.clone());
    assert!(!grants.is_granted(account_a, &plugin_id, &capability));
    assert!(matches!(
        grants.authorize(account_a, &plugin_id, "agenda.query"),
        Err(PluginError::PluginRevoked(ref revoked)) if revoked == &plugin_id
    ));
    assert!(grants.is_granted(account_b, &plugin_id, &capability));
    assert!(
        grants
            .authorize(account_b, &plugin_id, "agenda.query")
            .is_ok(),
        "撤销账号 A 不得影响账号 B"
    );

    // 重新授权 A 只清除 A 的撤销标记，B 保持原状。
    grants.grant(account_a, plugin_id.clone(), capability);
    assert!(
        grants
            .authorize(account_a, &plugin_id, "agenda.query")
            .is_ok()
    );
    assert!(
        grants
            .authorize(account_b, &plugin_id, "agenda.query")
            .is_ok()
    );
}

#[test]
fn host_api_catalog_is_complete_and_consistent() {
    let expected = [
        ("agenda.query", "agenda.read", 3_000),
        ("agenda.project", "agenda.project", 3_000),
        ("agenda.write", "agenda.write", 5_000),
        ("notification.request", "notification.schedule", 1_000),
        ("plugin.data_read", "plugin.data.read", 3_000),
        ("plugin.data_write", "plugin.data.write", 3_000),
        ("fitness.add_workout", "fitness.write", 5_000),
        ("timetable.query", "timetable.read", 3_000),
    ];
    let mut names = BTreeSet::new();
    for api in HostApiCatalog::all() {
        assert!(
            names.insert(api.name),
            "Host API 名称必须唯一: {}",
            api.name
        );
        assert_eq!(api.version, 1);
        assert_eq!(api.max_payload_bytes, MAX_PAYLOAD_BYTES);
        Capability::parse(api.capability).expect("静态表中的 capability 必须合法");
    }
    for (name, capability, timeout_ms) in expected {
        let api = HostApiCatalog::lookup(name).expect("目录应包含声明的 API");
        assert_eq!(api.capability, capability);
        assert_eq!(api.timeout_ms, timeout_ms);
    }
    assert_eq!(HostApiCatalog::all().len(), expected.len());
}

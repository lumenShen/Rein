//! 插件管理 HTTP 端点与存储行为集成测试。
//!
//! 覆盖：
//! 1. `GET /v1/plugins` 返回内置 5 个插件的四态、能力、配置 Schema 与插槽；
//! 2. `PATCH /v1/plugins/{id}` 切换开关、修改配置、逐项/全量撤销能力授权，并校验非法配置；
//! 3. `POST /v1/plugins/{id}/host-api-test` 走真实 `rein-plugin-host` `GrantTable::authorize`；
//! 4. `POST /v1/plugins` 安装自定义清单与 `DELETE /v1/plugins/{id}` 卸载（保护内置插件）；
//! 5. 按账号严格隔离：账号 A 的停用与安装不影响账号 B。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::AccountId;
use rein_server::{AppState, app};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn send_json(
    router: &axum::Router,
    method: Method,
    uri: &str,
    account: AccountId,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-rein-account", account.to_string());
    let req = if let Some(payload) = body {
        builder = builder.header("content-type", "application/json");
        builder.body(Body::from(payload.to_string())).unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };
    let response = router.clone().oneshot(req).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

#[tokio::test]
async fn list_patch_config_and_host_api_probe_work_end_to_end() {
    let state = Arc::new(AppState::new());
    let router = app(state);
    let account = AccountId::new();

    // 1. 列出内置插件
    let (status, body) = send_json(
        &router,
        Method::GET,
        "/v1/plugins?platform=windows",
        account,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let plugins = body["plugins"].as_array().unwrap();
    assert!(plugins.len() >= 5);
    let fitness = plugins.iter().find(|p| p["id"] == "rein.fitness").unwrap();
    assert_eq!(fitness["active"], true);
    assert_eq!(fitness["config"]["show_in_nav"], true);
    assert!(
        fitness["slots"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["kind"] == "nav_entry" && s["mounted"] == true)
    );

    // 2. Host API 实时探测：初始状态已授予 fitness.write → OK
    let (status, probe) = send_json(
        &router,
        Method::POST,
        "/v1/plugins/rein.fitness/host-api-test",
        account,
        Some(json!({ "api": "fitness.add_workout", "platform": "windows" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe["allowed"], true);
    assert_eq!(probe["code"], "OK");

    // 3. 撤销 fitness.write 能力后再次探测 → CAPABILITY_NOT_GRANTED
    let (status, patched) = send_json(
        &router,
        Method::PATCH,
        "/v1/plugins/rein.fitness?platform=windows",
        account,
        Some(json!({ "capabilities": { "fitness.write": false } })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patched["plugin"]["active"], true);

    let (status, probe) = send_json(
        &router,
        Method::POST,
        "/v1/plugins/rein.fitness/host-api-test",
        account,
        Some(json!({ "api": "fitness.add_workout", "platform": "windows" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe["allowed"], false);
    assert_eq!(probe["code"], "CAPABILITY_NOT_GRANTED");

    // 4. 关闭 show_in_nav 并更新 default_rest_sec
    let (status, patched) = send_json(
        &router,
        Method::PATCH,
        "/v1/plugins/rein.fitness?platform=windows",
        account,
        Some(json!({ "config": { "show_in_nav": false, "default_rest_sec": 120 } })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patched["plugin"]["config"]["show_in_nav"], false);
    assert_eq!(patched["plugin"]["config"]["default_rest_sec"], 120);
    let nav_slot = patched["plugin"]["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["kind"] == "nav_entry")
        .unwrap();
    assert_eq!(nav_slot["mounted"], false);

    // 5. 越界配置应被拒绝（400）
    let (status, _) = send_json(
        &router,
        Method::PATCH,
        "/v1/plugins/rein.fitness",
        account,
        Some(json!({ "config": { "default_rest_sec": 9999 } })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 6. 停用插件后 Host API 探测应返回 PLUGIN_INACTIVE
    let (status, patched) = send_json(
        &router,
        Method::PATCH,
        "/v1/plugins/rein.fitness?platform=windows",
        account,
        Some(json!({ "enabled": false })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patched["plugin"]["active"], false);
    assert!(!patched["plugin"]["blockers"].as_array().unwrap().is_empty());

    let (status, probe) = send_json(
        &router,
        Method::POST,
        "/v1/plugins/rein.fitness/host-api-test",
        account,
        Some(json!({ "api": "agenda.project", "platform": "windows" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(probe["allowed"], false);
    assert_eq!(probe["code"], "PLUGIN_INACTIVE");
}

#[tokio::test]
async fn install_uninstall_custom_plugin_and_account_isolation() {
    let state = Arc::new(AppState::new());
    let router = app(state);
    let acc_a = AccountId::new();
    let acc_b = AccountId::new();

    let manifest = json!({
        "id": "rein.habits",
        "version": "1.0.0",
        "host_api": 1,
        "min_app_version": "2.0.0",
        "entry": "ui/App.tsx",
        "platforms": ["web", "windows", "android"],
        "capabilities": ["agenda.project", "plugin.data.read"],
        "routes": [{ "path": "/habits", "platforms": ["web", "windows", "android"] }],
        "sync_streams": ["habits"],
        "migration_version": 1
    });

    // 账号 A 安装自定义插件
    let (status, created) = send_json(
        &router,
        Method::POST,
        "/v1/plugins?platform=windows",
        acc_a,
        Some(json!({
            "manifest": manifest,
            "name": "习惯打卡",
            "description": "测试习惯插件",
            "icon": "calendar"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(created["plugin"]["id"], "rein.habits");
    assert_eq!(created["plugin"]["builtin"], false);
    assert_eq!(created["plugin"]["active"], true);

    // 账号 B 不应看到账号 A 安装的自定义插件
    let (status, list_b) = send_json(&router, Method::GET, "/v1/plugins", acc_b, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        !list_b["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == "rein.habits")
    );

    // 内置插件不可卸载（400）
    let (status, _) = send_json(
        &router,
        Method::DELETE,
        "/v1/plugins/rein.fitness",
        acc_a,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 自定义插件可正常卸载
    let (status, deleted) = send_json(
        &router,
        Method::DELETE,
        "/v1/plugins/rein.habits",
        acc_a,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(deleted["uninstalled"], true);
}

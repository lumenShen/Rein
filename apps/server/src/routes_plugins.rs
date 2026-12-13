//! 插件管理 HTTP 端点：列表、四态与配置更新、自定义插件安装/卸载、Host API 实时鉴权探测。

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_domain::plugin::Platform;
use serde::Deserialize;
use serde_json::json;

use crate::AppState;
use crate::plugin_store::{InstallPluginRequest, PatchPluginRequest, PluginStoreError};
use crate::routes_conv::AccountAuth;

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PlatformQuery {
    pub platform: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct HostApiTestRequest {
    pub api: String,
    pub platform: Option<String>,
}

fn resolve_platform(raw: Option<&str>) -> Platform {
    raw.and_then(|value| value.parse::<Platform>().ok())
        .unwrap_or(Platform::Windows)
}

fn error_response(error: PluginStoreError) -> Response {
    match error {
        PluginStoreError::NotFound(plugin_id) => (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "plugin_not_found",
                "message": format!("插件不存在：{plugin_id}"),
            })),
        )
            .into_response(),
        PluginStoreError::BadRequest(message) => (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "invalid_plugin_request",
                "message": message,
            })),
        )
            .into_response(),
        PluginStoreError::Io(message) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": "plugin_store_io",
                "message": message,
            })),
        )
            .into_response(),
    }
}

/// `GET /v1/plugins`
pub(crate) async fn list_plugins(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Query(query): Query<PlatformQuery>,
) -> Response {
    let platform = resolve_platform(query.platform.as_deref());
    let response = state.plugins_list(account_id, platform);
    (StatusCode::OK, Json(response)).into_response()
}

/// `POST /v1/plugins`
pub(crate) async fn install_plugin(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Query(query): Query<PlatformQuery>,
    Json(body): Json<InstallPluginRequest>,
) -> Response {
    let platform = resolve_platform(query.platform.as_deref());
    match state.plugins_install(account_id, body, platform) {
        Ok(plugin) => (StatusCode::CREATED, Json(json!({ "plugin": plugin }))).into_response(),
        Err(error) => error_response(error),
    }
}

/// `PATCH /v1/plugins/{plugin_id}`
pub(crate) async fn patch_plugin(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(plugin_id): Path<String>,
    Query(query): Query<PlatformQuery>,
    Json(body): Json<PatchPluginRequest>,
) -> Response {
    let platform = resolve_platform(query.platform.as_deref());
    match state.plugins_patch(account_id, &plugin_id, body, platform) {
        Ok(plugin) => (StatusCode::OK, Json(json!({ "plugin": plugin }))).into_response(),
        Err(error) => error_response(error),
    }
}

/// `DELETE /v1/plugins/{plugin_id}`
pub(crate) async fn uninstall_plugin(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(plugin_id): Path<String>,
) -> Response {
    match state.plugins_uninstall(account_id, &plugin_id) {
        Ok(()) => (
            StatusCode::OK,
            Json(json!({ "uninstalled": true, "plugin_id": plugin_id })),
        )
            .into_response(),
        Err(error) => error_response(error),
    }
}

/// `POST /v1/plugins/{plugin_id}/host-api-test`
pub(crate) async fn test_plugin_host_api(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(plugin_id): Path<String>,
    Json(body): Json<HostApiTestRequest>,
) -> Response {
    let platform = resolve_platform(body.platform.as_deref());
    match state.plugins_test_host_api(account_id, &plugin_id, &body.api, platform) {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(error) => error_response(error),
    }
}

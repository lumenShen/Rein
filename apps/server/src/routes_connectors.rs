//! AI 连接器 HTTP 端点：列出连接器库、导入/卸载、启用/关闭。

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::connector_store::{ConnectorError, ConnectorState};
use crate::routes_conv::AccountAuth;

fn view(
    state: &AppState,
    def: &'static crate::connector_store::ConnectorDef,
    status: ConnectorState,
) -> Value {
    let tools = state.tools();
    let tool_views: Vec<Value> = def
        .tools
        .iter()
        .map(|name| {
            json!({
                "name": name,
                "summary": tools.summary_of(name).unwrap_or_default(),
                "risk": tools.risk_of(name).unwrap_or(""),
                "needs_approval": tools.needs_approval(name).unwrap_or(false),
                "registered": tools.summary_of(name).is_some(),
            })
        })
        .collect();
    json!({
        "id": def.id,
        "name": def.name,
        "description": def.description,
        "icon": def.icon,
        "is_loop": def.is_loop,
        "source": "library",
        "installed": status.installed,
        "enabled": status.enabled,
        "default_installed": def.default_installed,
        "tools": tool_views,
    })
}

fn error_response(error: ConnectorError) -> Response {
    match error {
        ConnectorError::NotFound(id) => (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "connector_not_found",
                "message": format!("连接器不存在：{id}"),
            })),
        )
            .into_response(),
        ConnectorError::BadRequest(message) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_connector_request", "message": message })),
        )
            .into_response(),
        ConnectorError::Io(message) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "connector_store_io", "message": message })),
        )
            .into_response(),
    }
}

/// `GET /v1/ai/connectors`
pub(crate) async fn list_connectors(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let connectors: Vec<Value> = state
        .connector_states(account_id)
        .into_iter()
        .map(|(def, status)| view(&state, def, status))
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "connectors": connectors,
            "config_path": state.connector_path(),
        })),
    )
        .into_response()
}

/// `PATCH /v1/ai/connectors/{connector_id}`
pub(crate) async fn patch_connector(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(connector_id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(object) = body.as_object() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_connector_request", "message": "请求体必须是 JSON 对象" })),
        )
            .into_response();
    };
    let installed = bool_field(object, "installed");
    let enabled = bool_field(object, "enabled");
    if installed.is_none() && enabled.is_none() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "invalid_connector_request",
                "message": "至少提供 installed 或 enabled 之一",
            })),
        )
            .into_response();
    }
    let status = match state.connector_patch(account_id, &connector_id, installed, enabled) {
        Ok(status) => status,
        Err(error) => return error_response(error),
    };

    // 关闭“目标循环”时，正在跑的目标必须真的停下来：否则工具清单里没有了
    // `goal`，模型永远无法报告完成，只会把循环挂住。
    if connector_id == "rein.goal" && !(status.installed && status.enabled) {
        state.stop_goal_loops(account_id);
    }

    let Some(def) = crate::connector_store::LIBRARY
        .iter()
        .find(|def| def.id == connector_id)
    else {
        return error_response(ConnectorError::NotFound(connector_id));
    };
    (
        StatusCode::OK,
        Json(json!({ "connector": view(&state, def, status) })),
    )
        .into_response()
}

fn bool_field(object: &Map<String, Value>, key: &str) -> Option<bool> {
    match object.get(key) {
        Some(Value::Bool(value)) => Some(*value),
        Some(Value::Null) | None => None,
        Some(_) => None,
    }
}

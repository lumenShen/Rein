//! 用户画像：读取与保存。
//!
//! 画像不是“设置里的备注”，而是每次聊天都会完整注入系统提示的个人资料。因此
//! 读写都必须照实：返回实际落盘路径与更新时间，保存失败不能假装成功。

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::json;

use crate::AppState;
use crate::routes_conv::AccountAuth;

/// `GET /v1/profile`
pub(crate) async fn get_profile(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let view = state.profile_view(account_id);
    (
        StatusCode::OK,
        Json(json!({
            "profile": view.profile,
            "config_path": view.config_path,
            "updated_at_ms": view.updated_at_ms,
        })),
    )
        .into_response()
}

/// `PUT /v1/profile` 请求体。
#[derive(Debug, Deserialize)]
pub(crate) struct SaveProfileRequest {
    /// 画像正文（自然语言 / Markdown 均可，原样保存）。
    pub profile: String,
}

/// `PUT /v1/profile`
pub(crate) async fn save_profile(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Json(body): Json<SaveProfileRequest>,
) -> Response {
    match state.profile_save(account_id, &body.profile) {
        Ok(view) => (
            StatusCode::OK,
            Json(json!({
                "profile": view.profile,
                "config_path": view.config_path,
                "updated_at_ms": view.updated_at_ms,
            })),
        )
            .into_response(),
        Err(reason) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "profile_save_failed", "message": reason })),
        )
            .into_response(),
    }
}

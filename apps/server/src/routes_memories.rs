//! 记忆的查看与删除。
//!
//! # 为什么"看见 AI 记得什么"是一个接口而不是设置里的一个开关
//!
//! 记忆系统最容易出问题的地方不是检索不准，而是**用户不知道它记了什么**。
//! 一旦用户怀疑"它偷偷记了我的事"，整个功能的信任就没了。
//! 所以查看与删除都是一等接口，且都要如实回报文件位置与损坏行数。

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;

use crate::AppState;
use crate::routes_conv::AccountAuth;

/// `GET /v1/memories`
///
/// 返回本账号**仍然是 Active** 的记忆条目、文件位置、以及解析失败的行数。
///
/// `corrupt_lines > 0` 必须显示在界面上：那意味着"有些记忆读不出来了"，
/// 而静默忽略会让用户以为记忆功能坏了却说不出原因。
pub(crate) async fn list_memories(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let items = state.memory_list(account_id);
    let (path, corrupt_lines) = state.memory_meta();
    let entries: Vec<serde_json::Value> = items
        .into_iter()
        .map(|item| {
            json!({
                "memory_id": item.memory_id,
                "kind": item.kind,
                "content": item.content,
                "source": item.source,
                "confidence": item.confidence,
                "created_at": item.created_at_ms,
            })
        })
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "memories": entries,
            "config_path": path,
            "corrupt_lines": corrupt_lines,
        })),
    )
        .into_response()
}

/// `DELETE /v1/memories/{memory_id}`
///
/// 删除是**软删除 + 文件重写**：条目在内存里被标记为 `Deleted`，
/// 磁盘上整份重写（追加写表达不了"去掉一行"）。
pub(crate) async fn delete_memory(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(memory_id): Path<String>,
) -> Response {
    match state.memory_forget(account_id, &memory_id) {
        Ok(true) => (
            StatusCode::OK,
            Json(json!({ "deleted": true, "memory_id": memory_id })),
        )
            .into_response(),
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "memory_not_found",
                "message": "这条记忆不存在，或已经被删除",
            })),
        )
            .into_response(),
        Err(reason) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "internal", "message": reason })),
        )
            .into_response(),
    }
}

/// `POST /v1/memories` 请求体。
#[derive(Debug, serde::Deserialize)]
pub(crate) struct CreateMemoryBody {
    /// 内容。
    pub content: String,
}

/// `POST /v1/memories`：手动记一条。
///
/// 为什么用户要能手动记：AI 学会的偏好未必是用户想要的。让他能直接写一条，
/// 比期待模型"自己悟出来"可靠得多。
pub(crate) async fn create_memory(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Json(body): Json<CreateMemoryBody>,
) -> Response {
    match state.memory_remember(
        account_id,
        &body.content,
        rein_agent_core::MemorySource::UserExplicit,
    ) {
        Ok(memory_id) => (
            StatusCode::CREATED,
            Json(json!({ "memory_id": memory_id })),
        )
            .into_response(),
        Err(reason) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_request", "message": reason })),
        )
            .into_response(),
    }
}

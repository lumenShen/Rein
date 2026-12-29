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
        Ok(memory_id) => {
            (StatusCode::CREATED, Json(json!({ "memory_id": memory_id }))).into_response()
        }
        Err(reason) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_request", "message": reason })),
        )
            .into_response(),
    }
}

/// `POST /v1/memories/search` 请求体。
#[derive(Debug, serde::Deserialize)]
pub(crate) struct SearchMemoriesBody {
    /// 检索词。
    pub query: String,
    /// 检索模式：`tool`（默认，宽松 Top-K）或 `preinject`（首轮严格门控预览）。
    #[serde(default = "default_search_mode")]
    pub mode: String,
    /// 最多返回条数（仅 `tool` 模式生效，范围 1..=20，默认 5）。
    #[serde(default)]
    pub limit: Option<usize>,
}

fn default_search_mode() -> String {
    "tool".to_owned()
}

/// `POST /v1/memories/search`：暴露两阶段记忆检索（宽松 Top-K 与首轮严格门控预览）。
pub(crate) async fn search_memories(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Json(body): Json<SearchMemoriesBody>,
) -> Response {
    let query = body.query.trim().to_owned();
    if query.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_request", "message": "检索词 query 不能为空" })),
        )
            .into_response();
    }
    let mode = body.mode.trim().to_ascii_lowercase();
    let limit = body
        .limit
        .unwrap_or(rein_agent_core::memory_select::TOOL_DEFAULT_LIMIT)
        .clamp(1, rein_agent_core::memory_select::TOOL_MAX_LIMIT);
    let task_state = Arc::clone(&state);
    let query_clone = query.clone();
    let mode_clone = mode.clone();
    let hits = match tokio::task::spawn_blocking(move || {
        if mode_clone == "preinject" {
            task_state.memory_preinject(account_id, &query_clone)
        } else {
            task_state.memory_search_relaxed(account_id, &query_clone, limit)
        }
    })
    .await
    {
        Ok(hits) => hits,
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "internal", "message": format!("记忆检索中断：{error}") })),
            )
                .into_response();
        }
    };
    let recall_block = if mode == "preinject" {
        rein_agent_core::render_recall_block(&hits)
    } else {
        None
    };
    let results: Vec<serde_json::Value> = hits
        .into_iter()
        .map(|item| {
            json!({
                "memory_id": item.memory_id,
                "content": item.content,
                "score": (item.score * 10_000.0).round() / 10_000.0,
            })
        })
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "query": query,
            "mode": if mode == "preinject" { "preinject" } else { "tool" },
            "count": results.len(),
            "results": results,
            "recall_block": recall_block,
        })),
    )
        .into_response()
}

/// `GET /v1/memories/embedding`：获取记忆向量模型状态快照。
pub(crate) async fn get_embedding_status(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let status = state.memory_embedding_status(account_id);
    (StatusCode::OK, Json(status)).into_response()
}

/// `PUT /v1/memories/embedding` 请求体。
#[derive(Debug, serde::Deserialize)]
pub(crate) struct SaveEmbeddingConfigBody {
    #[serde(default = "default_local_source")]
    pub source: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

fn default_local_source() -> String {
    "local".to_owned()
}

/// `PUT /v1/memories/embedding`：切换本地内置模型或远程 `/embeddings` 模型配置。
pub(crate) async fn save_embedding_config(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Json(body): Json<SaveEmbeddingConfigBody>,
) -> Response {
    let draft = rein_model_openai::StoredEmbeddingConfig {
        source: body.source,
        provider_id: body.provider_id,
        model: body.model,
    };
    match state.save_memory_embedding_config(&draft) {
        Ok(_saved) => {
            let status = state.memory_embedding_status(account_id);
            (StatusCode::OK, Json(status)).into_response()
        }
        Err(reason) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_request", "message": reason })),
        )
            .into_response(),
    }
}

/// `POST /v1/memories/embedding/load`：显式下载（如未缓存）并加载本地 `multilingual-e5-small`。
pub(crate) async fn load_local_embedding(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let task_state = Arc::clone(&state);
    let res = tokio::task::spawn_blocking(move || task_state.load_local_memory_embedding()).await;
    match res {
        Ok(Ok(())) => {
            let status = state.memory_embedding_status(account_id);
            (StatusCode::OK, Json(status)).into_response()
        }
        Ok(Err(reason)) => {
            let status = state.memory_embedding_status(account_id);
            (
                StatusCode::BAD_GATEWAY,
                Json(json!({
                    "error": "embedding_load_failed",
                    "message": reason,
                    "status": status,
                })),
            )
                .into_response()
        }
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "internal", "message": format!("加载任务中断：{error}") })),
        )
            .into_response(),
    }
}

/// `POST /v1/memories/embedding/import` 请求体。
#[derive(Debug, serde::Deserialize)]
pub(crate) struct ImportEmbeddingBody {
    /// 本地 `.zip` 压缩包或模型目录路径。
    pub path: String,
}

/// `POST /v1/memories/embedding/import`：离线导入本地向量模型文件。
pub(crate) async fn import_local_embedding(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Json(body): Json<ImportEmbeddingBody>,
) -> Response {
    let trimmed = body.path.trim().to_owned();
    if trimmed.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_request", "message": "请填写模型压缩包或目录路径" })),
        )
            .into_response();
    }
    let task_state = Arc::clone(&state);
    let res = tokio::task::spawn_blocking(move || {
        task_state.import_local_memory_embedding(std::path::Path::new(&trimmed))
    })
    .await;
    match res {
        Ok(Ok(files)) => {
            let status = state.memory_embedding_status(account_id);
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "files": files,
                    "status": status,
                })),
            )
                .into_response()
        }
        Ok(Err(reason)) => (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_request", "message": reason })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "internal", "message": format!("导入任务中断：{error}") })),
        )
            .into_response(),
    }
}

/// `POST /v1/memories/embedding/test` 请求体。
#[derive(Debug, serde::Deserialize)]
pub(crate) struct TestEmbeddingBody {
    #[serde(default = "default_local_source")]
    pub source: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

/// `POST /v1/memories/embedding/test`：测试词嵌入接口或本地模型是否可用。
pub(crate) async fn test_embedding(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id: _ }: AccountAuth,
    Json(body): Json<TestEmbeddingBody>,
) -> Response {
    let task_state = Arc::clone(&state);
    let res = tokio::task::spawn_blocking(move || {
        task_state.test_memory_embedding(
            &body.source,
            body.provider_id.as_deref(),
            body.model.as_deref(),
        )
    })
    .await;
    match res {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "ok": false,
                "message": format!("测试任务中断：{error}"),
                "latency_ms": 0,
                "dim": null,
            })),
        )
            .into_response(),
    }
}

/// `POST /v1/memories/embedding/rebuild`：清空并重建当前账号记忆的向量缓存。
pub(crate) async fn rebuild_embeddings(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let task_state = Arc::clone(&state);
    let res =
        tokio::task::spawn_blocking(move || task_state.rebuild_memory_embeddings(account_id)).await;
    match res {
        Ok(Ok(count)) => {
            let status = state.memory_embedding_status(account_id);
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "rebuilt": count,
                    "status": status,
                })),
            )
                .into_response()
        }
        Ok(Err(reason)) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": "rebuild_failed", "message": reason })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "internal", "message": format!("重建任务中断：{error}") })),
        )
            .into_response(),
    }
}

//! 模型服务商的查询、编辑与连通性测试。
//!
//! # 为什么这块要做成接口而不是"改 .env 重启"
//!
//! 用来回答用户三个问题（见 `docs/design/model-provider-onboarding.md`）：
//!
//! 1. 我填的东西生效了吗？ → `GET /v1/providers`（含 `config_path`：配置存在哪）
//! 2. 我能用哪些模型？     → 同上，每个模型带能力与上下文
//! 3. 为什么我选的没生效？ → `warnings` + `requested_missing` + `POST /v1/providers/test`
//!
//! # 一致性
//!
//! 所有写操作都走 `ProviderRegistry::upsert / remove / set_active_model`，它们**先落盘
//! 再重新装载**返回。所以接口返回的永远是"磁盘上真实存在的状态"，不是"我以为写进去的"。

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_model_openai::{JsonFileStore, Provider, ProviderRegistry, SecretStore, StoredProvider};
use serde::Deserialize;
use serde_json::json;

use crate::AppState;

fn store() -> JsonFileStore {
    JsonFileStore::from_env()
}

/// 装载注册表（环境变量 + 配置文件）。
fn load_registry() -> Result<ProviderRegistry, String> {
    ProviderRegistry::load(&store())
}

/// 把注册表渲染成界面要的形状。
///
/// `api_key` 只出现打码形态；`config_path` 告诉用户"配置到底存在哪个文件"——
/// 少了这一条，用户在文件系统里找不到它就只能猜。
fn registry_view(registry: &ProviderRegistry) -> serde_json::Value {
    let providers: Vec<serde_json::Value> =
        registry.providers().iter().map(provider_view).collect();

    let active = registry.resolve_active();
    let active_view = active.provider.map(|provider| {
        json!({
            "provider": provider.id,
            "model": active.model.map(|model| model.id.clone()),
            "requested_missing": active.requested_missing,
        })
    });

    json!({
        "configured": !registry.is_empty(),
        "providers": providers,
        "active": active_view,
        "warnings": registry.warnings(),
        "config_path": store().location(),
    })
}

fn provider_view(provider: &Provider) -> serde_json::Value {
    let models: Vec<serde_json::Value> = provider
        .models
        .iter()
        .map(|model| {
            json!({
                "id": model.id,
                "display_name": model.display_name,
                "deployment": model.deployment,
                "max_tokens": model.max_tokens,
                "supports_tools": model.supports_tools(),
                "capabilities": model
                    .capabilities
                    .iter()
                    .map(|capability| capability.as_str())
                    .collect::<Vec<_>>(),
            })
        })
        .collect();
    json!({
        "id": provider.id,
        "name": provider.name,
        "base_url": provider.base_url,
        "enabled": provider.enabled,
        "has_key": provider.has_key(),
        "api_key": provider.masked_key(),
        "models": models,
    })
}

/// `GET /v1/providers`
pub(crate) async fn list_providers(State(_state): State<Arc<AppState>>) -> Response {
    match load_registry() {
        Ok(registry) => (StatusCode::OK, Json(registry_view(&registry))).into_response(),
        Err(reason) => (
            StatusCode::OK,
            Json(json!({
                "configured": false,
                "providers": [],
                "active": null,
                "warnings": [reason],
                "config_path": store().location(),
            })),
        )
            .into_response(),
    }
}

/// `POST /v1/providers` 的请求体。
#[derive(Debug, Deserialize)]
pub(crate) struct UpsertProviderBody {
    /// 标识（小写字母/数字/`-`/`_`）。
    pub id: String,
    /// 显示名，缺省等于 `id`。
    #[serde(default)]
    pub name: String,
    /// API 基址（到 `/v1` 这一层）。
    pub base_url: String,
    /// 密钥。**留空表示不改动已有的那把**——界面回填时不会显示明文。
    #[serde(default)]
    pub api_key: String,
    /// 模型列表语法。
    #[serde(default)]
    pub model_list: String,
    /// 是否启用，缺省启用。
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// `POST /v1/providers`：新增或更新一个服务商。
///
/// 校验失败返回 400 且**点名是哪一项**（准则 B）。成功返回 200 + 完整视图，
/// 界面据此重绘，不需要再查一次。
pub(crate) async fn upsert_provider(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<UpsertProviderBody>,
) -> Response {
    let draft = StoredProvider {
        id: body.id,
        name: body.name,
        base_url: body.base_url,
        api_key: body.api_key,
        model_list: body.model_list,
        enabled: body.enabled,
    };
    match ProviderRegistry::upsert(&store(), draft) {
        Ok(registry) => (StatusCode::OK, Json(registry_view(&registry))).into_response(),
        Err(reason) => bad_request(&reason),
    }
}

/// `DELETE /v1/providers/{id}`
pub(crate) async fn delete_provider(
    State(_state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match ProviderRegistry::remove(&store(), &id) {
        Ok(_removed) => match load_registry() {
            Ok(registry) => (StatusCode::OK, Json(registry_view(&registry))).into_response(),
            Err(reason) => bad_request(&reason),
        },
        Err(reason) => bad_request(&reason),
    }
}

/// `POST /v1/providers/active` 的请求体。
#[derive(Debug, Deserialize)]
pub(crate) struct SetActiveBody {
    /// 模型 ID；空串表示交给默认选择。
    #[serde(default)]
    pub model: String,
}

/// `POST /v1/providers/active`：切换当前使用的模型。
pub(crate) async fn set_active_model(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<SetActiveBody>,
) -> Response {
    match ProviderRegistry::set_active_model(&store(), &body.model) {
        Ok(()) => match load_registry() {
            Ok(registry) => (StatusCode::OK, Json(registry_view(&registry))).into_response(),
            Err(reason) => bad_request(&reason),
        },
        Err(reason) => bad_request(&reason),
    }
}

/// `POST /v1/providers/test` 的请求体。
#[derive(Debug, Deserialize)]
pub(crate) struct TestProviderBody {
    /// 要测试的服务商标识。
    pub id: String,
}

/// `POST /v1/providers/test`：打一次 `{base}/models`，把结果原样告诉用户。
///
/// 为什么测 `/models` 而不是发一句对话：前者便宜、无副作用，而且能顺带列出
/// "这个密钥到底看得到哪些模型"——这正是用户最想知道的事。
///
/// 失败时**不吞掉上游的原文**：`401 invalid api key` 这种信息比"连接失败"有用一百倍。
pub(crate) async fn test_provider(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<TestProviderBody>,
) -> Response {
    let registry = match load_registry() {
        Ok(registry) => registry,
        Err(reason) => return bad_request(&reason),
    };
    let Some(provider) = registry.providers().iter().find(|item| item.id == body.id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "ok": false,
                "message": format!("没有标识为 `{}` 的服务商", body.id),
            })),
        )
            .into_response();
    };
    if !provider.has_key() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "message": "还没有填 API Key：请先填写密钥再测试",
            })),
        )
            .into_response();
    }

    // 网关私有关键头由模型层自己决定（它知道哪些域名需要什么），这里只传地址与钥匙。
    let headers = if provider.base_url.contains("opencode.ai") {
        let session = std::env::var("REIN_AI_SESSION")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("rein-{}", std::process::id()));
        vec![("x-opencode-session".to_owned(), session)]
    } else {
        Vec::new()
    };
    let outcome = rein_model_openai::ping_provider(&provider.base_url, &provider.api_key, &headers);

    (
        StatusCode::OK,
        Json(json!({
            "ok": outcome.ok,
            "status": outcome.status,
            "model_count": outcome.model_count,
            "message": outcome.message,
        })),
    )
        .into_response()
}

/// 400：把校验/IO 错误原文回给界面，并标成请求错误。
fn bad_request(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "error": "invalid_request", "message": message })),
    )
        .into_response()
}

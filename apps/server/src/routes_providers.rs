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

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_model_openai::{
    JsonFileStore, PROVIDER_PRESETS, Provider, ProviderRegistry, SecretStore,
    StoredChatProcessSettings, StoredHeader, StoredModelSetting, StoredProvider,
    allows_keyless_base_url,
};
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
        "presets": PROVIDER_PRESETS,
    })
}

fn model_view(
    provider: &Provider,
    model: &rein_model_openai::model_list::ModelSpec,
) -> serde_json::Value {
    let mut value = json!({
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
    });
    if let Some(setting) = provider.model_setting(&model.id)
        && let Some(obj) = value.as_object_mut()
    {
        obj.insert("enabled".to_owned(), json!(setting.enabled));
        obj.insert(
            "supports_reasoning".to_owned(),
            json!(setting.supports_reasoning),
        );
        obj.insert(
            "reasoning_dialect".to_owned(),
            json!(setting.reasoning_dialect),
        );
        obj.insert(
            "reasoning_effort".to_owned(),
            json!(setting.reasoning_effort),
        );
        obj.insert(
            "reasoning_levels".to_owned(),
            json!(setting.reasoning_levels),
        );
        obj.insert(
            "reasoning_param_name".to_owned(),
            json!(setting.reasoning_param_name),
        );
        obj.insert("input_types".to_owned(), json!(setting.input_types));
        obj.insert(
            "context_window".to_owned(),
            json!(
                setting
                    .context_window
                    .or(model.max_tokens)
                    .or(provider.context_window)
            ),
        );
        obj.insert(
            "max_output_tokens".to_owned(),
            json!(setting.max_output_tokens.or(setting.max_tokens)),
        );
        obj.insert(
            "temperature".to_owned(),
            json!(setting.temperature.or(provider.temperature)),
        );
    }
    value
}

fn preset_id_of(provider: &Provider) -> String {
    if let Some(explicit) = provider.preset_id.as_deref()
        && !explicit.trim().is_empty()
    {
        return explicit.to_owned();
    }
    let normalized = provider
        .base_url
        .trim()
        .trim_end_matches('/')
        .to_lowercase();
    PROVIDER_PRESETS
        .iter()
        .find(|preset| {
            preset.id != "custom"
                && preset.base_url.trim_end_matches('/').to_lowercase() == normalized
        })
        .map_or_else(|| "custom".to_owned(), |preset| preset.id.to_owned())
}

fn provider_view(provider: &Provider) -> serde_json::Value {
    let models: Vec<serde_json::Value> = provider
        .models
        .iter()
        .map(|model| model_view(provider, model))
        .collect();
    let custom_headers: Vec<serde_json::Value> = provider
        .custom_headers
        .iter()
        .map(|header| {
            json!({
                "key": header.key,
                "value": header.value,
                "enabled": header.enabled,
            })
        })
        .collect();
    json!({
        "id": provider.id,
        "name": provider.name,
        "base_url": provider.base_url,
        "enabled": provider.enabled,
        "is_local": provider.is_local(),
        "has_key": provider.has_key(),
        "api_key": provider.masked_key(),
        "api_format": provider.api_format.as_str(),
        "reasoning_dialect": provider.reasoning_dialect,
        "reasoning_effort": provider.reasoning_effort,
        "custom_headers": custom_headers,
        "preset_id": preset_id_of(provider),
        "context_window": provider.context_window.unwrap_or(65536),
        "max_tokens": provider.max_tokens,
        "temperature": provider.temperature.unwrap_or(0.7),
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
                "presets": PROVIDER_PRESETS,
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
    /// API 协议格式（`chat` 或 `responses`）。
    #[serde(default = "default_api_format")]
    pub api_format: String,
    /// 推理参数方言（`none` / `openai` / `deepseek` / `anthropic` / `gemini`）。
    #[serde(default = "default_reasoning_dialect")]
    pub reasoning_dialect: String,
    /// 推理档位（`off` / `minimal` / `low` / `medium` / `high` / `xhigh`）。
    #[serde(default = "default_reasoning_effort")]
    pub reasoning_effort: String,
    /// 自定义固定请求头。
    #[serde(default)]
    pub custom_headers: Vec<StoredHeader>,
    /// 供应商预设 id。
    #[serde(default)]
    pub preset_id: Option<String>,
    /// 供应商级默认上下文窗口。
    #[serde(default)]
    pub context_window: Option<u32>,
    /// 供应商级默认最大输出 token。
    #[serde(default)]
    pub max_tokens: Option<u32>,
    /// 供应商级默认采样温度。
    #[serde(default)]
    pub temperature: Option<f64>,
    /// 模型级覆盖设置（缺省不传表示保持原值）。
    #[serde(default)]
    pub model_settings: Option<BTreeMap<String, StoredModelSetting>>,
}

fn default_true() -> bool {
    true
}

fn default_api_format() -> String {
    "chat".to_owned()
}

fn default_reasoning_dialect() -> String {
    "none".to_owned()
}

fn default_reasoning_effort() -> String {
    "off".to_owned()
}

/// `POST /v1/providers`：新增或更新一个服务商。
///
/// 校验失败返回 400 且**点名是哪一项**（准则 B）。成功返回 200 + 完整视图，
/// 界面据此重绘，不需要再查一次。
pub(crate) async fn upsert_provider(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<UpsertProviderBody>,
) -> Response {
    // 未传的新字段保持已保存的值（旧客户端只改 base URL/密钥时不会把模型设置清空）。
    let existing = store().load().ok().flatten().and_then(|config| {
        config
            .providers
            .into_iter()
            .find(|item| item.id == body.id.trim().to_ascii_lowercase())
    });
    let draft = StoredProvider {
        id: body.id,
        name: body.name,
        base_url: body.base_url,
        api_key: body.api_key,
        model_list: body.model_list,
        enabled: body.enabled,
        api_format: body.api_format,
        reasoning_dialect: body.reasoning_dialect,
        reasoning_effort: body.reasoning_effort,
        custom_headers: body.custom_headers,
        preset_id: body
            .preset_id
            .or_else(|| existing.as_ref().and_then(|row| row.preset_id.clone())),
        context_window: body
            .context_window
            .or_else(|| existing.as_ref().and_then(|row| row.context_window)),
        max_tokens: body
            .max_tokens
            .or_else(|| existing.as_ref().and_then(|row| row.max_tokens)),
        temperature: body
            .temperature
            .or_else(|| existing.as_ref().and_then(|row| row.temperature)),
        model_settings: body.model_settings.unwrap_or_else(|| {
            existing
                .as_ref()
                .map(|row| row.model_settings.clone())
                .unwrap_or_default()
        }),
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
    /// 可选：显式指定当前服务商标识。
    #[serde(default)]
    pub provider: Option<String>,
    /// 模型 ID；空串表示交给默认选择。
    #[serde(default)]
    pub model: String,
}

/// `POST /v1/providers/active`：切换当前使用的模型。
pub(crate) async fn set_active_model(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<SetActiveBody>,
) -> Response {
    match ProviderRegistry::set_active_model_for(&store(), body.provider.as_deref(), &body.model) {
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
    if !provider.has_key() && !provider.is_local() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "message": "还没有填 API Key：请先填写密钥再测试（本机/局域网 Ollama、vLLM、LM Studio 可免密测试）",
            })),
        )
            .into_response();
    }

    let base_url = provider.base_url.clone();
    let api_key = provider.api_key.clone();
    let headers = provider.merged_headers();
    let outcome = match tokio::task::spawn_blocking(move || {
        rein_model_openai::ping_provider(&base_url, &api_key, &headers)
    })
    .await
    {
        Ok(outcome) => outcome,
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "ok": false,
                    "status": 0,
                    "model_count": 0,
                    "message": format!("连通性探测任务中断：{error}"),
                })),
            )
                .into_response();
        }
    };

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

/// `POST /v1/providers/models` 请求体：支持已有服务商 ID 或表单草稿地址。
#[derive(Debug, Deserialize)]
pub(crate) struct FetchModelsBody {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub custom_headers: Vec<StoredHeader>,
}

/// `POST /v1/providers/models`：从上游 `GET {base}/models` 拉取可用模型清单。
///
/// 兼容云端（OpenAI / DeepSeek / 硅基流动等）与本地（Ollama / LM Studio / vLLM 免密）。
pub(crate) async fn fetch_provider_models(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<FetchModelsBody>,
) -> Response {
    let saved_provider = body.id.as_deref().and_then(|id| {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return None;
        }
        load_registry().ok().and_then(|registry| {
            registry
                .providers()
                .iter()
                .find(|p| p.id == trimmed)
                .cloned()
        })
    });

    let base_url = body
        .base_url
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| saved_provider.as_ref().map(|p| p.base_url.clone()));
    let Some(base_url) = base_url else {
        return bad_request("缺少 base_url 或有效的服务商 id");
    };

    let api_key = body
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| saved_provider.as_ref().map(|p| p.api_key.clone()))
        .unwrap_or_default();

    if api_key.is_empty() && !allows_keyless_base_url(&base_url) {
        return bad_request("云端服务商拉取模型前请先填写 API Key（本机/局域网模型可免密）");
    }

    let mut headers = saved_provider
        .as_ref()
        .map(Provider::merged_headers)
        .unwrap_or_default();
    if base_url.contains("opencode.ai")
        && !headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case("x-opencode-session"))
    {
        let session = std::env::var("REIN_AI_SESSION")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| format!("rein-{}", std::process::id()));
        headers.push(("x-opencode-session".to_owned(), session));
    }
    for header in body.custom_headers {
        if !header.enabled {
            continue;
        }
        let key = header.key.trim().to_owned();
        if key.is_empty() {
            continue;
        }
        if let Some(pos) = headers
            .iter()
            .position(|(k, _)| k.eq_ignore_ascii_case(&key))
        {
            headers[pos].1 = header.value;
        } else {
            headers.push((key, header.value));
        }
    }

    let result = tokio::task::spawn_blocking(move || {
        rein_model_openai::list_remote_models(&base_url, &api_key, &headers)
    })
    .await;

    match result {
        Ok(Ok(models)) => {
            let items: Vec<serde_json::Value> = models
                .into_iter()
                .map(|m| {
                    json!({
                        "id": m.id,
                        "context_window": m.context_window,
                        "supports_tools": m.supports_tools,
                    })
                })
                .collect();
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "count": items.len(),
                    "models": items,
                })),
            )
                .into_response()
        }
        Ok(Err(reason)) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "ok": false,
                "message": reason,
                "models": [],
            })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "ok": false,
                "message": format!("拉取模型列表任务中断：{error}"),
                "models": [],
            })),
        )
            .into_response(),
    }
}

/// `POST /v1/providers/reveal` 请求体。
#[derive(Debug, Deserialize)]
pub(crate) struct RevealProviderKeyBody {
    pub id: String,
}

/// `POST /v1/providers/reveal`：仅在用户显式点击「显示 Key」时返回明文。
///
/// 这是明文密钥唯一的出口：不写日志、不进错误信息、不随列表批量返回。
pub(crate) async fn reveal_provider_key(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<RevealProviderKeyBody>,
) -> Response {
    let registry = match load_registry() {
        Ok(registry) => registry,
        Err(reason) => return bad_request(&reason),
    };
    let Some(provider) = registry
        .providers()
        .iter()
        .find(|item| item.id == body.id.trim())
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "not_found", "message": format!("没有标识为 `{}` 的服务商", body.id) })),
        )
            .into_response();
    };
    let key = provider.api_key.trim();
    let value = if key.is_empty() { None } else { Some(key) };
    (StatusCode::OK, Json(json!({ "api_key": value }))).into_response()
}

/// `GET /v1/ai/process-settings`：读取聊天过程配置（思考摘要策略 / 摘要模型 / 摘要行常驻）。
pub(crate) async fn get_process_settings(State(_state): State<Arc<AppState>>) -> Response {
    match ProviderRegistry::load_process_settings(&store()) {
        Ok(settings) => (StatusCode::OK, Json(settings)).into_response(),
        Err(reason) => bad_request(&reason),
    }
}

/// 区分「字段未传」与「显式传 null」：摘要模型切回「跟随聊天模型」时要能清空旧值。
fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// `PUT /v1/ai/process-settings` 请求体：未传字段保持原值，显式 `null` 表示清空。
#[derive(Debug, Deserialize)]
pub(crate) struct SaveProcessSettingsBody {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub summary_model_config_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub summary_model: Option<Option<String>>,
    #[serde(default)]
    pub thinking_summary_strategy: Option<String>,
    #[serde(default)]
    pub thinking_summary_interval_ms: Option<u64>,
    #[serde(default)]
    pub thinking_summary_window_ms: Option<u64>,
    #[serde(default)]
    pub min_summary_show_ms: Option<u64>,
    #[serde(default)]
    pub hide_summary_immediately_on_round_end: Option<bool>,
    #[serde(default)]
    pub keep_summary_bar_after_round_end: Option<bool>,
}

/// `PUT /v1/ai/process-settings`：合并并保存聊天过程配置。
pub(crate) async fn save_process_settings(
    State(_state): State<Arc<AppState>>,
    Json(body): Json<SaveProcessSettingsBody>,
) -> Response {
    let existing = match ProviderRegistry::load_process_settings(&store()) {
        Ok(settings) => settings,
        Err(reason) => return bad_request(&reason),
    };
    let merged = StoredChatProcessSettings {
        summary_model_config_id: body
            .summary_model_config_id
            .unwrap_or(existing.summary_model_config_id),
        summary_model: body.summary_model.unwrap_or(existing.summary_model),
        thinking_summary_strategy: body
            .thinking_summary_strategy
            .unwrap_or(existing.thinking_summary_strategy),
        thinking_summary_interval_ms: body
            .thinking_summary_interval_ms
            .unwrap_or(existing.thinking_summary_interval_ms),
        thinking_summary_window_ms: body
            .thinking_summary_window_ms
            .unwrap_or(existing.thinking_summary_window_ms),
        min_summary_show_ms: body
            .min_summary_show_ms
            .unwrap_or(existing.min_summary_show_ms),
        hide_summary_immediately_on_round_end: body
            .hide_summary_immediately_on_round_end
            .unwrap_or(existing.hide_summary_immediately_on_round_end),
        keep_summary_bar_after_round_end: body
            .keep_summary_bar_after_round_end
            .unwrap_or(existing.keep_summary_bar_after_round_end),
    };
    match ProviderRegistry::save_process_settings(&store(), merged) {
        Ok(settings) => (StatusCode::OK, Json(settings)).into_response(),
        Err(reason) => bad_request(&reason),
    }
}

/// 400：把校验/IO 错误原文回给界面，并标成请求错误。
fn bad_request(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "error": "invalid_request", "message": message })),
    )
        .into_response()
}

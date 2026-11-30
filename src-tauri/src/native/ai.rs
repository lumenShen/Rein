use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use chrono::{Duration, Local, Utc};
use rusqlite::types::ValueRef;
use rusqlite::{params, Connection, OptionalExtension, Params};
use serde_json::{json, Map, Value};

use crate::error::{ReinError, Result};
use crate::modules::ai::commands::{
    ai_parse_target_adjust, append_message_in_tx, chat_search_conn, usage_record_on,
};
use crate::modules::ai::agent::llm::{LlmMessage, LlmToolDef, OpenAiCompatBackend};
use crate::modules::ai::agent::models::ToolOutcome;
use crate::modules::ai::agent::turn::{NoHooks, RunContext, ToolExecutor, TurnInput, run_turn};
use crate::modules::ai::models::{AiChatMessageInput, AiUsageInput};
use crate::modules::ai::providers::{self as provider_registry, AiModelPrefs};
use crate::modules::kb::commands as kb_commands;
use crate::modules::kb::embed_models;
use crate::modules::kb::index;
use crate::modules::kb::listing;
use crate::modules::kb::search;
use crate::modules::kb::settings as kb_settings;
use crate::modules::kb::shard;
use crate::modules::kb::usage;
use crate::modules::kb::{assets, files, governance};
use crate::modules::nutrition::commands::daily_summary_on;
use crate::modules::nutrition::{ensure_found, load_profile, profile_targets};
use crate::modules::todo::commands::create_todo_on;
use crate::modules::voice::models::VoiceConfig;
use crate::state::AppState;

use super::NativeStore;

const ONLINE_SETTINGS_KEY: &str = "online_service_v1";
const ONLINE_CATALOG_KEY: &str = "online_service_catalog_v1";
const VOICE_CONFIG_KEY: &str = "voice_config";
const MODEL_PREFS_KEY: &str = "ai_model_prefs_v1";
const FOOD_DRAFTS_KEY: &str = "native_food_drafts_v1";

const WORKSPACE_GROUPS: &[(&str, &str, &[&str])] = &[
    ("about", "关于你", &["用户记忆"]),
    ("health", "健康", &["体测", "运动", "方案"]),
    ("life", "生活", &["日程", "饮食"]),
    ("voice", "语音笔记", &["语音"]),
    ("notes", "笔记与文档", &["笔记", "文档", "未分类数据"]),
    ("corner", "Rein 的角落", &["记忆", "对话", "附件"]),
];

const PROGRAM_ROOTS: &[(&str, &str, &str)] = &[
    (
        "system-prompt",
        "系统提示词",
        "角色与语气、工作区约定 · 只读",
    ),
    ("spec", "规范", "知识库规范 · 只读"),
    ("plans", "课程", "训练课程投影"),
    ("foods", "食物", "自建食物投影"),
    ("menus", "菜单", "方案菜单投影"),
    ("body", "体测", "身体测量投影"),
    ("workouts", "运动", "运动记录投影"),
    ("program", "方案", "健康方案投影"),
    ("todos", "日程", "日程投影"),
    ("meals", "饮食", "饮食记录投影"),
    ("chats", "对话", "聊天记录投影"),
    ("attachments", "附件", "对话与日程附件"),
    ("memories", "记忆", "长期记忆投影"),
];

const NAMESPACES: &[(&str, &str)] = &[
    ("系统提示词", "只读 · 每轮注入"),
    ("用户记忆", "长期设定与规范"),
    ("未分类数据", "收件箱 · 待归类"),
    ("笔记", "手写笔记"),
    ("文档", "上传文档全文"),
    ("语音", "语音纪要与本音"),
    ("视频", "视频与转写"),
    ("日程", "待办与安排"),
    ("附件", "图片·音频·文件"),
    ("对话", "会话转录"),
    ("运动", "训练记录"),
    ("课程", "训练课程"),
    ("饮食", "饮食记录"),
    ("体测", "体重身高"),
    ("食物", "自建食物"),
    ("方案", "健康方案"),
    ("菜单", "方案菜单"),
    ("记忆", "长期记忆"),
    ("规范", "系统规范"),
];

fn sql_value(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(value) => json!(value),
        ValueRef::Real(value) => serde_json::Number::from_f64(value)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ValueRef::Text(value) => json!(String::from_utf8_lossy(value).into_owned()),
        ValueRef::Blob(value) => json!(format!("{} bytes", value.len())),
    }
}

fn query_json(conn: &Connection, sql: &str, values: impl Params) -> Result<Vec<Value>> {
    let mut statement = conn.prepare(sql)?;
    let columns = statement
        .column_names()
        .into_iter()
        .map(str::to_string)
        .collect::<Vec<_>>();
    let rows = statement.query_map(values, |row| {
        let mut object = Map::new();
        for (index, column) in columns.iter().enumerate() {
            object.insert(column.clone(), sql_value(row.get_ref(index)?));
        }
        Ok(Value::Object(object))
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn query_one_json(conn: &Connection, sql: &str, values: impl Params) -> Result<Value> {
    query_json(conn, sql, values)?
        .into_iter()
        .next()
        .ok_or_else(|| ReinError::Message("查询没有返回记录".into()))
}

fn meta_json(conn: &Connection, key: &str) -> Option<Value> {
    crate::db::meta_get(conn, key).and_then(|raw| serde_json::from_str(&raw).ok())
}

fn data_root(conn: &Connection) -> PathBuf {
    let mut statement = match conn.prepare("PRAGMA database_list") {
        Ok(statement) => statement,
        Err(_) => return std::env::temp_dir(),
    };
    let rows = statement.query_map([], |row| {
        Ok((row.get::<_, String>(1)?, row.get::<_, String>(2)?))
    });
    if let Ok(rows) = rows {
        for row in rows.flatten() {
            if row.0 == "main" && !row.1.is_empty() {
                return Path::new(&row.1)
                    .parent()
                    .map(Path::to_path_buf)
                    .unwrap_or_else(|| PathBuf::from("."));
            }
        }
    }
    std::env::temp_dir()
}

fn provider_nickname(provider: &str) -> String {
    if provider.is_empty() {
        return "手动添加".into();
    }
    provider_registry::adapter(provider)
        .map(|adapter| adapter.nickname.to_string())
        .unwrap_or_else(|| match provider {
            "rein-online" => "Rein 在线服务".into(),
            "openai-compatible" => "自定义".into(),
            "manual" => "手动添加".into(),
            other => other.into(),
        })
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "llm" => "对话",
        "vision" => "视觉",
        "asr" => "语音识别",
        "embedding" => "向量",
        "tts" => "语音合成",
        _ => "模型",
    }
}

fn source_label(source: &str) -> &'static str {
    match source {
        "todo" => "日程与附件",
        "todo_attachment" => "待办附件",
        "workout" => "运动记录",
        "plan" => "训练课程",
        "meal" => "饮食记录",
        "body_metric" => "体测数据",
        "food" => "自建食物",
        "program" => "健康方案",
        "program_meal" => "方案菜单",
        "voice_memo" => "语音纪要",
        "chat" => "对话",
        "chat_message" => "历史聊天",
        "chat_attachment" => "对话附件",
        "memory" => "长期记忆",
        "note" => "笔记",
        _ => "其他",
    }
}

fn memory_type_label(memory_type: &str) -> &'static str {
    match memory_type {
        "preference" => "偏好",
        "constraint" => "约束",
        "event" => "事件",
        "entity" => "实体",
        "profile" => "画像",
        "pattern" => "规律",
        _ => "记忆",
    }
}

fn mode_label(mode: &str) -> &'static str {
    match mode {
        "local" => "本地模型",
        "cloud" => "云端",
        _ => "关键词",
    }
}

fn human_bytes(bytes: i64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / 1073741824.0)
    } else if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / 1048576.0)
    } else if bytes >= 1024 {
        format!("{} KB", bytes / 1024)
    } else {
        format!("{bytes} B")
    }
}

fn bool_value(value: &Value) -> bool {
    value
        .as_bool()
        .unwrap_or_else(|| value.as_i64().unwrap_or(0) != 0)
}

fn string_value(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn i64_value(value: &Value, key: &str) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn load_models(conn: &Connection) -> Result<Vec<Value>> {
    query_json(
        conn,
        "SELECT id, name, provider, base_url, model_id AS modelId, is_default AS isDefault,
                vision, thinking, effort, image_max_edge AS imageMaxEdge, last_error AS lastError,
                source, service_base AS serviceBase, price_in AS priceIn, price_out AS priceOut,
                price_currency AS priceCurrency, traffic_per_gb AS trafficPerGb,
                CASE WHEN api_key <> '' THEN 1 ELSE 0 END AS hasApiKey,
                created_at AS createdAt, updated_at AS updatedAt
         FROM ai_models ORDER BY is_default DESC, id DESC",
        [],
    )
}

fn load_providers(conn: &Connection) -> Result<Vec<Value>> {
    let mut providers = query_json(
        conn,
        "SELECT id, adapter, name, base_url, api_style AS apiStyle, extra, last_error AS lastError,
                last_sync_at AS lastSyncAt, created_at AS createdAt, updated_at AS updatedAt,
                CASE WHEN api_key <> '' THEN 1 ELSE 0 END AS hasApiKey
         FROM ai_providers ORDER BY id ASC",
        [],
    )?;
    let models = query_json(
        conn,
        "SELECT provider_id AS providerId, model_id AS modelId, kind, origin, meta, fetched_at AS fetchedAt
         FROM ai_provider_models ORDER BY provider_id, kind, model_id",
        [],
    )?;
    for provider in &mut providers {
        let id = i64_value(provider, "id");
        let own = models
            .iter()
            .filter(|model| i64_value(model, "providerId") == id)
            .cloned()
            .collect::<Vec<_>>();
        let mut counts = BTreeMap::<String, i64>::new();
        for model in &own {
            *counts.entry(string_value(model, "kind")).or_default() += 1;
        }
        let summary = if own.is_empty() {
            "还没有目录：进去拉一次模型列表".to_string()
        } else {
            let mut entries = counts.into_iter().collect::<Vec<_>>();
            entries.sort_by(|a, b| b.1.cmp(&a.1));
            entries
                .into_iter()
                .map(|(kind, count)| format!("{count} {}", kind_label(&kind)))
                .collect::<Vec<_>>()
                .join(" · ")
        };
        let adapter_label = provider_registry::adapter(&string_value(provider, "adapter"))
            .map(|adapter| adapter.label)
            .unwrap_or("未知适配器");
        if let Some(object) = provider.as_object_mut() {
            object.insert("models".into(), json!(own));
            object.insert("summary".into(), json!(summary));
            object.insert("adapterLabel".into(), json!(adapter_label));
        }
    }
    Ok(providers)
}

fn load_prefs(conn: &Connection) -> AiModelPrefs {
    meta_json(conn, MODEL_PREFS_KEY)
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default()
}

fn redacted_voice(config: &VoiceConfig) -> Value {
    json!({
        "mode": config.mode,
        "hasAppKey": !config.app_key.trim().is_empty(),
        "hasAccessKey": !config.access_key.trim().is_empty(),
        "asrResourceId": config.asr_resource_id,
        "asrAdapter": config.asr_adapter,
        "asrBaseUrl": config.asr_base_url,
        "voiceName": config.voice_name,
        "speed": config.speed,
        "configured": config.configured(),
        "ttsConfigured": config.tts_configured(),
        "ttsStandalone": config.tts_standalone(),
    })
}

fn load_voice(conn: &Connection) -> Value {
    let config = crate::db::meta_get(conn, VOICE_CONFIG_KEY)
        .and_then(|raw| serde_json::from_str::<VoiceConfig>(&raw).ok())
        .unwrap_or_default();
    redacted_voice(&config)
}

fn online_status(catalog: Option<&Value>, has_key: bool) -> (&'static str, String) {
    if !has_key {
        return ("idle", "未配置服务密钥".into());
    }
    let Some(catalog) = catalog else {
        return ("idle", "待连接".into());
    };
    let status = string_value(catalog, "status");
    let count = catalog
        .get("models")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let text = match status.as_str() {
        "ready" if count > 0 => format!("已连接 · {count} 个模型可用"),
        "ready" => "已连接 · 服务端还没有可用模型".into(),
        "unauthorized" => "密钥无效".into(),
        "forbidden" => "密钥权限不足".into(),
        "not_configured" => "服务端还未配置模型".into(),
        "unreachable" => "无法连接服务".into(),
        _ => "连接异常".into(),
    };
    (if status == "ready" { "ok" } else { "warn" }, text)
}

fn online_account(catalog: Option<&Value>, has_key: bool) -> String {
    if !has_key {
        return "未配置服务密钥：填 rein_sk_… 之后才能取到可用模型".into();
    }
    let Some(catalog) = catalog else {
        return "还没连接：点「获取模型列表」看这个密钥能用什么".into();
    };
    if let Some(note) = catalog.get("clientNote").and_then(Value::as_str) {
        if !note.trim().is_empty() {
            return note.into();
        }
    }
    if let Some(status) = catalog.get("clientStatus").and_then(Value::as_str) {
        if !status.trim().is_empty() {
            return format!("账号状态：{status}");
        }
    }
    match string_value(catalog, "status").as_str() {
        "ready" => {
            let count = catalog
                .get("clientModels")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            if count > 0 {
                format!("本账号限用 {count} 个模型（其余模型不在白名单里）")
            } else {
                "本账号无限制：服务端下发的模型都可用".into()
            }
        }
        "unauthorized" => "密钥无效或已被撤销，需要服务端重新签发".into(),
        "forbidden" => "这个密钥没有可用模型（白名单为空）".into(),
        "not_configured" => "服务端暂无可用模型（后台还没配 provider）".into(),
        "unreachable" => "服务异常或网络不通：地址是否写错、服务是否在跑".into(),
        _ => "连接异常：看下方错误原文".into(),
    }
}

fn load_online(conn: &Connection) -> Value {
    let settings = meta_json(conn, ONLINE_SETTINGS_KEY).unwrap_or_else(|| json!({}));
    let catalog = meta_json(conn, ONLINE_CATALOG_KEY);
    let has_key = !string_value(&settings, "apiKey").trim().is_empty();
    let (tone, status_text) = online_status(catalog.as_ref(), has_key);
    json!({
        "baseUrl": settings.get("baseUrl").and_then(Value::as_str).unwrap_or(crate::modules::update::DEFAULT_SERVICE_BASE),
        "hasKey": has_key,
        "tone": tone,
        "statusText": status_text,
        "accountText": online_account(catalog.as_ref(), has_key),
        "catalog": catalog,
    })
}

fn load_ai_usage(conn: &Connection) -> Result<Value> {
    let rows = query_json(
        conn,
        "SELECT model_pk AS modelPk, model_name AS modelName, model_id AS modelId, source,
                COUNT(*) AS calls, COALESCE(SUM(prompt_tokens),0) AS promptTokens,
                COALESCE(SUM(completion_tokens),0) AS completionTokens,
                COALESCE(SUM(request_bytes),0) AS requestBytes,
                COALESCE(SUM(response_bytes),0) AS responseBytes,
                COALESCE(SUM(cost_model_nano),0) AS costModelNano,
                COALESCE(SUM(cost_traffic_nano),0) AS costTrafficNano,
                COALESCE(SUM(cost_total_nano),0) AS costTotalNano
         FROM ai_usage WHERE datetime(ts) >= datetime('now','-30 days')
         GROUP BY model_name, model_id, source ORDER BY costTotalNano DESC",
        [],
    )?;
    let mut total = json!({
        "calls": 0, "promptTokens": 0, "completionTokens": 0, "requestBytes": 0,
        "responseBytes": 0, "costModelNano": 0, "costTrafficNano": 0, "costTotalNano": 0
    });
    for row in &rows {
        for key in [
            "calls",
            "promptTokens",
            "completionTokens",
            "requestBytes",
            "responseBytes",
            "costModelNano",
            "costTrafficNano",
            "costTotalNano",
        ] {
            let sum = i64_value(&total, key) + i64_value(row, key);
            total[key] = json!(sum);
        }
    }
    Ok(json!({ "days": 30, "total": total, "byModel": rows }))
}

fn load_chats(conn: &Connection) -> Result<Vec<Value>> {
    query_json(
        conn,
        "SELECT id, title, created_at AS createdAt, updated_at AS updatedAt
         FROM ai_chats ORDER BY updated_at DESC, created_at DESC LIMIT 30",
        [],
    )
}

fn load_messages(conn: &Connection) -> Result<Vec<Value>> {
    query_json(
        conn,
        "SELECT id, chat_id AS chatId, seq, role, kind, text, payload, created_at AS createdAt,
                anchor_id AS anchorId, CASE WHEN image_base64 IS NOT NULL AND image_base64 <> '' THEN 1 ELSE 0 END AS hasImage
         FROM ai_chat_messages
         WHERE chat_id IN (SELECT id FROM ai_chats ORDER BY updated_at DESC LIMIT 8)
         ORDER BY chat_id, seq DESC LIMIT 600",
        [],
    )
    .map(|mut messages| {
        messages.reverse();
        messages
    })
}

fn load_embed_catalog(conn: &Connection, root: &Path) -> Value {
    let current = kb_settings::get(conn)
        .map(|settings| settings.local_model)
        .unwrap_or_else(|_| embed_models::DEFAULT_MODEL_ID.into());
    let models = embed_models::MODELS
        .iter()
        .map(|model| {
            let installed = embed_models::is_installed(root, model);
            json!({
                "id": model.id,
                "label": model.label,
                "dim": model.dim,
                "bytes": model.onnx_bytes + model.tokenizer_bytes,
                "note": model.note,
                "installed": installed,
                "current": model.id == current,
            })
        })
        .collect::<Vec<_>>();
    json!({ "models": models })
}

fn load_kb(conn: &Connection, root: &Path) -> Result<Value> {
    let settings = kb_settings::get(conn)?;
    let enabled = kb_settings::enabled_sources(conn)?;
    let (docs, chunks, vectors) = index::stats(conn)?;
    let pending: i64 = conn.query_row("SELECT COUNT(*) FROM kb_dirty", [], |row| row.get(0))?;
    let last_error = settings.last_error.clone();
    let embedder_ready = match settings.embedding_mode.as_str() {
        "keyword" => true,
        "local" => {
            embed_models::find(&settings.local_model)
                .map(|model| embed_models::is_installed(root, model))
                .unwrap_or(false)
                && last_error.is_none()
        }
        _ => last_error.is_none(),
    };
    let recent = search::browse(
        conn,
        &crate::modules::kb::models::KbQuery {
            query: String::new(),
            limit: Some(12),
            ..Default::default()
        },
        &enabled,
    )?;
    let roots = listing::list_dir(conn, "")?;
    let root_stats = listing::root_stats(conn)?;
    let catalog = load_embed_catalog(conn, root);
    let status = json!({
        "mode": settings.embedding_mode,
        "docs": docs,
        "chunks": chunks,
        "vectors": vectors,
        "pending": pending,
        "indexing": false,
        "progress": { "phase": "idle", "done": 0, "total": pending },
        "lastError": last_error,
        "embedderReady": embedder_ready,
        "vecModel": index::active_vec_model(conn)?,
        "enabledSources": enabled,
    });
    Ok(json!({
        "settings": settings,
        "status": status,
        "recent": recent,
        "roots": roots,
        "rootStats": root_stats,
        "embedCatalog": catalog,
        "namespaces": NAMESPACES.iter().map(|(name, hint)| json!({"name": name, "hint": hint})).collect::<Vec<_>>(),
    }))
}

fn load_memories(conn: &Connection) -> Result<Value> {
    let shards = shard::store::list_shards(conn, "all", None, 5000, 0)?;
    let stats = shard::commands::compute_stats(conn, false)?;
    let cognition = shard::inject::select(
        conn,
        None,
        None,
        None,
        shard::inject::INJECT_BUDGET_TOKENS,
        shard::inject::INJECT_MAX_SHARDS,
        false,
    )?;
    let duplicates = shard::retrieve::duplicate_pairs(
        conn,
        index::active_vec_model(conn)?.as_deref(),
        0.86,
        12,
    )?;
    let events = query_json(
        conn,
        "SELECT h.at, h.shard_id AS shardId, h.event, s.content, h.run_id AS runId, h.note
         FROM memory_shard_history h JOIN memory_shards s ON s.id = h.shard_id
         ORDER BY julianday(h.at) DESC, h.shard_id DESC, h.seq DESC LIMIT 12",
        [],
    )?
    .into_iter()
    .map(|mut event| {
        if let Some(content) = event.get("content").and_then(Value::as_str) {
            let short = content.chars().take(120).collect::<String>();
            event["content"] = json!(short);
        }
        event
    })
    .collect::<Vec<_>>();
    Ok(json!({
        "shards": shards,
        "stats": stats,
        "cognition": cognition,
        "duplicates": duplicates,
        "events": events,
    }))
}

fn load_health(conn: &Connection) -> Result<Value> {
    let rows = query_json(
        conn,
        "SELECT metric, day, value FROM health_metrics ORDER BY metric, day",
        [],
    )?;
    let mut series = Vec::<Value>::new();
    for row in rows {
        let metric = string_value(&row, "metric");
        let point = json!({ "day": row["day"], "value": row["value"] });
        match series.last_mut() {
            Some(last) if string_value(last, "metric") == metric => {
                last["latestDay"] = row["day"].clone();
                last["latestValue"] = row["value"].clone();
                if let Some(points) = last.get_mut("points").and_then(Value::as_array_mut) {
                    points.push(point);
                }
            }
            _ => series.push(json!({
                "metric": metric,
                "latestDay": row["day"],
                "latestValue": row["value"],
                "points": [point],
            })),
        }
    }
    Ok(json!(series))
}

fn load_folder_listings(conn: &Connection) -> Value {
    let mut sources = HashSet::new();
    for (_, _, roots) in WORKSPACE_GROUPS {
        for root in *roots {
            sources.insert((*root).to_string());
        }
    }
    let mut listings = Map::new();
    let mut errors = Vec::<Value>::new();
    let mut ordered = sources.into_iter().collect::<Vec<_>>();
    ordered.sort();
    for source in ordered {
        match listing::list_dir(conn, &source) {
            Ok(listing) => {
                listings.insert(source, serde_json::to_value(listing).unwrap_or(Value::Null));
            }
            Err(error) => errors.push(json!({ "source": source, "message": error.to_string() })),
        }
    }
    json!({ "listings": listings, "errors": errors })
}

fn build_roles(
    models: &[Value],
    prefs: &AiModelPrefs,
    voice: &Value,
    kb: &Value,
    catalog: &Value,
) -> Value {
    let main = models
        .iter()
        .find(|model| bool_value(&model["isDefault"]))
        .or_else(|| models.first());
    let vision_needed = main
        .map(|model| model["vision"] != json!(true))
        .unwrap_or(true);
    let bound_id = prefs
        .vision_ref
        .strip_prefix("model:")
        .and_then(|id| id.parse::<i64>().ok());
    let vision_bound = bound_id.and_then(|id| {
        models
            .iter()
            .find(|model| i64_value(model, "id") == id && model["vision"] == json!(true))
            .cloned()
    });
    let vision = if prefs.vision_ref == "off" {
        None
    } else {
        vision_bound.or_else(|| {
            models
                .iter()
                .find(|model| model["vision"] == json!(true))
                .cloned()
                .or_else(|| main.cloned())
        })
    };
    let asr_adapter = match string_value(voice, "asrAdapter").as_str() {
        "doubao" => "豆包",
        "bailian" | "qwen" => "百炼",
        _ => "自动识别",
    };
    let asr_model = string_value(voice, "asrResourceId");
    let asr_configured = bool_value(&voice["configured"]);
    let settings = &kb["settings"];
    let mode = string_value(settings, "embeddingMode");
    let local_model = string_value(settings, "localModel");
    let local = catalog
        .get("models")
        .and_then(Value::as_array)
        .and_then(|models| {
            models
                .iter()
                .find(|model| string_value(model, "id") == local_model)
        });
    let (embedding_value, embedding_sub, embedding_ok) = match mode.as_str() {
        "keyword" => (
            "关键词检索（未用向量模型）".to_string(),
            "知识库设置里当前是关键词模式".to_string(),
            true,
        ),
        "local" => (
            local
                .map(|model| string_value(model, "label"))
                .unwrap_or(local_model),
            format!(
                "本机运行 · {} 维{}",
                local.map(|model| i64_value(model, "dim")).unwrap_or(0),
                if local
                    .map(|model| bool_value(&model["installed"]))
                    .unwrap_or(false)
                {
                    ""
                } else {
                    " · 未下载"
                }
            ),
            local
                .map(|model| bool_value(&model["installed"]))
                .unwrap_or(false),
        ),
        _ => (
            settings
                .get("cloudModel")
                .and_then(Value::as_str)
                .filter(|model| !model.is_empty())
                .unwrap_or("云端向量（未选模型）")
                .to_string(),
            format!(
                "{} · {} 维",
                settings
                    .get("cloudBaseUrl")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                settings
                    .get("cloudDim")
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
            ),
            !string_value(settings, "cloudBaseUrl").is_empty()
                && !string_value(settings, "cloudModel").is_empty(),
        ),
    };
    let model_name = |model: Option<&Value>| {
        model
            .map(|model| string_value(model, "name"))
            .unwrap_or_else(|| "未配置".into())
    };
    let model_sub = |model: Option<&Value>| {
        model
            .map(|model| {
                format!(
                    "{} · {}",
                    provider_nickname(&string_value(model, "provider")),
                    string_value(model, "modelId")
                )
            })
            .unwrap_or_else(|| "点这里选一个对话模型".into())
    };
    json!({
        "main": main,
        "needsMainModel": main.is_none(),
        "slots": [
            {
                "role": "llm", "label": "主 LLM 模型", "value": model_name(main),
                "sub": model_sub(main), "ok": main.is_some(), "interactive": true
            },
            {
                "role": "vision", "label": "多模态 LLM（备选）",
                "value": if vision_needed { model_name(vision.as_ref()) } else { "无需另配".into() },
                "sub": if vision_needed { model_sub(vision.as_ref()) } else { "主模型已具备视觉能力，拍照识别直接用它".into() },
                "ok": !vision_needed || vision.is_some(), "interactive": vision_needed,
                "lockedNote": if vision_needed { Value::Null } else { json!("主模型已具备视觉能力") }
            },
            {
                "role": "asr", "label": "ASR 语音识别模型",
                "value": if asr_model.is_empty() { "未配置".into() } else { asr_model.clone() },
                "sub": if asr_model.is_empty() { "语音对话与纪要转写用，先在提供商里启用识别模型".into() } else { format!("{asr_adapter} 适配器{}", if asr_configured { "" } else { " · 缺凭据" }) },
                "ok": asr_configured, "interactive": true,
                "warn": if asr_adapter == "百炼" { Value::String("识别走百炼：朗读需另配豆包凭据（语音服务里填）".into()) } else { Value::Null }
            },
            {
                "role": "embedding", "label": "向量模型", "value": embedding_value,
                "sub": embedding_sub, "ok": embedding_ok, "interactive": true
            }
        ]
    })
}

pub(crate) fn load(state: &AppState, date: &str) -> Result<serde_json::Value> {
    let conn = state.db.lock();
    let root = data_root(&conn);
    let models = load_models(&conn)?;
    let providers = load_providers(&conn)?;
    let prefs = load_prefs(&conn);
    let voice = load_voice(&conn);
    let online = load_online(&conn);
    let ai_usage = load_ai_usage(&conn)?;
    let chats = load_chats(&conn)?;
    let messages = load_messages(&conn)?;
    let memories = load_memories(&conn)?;
    let kb = load_kb(&conn, &root)?;
    let roles = build_roles(&models, &prefs, &voice, &kb, &kb["embedCatalog"]);
    let profile = ensure_found(load_profile(&conn))?;
    let today = daily_summary_on(&conn, date)?;
    let health = load_health(&conn)?;
    let folders = load_folder_listings(&conn);
    let root_listing = listing::list_dir(&conn, "")?;
    let root_stats = listing::root_stats(&conn)?;
    let space = serde_json::to_value(usage::report(&conn, &root, 100, 0)?)?;
    let drafts = meta_json(&conn, FOOD_DRAFTS_KEY).unwrap_or_else(|| json!([]));
    let voice_memos = query_json(
        &conn,
        "SELECT id, chat_id AS chatId, title, duration_ms AS durationMs, words, created_at AS createdAt
         FROM voice_memos ORDER BY created_at DESC LIMIT 20",
        [],
    )?;
    let program_roots = PROGRAM_ROOTS
        .iter()
        .map(|(id, root, hint)| json!({ "id": id, "root": root, "hint": hint }))
        .collect::<Vec<_>>();

    Ok(json!({
        "models": models,
        "providers": providers,
        "modelPrefs": prefs,
        "voice": voice,
        "online": online,
        "aiUsage": ai_usage,
        "roles": roles,
        "chats": chats,
        "messages": messages,
        "memories": memories,
        "kb": kb,
        "today": today,
        "profile": profile,
        "health": health,
        "folders": folders,
        "files": {
            "root": root_listing,
            "rootStats": root_stats,
            "recent": kb["recent"],
            "usage": space,
            "namespaces": kb["namespaces"],
        },
        "space": space,
        "large": { "files": space["largest"] },
        "me": {
            "memories": memories["shards"],
            "stats": memories["stats"],
            "cognition": memories["cognition"],
            "roots": root_stats,
            "health": health,
            "profile": profile,
        },
        "folder": folders,
        "program": { "root": root_listing, "rootStats": root_stats, "programRoots": program_roots },
        "drafts": drafts,
        "voiceMemos": voice_memos,
    }))
}

struct NativeAiModel {
    id: i64,
    name: String,
    provider: String,
    base_url: String,
    api_key: String,
    model_id: String,
    source: String,
    price_in: Option<f64>,
    price_out: Option<f64>,
}

fn load_default_model(conn: &Connection) -> Result<Option<NativeAiModel>> {
    let mut statement = conn.prepare(
        "SELECT id, name, provider, base_url, api_key, model_id, source, price_in, price_out
         FROM ai_models ORDER BY is_default DESC, id DESC LIMIT 1",
    )?;
    let model = statement
        .query_row([], |row| {
            Ok(NativeAiModel {
                id: row.get(0)?,
                name: row.get(1)?,
                provider: row.get(2)?,
                base_url: row.get(3)?,
                api_key: row.get(4)?,
                model_id: row.get(5)?,
                source: row.get(6)?,
                price_in: row.get(7)?,
                price_out: row.get(8)?,
            })
        })
        .optional()?;
    Ok(model)
}

fn load_chat_history(conn: &Connection, chat_id: &str) -> Result<Vec<LlmMessage>> {
    if chat_id.is_empty() {
        return Ok(Vec::new());
    }
    let rows = query_json(
        conn,
        "SELECT role, text FROM ai_chat_messages
         WHERE chat_id = ?1 AND role IN ('user', 'assistant') AND text IS NOT NULL
         ORDER BY seq DESC LIMIT 40",
        [chat_id],
    )?;
    let mut messages = rows
        .into_iter()
        .filter_map(|row| match (row["role"].as_str(), row["text"].as_str()) {
            (Some("user"), Some(text)) => Some(LlmMessage::user(text)),
            (Some("assistant"), Some(text)) => Some(LlmMessage::assistant(text)),
            _ => None,
        })
        .collect::<Vec<_>>();
    messages.reverse();
    Ok(messages)
}

fn native_system_prompt(conn: &Connection, date: &str) -> Result<String> {
    let summary = daily_summary_on(conn, date)?;
    let targets = profile_targets(conn)?;
    Ok(format!(
        "你是 Rein AI，Rein 健康生活应用的内置助手。用简体中文，语气自然亲切，直接给结论。\n当前日期：{date}。\n涉及饮食、待办、运动、记账或历史记录时，先调用工具查证，不要编造数字。写入操作前确认用户意图明确；模糊时先问清楚。\n今日营养与目标：{}",
        serde_json::to_string(&json!({ "summary": summary, "targets": targets }))?
    ))
}

struct NativeToolExecutor {
    store: Arc<NativeStore>,
    date: String,
}

#[async_trait]
impl ToolExecutor for NativeToolExecutor {
    async fn execute(&self, call_id: &str, name: &str, args: &Value) -> ToolOutcome {
        let _ = call_id;
        match self.store.native_ai_tool(name, args, &self.date) {
            Ok(value) => ToolOutcome::ok(value.to_string()),
            Err(error) => ToolOutcome::error(error.to_string()),
        }
    }
}

fn native_tool_defs() -> Vec<LlmToolDef> {
    [
        ("get_daily_summary", "查询指定日期的饮食摄入、目标与运动消耗。", json!({ "type": "object", "properties": { "date": { "type": "string" } } })),
        ("search_food", "搜索食物库，返回食物 ID 与每 100g 营养。", json!({ "type": "object", "properties": { "query": { "type": "string" }, "limit": { "type": "number" } }, "required": ["query"] })),
        ("log_meal", "记录一餐。先搜索食物确认 foodId，再写克重与餐次。", json!({ "type": "object", "properties": { "foodId": { "type": "number" }, "grams": { "type": "number" }, "mealType": { "type": "string", "enum": ["breakfast", "lunch", "dinner", "snack"] }, "date": { "type": "string" } }, "required": ["foodId", "grams", "mealType"] })),
        ("create_todo", "创建待办。", json!({ "type": "object", "properties": { "title": { "type": "string" }, "notes": { "type": "string" }, "date": { "type": "string" }, "startMin": { "type": "number" }, "durationMin": { "type": "number" }, "category": { "type": "string" }, "priority": { "type": "number" } }, "required": ["title"] })),
        ("create_ledger_entry", "记一笔收入或支出，金额单位为元。", json!({ "type": "object", "properties": { "kind": { "type": "string", "enum": ["expense", "income"] }, "category": { "type": "string" }, "amount": { "type": "number" }, "note": { "type": "string" }, "date": { "type": "string" } }, "required": ["kind", "category", "amount"] })),
        ("get_weekly_workouts", "查询本周运动记录。", json!({ "type": "object", "properties": { "date": { "type": "string" } } })),
        ("get_ledger_summary", "查询当月流水、预算与分类。", json!({ "type": "object", "properties": { "date": { "type": "string" } } })),
        ("list_todos", "查询今日与全部待办。", json!({ "type": "object", "properties": { "date": { "type": "string" } } })),
        ("search_history", "搜索全部历史聊天。", json!({ "type": "object", "properties": { "keyword": { "type": "string" }, "limit": { "type": "number" } }, "required": ["keyword"] })),
        ("write_note", "在知识库创建或更新 Markdown 笔记。", json!({ "type": "object", "properties": { "path": { "type": "string" }, "content": { "type": "string" } }, "required": ["path", "content"] })),
    ]
    .into_iter()
    .map(|(name, description, parameters)| LlmToolDef {
        name: name.to_string(),
        description: description.to_string(),
        parameters,
    })
    .collect()
}

fn required_string<'a>(args: &'a Value, key: &str) -> Result<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| ReinError::Message(format!("参数 {key} 缺失或为空")))
}

fn optional_string(args: &Value, key: &str) -> Result<Option<String>> {
    Ok(args
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string))
}

fn required_i64(args: &Value, key: &str) -> Result<i64> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| ReinError::Message(format!("参数 {key} 缺失或不是整数")))
}

fn optional_i64(args: &Value, key: &str) -> Result<Option<i64>> {
    Ok(args.get(key).and_then(Value::as_i64))
}

fn required_f64(args: &Value, key: &str) -> Result<f64> {
    args.get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| ReinError::Message(format!("参数 {key} 缺失或不是数字")))
}

impl NativeStore {
    pub fn native_chat(&self, chat_id: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let chat = query_one_json(
            &conn,
            "SELECT id, title, created_at AS createdAt, updated_at AS updatedAt FROM ai_chats WHERE id = ?1",
            [chat_id],
        )?;
        let messages = query_json(
            &conn,
            "SELECT id, chat_id AS chatId, seq, role, kind, text, payload, created_at AS createdAt,
                    anchor_id AS anchorId, CASE WHEN image_base64 IS NOT NULL AND image_base64 <> '' THEN 1 ELSE 0 END AS hasImage
             FROM ai_chat_messages WHERE chat_id = ?1 ORDER BY seq",
            [chat_id],
        )?;
        Ok(json!({ "chat": chat, "messages": messages }))
    }

    pub async fn native_send(&self, text: &str, chat_id: &str, date: &str) -> Result<Value> {
        let text = text.trim();
        if text.is_empty() {
            return Err(ReinError::Message("先写一句要记录或查询的内容".into()));
        }
        let loaded = {
            let conn = self.state.db.lock();
            match load_default_model(&conn)? {
                None => None,
                Some(model) => {
                    let history = load_chat_history(&conn, chat_id)?;
                    let system = native_system_prompt(&conn, date)?;
                    Some((model, history, system))
                }
            }
        };
        let Some((model, history, system)) = loaded else {
            return self.native_send_safe(text, chat_id, date);
        };

        let backend = OpenAiCompatBackend::new(
            model.base_url.clone(),
            model.api_key.clone(),
            model.model_id.clone(),
        );
        let executor: Arc<dyn ToolExecutor> = Arc::new(NativeToolExecutor {
            store: Arc::new(self.clone()),
            date: date.to_string(),
        });
        let context = Arc::new(Mutex::new(RunContext {
            system: Some(system.clone()),
            tools: native_tool_defs(),
            groups: Vec::new(),
        }));
        let (delta_tx, _delta_rx) = tokio::sync::mpsc::unbounded_channel();
        let result = run_turn(
            &backend,
            &executor,
            context,
            history,
            TurnInput {
                prompt: text.to_string(),
                images: Vec::new(),
                thinking_level: None,
                temperature: None,
                max_tokens: None,
            },
            delta_tx,
            &NoHooks,
        )
        .await?;
        let reply = result.content;
        let now = Utc::now().to_rfc3339();
        let chat_id = if chat_id.is_empty() {
            format!("native-{}", uuid::Uuid::new_v4())
        } else {
            chat_id.to_string()
        };
        let user_id = format!("native-u-{}", uuid::Uuid::new_v4());
        let assistant_id = format!("native-a-{}", uuid::Uuid::new_v4());
        let payload = json!({
            "modelId": model.model_id,
            "usage": result.usage,
            "tools": result.tools,
            "stopReason": result.stop_reason,
            "durationMs": result.duration_ms,
        });
        let cost_model_nano = match (model.price_in, model.price_out) {
            (Some(price_in), Some(price_out)) => result.usage.map_or(0, |usage| {
                ((usage.input as f64 * price_in + usage.output as f64 * price_out) / 1_000_000.0
                    * 1_000_000_000.0)
                    .round() as i64
            }),
            _ => 0,
        };
        let mut conn = self.state.db.lock();
        let tx = conn.transaction()?;
        append_message_in_tx(
            &tx,
            &chat_id,
            &AiChatMessageInput {
                id: user_id,
                role: "user".into(),
                kind: "text".into(),
                text: Some(text.to_string()),
                image_base64: None,
                mime: None,
                payload: None,
            },
            &now,
        )?;
        append_message_in_tx(
            &tx,
            &chat_id,
            &AiChatMessageInput {
                id: assistant_id.clone(),
                role: "assistant".into(),
                kind: "text".into(),
                text: Some(reply.clone()),
                image_base64: None,
                mime: None,
                payload: Some(payload.to_string()),
            },
            &now,
        )?;
        tx.execute(
            "INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
             ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
            params![chat_id, text.chars().take(16).collect::<String>(), now],
        )?;
        if let Some(usage) = result.usage {
            usage_record_on(
                &tx,
                &AiUsageInput {
                    chat_id: Some(chat_id.clone()),
                    model_pk: Some(model.id),
                    model_name: model.name.clone(),
                    model_id: model.model_id.clone(),
                    provider: model.provider.clone(),
                    source: model.source.clone(),
                    prompt_tokens: usage.input as i64,
                    completion_tokens: usage.output as i64,
                    request_bytes: (text.len() + system.len()) as i64,
                    response_bytes: reply.len() as i64,
                    cost_model_nano,
                    cost_traffic_nano: 0,
                    note: Some("native-gpui".into()),
                },
            )?;
        }
        tx.commit()?;
        Ok(json!({
            "chatId": chat_id,
            "message": {
                "id": assistant_id,
                "chatId": chat_id,
                "role": "assistant",
                "kind": "text",
                "text": reply,
                "payload": payload,
                "createdAt": now,
            }
        }))
    }

    pub(crate) fn native_ai_tool(&self, name: &str, args: &Value, date: &str) -> Result<Value> {
        match name {
            "get_daily_summary" => {
                let conn = self.state.db.lock();
                Ok(serde_json::to_value(daily_summary_on(&conn, date)?)?)
            }
            "search_food" => {
                let query = args.get("query").and_then(Value::as_str).unwrap_or("").trim();
                let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(15).clamp(1, 30);
                let pattern = format!("%{query}%");
                Ok(json!(query_json(
                    &self.state.db.lock(),
                    "SELECT id, name, category, kcal, protein, carb, fat, default_unit AS defaultUnit
                     FROM foods WHERE name LIKE ?1 ORDER BY is_custom DESC, name LIMIT ?2",
                    params![pattern, limit],
                )?))
            }
            "log_meal" => {
                let food_id = required_i64(args, "foodId")?;
                let grams = required_f64(args, "grams")?;
                if !grams.is_finite() || grams <= 0.0 {
                    return Err(ReinError::Message("克重必须大于 0".into()));
                }
                let meal_type = required_string(args, "mealType")?;
                if !["breakfast", "lunch", "dinner", "snack"].contains(&meal_type.as_str()) {
                    return Err(ReinError::Message("餐次无效".into()));
                }
                let date = optional_string(args, "date")?.unwrap_or_else(|| date.to_string());
                let conn = self.state.db.lock();
                let food_name: String = conn.query_row(
                    "SELECT name FROM foods WHERE id = ?1",
                    [food_id],
                    |row| row.get(0),
                ).map_err(|_| ReinError::Message(format!("食物不存在：{food_id}")))?;
                conn.execute(
                    "INSERT INTO meal_logs (food_id, date, meal_type, quantity_mode, grams, source, created_at)
                     VALUES (?1, ?2, ?3, 'grams', ?4, 'ai', ?5)",
                    params![food_id, date, meal_type, grams, Utc::now().to_rfc3339()],
                )?;
                Ok(json!({ "ok": true, "foodId": food_id, "foodName": food_name, "grams": grams, "date": date, "mealType": meal_type }))
            }
            "create_todo" => {
                let title = required_string(args, "title")?;
                let todo_date = optional_string(args, "date")?.unwrap_or_else(|| date.to_string());
                let conn = self.state.db.lock();
                let todo = create_todo_on(
                    &conn,
                    title,
                    optional_string(args, "notes")?,
                    Some(todo_date),
                    optional_i64(args, "startMin")?,
                    optional_i64(args, "durationMin")?,
                    optional_string(args, "category")?,
                    optional_i64(args, "priority")?,
                    None,
                    None,
                    None,
                )?;
                Ok(serde_json::to_value(todo)?)
            }
            "create_ledger_entry" => {
                let amount = required_f64(args, "amount")?;
                if !amount.is_finite() || amount <= 0.0 {
                    return Err(ReinError::Message("金额必须大于 0".into()));
                }
                let entry_date = optional_string(args, "date")?.unwrap_or_else(|| date.to_string());
                self.ledger_create(
                    required_string(args, "kind")?,
                    required_string(args, "category")?,
                    (amount * 100.0).round() as i64,
                    optional_string(args, "note")?,
                    entry_date,
                )
            }
            "get_weekly_workouts" => {
                let data = self.route_data("/sports", date)?;
                Ok(json!({ "weekWorkouts": data["weekWorkouts"], "weekStart": data["weekStart"], "weekEnd": data["weekEnd"] }))
            }
            "get_ledger_summary" => {
                let data = self.route_data("/ledger", date)?;
                Ok(json!({ "month": data["month"], "entries": data["entries"], "settings": data["settings"] }))
            }
            "list_todos" => {
                let data = self.route_data("/todos", date)?;
                Ok(json!({ "dayTodos": data["dayTodos"], "allTodos": data["allTodos"] }))
            }
            "search_history" => {
                let keyword = required_string(args, "keyword")?;
                let limit = optional_i64(args, "limit")?.unwrap_or(8).clamp(1, 20);
                let hits = chat_search_conn(&self.state.db.lock(), &keyword, Some(limit))?;
                Ok(json!(hits))
            }
            "write_note" => self.native_kb_write(
                &required_string(args, "path")?,
                &required_string(args, "content")?,
            ),
            _ => Err(ReinError::Message(format!("原生 AI 暂不支持工具 {name}"))),
        }
    }

    pub fn native_send_safe(&self, text: &str, chat_id: &str, date: &str) -> Result<Value> {
        let text = text.trim();
        if text.is_empty() {
            return Err(ReinError::Message("先写一句要记录或查询的内容".into()));
        }
        let mut conn = self.state.db.lock();
        let targets = profile_targets(&conn)?;
        let now = Utc::now().to_rfc3339();
        let chat_id = if chat_id.is_empty() {
            format!("native-{}", uuid::Uuid::new_v4())
        } else {
            chat_id.to_string()
        };

        let (kind, reply, payload) = if let Some(items) =
            parse_food_text(&conn, text)?.filter(|items| !items.is_empty())
        {
            let payload = json!({ "items": items, "source": "keyword" });
            (
                "food-parse",
                "已按本机食物库识别，确认餐次后写入。".to_string(),
                payload,
            )
        } else if let Some(keyword) = text.strip_prefix("搜一下我的历史记录") {
            let keyword = keyword
                .trim()
                .trim_start_matches(['：', ':', ' '])
                .to_string();
            let hits = chat_search_conn(&conn, &keyword, Some(12))?;
            let reply = if hits.is_empty() {
                "历史记录里没有命中。".to_string()
            } else {
                hits.iter()
                    .take(8)
                    .map(|hit| {
                        format!(
                            "· {}\n{}",
                            hit.chat_title,
                            hit.text.as_deref().unwrap_or("（无文字）")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            let payload = json!({ "hits": hits, "keyword": keyword });
            ("analysis", reply, payload)
        } else if text.contains("今天") && (text.contains("饮食") || text.contains("摄入")) {
            let summary = daily_summary_on(&conn, date)?;
            let reply = format!(
                "今日摄入 {} 大卡，目标 {} 大卡；蛋白质 {} / {} g，碳水 {} / {} g，脂肪 {} / {} g。运动消耗 {} 大卡。",
                summary.intake.kcal.round(),
                summary.targets.kcal.round(),
                summary.intake.protein.round(),
                summary.targets.protein.round(),
                summary.intake.carb.round(),
                summary.targets.carb.round(),
                summary.intake.fat.round(),
                summary.targets.fat.round(),
                summary.exercise_kcal.round()
            );
            (
                "analysis",
                reply,
                json!({ "summary": summary, "source": "daily-summary" }),
            )
        } else if text.contains("这周") && (text.contains("练") || text.contains("运动")) {
            let summary = weekly_workout_summary(&conn, date)?;
            let reply = summary["text"]
                .as_str()
                .unwrap_or("本周还没有运动记录。")
                .to_string();
            ("analysis", reply, summary)
        } else if let Some(note) = text.strip_prefix("帮我记一条笔记：") {
            let note = note.trim();
            if note.is_empty() {
                return Err(ReinError::Message("笔记内容不能为空".into()));
            }
            let path = format!("笔记/{}.md", Local::now().format("%Y%m%d-%H%M%S"));
            let id = files::write(&conn, &path, note)?;
            index::apply_one(&conn, "note", &id.to_string())?;
            (
                "analysis",
                format!("已创建 {path}"),
                json!({ "path": path, "fileId": id }),
            )
        } else {
            let proposal = ai_parse_target_adjust(text.to_string(), targets)?;
            if proposal.changes.is_empty() {
                return Err(unsupported_prompt());
            }
            let payload = serde_json::to_value(&proposal)?;
            ("analysis", proposal.reply, payload)
        };

        let tx = conn.transaction()?;
        let user_id = format!("native-u-{}", uuid::Uuid::new_v4());
        let assistant_id = format!("native-a-{}", uuid::Uuid::new_v4());
        append_message_in_tx(
            &tx,
            &chat_id,
            &AiChatMessageInput {
                id: user_id,
                role: "user".into(),
                kind: "text".into(),
                text: Some(text.to_string()),
                image_base64: None,
                mime: None,
                payload: None,
            },
            &now,
        )?;
        append_message_in_tx(
            &tx,
            &chat_id,
            &AiChatMessageInput {
                id: assistant_id.clone(),
                role: "assistant".into(),
                kind: kind.into(),
                text: Some(reply.clone()),
                image_base64: None,
                mime: None,
                payload: Some(serde_json::to_string(&payload)?),
            },
            &now,
        )?;
        tx.execute(
            "INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
             ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
            params![chat_id, text.chars().take(16).collect::<String>(), now],
        )?;
        tx.commit()?;
        Ok(json!({
            "chatId": chat_id,
            "message": {
                "id": assistant_id,
                "chatId": chat_id,
                "role": "assistant",
                "kind": kind,
                "text": reply,
                "payload": payload,
                "createdAt": now,
            }
        }))
    }

    pub fn native_commit_parse(
        &self,
        message_id: &str,
        meal_type: &str,
        date: &str,
    ) -> Result<Value> {
        if !["breakfast", "lunch", "dinner", "snack"].contains(&meal_type) {
            return Err(ReinError::Message("餐次无效".into()));
        }
        let mut conn = self.state.db.lock();
        let tx = conn.transaction()?;
        let payload: Option<String> = tx
            .query_row(
                "SELECT payload FROM ai_chat_messages WHERE id = ?1 AND kind = 'food-parse'",
                [message_id],
                |row| row.get(0),
            )
            .optional()?;
        let payload = payload.ok_or_else(|| ReinError::Message("食物解析卡不存在".into()))?;
        let mut value: Value = serde_json::from_str(&payload)?;
        let items = value
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| ReinError::Message("解析卡没有食物条目".into()))?;
        let mut written = 0;
        for item in items {
            let Some(food_id) = item.get("foodId").and_then(Value::as_i64) else {
                continue;
            };
            let grams = item.get("grams").and_then(Value::as_f64).unwrap_or(0.0);
            if grams <= 0.0 {
                continue;
            }
            tx.execute(
                "INSERT INTO meal_logs (food_id,date,meal_type,quantity_mode,grams,source,note,created_at)
                 VALUES (?1,?2,?3,'grams',?4,'ai',?5,?6)",
                params![food_id, date, meal_type, grams, "原生 AI 文字解析", Utc::now().to_rfc3339()],
            )?;
            written += 1;
        }
        if written == 0 {
            return Err(ReinError::Message("没有可写入的食物条目".into()));
        }
        if let Some(object) = value.as_object_mut() {
            object.insert("committed".into(), json!(true));
            object.insert("mealType".into(), json!(meal_type));
            object.insert("date".into(), json!(date));
        }
        tx.execute(
            "UPDATE ai_chat_messages SET payload = ?2 WHERE id = ?1",
            params![message_id, serde_json::to_string(&value)?],
        )?;
        tx.commit()?;
        Ok(json!({ "written": written, "mealType": meal_type, "date": date }))
    }

    pub fn native_apply_target(&self, message_id: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let payload: Option<String> = conn
            .query_row(
                "SELECT payload FROM ai_chat_messages WHERE id = ?1 AND kind = 'analysis'",
                [message_id],
                |row| row.get(0),
            )
            .optional()?;
        let payload = payload.ok_or_else(|| ReinError::Message("目标建议不存在".into()))?;
        let value: Value = serde_json::from_str(&payload)?;
        let targets = value
            .get("proposal")
            .and_then(|proposal| proposal.get("targets"))
            .cloned()
            .ok_or_else(|| ReinError::Message("建议里没有目标值".into()))?;
        conn.execute(
            "UPDATE profile SET target_kcal=?1,target_protein=?2,target_carb=?3,target_fat=?4,
                    target_sodium_mg=?5,target_water_ml=?6 WHERE id=1",
            params![
                targets["kcal"].as_f64().unwrap_or(2000.0),
                targets["protein"].as_f64().unwrap_or(80.0),
                targets["carb"].as_f64().unwrap_or(250.0),
                targets["fat"].as_f64().unwrap_or(65.0),
                targets["sodiumMg"].as_f64().unwrap_or(1500.0),
                targets["waterMl"].as_f64().unwrap_or(1700.0),
            ],
        )?;
        Ok(json!({ "targets": profile_targets(&conn)? }))
    }

    pub fn native_kb_search(&self, query: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let enabled = kb_settings::enabled_sources(&conn)?;
        let query = crate::modules::kb::models::KbQuery {
            query: query.trim().to_string(),
            limit: Some(12),
            ..Default::default()
        };
        let hits = if query.query.is_empty() {
            search::browse(&conn, &query, &enabled)?
        } else {
            search::search(&conn, &query, &enabled, None, None)?
        };
        Ok(json!(hits))
    }

    pub fn native_kb_read(&self, id: i64, level: &str, offset: i64, limit: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        Ok(serde_json::to_value(kb_commands::read_detail(
            &conn,
            id,
            level,
            Some(offset.max(0)),
            Some(limit.clamp(1, 64)),
        )?)?)
    }

    pub fn native_kb_list(&self, path: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        Ok(serde_json::to_value(listing::list_dir(&conn, path)?)?)
    }

    pub fn native_kb_open_path(&self, path: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let entry = match listing::find_entry(&conn, path)? {
            Some(entry) => entry,
            None => {
                let parent = path
                    .rsplit_once('/')
                    .map(|(parent, _)| parent)
                    .unwrap_or("");
                listing::list_dir(&conn, parent)?
                    .entries
                    .into_iter()
                    .find(|entry| entry.path == path)
                    .ok_or_else(|| ReinError::Message(format!("找不到条目：{path}")))?
            }
        };
        if entry.id > 0 {
            let detail = kb_commands::read_detail(&conn, entry.id, "l2", Some(0), Some(64))?;
            let file = entry.file_id.map(|id| files::get(&conn, id)).transpose()?;
            return Ok(json!({ "entry": entry, "detail": detail, "file": file }));
        }
        if let Some(file_id) = entry.file_id {
            let file = files::get(&conn, file_id)?;
            let detail = json!({
                "id": entry.id,
                "sourceType": entry.source_type,
                "sourceId": file_id.to_string(),
                "path": entry.path,
                "editable": entry.editable,
                "system": entry.system,
                "kind": entry.kind,
                "title": entry.title,
                "summary": "",
                "occurredOn": entry.occurred_on,
                "tags": entry.tags,
                "level": "l2",
                "totalChunks": 1,
                "offset": 0,
                "hasMore": false,
                "chunks": [{ "id": 0, "ord": 0, "text": file.content }],
                "modalities": entry.modalities,
            });
            return Ok(json!({ "entry": entry, "detail": detail, "file": file }));
        }
        Err(ReinError::Message("这个目录没有可阅读的正文".into()))
    }

    pub fn native_kb_write(&self, path: &str, content: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let id = files::write(&conn, path, content)?;
        index::apply_one(&conn, "note", &id.to_string())?;
        Ok(serde_json::to_value(files::get(&conn, id)?)?)
    }

    pub fn native_kb_pin(&self, id: i64, pinned: bool) -> Result<Value> {
        let conn = self.state.db.lock();
        let path = governance::pin(&conn, id, pinned, "user")?;
        Ok(json!({ "path": path, "pinned": pinned }))
    }

    pub fn native_kb_move(&self, id: i64, directory: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let outcome = governance::move_to(&conn, id, directory, "用户在文件管理器归类", "user")?;
        Ok(json!({ "from": outcome.from, "to": outcome.to, "batchId": outcome.batch_id }))
    }

    pub fn native_kb_trash(&self, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        let outcome = files::trash(&conn, id)?;
        Ok(json!({ "fileId": outcome.file_id, "count": outcome.count, "path": outcome.path }))
    }

    pub fn native_kb_untrash(&self, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        let outcome = files::untrash(&conn, id)?;
        Ok(json!({ "fileId": outcome.file_id, "count": outcome.count, "path": outcome.path }))
    }

    pub fn native_memory_list(&self, state: &str, origin: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        Ok(serde_json::to_value(shard::store::list_shards(
            &conn,
            state,
            Some(origin),
            500,
            0,
        )?)?)
    }

    pub fn native_memory_action(&self, action: &str, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        match action {
            "archive" => {
                shard::commands::archive_shard(&conn, id, "manual")?;
            }
            "restore" => {
                shard::commands::restore_shard_conn(&conn, id)?;
            }
            "important" => {
                shard::commands::mark_important_conn(&conn, id, "")?;
            }
            "delete" => {
                shard::commands::delete_shard_conn(&conn, id)?;
            }
            _ => return Err(ReinError::Message("未知记忆操作".into())),
        }
        Ok(json!({ "ok": true }))
    }

    pub fn native_memory_sweep(&self) -> Result<Value> {
        let conn = self.state.db.lock();
        Ok(serde_json::to_value(shard::decay::sweep(
            &conn,
            Utc::now(),
            true,
        )?)?)
    }

    pub fn native_kb_settings(&self, patch: Value) -> Result<Value> {
        let conn = self.state.db.lock();
        let input = crate::modules::kb::models::KbSettingsInput {
            embedding_mode: patch
                .get("embeddingMode")
                .and_then(Value::as_str)
                .map(str::to_string),
            local_model: patch
                .get("localModel")
                .and_then(Value::as_str)
                .map(str::to_string),
            cloud_base_url: patch
                .get("cloudBaseUrl")
                .and_then(Value::as_str)
                .map(str::to_string),
            cloud_api_key: patch
                .get("cloudApiKey")
                .and_then(Value::as_str)
                .map(str::to_string),
            cloud_model: patch
                .get("cloudModel")
                .and_then(Value::as_str)
                .map(str::to_string),
            cloud_dim: patch.get("cloudDim").and_then(Value::as_i64),
            sources_enabled: patch.get("sourcesEnabled").cloned(),
            auto_memory: patch.get("autoMemory").and_then(Value::as_bool),
            auto_consolidate: patch.get("autoConsolidate").and_then(Value::as_bool),
        };
        Ok(serde_json::to_value(kb_settings::update(&conn, &input)?)?)
    }

    pub fn native_kb_reindex(&self) -> Result<Value> {
        let conn = self.state.db.lock();
        let enabled = kb_settings::enabled_sources(&conn)?;
        let queued = index::scan_all(&conn, &enabled)?;
        Ok(json!({ "queued": queued }))
    }

    pub fn native_set_vision_ref(&self, vision_ref: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut prefs = load_prefs(&conn);
        prefs.vision_ref = vision_ref.to_string();
        crate::db::meta_set(&conn, MODEL_PREFS_KEY, &serde_json::to_string(&prefs)?)?;
        Ok(json!({ "ok": true, "visionRef": prefs.vision_ref }))
    }

    pub fn native_model_set_default(&self, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        let tx = conn.unchecked_transaction()?;
        tx.execute("UPDATE ai_models SET is_default=0", [])?;
        let changed = tx.execute("UPDATE ai_models SET is_default=1 WHERE id=?1", [id])?;
        if changed == 0 {
            return Err(ReinError::Message("模型不存在".into()));
        }
        tx.commit()?;
        Ok(json!({ "ok": true }))
    }

    pub fn native_model_delete(&self, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute("DELETE FROM ai_models WHERE id=?1", [id])?;
        let has_default: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_models WHERE is_default=1)",
            [],
            |row| row.get(0),
        )?;
        if !has_default {
            conn.execute(
                "UPDATE ai_models SET is_default=1 WHERE id=(SELECT MIN(id) FROM ai_models)",
                [],
            )?;
        }
        Ok(json!({ "ok": true }))
    }

    pub fn native_model_save(&self, input: Value) -> Result<Value> {
        let id = input.get("id").and_then(Value::as_i64);
        let name = string_value(&input, "name");
        let provider = string_value(&input, "provider");
        let base_url = string_value(&input, "baseUrl");
        let model_id = string_value(&input, "modelId");
        let api_key = string_value(&input, "apiKey");
        for (label, value) in [
            ("名称", &name),
            ("接口地址", &base_url),
            ("模型 ID", &model_id),
        ] {
            if value.trim().is_empty() {
                return Err(ReinError::Message(format!("{label}不能为空")));
            }
        }
        let mut conn = self.state.db.lock();
        let tx = conn.transaction()?;
        let existing_key: Option<String> = match id {
            Some(id) => tx
                .query_row("SELECT api_key FROM ai_models WHERE id=?1", [id], |row| {
                    row.get(0)
                })
                .optional()?,
            None => None,
        };
        if id.is_none() && api_key.trim().is_empty() {
            return Err(ReinError::Message("API Key 不能为空".into()));
        }
        let api_key = if api_key.trim().is_empty() {
            existing_key.unwrap_or_default()
        } else {
            api_key.trim().to_string()
        };
        let make_default = input
            .get("isDefault")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            || tx.query_row("SELECT COUNT(*) FROM ai_models", [], |row| {
                row.get::<_, i64>(0)
            })? == 0;
        if make_default {
            tx.execute("UPDATE ai_models SET is_default=0", [])?;
        }
        let now = Utc::now().to_rfc3339();
        let saved_id = match id {
            Some(id) => {
                tx.execute(
                    "UPDATE ai_models SET name=?1,provider=?2,base_url=?3,api_key=?4,model_id=?5,
                            is_default=?6,image_max_edge=?7,vision=NULL,thinking=NULL,effort=NULL,
                            last_error=NULL,price_in=?8,price_out=?9,updated_at=?10 WHERE id=?11",
                    params![
                        name,
                        provider,
                        base_url,
                        api_key,
                        model_id,
                        make_default as i64,
                        input.get("imageMaxEdge").and_then(Value::as_i64),
                        input.get("priceIn").and_then(Value::as_f64),
                        input.get("priceOut").and_then(Value::as_f64),
                        now,
                        id
                    ],
                )?;
                id
            }
            None => {
                tx.execute(
                    "INSERT INTO ai_models (name,provider,base_url,api_key,model_id,is_default,image_max_edge,
                                            price_in,price_out,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)",
                    params![
                        name, provider, base_url, api_key, model_id, make_default as i64,
                        input.get("imageMaxEdge").and_then(Value::as_i64),
                        input.get("priceIn").and_then(Value::as_f64),
                        input.get("priceOut").and_then(Value::as_f64), now
                    ],
                )?;
                tx.last_insert_rowid()
            }
        };
        tx.commit()?;
        Ok(query_one_json(
            &conn,
            "SELECT id,name,provider,base_url,model_id AS modelId,is_default AS isDefault,
                    CASE WHEN api_key<>'' THEN 1 ELSE 0 END AS hasApiKey
             FROM ai_models WHERE id=?1",
            [saved_id],
        )?)
    }

    pub fn native_provider_save(&self, input: Value) -> Result<Value> {
        let id = input.get("id").and_then(Value::as_i64);
        let adapter = string_value(&input, "adapter");
        let adapter_info = provider_registry::adapter(&adapter)
            .ok_or_else(|| ReinError::Message("未知提供商适配器".into()))?;
        let base_url = string_value(&input, "baseUrl");
        if base_url.trim().is_empty() {
            return Err(ReinError::Message("服务地址不能为空".into()));
        }
        let name = string_value(&input, "name");
        let name = if name.trim().is_empty() {
            adapter_info.nickname.to_string()
        } else {
            name.trim().to_string()
        };
        let api_style = string_value(&input, "apiStyle");
        let api_style = if adapter_info
            .styles
            .iter()
            .any(|style| style.id == api_style)
        {
            api_style
        } else {
            adapter_info.styles[0].id.to_string()
        };
        let conn = self.state.db.lock();
        let existing_key: Option<String> = match id {
            Some(id) => conn
                .query_row(
                    "SELECT api_key FROM ai_providers WHERE id=?1",
                    [id],
                    |row| row.get(0),
                )
                .optional()?,
            None => conn
                .query_row(
                    "SELECT api_key FROM ai_providers WHERE adapter=?1 AND base_url=?2",
                    params![adapter, base_url.trim()],
                    |row| row.get(0),
                )
                .optional()?,
        };
        let api_key = string_value(&input, "apiKey");
        let api_key = if api_key.trim().is_empty() {
            existing_key.unwrap_or_default()
        } else {
            api_key.trim().to_string()
        };
        let now = Utc::now().to_rfc3339();
        let saved_id = match id {
            Some(id) => {
                conn.execute(
                    "UPDATE ai_providers SET adapter=?1,name=?2,base_url=?3,api_key=?4,api_style=?5,updated_at=?6 WHERE id=?7",
                    params![adapter, name, base_url.trim(), api_key, api_style, now, id],
                )?;
                id
            }
            None => {
                conn.execute(
                    "INSERT INTO ai_providers (adapter,name,base_url,api_key,api_style,created_at,updated_at)
                     VALUES (?1,?2,?3,?4,?5,?6,?6)",
                    params![adapter, name, base_url.trim(), api_key, api_style, now],
                )?;
                conn.last_insert_rowid()
            }
        };
        Ok(query_one_json(
            &conn,
            "SELECT id,adapter,name,base_url,api_style AS apiStyle,
                    CASE WHEN api_key<>'' THEN 1 ELSE 0 END AS hasApiKey
             FROM ai_providers WHERE id=?1",
            [saved_id],
        )?)
    }

    pub fn native_provider_delete(&self, id: i64) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute("DELETE FROM ai_provider_models WHERE provider_id=?1", [id])?;
        conn.execute("DELETE FROM ai_providers WHERE id=?1", [id])?;
        Ok(json!({ "ok": true }))
    }

    pub fn native_provider_fetch(&self, provider_id: i64) -> Result<Value> {
        let provider = {
            let conn = self.state.db.lock();
            query_one_json(
                &conn,
                "SELECT id,adapter,name,base_url,api_key AS apiKey FROM ai_providers WHERE id=?1",
                [provider_id],
            )?
        };
        let adapter_id = string_value(&provider, "adapter");
        let adapter = provider_registry::adapter(&adapter_id)
            .ok_or_else(|| ReinError::Message("提供商适配器未知".into()))?;
        let base = string_value(&provider, "baseUrl");
        let key = string_value(&provider, "apiKey");
        if base.trim().is_empty() {
            return Err(ReinError::Message("先填服务地址".into()));
        }
        if key.trim().is_empty() {
            return Err(ReinError::Message(
                "还没有填该提供商的密钥，模型清单需要密钥才能取到".into(),
            ));
        }
        let endpoint = format!("{}{}", base.trim_end_matches('/'), adapter.models_path);
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(12))
            .user_agent(concat!("Rein/", env!("CARGO_PKG_VERSION")))
            .build();
        let response = agent
            .get(&endpoint)
            .set("Accept", "application/json")
            .set("Authorization", &format!("Bearer {key}"))
            .call()
            .map_err(|error| ReinError::Message(format!("拉取模型清单失败：{error}")))?;
        let body: Value = serde_json::from_str(&response.into_string().unwrap_or_default())?;
        let items = ["data", "models", "result"]
            .iter()
            .find_map(|key| body.get(*key).and_then(Value::as_array))
            .cloned()
            .or_else(|| body.as_array().cloned())
            .unwrap_or_default();
        let now = Utc::now().to_rfc3339();
        let mut models = Vec::<Value>::new();
        let mut seen = HashSet::new();
        for item in items {
            let Some(id) = ["id", "model", "name"]
                .iter()
                .find_map(|key| item.get(*key).and_then(Value::as_str))
                .map(str::trim)
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            if !seen.insert(id.to_string()) {
                continue;
            }
            let hint = [
                "kind",
                "type",
                "task",
                "modality",
                "object",
                "owned_by",
                "description",
            ]
            .iter()
            .filter_map(|key| item.get(*key))
            .filter_map(|value| value.as_str())
            .collect::<Vec<_>>()
            .join(" ");
            let guessed = provider_registry::guess_kind(id, &hint);
            let kind = if adapter.kinds.contains(&guessed) {
                guessed
            } else if (guessed == "llm" || guessed == "vision") && adapter.kinds.contains(&"llm") {
                "llm"
            } else {
                continue;
            };
            let mut meta = Map::new();
            for key in ["dim", "dimension", "embeddingDim", "embedding_dim"] {
                if let Some(dim) = item.get(key).and_then(Value::as_i64) {
                    meta.insert("dim".into(), json!(dim));
                    break;
                }
            }
            models.push(json!({
                "providerId": provider_id,
                "modelId": id,
                "kind": kind,
                "origin": "api",
                "meta": if meta.is_empty() { Value::Null } else { Value::Object(meta) },
                "fetchedAt": now,
            }));
        }
        let conn = self.state.db.lock();
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM ai_provider_models WHERE provider_id=?1 AND origin='api'",
            [provider_id],
        )?;
        for model in &models {
            tx.execute(
                "INSERT INTO ai_provider_models (provider_id,model_id,kind,origin,meta,fetched_at)
                 VALUES (?1,?2,?3,'api',?4,?5)",
                params![
                    provider_id,
                    string_value(model, "modelId"),
                    string_value(model, "kind"),
                    model
                        .get("meta")
                        .filter(|meta| !meta.is_null())
                        .map(serde_json::to_string)
                        .transpose()?,
                    now,
                ],
            )?;
        }
        tx.execute(
            "UPDATE ai_providers SET last_error=NULL,last_sync_at=?2,updated_at=?2 WHERE id=?1",
            params![provider_id, now],
        )?;
        tx.commit()?;
        Ok(json!({ "ok": true, "endpoint": endpoint, "models": models, "fetchedAt": now }))
    }

    pub fn native_provider_model_add(
        &self,
        provider_id: i64,
        model_id: &str,
        kind: &str,
    ) -> Result<Value> {
        let model_id = model_id.trim();
        if model_id.is_empty() {
            return Err(ReinError::Message("模型 ID 不能为空".into()));
        }
        let conn = self.state.db.lock();
        let adapter: String = conn
            .query_row(
                "SELECT adapter FROM ai_providers WHERE id=?1",
                [provider_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(|| ReinError::Message("提供商不存在".into()))?;
        let info = provider_registry::adapter(&adapter)
            .ok_or_else(|| ReinError::Message("提供商适配器未知".into()))?;
        let kind = if info.kinds.contains(&kind) {
            kind.to_string()
        } else {
            provider_registry::guess_kind(model_id, "").to_string()
        };
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO ai_provider_models (provider_id,model_id,kind,origin,meta,fetched_at)
             VALUES (?1,?2,?3,'manual',NULL,?4)
             ON CONFLICT(provider_id,model_id) DO UPDATE SET kind=excluded.kind,origin='manual',fetched_at=excluded.fetched_at",
            params![provider_id, model_id, kind, now],
        )?;
        Ok(json!({ "providerId": provider_id, "modelId": model_id, "kind": kind }))
    }

    pub fn native_provider_model_remove(&self, provider_id: i64, model_id: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute(
            "DELETE FROM ai_provider_models WHERE provider_id=?1 AND model_id=?2",
            params![provider_id, model_id],
        )?;
        Ok(json!({ "ok": true }))
    }

    pub fn native_activate_provider_model(
        &self,
        provider_id: i64,
        model_id: &str,
        kind: &str,
    ) -> Result<Value> {
        let conn = self.state.db.lock();
        let provider = query_one_json(
            &conn,
            "SELECT id,adapter,name,base_url,api_key AS apiKey FROM ai_providers WHERE id=?1",
            [provider_id],
        )?;
        let base_url = string_value(&provider, "baseUrl");
        let api_key = string_value(&provider, "apiKey");
        match kind {
            "llm" | "vision" => {
                let existing: Option<i64> = conn
                    .query_row(
                        "SELECT id FROM ai_models WHERE model_id=?1 AND base_url=?2",
                        params![model_id, base_url],
                        |row| row.get(0),
                    )
                    .optional()?;
                let name = format!("{} · {model_id}", string_value(&provider, "name"));
                let input = json!({
                    "id": existing,
                    "name": name,
                    "provider": provider["adapter"],
                    "baseUrl": base_url,
                    "apiKey": api_key,
                    "modelId": model_id,
                    "isDefault": existing.is_none()
                        && conn.query_row("SELECT COUNT(*) FROM ai_models", [], |row| row.get::<_, i64>(0))? == 0,
                });
                drop(conn);
                self.native_model_save(input)
            }
            "asr" => {
                let adapter = match string_value(&provider, "adapter").as_str() {
                    "volc-ark" => "doubao",
                    "dashscope" => "bailian",
                    _ => return Err(ReinError::Message("该适配器暂不支持本机语音管线".into())),
                };
                let mut config = crate::db::meta_get(&conn, VOICE_CONFIG_KEY)
                    .and_then(|raw| serde_json::from_str::<VoiceConfig>(&raw).ok())
                    .unwrap_or_default();
                config.asr_adapter = adapter.into();
                config.asr_adapter_user_picked = true;
                config.asr_resource_id = model_id.into();
                config.asr_base_url.clear();
                config.mode = "new".into();
                config.app_key = api_key;
                config.access_key.clear();
                crate::db::meta_set(&conn, VOICE_CONFIG_KEY, &serde_json::to_string(&config)?)?;
                Ok(json!({ "ok": true, "asrAdapter": adapter, "modelId": model_id }))
            }
            "embedding" => {
                let dim = conn
                    .query_row(
                        "SELECT meta FROM ai_provider_models WHERE provider_id=?1 AND model_id=?2",
                        params![provider_id, model_id],
                        |row| row.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten()
                    .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                    .and_then(|meta| meta.get("dim").and_then(Value::as_i64));
                kb_settings::update(
                    &conn,
                    &crate::modules::kb::models::KbSettingsInput {
                        embedding_mode: Some("cloud".into()),
                        cloud_base_url: Some(base_url),
                        cloud_api_key: Some(api_key),
                        cloud_model: Some(model_id.into()),
                        cloud_dim: dim,
                        ..Default::default()
                    },
                )?;
                Ok(json!({ "ok": true, "embeddingMode": "cloud", "modelId": model_id }))
            }
            _ => Err(ReinError::Message("这类模型暂不支持一键启用".into())),
        }
    }

    pub fn native_voice_save(&self, patch: Value) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut config = crate::db::meta_get(&conn, VOICE_CONFIG_KEY)
            .and_then(|raw| serde_json::from_str::<VoiceConfig>(&raw).ok())
            .unwrap_or_default();
        if let Some(mode) = patch.get("mode").and_then(Value::as_str) {
            config.mode = mode.into();
        }
        if let Some(value) = patch.get("appKey").and_then(Value::as_str) {
            if !value.trim().is_empty() {
                config.app_key = value.trim().into();
            }
        }
        if let Some(value) = patch.get("accessKey").and_then(Value::as_str) {
            if !value.trim().is_empty() {
                config.access_key = value.trim().into();
            }
        }
        if let Some(value) = patch.get("asrResourceId").and_then(Value::as_str) {
            config.asr_resource_id = value.trim().into();
        }
        if let Some(value) = patch.get("asrAdapter").and_then(Value::as_str) {
            config.asr_adapter = value.into();
            config.asr_adapter_user_picked = true;
        }
        if let Some(value) = patch.get("asrBaseUrl").and_then(Value::as_str) {
            config.asr_base_url = value.trim().into();
        }
        if let Some(value) = patch.get("voiceName").and_then(Value::as_str) {
            config.voice_name = value.trim().into();
        }
        if let Some(value) = patch.get("speed").and_then(Value::as_f64) {
            config.speed = value.clamp(0.2, 3.0);
        }
        crate::db::meta_set(&conn, VOICE_CONFIG_KEY, &serde_json::to_string(&config)?)?;
        Ok(redacted_voice(&config))
    }

    pub fn native_online_save(&self, base_url: &str, api_key: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let old = meta_json(&conn, ONLINE_SETTINGS_KEY).unwrap_or_else(|| json!({}));
        let key = if api_key.trim().is_empty() {
            string_value(&old, "apiKey")
        } else {
            api_key.trim().to_string()
        };
        let saved = json!({
            "baseUrl": if base_url.trim().is_empty() { crate::modules::update::DEFAULT_SERVICE_BASE } else { base_url.trim() },
            "apiKey": key,
            "savedAt": Utc::now().to_rfc3339(),
        });
        if string_value(&saved, "apiKey").is_empty() {
            crate::db::meta_del(&conn, ONLINE_CATALOG_KEY)?;
        }
        crate::db::meta_set(&conn, ONLINE_SETTINGS_KEY, &serde_json::to_string(&saved)?)?;
        Ok(
            json!({ "hasKey": !string_value(&saved, "apiKey").is_empty(), "baseUrl": saved["baseUrl"] }),
        )
    }

    pub fn native_online_refresh(&self) -> Result<Value> {
        let settings = {
            let conn = self.state.db.lock();
            meta_json(&conn, ONLINE_SETTINGS_KEY).unwrap_or_else(|| json!({}))
        };
        let base = string_value(&settings, "baseUrl");
        let base = if base.is_empty() {
            crate::modules::update::DEFAULT_SERVICE_BASE.to_string()
        } else {
            base
        };
        let key = string_value(&settings, "apiKey");
        let endpoint = format!("{}/v1/models", base.trim_end_matches('/'));
        let mut catalog = json!({
            "baseUrl": base,
            "ok": false,
            "status": "unreachable",
            "modelsEndpoint": endpoint,
            "chatEndpoint": format!("{}/v1/chat/completions", base.trim_end_matches('/')),
            "currency": "CNY",
            "trafficPerGb": 0.0,
            "trafficScope": "egress",
            "clientModels": [],
            "models": [],
            "checkedAt": Utc::now().to_rfc3339(),
        });
        if key.is_empty() {
            catalog["status"] = json!("unauthorized");
            catalog["error"] = json!("还没有填服务密钥（rein_sk_…）");
        } else {
            let agent = ureq::AgentBuilder::new()
                .timeout_connect(std::time::Duration::from_secs(5))
                .timeout(std::time::Duration::from_secs(8))
                .user_agent(concat!("Rein/", env!("CARGO_PKG_VERSION")))
                .build();
            match agent
                .get(&endpoint)
                .set("Authorization", &format!("Bearer {key}"))
                .call()
            {
                Ok(response) => {
                    let body: Value =
                        serde_json::from_str(&response.into_string().unwrap_or_default())?;
                    let rein = body.get("rein").cloned().unwrap_or(Value::Null);
                    let models = body.get("data").and_then(Value::as_array).cloned().unwrap_or_default()
                        .into_iter().map(|item| {
                            let meta = item.get("rein").cloned().unwrap_or(Value::Null);
                            json!({
                                "id": item.get("id").and_then(Value::as_str).unwrap_or(""),
                                "providerId": meta.get("providerId").and_then(Value::as_str).or_else(|| item.get("owned_by").and_then(Value::as_str)).unwrap_or(""),
                                "providerName": meta.get("providerName").and_then(Value::as_str).unwrap_or(""),
                                "priceIn": meta.get("priceIn").and_then(Value::as_f64).unwrap_or(0.0),
                                "priceOut": meta.get("priceOut").and_then(Value::as_f64).unwrap_or(0.0),
                                "priced": meta.get("priced").and_then(Value::as_bool).unwrap_or(false),
                                "currency": meta.get("currency").and_then(Value::as_str).unwrap_or("CNY"),
                                "unit": meta.get("unit").and_then(Value::as_str).unwrap_or("per_1m_tokens"),
                            })
                        }).collect::<Vec<_>>();
                    catalog["ok"] = json!(true);
                    catalog["status"] = json!("ready");
                    catalog["models"] = json!(models);
                    catalog["currency"] = rein.get("currency").cloned().unwrap_or(json!("CNY"));
                    catalog["trafficPerGb"] =
                        rein.get("trafficPerGb").cloned().unwrap_or(json!(0.0));
                    catalog["trafficScope"] =
                        rein.get("trafficScope").cloned().unwrap_or(json!("egress"));
                    if let Some(client) = rein.get("client") {
                        for key in ["name", "status", "note", "message"] {
                            if let Some(value) = client.get(key) {
                                catalog[if key == "name" {
                                    "clientName"
                                } else if key == "status" {
                                    "clientStatus"
                                } else {
                                    "clientNote"
                                }] = value.clone();
                            }
                        }
                        catalog["clientModels"] =
                            client.get("models").cloned().unwrap_or(json!([]));
                    }
                }
                Err(error) => {
                    catalog["status"] = match error {
                        ureq::Error::Status(401, _) => json!("unauthorized"),
                        ureq::Error::Status(403, _) => json!("forbidden"),
                        _ => json!("unreachable"),
                    };
                    catalog["error"] = json!(error.to_string());
                }
            }
        }
        if catalog["ok"] == json!(true) {
            let conn = self.state.db.lock();
            crate::db::meta_set(&conn, ONLINE_CATALOG_KEY, &serde_json::to_string(&catalog)?)?;
        }
        Ok(catalog)
    }

    pub fn native_clean_orphans(&self) -> Result<Value> {
        let root = {
            let conn = self.state.db.lock();
            data_root(&conn)
        };
        let conn = self.state.db.lock();
        Ok(serde_json::to_value(usage::clean_orphans(
            &conn, &root, false,
        )?)?)
    }

    pub fn native_import_file(&self, path: &str) -> Result<Value> {
        let path = path.trim().trim_matches('"');
        let source = Path::new(path);
        let name = source
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| ReinError::Message("请选择有效文件".into()))?;
        let bytes = std::fs::read(source)
            .map_err(|error| ReinError::Message(format!("读取文件失败：{error}")))?;
        let root = {
            let conn = self.state.db.lock();
            data_root(&conn)
        };
        let conn = self.state.db.lock();
        let target = format!("未分类数据/{name}");
        let extension = source
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or("")
            .to_lowercase();
        let text_extensions = ["txt", "md", "markdown", "csv", "json"];
        if text_extensions.contains(&extension.as_str()) {
            let content = String::from_utf8_lossy(&bytes).into_owned();
            let id = files::write(&conn, &target, &content)?;
            index::apply_one(&conn, "note", &id.to_string())?;
            return Ok(json!({ "path": target, "fileId": id, "bytes": bytes.len() }));
        }
        let mime = match extension.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            "m4a" => "audio/mp4",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            "pdf" => "application/pdf",
            _ => "application/octet-stream",
        };
        let id = assets::write_media_bytes(&conn, &root, &target, name, mime, &bytes, "")?;
        Ok(json!({ "path": target, "fileId": id, "bytes": bytes.len() }))
    }

    pub fn native_import_file_dialog(&self) -> Result<Value> {
        let path = rfd::FileDialog::new()
            .set_title("选择要导入 Rein 的文件")
            .pick_file()
            .ok_or_else(|| ReinError::Message("已取消选择文件".into()))?;
        self.native_import_file(&path.to_string_lossy())
    }

    pub fn native_profile_save(&self, patch: Value) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut profile = ensure_found(load_profile(&conn))?;
        if let Some(value) = patch.get("nickname").and_then(Value::as_str) {
            profile.nickname = value.trim().into();
        }
        if let Some(value) = patch.get("sex").and_then(Value::as_str) {
            profile.sex = Some(value.into());
        }
        if let Some(value) = patch.get("birthday").and_then(Value::as_str) {
            profile.birthday = Some(value.into());
        }
        if let Some(value) = patch.get("heightCm").and_then(Value::as_f64) {
            profile.height_cm = Some(value);
        }
        if let Some(value) = patch.get("weightKg").and_then(Value::as_f64) {
            profile.weight_kg = Some(value);
        }
        if let Some(value) = patch.get("targetWeightKg").and_then(Value::as_f64) {
            profile.target_weight_kg = Some(value);
        }
        if let Some(value) = patch.get("trainingDaysPerWeek").and_then(Value::as_i64) {
            profile.training_days_per_week = Some(value.clamp(1, 7));
        }
        if let Some(value) = patch.get("equipment").and_then(Value::as_str) {
            profile.equipment = Some(value.into());
        }
        if let Some(value) = patch.get("experience").and_then(Value::as_str) {
            profile.experience = Some(value.into());
        }
        if let Some(value) = patch.get("dietRestrictions").and_then(Value::as_array) {
            profile.diet_restrictions = Some(
                value
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
            );
        }
        if let Some(value) = patch.get("preferredTimeSlots").and_then(Value::as_array) {
            profile.preferred_time_slots = Some(
                value
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
            );
        }
        let slots = profile
            .preferred_time_slots
            .as_ref()
            .map(|value| serde_json::to_string(value))
            .transpose()?;
        let restrictions = profile
            .diet_restrictions
            .as_ref()
            .map(|value| serde_json::to_string(value))
            .transpose()?;
        conn.execute(
            "UPDATE profile SET nickname=?1,sex=?2,birthday=?3,height_cm=?4,weight_kg=?5,
                    target_weight_kg=?6,training_days_per_week=?7,preferred_time_slots=?8,
                    equipment=?9,diet_restrictions=?10,experience=?11 WHERE id=1",
            params![
                profile.nickname,
                profile.sex,
                profile.birthday,
                profile.height_cm,
                profile.weight_kg,
                profile.target_weight_kg,
                profile.training_days_per_week,
                slots,
                profile.equipment,
                restrictions,
                profile.experience
            ],
        )?;
        Ok(serde_json::to_value(profile)?)
    }

    pub fn native_drafts(&self) -> Result<Value> {
        let conn = self.state.db.lock();
        Ok(meta_json(&conn, FOOD_DRAFTS_KEY).unwrap_or_else(|| json!([])))
    }

    pub fn native_save_draft(&self, draft: Value) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut drafts = meta_json(&conn, FOOD_DRAFTS_KEY)
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default();
        let id = draft
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("draft-{}", uuid::Uuid::new_v4()));
        let mut draft = draft;
        draft["id"] = json!(id);
        draft["createdAt"] = json!(Utc::now().to_rfc3339());
        drafts.retain(|item| item.get("id").and_then(Value::as_str) != Some(id.as_str()));
        drafts.insert(0, draft.clone());
        crate::db::meta_set(&conn, FOOD_DRAFTS_KEY, &serde_json::to_string(&drafts)?)?;
        Ok(draft)
    }

    pub fn native_delete_draft(&self, id: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut drafts = meta_json(&conn, FOOD_DRAFTS_KEY)
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default();
        drafts.retain(|item| item.get("id").and_then(Value::as_str) != Some(id));
        crate::db::meta_set(&conn, FOOD_DRAFTS_KEY, &serde_json::to_string(&drafts)?)?;
        Ok(json!(drafts))
    }
}

fn unsupported_prompt() -> ReinError {
    ReinError::Message(
        "这条消息需要模型对话。原生页可安全执行文字记饮食、目标调整、历史检索、今日数据、周运动总结与记笔记；未生成回复。".into(),
    )
}

fn kcal_per_100g(conn: &Connection, food_id: i64) -> Result<f64> {
    Ok(
        conn.query_row("SELECT kcal FROM foods WHERE id=?1", [food_id], |row| {
            row.get(0)
        })?,
    )
}

fn unit_grams(conn: &Connection, food_id: i64, name: &str) -> Result<Option<f64>> {
    match conn.query_row(
        "SELECT grams FROM food_units WHERE food_id=?1 AND name=?2",
        params![food_id, name],
        |row| row.get(0),
    ) {
        Ok(grams) => Ok(Some(grams)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn default_grams(conn: &Connection, food_id: i64, default_unit: Option<&str>) -> Result<f64> {
    if let Some(unit) = default_unit {
        if let Some(grams) = unit_grams(conn, food_id, unit)? {
            return Ok(grams);
        }
    }
    Ok(100.0)
}

fn parse_food_text(conn: &Connection, text: &str) -> Result<Option<Vec<Value>>> {
    let mut statement =
        conn.prepare("SELECT id,name,default_unit FROM foods ORDER BY LENGTH(name) DESC")?;
    let foods = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let chars = text.chars().collect::<Vec<_>>();
    let mut items = Vec::<Value>::new();
    for (id, name, default_unit) in foods {
        if items.len() >= 6 {
            break;
        }
        let base = name.split('(').next().unwrap_or(&name).to_string();
        let base_chars = base.chars().collect::<Vec<_>>();
        if base_chars.is_empty() {
            continue;
        }
        let Some(position) = chars
            .windows(base_chars.len())
            .position(|window| window == base_chars.as_slice())
        else {
            continue;
        };
        if items.iter().any(|item| item["foodId"] == json!(id)) {
            continue;
        }
        let before = &chars[position.saturating_sub(8)..position];
        let mut grams = default_grams(conn, id, default_unit.as_deref())?;
        let mut digits_end = before.len();
        while digits_end > 0 && before[digits_end - 1].is_ascii_digit() {
            digits_end -= 1;
        }
        if digits_end < before.len() {
            let number = before[digits_end..]
                .iter()
                .collect::<String>()
                .parse::<f64>()
                .unwrap_or(0.0);
            let has_unit = digits_end > 0 && matches!(before[digits_end - 1], '克' | 'g' | 'G');
            if has_unit || (number > 0.0 && number <= 2000.0) {
                grams = number;
            }
        } else if let Some(last) = before.last().copied() {
            let quantifiers = [
                '个', '碗', '杯', '根', '片', '块', '勺', '份', '颗', '把', '盒', '支',
            ];
            if quantifiers.contains(&last) && before.len() >= 2 {
                let count = match before[before.len() - 2] {
                    '半' => 0.5,
                    '一' => 1.0,
                    '二' | '两' => 2.0,
                    '三' => 3.0,
                    '四' => 4.0,
                    '五' => 5.0,
                    '六' => 6.0,
                    '七' => 7.0,
                    '八' => 8.0,
                    '九' => 9.0,
                    '十' => 10.0,
                    _ => 0.0,
                };
                if count > 0.0 {
                    grams = unit_grams(conn, id, &last.to_string())?.unwrap_or(grams) * count;
                }
            }
        }
        items.push(json!({
            "foodId": id,
            "foodName": base,
            "grams": grams,
            "kcalEstimate": (kcal_per_100g(conn, id)? * grams / 100.0).round(),
            "confidence": 0.6,
            "note": null,
        }));
    }
    Ok(Some(items))
}

fn weekly_workout_summary(conn: &Connection, date: &str) -> Result<Value> {
    let end = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .map_err(|_| ReinError::Message("日期应为 YYYY-MM-DD".into()))?;
    let start = (end - Duration::days(6)).format("%Y-%m-%d").to_string();
    let rows = query_json(
        conn,
        "SELECT id,name,date,duration_min AS durationMin,kcal,created_at AS createdAt
         FROM workouts WHERE date BETWEEN ?1 AND ?2 ORDER BY date,id",
        params![start, date],
    )?;
    let count = rows.len();
    let minutes = rows
        .iter()
        .map(|row| row["durationMin"].as_f64().unwrap_or(0.0))
        .sum::<f64>();
    let kcal = rows
        .iter()
        .map(|row| row["kcal"].as_f64().unwrap_or(0.0))
        .sum::<f64>();
    let text = if count == 0 {
        "本周还没有运动记录。".to_string()
    } else {
        format!(
            "本周（{} 至 {}）共 {} 次运动，累计 {} 分钟、{} 大卡。",
            start,
            date,
            count,
            minutes.round(),
            kcal.round()
        )
    };
    Ok(
        json!({ "start": start, "end": date, "count": count, "minutes": minutes, "kcal": kcal, "workouts": rows, "text": text }),
    )
}

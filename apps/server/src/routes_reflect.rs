//! `POST /v1/reflect`：手动触发一次每日 reflect。
//!
//! # 为什么手动入口和定时任务都要有
//!
//! 定时任务保证"不用管也会记"；手动入口解决两件事：
//!
//! 1. 用户想看"它到底会记什么"——不给他这个按钮，reflect 就是个黑箱；
//! 2. 定时的那次失败了（网络、额度），用户能立刻重试，而不是等到明天。
//!
//! # 幂等
//!
//! 同一天默认只跑一次，日期记在 `reflect.json`。`?force=true` 可以强制重跑——
//! 这条路径不写标记，避免"重跑成功就把日期改到今天"掩盖掉真正的定时失败。

use std::sync::Arc;

use axum::Json;
use axum::extract::{RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;
use serde_json::json;

use crate::AppState;
use crate::routes_conv::AccountAuth;

/// 记录"最近一次成功 reflect 的本地日"。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct ReflectMarker {
    /// 本地日零点（Unix 毫秒）。
    last_day_ms: i64,
    /// 那次写了几条。
    written: usize,
}

fn marker_path() -> std::path::PathBuf {
    let dir = std::env::var("REIN_CONFIG_DIR")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| ".rein".to_owned());
    std::path::Path::new(&dir).join("reflect.json")
}

fn read_marker() -> Option<ReflectMarker> {
    let raw = std::fs::read_to_string(marker_path()).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_marker(day_ms: i64, written: usize) {
    let marker = ReflectMarker {
        last_day_ms: day_ms,
        written,
    };
    if let Ok(body) = serde_json::to_string_pretty(&marker) {
        if let Some(parent) = marker_path().parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Err(error) = std::fs::write(marker_path(), body) {
            tracing::warn!(error = %error, "reflect 标记写入失败：下次可能重跑");
        }
    }
}

/// `POST /v1/reflect[?force=true]`
///
/// # 响应
///
/// ```json
/// { "memory_ids": ["mem_…"], "skipped": 0, "material_count": 27 }
/// ```
///
/// `memory_ids` 为空且 `material_count` 也为空，说明"今天没聊过什么"——
/// 这与"跑失败了"完全不同，界面上要分开说。
pub(crate) async fn run_reflect_now(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    RawQuery(query): RawQuery,
) -> Response {
    let raw = query.unwrap_or_default();
    let force = raw
        .split('&')
        .any(|pair| pair == "force=true" || pair == "force=1");

    let now = Timestamp::system_now();
    let today = crate::reflect::start_of_local_day_ms(now);

    if !force {
        if let Some(marker) = read_marker() {
            if marker.last_day_ms == today {
                return (
                    StatusCode::OK,
                    Json(json!({
                        "skipped": 0,
                        "material_count": 0,
                        "memory_ids": [],
                        "already_ran_today": true,
                        "written": marker.written,
                    })),
                )
                    .into_response();
            }
        }
    }

    match crate::reflect::run_reflect(&state, account_id, now).await {
        Ok(outcome) => {
            if !force {
                write_marker(today, outcome.memory_ids.len());
            }
            let mut body = crate::reflect::outcome_json(&outcome);
            body["already_ran_today"] = json!(false);
            (StatusCode::OK, Json(body)).into_response()
        }
        Err(reason) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "error": "reflect_failed",
                "message": reason,
            })),
        )
            .into_response(),
    }
}

/// 后台定时器：每小时看一次，到了本地 21 点之后、且今天还没跑过，就跑一次。
///
/// # 为什么不是"精确在 00:00 跑"
///
/// 一天还没过完就总结，会漏掉晚上发生的事。21 点之后是折中：既不等到半夜
/// （用户可能已经关机），又能覆盖当天的绝大部分对话。跑过一次之后当天不再重复。
pub async fn daily_reflect_loop(state: Arc<AppState>, account: AccountId) {
    loop {
        // 先等一小时再检查：进程刚起来时不该立刻打一次模型调用。
        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;

        let now = Timestamp::system_now();
        let today = crate::reflect::start_of_local_day_ms(now);
        if read_marker().is_some_and(|marker| marker.last_day_ms == today) {
            continue;
        }
        // 本地小时数 = (UTC 毫秒 + 8h) / 1h % 24
        let local_hour = ((now.as_millis() + 8 * 3_600_000) / 3_600_000).rem_euclid(24);
        if local_hour < 21 {
            continue;
        }

        match crate::reflect::run_reflect(&state, account, now).await {
            Ok(outcome) => {
                write_marker(today, outcome.memory_ids.len());
                tracing::info!(
                    material = outcome.material_count,
                    written = outcome.memory_ids.len(),
                    "每日 reflect 已自动执行"
                );
            }
            Err(reason) => {
                // 不写标记：今天是失败的，下一个整点再试。
                tracing::warn!(error = %reason, "每日 reflect 失败，稍后重试");
            }
        }
    }
}

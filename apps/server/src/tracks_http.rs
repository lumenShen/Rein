//! 跑步轨迹的跨设备存取（`PUT/GET /v1/run-tracks/{track_id}`）。
//!
//! # 为什么是文件而不是事件流
//!
//! 轨迹是 60–120 KB 的**大块二进制**，不是状态事件：它只写一次、读取按需、从不参与
//! 折叠或增量订阅。塞进 `events` 会让每个账号的日程流被几十万点的载荷拖慢，也会让
//! 轨迹重传变成“追加一条事件”而不是幂等覆盖。这里用账号隔离的文件，`PUT` 原子覆盖、
//! `GET` 原样返回；`track.id` 在摘要里保持不变，另一台设备靠它拉取。
//!
//! # 边界
//!
//! - 账号来自 [`AccountAuth`]，路径由服务端拼，客户端无法跨账号读；
//! - `track_id` 必须是合法的 `trk_<uuid>`，否则 400；
//! - 最多 [`MAX_TRACK_POINTS`] 个点、请求体最多 [`MAX_TRACK_BYTES`]；超了 413；
//! - 服务端只保留白名单字段（时间/经纬度/精度/海拔/断档），未知字段丢弃；
//! - 没有轨迹时 404 `track_not_found`，客户端显示「轨迹未同步」，不伪造空图。

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{AccountId, RunTrackId};
use serde_json::{Value, json};

use crate::routes_conv::AccountAuth;
use crate::state::AppState;

/// 单条轨迹的最大点数（10 小时 × 1 Hz = 36k，留余量）。
pub(crate) const MAX_TRACK_POINTS: usize = 50_000;
/// 请求体上限（50k 点 × 约 100 B ≈ 5 MB）。
pub(crate) const MAX_TRACK_BYTES: usize = 8 * 1024 * 1024;

/// 上传轨迹。
pub(crate) async fn put_track(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(track_id): Path<String>,
    body: Bytes,
) -> Response {
    let track_id = match RunTrackId::parse(&track_id) {
        Ok(track_id) => track_id,
        Err(_) => return bad_request("track_id 必须是 trk_<uuid>"),
    };
    if body.len() > MAX_TRACK_BYTES {
        return too_large();
    }
    let value: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => return bad_request("请求体必须是 JSON"),
    };
    let Some(points) = value.get("points").and_then(Value::as_array) else {
        return bad_request("缺少 points 数组");
    };
    if points.len() > MAX_TRACK_POINTS {
        return too_large();
    }
    let mut cleaned = Vec::with_capacity(points.len());
    for point in points {
        let Some(clean) = clean_point(point) else {
            return bad_request("轨迹点字段不合法");
        };
        cleaned.push(clean);
    }

    let path = track_path(&state, account_id, &track_id);
    if let Some(parent) = path.parent()
        && let Err(error) = std::fs::create_dir_all(parent)
    {
        return internal(&format!("创建轨迹目录失败：{error}"));
    }
    let payload = json!({
        "track_id": track_id.to_string(),
        "encoding": "v1",
        "points": cleaned,
    });
    let bytes = match serde_json::to_vec(&payload) {
        Ok(bytes) => bytes,
        Err(error) => return internal(&format!("序列化轨迹失败：{error}")),
    };
    // 原子替换：先写临时文件再 rename，读端不会看到半条轨迹。
    let temp = path.with_extension("json.tmp");
    if let Err(error) = std::fs::write(&temp, &bytes) {
        return internal(&format!("写轨迹失败：{error}"));
    }
    if let Err(error) = std::fs::rename(&temp, &path) {
        let _ = std::fs::remove_file(&temp);
        return internal(&format!("替换轨迹失败：{error}"));
    }

    (
        StatusCode::OK,
        Json(json!({
            "track_id": track_id.to_string(),
            "points": points.len(),
            "bytes": bytes.len(),
        })),
    )
        .into_response()
}

/// 读取轨迹。
pub(crate) async fn get_track(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(track_id): Path<String>,
) -> Response {
    let track_id = match RunTrackId::parse(&track_id) {
        Ok(track_id) => track_id,
        Err(_) => return bad_request("track_id 必须是 trk_<uuid>"),
    };
    let path = track_path(&state, account_id, &track_id);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "track_not_found" })),
            )
                .into_response();
        }
        Err(error) => return internal(&format!("读轨迹失败：{error}")),
    };
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json")],
        bytes,
    )
        .into_response()
}

fn track_path(
    state: &AppState,
    account_id: AccountId,
    track_id: &RunTrackId,
) -> std::path::PathBuf {
    state
        .run_tracks_dir()
        .join(account_id.to_string())
        .join(format!("{track_id}.json"))
}

fn clean_point(point: &Value) -> Option<Value> {
    let t = point.get("t_ms").or_else(|| point.get("t"))?.as_i64()?;
    let lat = number(point, "lat")?;
    let lon = number(point, "lon")?;
    if t <= 0 || !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return None;
    }
    Some(json!({
        "t_ms": t,
        "lat": lat,
        "lon": lon,
        "acc_m": number(point, "acc_m").or_else(|| number(point, "acc")).unwrap_or(0.0),
        "alt_m": number(point, "alt_m").or_else(|| number(point, "alt")),
        "alt_acc_m": number(point, "alt_acc_m").or_else(|| number(point, "altAcc")),
        "brk": point.get("brk").and_then(Value::as_bool).unwrap_or(false),
    }))
}

fn number(point: &Value, key: &str) -> Option<f64> {
    point
        .get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
}

fn bad_request(message: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
}

fn too_large() -> Response {
    (
        StatusCode::PAYLOAD_TOO_LARGE,
        Json(json!({ "error": "轨迹过大" })),
    )
        .into_response()
}

fn internal(message: &str) -> Response {
    tracing::error!(error = message, "run track storage failed");
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": "track_storage_failed" })),
    )
        .into_response()
}

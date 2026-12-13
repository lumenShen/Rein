//! 跨设备活动会话 presence / 租约 / 代管关闭（ADR 0004 §6）。
//!
//! 端点：
//! - `GET /v1/active-sessions`：列出当前账号的活动会话与租约/观看端状态；
//! - `POST /v1/active-sessions/{session_id}/heartbeat`：执行端续租（5 s 心跳、60 s TTL）
//!   或观看端报到；
//! - `POST /v1/active-sessions/{session_id}/stop`：幂等停止（支持执行端自停或租约过期后
//!   由代管端 `custodial` 停止，带 `lease_epoch` fencing）。
//!
//! # 为什么只存内存而不写事件流
//!
//! presence 与租约是 60 秒 TTL 的短暂运行态，不属于业务历史（跑步/力量训练的最终结果
//! 才写日程事件）。进程重启后所有租约自然失效，客户端 5 秒心跳会重新登记。

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::routes_conv::AccountAuth;
use crate::state::AppState;

/// 租约默认 TTL（60 秒）。
pub const LEASE_TTL_MS: i64 = 60_000;
/// 观看端活跃判定窗口（60 秒）。
pub const VIEWER_TTL_MS: i64 = 60_000;
/// 已停止会话墓碑保留时长（10 分钟，用于幂等停止与 fencing）。
const STOPPED_TOMBSTONE_TTL_MS: i64 = 10 * 60 * 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Active,
    Stopped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveSession {
    pub session_id: String,
    pub kind: String,
    pub title: String,
    pub origin_device: String,
    pub owner_device: String,
    pub lease_epoch: u64,
    pub lease_until_ms: i64,
    pub last_snapshot_at: i64,
    pub status: SessionStatus,
    #[serde(default)]
    pub viewers: BTreeMap<String, i64>,
}

/// 按账号隔离的进程内活动会话表。
#[derive(Debug, Default)]
pub struct ActiveSessionStore {
    by_account: BTreeMap<AccountId, BTreeMap<String, ActiveSession>>,
}

impl ActiveSessionStore {
    pub fn list(&mut self, account_id: AccountId, now_ms: i64) -> Vec<ActiveSession> {
        let Some(sessions) = self.by_account.get_mut(&account_id) else {
            return Vec::new();
        };
        prune_sessions(sessions, now_ms);
        sessions
            .values()
            .filter(|session| session.status == SessionStatus::Active)
            .cloned()
            .collect()
    }

    pub fn clear_account(&mut self, account_id: AccountId) {
        self.by_account.remove(&account_id);
    }

    pub fn heartbeat(
        &mut self,
        account_id: AccountId,
        session_id: String,
        req: HeartbeatRequest,
        now_ms: i64,
    ) -> Result<ActiveSession, (StatusCode, &'static str)> {
        let sessions = self.by_account.entry(account_id).or_default();
        prune_sessions(sessions, now_ms);
        let ttl = req.ttl_ms.unwrap_or(LEASE_TTL_MS).clamp(5_000, 300_000);

        match req.role {
            HeartbeatRole::Owner => {
                if let Some(existing) = sessions.get_mut(&session_id) {
                    if existing.status == SessionStatus::Stopped {
                        return Err((StatusCode::CONFLICT, "session_already_stopped"));
                    }
                    if let Some(epoch) = req.lease_epoch
                        && epoch < existing.lease_epoch
                    {
                        return Err((StatusCode::CONFLICT, "stale_lease_epoch"));
                    }
                    if existing.owner_device != req.device_id {
                        if now_ms <= existing.lease_until_ms {
                            return Err((StatusCode::CONFLICT, "lease_held_by_other"));
                        }
                        // 旧执行端租约过期：新执行端接管并递增 fencing epoch。
                        existing.owner_device = req.device_id;
                        existing.lease_epoch = existing.lease_epoch.saturating_add(1);
                    }
                    if let Some(title) = req.title
                        && !title.trim().is_empty()
                    {
                        existing.title = title;
                    }
                    if let Some(kind) = req.kind
                        && !kind.trim().is_empty()
                    {
                        existing.kind = kind;
                    }
                    existing.lease_until_ms = now_ms.saturating_add(ttl);
                    existing.last_snapshot_at = now_ms;
                    prune_viewers(&mut existing.viewers, now_ms);
                    Ok(existing.clone())
                } else {
                    let created = ActiveSession {
                        session_id: session_id.clone(),
                        kind: req.kind.unwrap_or_else(|| "run".to_owned()),
                        title: req.title.unwrap_or_else(|| "进行中的任务".to_owned()),
                        origin_device: req.device_id.clone(),
                        owner_device: req.device_id,
                        lease_epoch: 1,
                        lease_until_ms: now_ms.saturating_add(ttl),
                        last_snapshot_at: now_ms,
                        status: SessionStatus::Active,
                        viewers: BTreeMap::new(),
                    };
                    sessions.insert(session_id, created.clone());
                    Ok(created)
                }
            }
            HeartbeatRole::Viewer => {
                let Some(existing) = sessions.get_mut(&session_id) else {
                    return Err((StatusCode::NOT_FOUND, "session_not_found"));
                };
                if existing.status == SessionStatus::Stopped {
                    return Err((StatusCode::CONFLICT, "session_already_stopped"));
                }
                prune_viewers(&mut existing.viewers, now_ms);
                existing.viewers.insert(req.device_id, now_ms);
                Ok(existing.clone())
            }
        }
    }

    pub fn stop(
        &mut self,
        account_id: AccountId,
        session_id: &str,
        req: &StopRequest,
        now_ms: i64,
    ) -> Result<StopOutcome, (StatusCode, &'static str)> {
        let Some(sessions) = self.by_account.get_mut(&account_id) else {
            return Ok(StopOutcome {
                already_stopped: true,
                lease_epoch: req.expected_epoch.unwrap_or(0),
            });
        };
        prune_sessions(sessions, now_ms);
        let Some(existing) = sessions.get_mut(session_id) else {
            return Ok(StopOutcome {
                already_stopped: true,
                lease_epoch: req.expected_epoch.unwrap_or(0),
            });
        };
        if existing.status == SessionStatus::Stopped {
            return Ok(StopOutcome {
                already_stopped: true,
                lease_epoch: existing.lease_epoch,
            });
        }
        if let Some(epoch) = req.expected_epoch
            && epoch < existing.lease_epoch
        {
            return Err((StatusCode::CONFLICT, "stale_lease_epoch"));
        }
        let is_owner = existing.owner_device == req.device_id;
        let lease_expired = now_ms > existing.lease_until_ms;
        if !is_owner && !lease_expired {
            return Err((StatusCode::CONFLICT, "owner_lease_active"));
        }
        existing.lease_epoch = existing.lease_epoch.saturating_add(1);
        existing.status = SessionStatus::Stopped;
        existing.last_snapshot_at = now_ms;
        existing.viewers.clear();
        Ok(StopOutcome {
            already_stopped: false,
            lease_epoch: existing.lease_epoch,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HeartbeatRole {
    Owner,
    Viewer,
}

#[derive(Debug, Deserialize)]
pub struct HeartbeatRequest {
    pub device_id: String,
    pub role: HeartbeatRole,
    pub kind: Option<String>,
    pub title: Option<String>,
    pub lease_epoch: Option<u64>,
    pub ttl_ms: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct StopRequest {
    pub device_id: String,
    pub expected_epoch: Option<u64>,
    #[allow(dead_code)]
    pub reason: Option<String>,
}

#[derive(Debug)]
pub struct StopOutcome {
    pub already_stopped: bool,
    pub lease_epoch: u64,
}

fn valid_session_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 80
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == ':')
}

fn prune_viewers(viewers: &mut BTreeMap<String, i64>, now_ms: i64) {
    viewers.retain(|_, seen| now_ms.saturating_sub(*seen) <= VIEWER_TTL_MS);
}

fn prune_sessions(sessions: &mut BTreeMap<String, ActiveSession>, now_ms: i64) {
    sessions.retain(|_, session| match session.status {
        SessionStatus::Active => true,
        SessionStatus::Stopped => {
            now_ms.saturating_sub(session.last_snapshot_at) <= STOPPED_TOMBSTONE_TTL_MS
        }
    });
    for session in sessions.values_mut() {
        prune_viewers(&mut session.viewers, now_ms);
    }
}

fn session_json(session: &ActiveSession, now_ms: i64) -> serde_json::Value {
    let active_viewers: Vec<&String> = session.viewers.keys().collect();
    json!({
        "session_id": session.session_id,
        "kind": session.kind,
        "title": session.title,
        "origin_device": session.origin_device,
        "owner_device": session.owner_device,
        "lease_epoch": session.lease_epoch,
        "lease_until_ms": session.lease_until_ms,
        "last_snapshot_at": session.last_snapshot_at,
        "owner_alive": now_ms <= session.lease_until_ms,
        "active_viewers": active_viewers,
        "status": session.status,
    })
}

/// `GET /v1/active-sessions`
pub(crate) async fn list_sessions(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let now_ms = Timestamp::system_now().as_millis();
    let sessions = state
        .active_sessions
        .lock()
        .map(|mut store| store.list(account_id, now_ms))
        .unwrap_or_default();
    let rows: Vec<_> = sessions
        .iter()
        .map(|session| session_json(session, now_ms))
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "server_now_ms": now_ms,
            "sessions": rows,
        })),
    )
        .into_response()
}

/// `POST /v1/active-sessions/{session_id}/heartbeat`
pub(crate) async fn heartbeat_session(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(session_id): Path<String>,
    Json(req): Json<HeartbeatRequest>,
) -> Response {
    if !valid_session_id(&session_id) || req.device_id.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_session_or_device" })),
        )
            .into_response();
    }
    let now_ms = Timestamp::system_now().as_millis();
    let result = state
        .active_sessions
        .lock()
        .map(|mut store| store.heartbeat(account_id, session_id, req, now_ms));
    match result {
        Ok(Ok(session)) => (
            StatusCode::OK,
            Json(json!({
                "server_now_ms": now_ms,
                "session": session_json(&session, now_ms),
            })),
        )
            .into_response(),
        Ok(Err((status, code))) => (status, Json(json!({ "error": code }))).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "session_store_poisoned" })),
        )
            .into_response(),
    }
}

/// `POST /v1/active-sessions/{session_id}/stop`
pub(crate) async fn stop_session(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(session_id): Path<String>,
    Json(req): Json<StopRequest>,
) -> Response {
    if !valid_session_id(&session_id) || req.device_id.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_session_or_device" })),
        )
            .into_response();
    }
    let now_ms = Timestamp::system_now().as_millis();
    let result = state
        .active_sessions
        .lock()
        .map(|mut store| store.stop(account_id, &session_id, &req, now_ms));
    match result {
        Ok(Ok(outcome)) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "session_id": session_id,
                "already_stopped": outcome.already_stopped,
                "lease_epoch": outcome.lease_epoch,
                "server_now_ms": now_ms,
            })),
        )
            .into_response(),
        Ok(Err((status, code))) => (status, Json(json!({ "error": code }))).into_response(),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "session_store_poisoned" })),
        )
            .into_response(),
    }
}

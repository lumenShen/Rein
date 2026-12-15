//! 目标循环 HTTP 端点。
//!
//! 一个目标 = 一个会话里自动推进的多轮任务。每一轮都是普通 Run（各自的流与终态），
//! 所以协议层不需要知道“目标”这个概念；只有宿主在这里推进轮次。

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{ConversationId, DeviceId, RunId};
use serde_json::{Value, json};

use crate::AppState;
use crate::routes_conv::AccountAuth;
use crate::routes_run::{prepare_run, spawn_run};

fn device_of(headers: &HeaderMap) -> Option<DeviceId> {
    headers
        .get("x-rein-device")
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| DeviceId::parse(raw.trim()).ok())
}

fn error(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "error": code, "message": message }))).into_response()
}

/// `GET /v1/goals?conversation_id=...`
pub(crate) async fn list_goals(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Query(query): Query<BTreeMap<String, String>>,
) -> Response {
    let filter = match query.get("conversation_id") {
        Some(raw) => match ConversationId::parse(raw) {
            Ok(id) => Some(id),
            Err(_) => {
                return error(
                    StatusCode::BAD_REQUEST,
                    "invalid_conversation",
                    "conversation_id 不合法",
                );
            }
        },
        None => None,
    };
    let goals: Vec<Value> = state
        .goal_list(account_id)
        .into_iter()
        .filter(|goal| filter.is_none_or(|id| goal.conversation_id == id))
        .map(|goal| goal.json())
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "goals": goals,
            "config_path": state.goal_path(),
        })),
    )
        .into_response()
}

/// `POST /v1/goals`：开启目标循环（第 1 轮就是用户的目标原话）。
pub(crate) async fn create_goal(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let Some(raw_conversation) = body.get("conversation_id").and_then(Value::as_str) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "缺少字符串字段 conversation_id",
        );
    };
    let Some(objective) = body
        .get("objective")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
    else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "objective 不能为空",
        );
    };
    let Ok(conversation_id) = ConversationId::parse(raw_conversation) else {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_conversation",
            "conversation_id 不合法",
        );
    };
    let owner = state.with_ports(|ports| ports.conversation_owner(conversation_id));
    if !matches!(owner, Some(owner) if owner == account_id) {
        return error(
            StatusCode::FORBIDDEN,
            "account_mismatch",
            "会话不属于当前账号，或会话不存在",
        );
    }
    if !state.tool_enabled(account_id, "goal") {
        return error(
            StatusCode::CONFLICT,
            "goal_connector_disabled",
            "「目标循环」连接器未启用：请先在 AI 连接器中导入并打开它",
        );
    }

    // 同一会话重新 /goal：旧目标被替换，旧 Run 取消（避免两个循环同时改同一件事）。
    if let Some(existing) = state.goal_for(account_id, conversation_id) {
        if existing.status.auto_runs() {
            if let Some(run_id) = existing.active_run {
                state.request_cancel(run_id);
            }
        }
    }

    let goal = state.goal_start(account_id, conversation_id, objective);
    let run_id = RunId::new();
    // 先绑定再 prepare：prepare 失败时才能把目标暂停，而不是留一条永远等待的目标。
    state.goal_attach_run(account_id, &goal.goal_id, run_id);
    if let Err(start) = prepare_run(
        &state,
        account_id,
        conversation_id,
        run_id,
        &goal.objective,
        true,
    ) {
        state.goal_pause_by_run(account_id, run_id, "目标循环第 1 轮无法启动");
        return error(start.status, start.code, start.message);
    }
    spawn_run(
        &state,
        account_id,
        conversation_id,
        run_id,
        goal.objective.clone(),
        device_of(&headers),
    );

    (
        StatusCode::CREATED,
        Json(json!({
            "goal": goal.json(),
            "run_id": run_id.to_string(),
        })),
    )
        .into_response()
}

/// `POST /v1/goals/{goal_id}/stop`
pub(crate) async fn stop_goal(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(goal_id): Path<String>,
) -> Response {
    let Some(goal) = state.goal_get(account_id, &goal_id) else {
        return error(StatusCode::NOT_FOUND, "goal_not_found", "目标不存在");
    };
    if let Some(run_id) = goal.active_run {
        state.request_cancel(run_id);
    }
    let Some(stopped) = state.goal_stop(account_id, &goal_id) else {
        return error(StatusCode::NOT_FOUND, "goal_not_found", "目标不存在");
    };
    (StatusCode::OK, Json(json!({ "goal": stopped.json() }))).into_response()
}

/// `POST /v1/goals/{goal_id}/resume`
pub(crate) async fn resume_goal(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(goal_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(current) = state.goal_get(account_id, &goal_id) else {
        return error(StatusCode::NOT_FOUND, "goal_not_found", "目标不存在");
    };
    if !state.tool_enabled(account_id, "goal") {
        return error(
            StatusCode::CONFLICT,
            "goal_connector_disabled",
            "「目标循环」连接器未启用：请先在 AI 连接器中导入并打开它",
        );
    }
    let Ok(resumed) = state.goal_resume(account_id, &goal_id) else {
        return error(
            StatusCode::CONFLICT,
            "goal_not_resumable",
            &format!("目标状态是「{}」，不能继续", current.status_label()),
        );
    };
    let run_id = RunId::new();
    state.goal_attach_run(account_id, &goal_id, run_id);
    let prompt = resumed.resume_prompt();
    if let Err(start) = prepare_run(
        &state,
        account_id,
        resumed.conversation_id,
        run_id,
        &prompt,
        false,
    ) {
        state.goal_pause_by_run(account_id, run_id, "目标循环下一轮无法启动");
        return error(start.status, start.code, start.message);
    }
    spawn_run(
        &state,
        account_id,
        resumed.conversation_id,
        run_id,
        prompt,
        device_of(&headers),
    );
    (
        StatusCode::ACCEPTED,
        Json(json!({
            "goal": resumed.json(),
            "run_id": run_id.to_string(),
        })),
    )
        .into_response()
}

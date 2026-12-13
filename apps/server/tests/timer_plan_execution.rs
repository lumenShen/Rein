//! 正计时与计划执行：`POST /v1/timer` 的两条新命令。
//!
//! 领域层的规则（读数连续、末颗用计划时长、计划完成后清空）在 `crates/domain` 的
//! `timer` 单测里逐条覆盖；这里锁的是**端口行为**：
//!
//! 1. `start_count_up` 真的把文档切到 `count_up`，`remaining_ms` 为 null、`elapsed_ms` 在走；
//! 2. 正计时收尾会写一条**完整**的专注记录（用户主动收尾，不该记成「中途停下」）；
//! 3. `start_plan` 逐颗执行，末颗用计划里的时长而不是配置值，跑完清空计划；
//! 4. 坏计划（空 / 0 毫秒 / 超 24 颗）是 400，且不写事件。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::AccountId;
use rein_server::{AppState, app, shared_state};
use serde_json::{Value, json};
use tower::ServiceExt;

const MINUTE_MS: i64 = 60_000;

async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: AccountId,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if !body.is_null() {
        builder = builder.header("content-type", "application/json");
    }
    builder = builder.header("x-rein-account", account.to_string());
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let response = app(Arc::clone(state))
        .oneshot(builder.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, parsed)
}

async fn timer(state: &Arc<AppState>, account: AccountId) -> Value {
    let (status, body) = call(state, "GET", "/v1/timer", account, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "GET /v1/timer 必须 200: {body}");
    body
}

async fn command(state: &Arc<AppState>, account: AccountId, body: Value) -> Value {
    let (status, response) = call(state, "POST", "/v1/timer", account, body).await;
    assert_eq!(status, StatusCode::OK, "命令必须成功: {response}");
    response
}

/// 专注记录（`rein.focus` 日程条目）。
async fn focus_records(state: &Arc<AppState>, account: AccountId) -> Vec<Value> {
    let now = rein_domain::time::Timestamp::system_now().as_millis();
    let uri = format!(
        "/v1/agenda?from={}&to={}",
        now - 86_400_000,
        now + 86_400_000
    );
    let (status, body) = call(state, "GET", &uri, account, Value::Null).await;
    assert_eq!(status, StatusCode::OK, "GET /v1/agenda 必须 200: {body}");
    body["items"]
        .as_array()
        .expect("items 必须是数组")
        .iter()
        .filter(|item| item["source_plugin"] == "rein.focus")
        .cloned()
        .collect()
}

/// 1) 正计时：没有终点锚点，读数往上走。
#[tokio::test]
async fn count_up_has_no_end_anchor_and_a_growing_reading() {
    let state = shared_state();
    let account = AccountId::new();

    command(&state, account, json!({ "command": "start_count_up" })).await;
    let doc = timer(&state, account).await;
    assert_eq!(doc["mode"], "count_up", "{doc}");
    assert_eq!(doc["status"], "running", "{doc}");
    assert_eq!(
        doc["ends_at_server_ms"],
        Value::Null,
        "正计时没有终点: {doc}"
    );
    assert_eq!(
        doc["remaining_ms"],
        Value::Null,
        "正计时没有「还剩」: {doc}"
    );
    assert!(
        doc["elapsed_ms"].as_i64().unwrap_or(-1) >= 0,
        "正计时一开始就该有读数: {doc}"
    );

    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let doc = timer(&state, account).await;
    assert!(
        doc["elapsed_ms"].as_i64().unwrap_or(0) >= 1_000,
        "读数应在走: {doc}"
    );

    // 暂停冻结：等一会儿读数不变。
    command(&state, account, json!({ "command": "pause" })).await;
    let frozen = timer(&state, account).await["elapsed_ms"].as_i64().unwrap();
    tokio::time::sleep(Duration::from_millis(600)).await;
    let after = timer(&state, account).await["elapsed_ms"].as_i64().unwrap();
    assert_eq!(after, frozen, "暂停期间不累加");

    // 结束正计时：回空闲。
    command(&state, account, json!({ "command": "skip" })).await;
    let doc = timer(&state, account).await;
    assert_eq!(doc["status"], "idle", "{doc}");
    assert_eq!(doc["mode"], "focus", "{doc}");
    assert_eq!(doc["elapsed_ms"], Value::Null, "{doc}");
}

/// 2) 正计时收尾写一条**完整**记录（不是「中途停下」）。
#[tokio::test]
async fn count_up_records_a_complete_focus_entry() {
    let state = shared_state();
    let account = AccountId::new();

    command(&state, account, json!({ "command": "start_count_up" })).await;
    tokio::time::sleep(Duration::from_millis(1_200)).await;
    command(&state, account, json!({ "command": "skip" })).await;

    let records = focus_records(&state, account).await;
    assert_eq!(records.len(), 1, "应写一条专注记录: {records:?}");
    let title = records[0]["title"].as_str().expect("title");
    assert!(
        title.starts_with("专注 ") && !title.contains("中止"),
        "正计时是主动收尾，记成完整段: {title}"
    );
}

/// 3) 计划执行：逐颗推进，末颗用计划里的时长，跑完清空计划。
#[tokio::test]
async fn plan_runs_round_by_round() {
    let state = shared_state();
    let account = AccountId::new();
    // 配置故意保持 25 分钟，验证末颗用的是**计划里**的 12 分钟。
    let rounds = json!([
        { "focus_ms": 25 * MINUTE_MS, "break_after_ms": 5 * MINUTE_MS, "long_break": false },
        { "focus_ms": 12 * MINUTE_MS, "break_after_ms": null, "long_break": false },
    ]);

    let ack = command(
        &state,
        account,
        json!({ "command": "start_plan", "rounds": rounds }),
    )
    .await;
    assert_eq!(ack["mode"], "focus", "{ack}");
    assert_eq!(ack["plan"]["index"], 0, "{ack}");
    assert_eq!(
        ack["plan"]["rounds"].as_array().map(Vec::len),
        Some(2),
        "{ack}"
    );

    // 第一颗跑过 1 秒再结束：短于 1 秒的段是误点，不记账（见 `MIN_RECORDED_FOCUS_MS`）。
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    command(&state, account, json!({ "command": "skip" })).await;
    let doc = timer(&state, account).await;
    assert_eq!(
        doc["mode"], "short_break",
        "第一颗后进这一颗声明的短休: {doc}"
    );
    assert_eq!(doc["plan"]["index"], 0, "休息期间仍停在第 1 颗: {doc}");

    // 跳过休息 → 进第二颗，时长取计划里的 12 分钟。
    command(&state, account, json!({ "command": "skip" })).await;
    let doc = timer(&state, account).await;
    assert_eq!(doc["mode"], "focus", "{doc}");
    assert_eq!(doc["plan"]["index"], 1, "{doc}");
    let ends_at = doc["ends_at_server_ms"].as_i64().expect("ends_at");
    let started_at = doc["started_at_server_ms"].as_i64().expect("started_at");
    assert_eq!(
        ends_at - started_at,
        12 * MINUTE_MS,
        "末颗用计划里的时长，而不是配置的 25 分钟: {doc}"
    );

    // 末颗同样跑过 1 秒再结束。
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    // 末颗没有声明休息 → 计划完成，回空闲并清空计划。
    command(&state, account, json!({ "command": "skip" })).await;
    let doc = timer(&state, account).await;
    assert_eq!(doc["status"], "idle", "{doc}");
    assert_eq!(doc["plan"], Value::Null, "计划完成后必须清空: {doc}");
    assert_eq!(doc["cycle_index"], 2, "两颗都记进循环进度: {doc}");

    // 两颗各写一条专注记录；两颗都是提前结束，所以都带「（中止）」后缀。
    let records = focus_records(&state, account).await;
    assert_eq!(records.len(), 2, "每颗结束都应记账: {records:?}");
    for record in &records {
        let title = record["title"].as_str().expect("title");
        assert!(
            title.contains("（中止）"),
            "提前结束的颗按实际投入记账: {title}"
        );
    }
}

/// 4) 坏计划是 400，且不写事件。
#[tokio::test]
async fn invalid_plans_are_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    for body in [
        json!({ "command": "start_plan" }),
        json!({ "command": "start_plan", "rounds": [] }),
        json!({ "command": "start_plan", "rounds": [{ "focus_ms": 0, "break_after_ms": null, "long_break": false }] }),
    ] {
        let (status, response) = call(&state, "POST", "/v1/timer", account, body.clone()).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "坏计划必须 400（{body}）: {response}"
        );
    }

    let doc = timer(&state, account).await;
    assert_eq!(doc["revision"], 0, "被拒绝的计划不得写事件: {doc}");
    assert_eq!(doc["status"], "idle", "{doc}");
}

/// 5) 计划的休息用「这一颗声明的长休」，而不是按配置重新判断。
#[tokio::test]
async fn plan_long_break_comes_from_the_round() {
    let state = shared_state();
    let account = AccountId::new();
    let rounds = json!([
        { "focus_ms": 20 * MINUTE_MS, "break_after_ms": 30 * MINUTE_MS, "long_break": true },
        { "focus_ms": 20 * MINUTE_MS, "break_after_ms": null, "long_break": false },
    ]);
    command(
        &state,
        account,
        json!({ "command": "start_plan", "rounds": rounds }),
    )
    .await;
    command(&state, account, json!({ "command": "skip" })).await;

    let doc = timer(&state, account).await;
    assert_eq!(doc["mode"], "long_break", "计划说是长休就是长休: {doc}");
    let ends_at = doc["ends_at_server_ms"].as_i64().expect("ends_at");
    let started_at = doc["started_at_server_ms"].as_i64().expect("started_at");
    assert_eq!(ends_at - started_at, 30 * MINUTE_MS, "{doc}");
}

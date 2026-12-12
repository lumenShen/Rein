//! 番茄钟 HTTP 端点（`GET /v1/timer`、`POST /v1/timer`）的行为测试。
//!
//! 这些用例锁定的是「NSH 壳能不能真的用番茄钟」这份契约：
//!
//! - 读：服务端折叠 `timer:main` 的快照流，并由**服务端**算 `remaining_ms` /
//!   `server_now_ms`；空流返回 `idle`（不是 404）；历史不可读时 409；
//! - 写：六种语义命令 + `idempotency-key` + 限流；非法迁移 409 且**不写事件**，
//!   非法配置 400 且不写事件；`Accepted` 时扇出给订阅了 `timer:main` 的 WS 会话，
//!   `Duplicate` 不重复扇出；
//! - 隔离：`timer:` 流按账号隔离，别人看不到本账号的倒计时。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::timer::{TimerCommand, TimerDoc};
use rein_protocol::event::TIMER_CHANGED;
use rein_protocol::{EventEnvelope, EventKind, ServerFrame};
use rein_server::{AppState, AuthState, WriteRateLimit, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use rein_server_sync::RetentionPolicy;
use serde_json::{Value, json};
use tower::ServiceExt;

/// 默认专注时长的毫秒数（`TimerConfig::default().focus_ms`）。
const FOCUS_MS: i64 = 25 * 60 * 1_000;

/// 发送一次请求并解析 JSON 响应；`body` 为 `Value::Null` 时发送空请求体。
async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
    headers: &[(&str, &str)],
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if !body.is_null() {
        builder = builder.header("content-type", "application/json");
    }
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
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

/// 读当前番茄钟状态。
async fn get_timer(state: &Arc<AppState>, account: AccountId) -> (StatusCode, Value) {
    call(state, "GET", "/v1/timer", Some(account), &[], Value::Null).await
}

/// 发一条番茄钟命令（可带 `idempotency-key`）。
async fn post_timer(
    state: &Arc<AppState>,
    account: AccountId,
    body: Value,
    idempotency_key: Option<&str>,
) -> (StatusCode, Value) {
    let mut headers = Vec::new();
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key", key));
    }
    call(state, "POST", "/v1/timer", Some(account), &headers, body).await
}

/// 该账号 `timer:main` 上的全部事件（用于断言「被拒绝的请求没有落事件」）。
fn timer_events(state: &Arc<AppState>, account: AccountId) -> Vec<EventEnvelope> {
    state
        .with_backend_mut(|backend| backend.events_for(account, &StreamId::timer()))
        .expect("内存后端读取事件不应失败")
}

/// 直接往 `timer:main` 追加一条事件（绕过写端点，模拟历史/客户端直写）。
fn append_raw_event(state: &Arc<AppState>, account: AccountId, kind: &str, payload: Value) -> u64 {
    state.with_backend_mut(|backend| {
        let stream = StreamId::timer();
        let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
        let event = EventEnvelope::new(
            account,
            stream,
            seq,
            EventKind::parse(kind).expect("测试使用的事件种类必须合法"),
            // 信封时间用系统时钟：保留窗口的年龄判定依赖它。
            Timestamp::system_now(),
            payload,
        );
        EventSink::append(backend, &event).expect("写入事件");
        seq
    })
}

/// 构造一份处于 `running` 的真实快照载荷（与写端点落库的形状一致）。
fn running_snapshot(device: DeviceId, now: Timestamp) -> Value {
    let mut doc = TimerDoc::new(device);
    doc.apply(&TimerCommand::Start, now, device).expect("start");
    serde_json::to_value(&doc).expect("快照必须可序列化")
}

/// 1) 空流 → `idle` / `revision 0` / `cursor 0` / `remaining_ms null`（不是 404）。
#[tokio::test]
async fn empty_stream_returns_idle_default() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_timer(&state, account).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "空流是 idle 而不是 404（从没开始过番茄钟的账号本来就是空闲）: {body}"
    );
    assert_eq!(body["status"], "idle");
    assert_eq!(body["revision"], 0);
    assert_eq!(body["cursor"], 0, "空流的 cursor 必须是 0: {body}");
    assert_eq!(body["remaining_ms"], Value::Null);
    assert_eq!(body["mode"], "focus");
    assert_eq!(body["cycle_index"], 0);
    assert_eq!(body["started_at_server_ms"], Value::Null);
    assert_eq!(body["ends_at_server_ms"], Value::Null);
    assert_eq!(body["config"]["focus_ms"], FOCUS_MS);
    assert_eq!(body["config"]["short_break_ms"], 300_000);
    assert_eq!(body["config"]["long_break_ms"], 900_000);
    assert_eq!(body["config"]["cycles_before_long_break"], 4);
    assert_eq!(
        body["updated_by"],
        format!("dev_{}", account.as_uuid()),
        "HTTP 请求的更新者是按账号派生的合成设备"
    );
    assert!(
        body["server_now_ms"].as_i64().is_some_and(|now| now > 0),
        "服务端必须给出自己的当前时刻: {body}"
    );
}

/// 2) `start` → `running`，`ends_at_server_ms ≈ now + focus_ms`，`remaining_ms > 0`。
#[tokio::test]
async fn start_anchors_ends_at_to_server_time() {
    let state = shared_state();
    let account = AccountId::new();
    let before = Timestamp::system_now().as_millis();

    let (status, body) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "running");
    assert_eq!(body["revision"], 1, "首次写入的 revision 必须是 1: {body}");
    assert_eq!(body["seq"], 1, "首条事件的 seq 必须是 1: {body}");
    let ends = body["ends_at_server_ms"]
        .as_i64()
        .expect("running 必须带 ends_at_server_ms");
    assert!(
        ends >= before + FOCUS_MS,
        "ends 必须是服务端时刻 + focus_ms（不能早于请求前 + focus）: {body}"
    );
    assert!(
        ends <= Timestamp::system_now().as_millis() + FOCUS_MS,
        "ends 不能晚于请求后 + focus_ms: {body}"
    );
    assert!(
        body["remaining_ms"]
            .as_i64()
            .is_some_and(|remaining| remaining > 0 && remaining <= FOCUS_MS),
        "remaining_ms 必须由服务端算出且落在 0..=focus_ms: {body}"
    );

    // GET 必须看到同一份状态（锚点与 revision 一致）。
    let (status, snapshot) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{snapshot}");
    assert_eq!(snapshot["status"], "running");
    assert_eq!(snapshot["revision"], 1);
    assert_eq!(snapshot["cursor"], 1);
    assert_eq!(snapshot["ends_at_server_ms"], ends);
    assert!(
        snapshot["started_at_server_ms"]
            .as_i64()
            .is_some_and(|started| ends - started == FOCUS_MS),
        "started_at 与 ends_at 的差必须正好是 focus_ms: {snapshot}"
    );
}

/// 3) `pause` → `paused`，`remaining_ms` 冻结，`ends_at_server_ms` 归 null。
#[tokio::test]
async fn pause_freezes_remaining_and_clears_anchor() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, started) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{started}");

    // 跑一小会儿，让冻结值与 focus_ms 有可观察的差。
    tokio::time::sleep(Duration::from_millis(30)).await;
    let (status, paused) = post_timer(&state, account, json!({ "command": "pause" }), None).await;
    assert_eq!(status, StatusCode::OK, "{paused}");
    assert_eq!(paused["status"], "paused");
    assert_eq!(
        paused["ends_at_server_ms"],
        Value::Null,
        "暂停后没有锚点: {paused}"
    );
    let frozen = paused["remaining_ms"]
        .as_i64()
        .expect("暂停必须给出冻结的剩余时间");
    assert!(
        frozen > 0 && frozen < FOCUS_MS,
        "冻结值必须是「focus_ms 减去已经跑过的时间」: {paused}"
    );

    // 两次读取之间剩余时间不再变化（暂停 = 冻结，而不是继续倒计时）。
    let (_, first) = get_timer(&state, account).await;
    tokio::time::sleep(Duration::from_millis(20)).await;
    let (_, second) = get_timer(&state, account).await;
    assert_eq!(first["status"], "paused");
    assert_eq!(first["remaining_ms"], json!(frozen));
    assert_eq!(
        second["remaining_ms"],
        json!(frozen),
        "暂停期间 remaining_ms 必须不变: {second}"
    );
    assert_eq!(second["ends_at_server_ms"], Value::Null);
}

/// 4) `resume` → 重新算 `ends_at_server_ms`（= 现在 + 冻结的剩余时间）。
#[tokio::test]
async fn resume_recomputes_anchor_from_frozen_remaining() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    tokio::time::sleep(Duration::from_millis(20)).await;
    let (status, paused) = post_timer(&state, account, json!({ "command": "pause" }), None).await;
    assert_eq!(status, StatusCode::OK, "{paused}");
    let frozen = paused["remaining_ms"].as_i64().expect("冻结值");
    assert!(frozen > 0 && frozen < FOCUS_MS, "{paused}");

    // 暂停期间可以过很久；resume 的锚点必须只看冻结值 + 现在的服务端时刻。
    tokio::time::sleep(Duration::from_millis(40)).await;
    let before = Timestamp::system_now().as_millis();
    let (status, resumed) = post_timer(&state, account, json!({ "command": "resume" }), None).await;
    assert_eq!(status, StatusCode::OK, "{resumed}");
    assert_eq!(resumed["status"], "running");
    let ends = resumed["ends_at_server_ms"]
        .as_i64()
        .expect("恢复后必须有新锚点");
    assert!(
        ends >= before + frozen,
        "恢复后的 ends 必须是「现在 + 冻结的剩余时间」: {resumed}"
    );
    assert!(
        ends <= Timestamp::system_now().as_millis() + frozen,
        "恢复后的 ends 不能比「现在 + 冻结值」晚太多: {resumed}"
    );
    assert!(
        resumed["remaining_ms"]
            .as_i64()
            .is_some_and(|remaining| (remaining - frozen).abs() <= 1_000),
        "恢复后剩余时间必须接上冻结值（误差 1s 内）: {resumed}"
    );

    let (_, snapshot) = get_timer(&state, account).await;
    assert_eq!(snapshot["status"], "running");
    assert_eq!(snapshot["ends_at_server_ms"], ends);
}

/// 5) `reset` → `idle`，`remaining_ms` null，`cycle_index` 归零。
#[tokio::test]
async fn reset_returns_to_idle_and_zeroes_cycle() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, skipped) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK, "{skipped}");
    assert_eq!(skipped["status"], "running");
    let (_, mid) = get_timer(&state, account).await;
    assert_eq!(mid["cycle_index"], 1, "跳过一次专注后计数应为 1: {mid}");
    assert_eq!(mid["mode"], "short_break", "{mid}");

    let (status, reset) = post_timer(&state, account, json!({ "command": "reset" }), None).await;
    assert_eq!(status, StatusCode::OK, "{reset}");
    assert_eq!(reset["status"], "idle");
    assert_eq!(reset["ends_at_server_ms"], Value::Null);
    assert_eq!(reset["remaining_ms"], Value::Null);

    let (status, snapshot) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{snapshot}");
    assert_eq!(snapshot["status"], "idle");
    assert_eq!(snapshot["mode"], "focus");
    assert_eq!(snapshot["cycle_index"], 0, "reset 必须把循环进度归零");
    assert_eq!(snapshot["remaining_ms"], Value::Null);
    assert_eq!(snapshot["started_at_server_ms"], Value::Null);
    assert_eq!(snapshot["ends_at_server_ms"], Value::Null);
    assert_eq!(snapshot["revision"], 3);
}

/// 6) `idle` 下 `pause` → 409 `TIMER_INVALID_TRANSITION`，且**不产生事件**。
#[tokio::test]
async fn pause_while_idle_is_rejected_without_events() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_timer(&state, account, json!({ "command": "pause" }), None).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"], "TIMER_INVALID_TRANSITION");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("idle") && message.contains("pause")),
        "错误信息必须说明「当前状态 + 命令」: {body}"
    );

    assert!(
        timer_events(&state, account).is_empty(),
        "被拒绝的迁移不得写事件"
    );
    let (status, snapshot) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{snapshot}");
    assert_eq!(snapshot["status"], "idle");
    assert_eq!(snapshot["revision"], 0, "被拒绝的命令不得改变 revision");
    assert_eq!(snapshot["cursor"], 0, "被拒绝的命令不得分配 seq");

    // idle 下 `resume` 同样非法。
    let (status, body) = post_timer(&state, account, json!({ "command": "resume" }), None).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"], "TIMER_INVALID_TRANSITION");
    assert!(timer_events(&state, account).is_empty());
}

/// 7) `paused` 下再 `pause` → 409，且事件数不变。
#[tokio::test]
async fn pause_while_paused_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = post_timer(&state, account, json!({ "command": "pause" }), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(timer_events(&state, account).len(), 2);

    let (status, body) = post_timer(&state, account, json!({ "command": "pause" }), None).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["error"], "TIMER_INVALID_TRANSITION");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("paused")),
        "{body}"
    );
    assert_eq!(
        timer_events(&state, account).len(),
        2,
        "被拒绝的 pause 不得写事件"
    );
    let (_, snapshot) = get_timer(&state, account).await;
    assert_eq!(snapshot["revision"], 2);
    assert_eq!(snapshot["status"], "paused");
}

/// 8) `update_config` 改 `focus_ms` → 200，后续 `start` 用新时长。
#[tokio::test]
async fn update_config_changes_focus_duration() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_timer(
        &state,
        account,
        json!({
            "command": "update_config",
            "config": {
                "focus_ms": 60_000,
                "short_break_ms": 60_000,
                "long_break_ms": 120_000,
                "cycles_before_long_break": 2,
            },
        }),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "idle", "改配置不改变运行状态: {body}");
    assert_eq!(body["revision"], 1);

    let (_, snapshot) = get_timer(&state, account).await;
    assert_eq!(snapshot["config"]["focus_ms"], 60_000);
    assert_eq!(snapshot["config"]["short_break_ms"], 60_000);
    assert_eq!(snapshot["config"]["long_break_ms"], 120_000);
    assert_eq!(snapshot["config"]["cycles_before_long_break"], 2);

    let (status, started) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{started}");
    let ends = started["ends_at_server_ms"].as_i64().expect("ends");
    assert!(ends > 0);
    assert!(
        started["remaining_ms"]
            .as_i64()
            .is_some_and(|remaining| remaining > 0 && remaining <= 60_000),
        "start 必须用**新**的 focus_ms: {started}"
    );

    let (_, running) = get_timer(&state, account).await;
    let started_at = running["started_at_server_ms"]
        .as_i64()
        .expect("started_at");
    assert_eq!(
        running["ends_at_server_ms"].as_i64().expect("ends") - started_at,
        60_000,
        "新配置的专注时长必须正好是 60s: {running}"
    );
}

/// 9) `update_config` 非法（`focus_ms = 0`）→ 400 且无事件。
#[tokio::test]
async fn update_config_rejects_invalid_duration_without_events() {
    let state = shared_state();
    let account = AccountId::new();

    for config in [
        json!({ "focus_ms": 0, "short_break_ms": 300_000, "long_break_ms": 900_000, "cycles_before_long_break": 4 }),
        json!({ "focus_ms": 1_500_000, "short_break_ms": 300_000, "long_break_ms": 900_000, "cycles_before_long_break": 0 }),
        json!({ "focus_ms": 1_500_000, "short_break_ms": 1, "long_break_ms": 900_000, "cycles_before_long_break": 4 }),
        json!({ "focus_ms": "1500000", "short_break_ms": 300_000, "long_break_ms": 900_000, "cycles_before_long_break": 4 }),
        json!({ "focus_ms": 1_500_000 }),
    ] {
        let (status, body) = post_timer(
            &state,
            account,
            json!({ "command": "update_config", "config": config }),
            None,
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "非法配置必须 400: {config} → {body}"
        );
        assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
    }

    // 缺 config / 未知命令 / 普通命令夹带 config 同样是 400。
    for body in [
        json!({ "command": "update_config" }),
        json!({ "command": "explode" }),
        json!({ "command": "start", "config": { "focus_ms": 60_000 } }),
        json!({}),
    ] {
        let (status, error) = post_timer(&state, account, body.clone(), None).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{body} → {error}");
    }

    assert!(
        timer_events(&state, account).is_empty(),
        "被拒绝的配置不得写事件"
    );
    let (_, snapshot) = get_timer(&state, account).await;
    assert_eq!(snapshot["revision"], 0);
    assert_eq!(snapshot["config"]["focus_ms"], FOCUS_MS, "配置必须保持默认");

    // 合法配置仍然能写（证明上面的 400 不是「整个端点坏了」）。
    let (status, body) = post_timer(
        &state,
        account,
        json!({ "command": "update_config", "config": {
            "focus_ms": 60_000,
            "short_break_ms": 300_000,
            "long_break_ms": 900_000,
            "cycles_before_long_break": 4,
        }}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(timer_events(&state, account).len(), 1);
}

/// 10) 同 `idempotency-key` 重发 `start` → 同一 `seq`、`revision` 只加一。
#[tokio::test]
async fn same_idempotency_key_is_deduplicated() {
    let state = shared_state();
    let account = AccountId::new();
    let key = OpId::new().to_string();

    let (status, first) =
        post_timer(&state, account, json!({ "command": "start" }), Some(&key)).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["seq"], 1);

    // 重发：服务端重新折叠会算出不同的锚点，因此必须复用首次载荷才能拿回同一结果。
    let (status, duplicate) =
        post_timer(&state, account, json!({ "command": "start" }), Some(&key)).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "幂等重发仍必须 200（同一结果）: {duplicate}"
    );
    assert_eq!(duplicate["seq"], first["seq"], "重发必须拿回首次的 seq");
    assert_eq!(
        duplicate["revision"], first["revision"],
        "重发必须拿回首次的 revision"
    );
    assert_eq!(duplicate["status"], "running");
    assert_eq!(
        duplicate["ends_at_server_ms"], first["ends_at_server_ms"],
        "重发必须拿回首次的锚点"
    );

    assert_eq!(
        timer_events(&state, account).len(),
        1,
        "幂等重发不得产生第二条事件"
    );
    let (_, snapshot) = get_timer(&state, account).await;
    assert_eq!(snapshot["revision"], 1, "GET 只能看到一次状态变更");
    assert_eq!(snapshot["cursor"], 1);
}

/// 11) `remaining_ms` 随 `server_now_ms` 递减（同一份状态、两次读取）。
#[tokio::test]
async fn remaining_ms_decreases_between_reads() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);

    let (_, first) = get_timer(&state, account).await;
    tokio::time::sleep(Duration::from_millis(40)).await;
    let (_, second) = get_timer(&state, account).await;

    let first_now = first["server_now_ms"].as_i64().expect("server_now_ms");
    let second_now = second["server_now_ms"].as_i64().expect("server_now_ms");
    let first_remaining = first["remaining_ms"].as_i64().expect("remaining_ms");
    let second_remaining = second["remaining_ms"].as_i64().expect("remaining_ms");
    assert!(
        second_now > first_now,
        "两次读取的 server_now_ms 必须前进: {first} / {second}"
    );
    assert!(
        second_remaining < first_remaining,
        "运行中 remaining_ms 必须随服务端时间递减: {first} / {second}"
    );
    assert_eq!(
        first_remaining - second_remaining,
        second_now - first_now,
        "递减量必须等于两次读取之间流逝的服务端时间"
    );
    // 同一份状态（revision/cursor 不变），只是时间在走。
    assert_eq!(first["revision"], second["revision"]);
    assert_eq!(first["ends_at_server_ms"], second["ends_at_server_ms"]);
}

/// 12) 限流命中 → 429 + `retry_after_ms`，且被限流的请求不产生事件。
#[tokio::test]
async fn rate_limit_returns_429_without_events() {
    let state = Arc::new(AppState::with_auth_and_write_limit(
        AuthState::insecure_dev(),
        WriteRateLimit::from_per_second(1),
    ));
    let account = AccountId::new();

    let mut accepted = 0_usize;
    let mut limited = None;
    // 突发容量是 2：最多两次连续写入后必须命中限流。用循环而不是固定第三次，
    // 避免机器极慢时「恰好补充了一个令牌」造成的偶发失败。
    for _ in 0..5 {
        let (status, body) = post_timer(&state, account, json!({ "command": "start" }), None).await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            limited = Some(body);
            break;
        }
        assert_eq!(status, StatusCode::OK, "未命中的写入必须 200: {body}");
        accepted += 1;
    }
    let body = limited.expect("连续写入必须命中写限流");
    assert_eq!(body["error"], "RATE_LIMITED");
    assert!(
        body["retry_after_ms"].as_u64().is_some_and(|ms| ms > 0),
        "429 必须带正数 retry_after_ms: {body}"
    );
    assert!(accepted >= 1, "突发容量至少应允许一次写入");

    assert_eq!(
        timer_events(&state, account).len(),
        accepted,
        "被限流的请求不得产生事件"
    );
    let (status, snapshot) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{snapshot}");
    assert_eq!(snapshot["revision"], accepted);
}

/// 13) `Accepted` 时扇出给订阅了 `timer:main` 的 WS 会话；`Duplicate` 不重复扇出。
#[tokio::test]
async fn accepted_change_is_fanned_out_to_ws_subscribers() {
    let state = shared_state();
    let account = AccountId::new();
    let peer = "sess_timer_peer";
    {
        let mut hub = state.hub.lock().expect("封闭测试里锁不会中毒");
        hub.register(account, StreamId::timer().as_str(), peer);
    }

    let key = OpId::new().to_string();
    let (status, first) =
        post_timer(&state, account, json!({ "command": "start" }), Some(&key)).await;
    assert_eq!(status, StatusCode::OK, "{first}");

    let events = drained_events(&state, peer);
    assert_eq!(events.len(), 1, "订阅者必须收到一条事件: {events:?}");
    assert_eq!(events[0].kind.as_str(), TIMER_CHANGED);
    assert_eq!(events[0].seq, first["seq"]);
    assert_eq!(events[0].stream_id, StreamId::timer());
    assert_eq!(events[0].payload["revision"], 1);
    assert_eq!(events[0].payload["status"], "running");
    assert_eq!(events[0].payload["doc_id"], "timer:main");

    // 幂等重放不重复扇出：在线客户端已经收到过那一条。
    let (status, duplicate) =
        post_timer(&state, account, json!({ "command": "start" }), Some(&key)).await;
    assert_eq!(status, StatusCode::OK, "{duplicate}");
    assert!(
        drained_events(&state, peer).is_empty(),
        "幂等重放不得再次扇出"
    );
}

/// 取出某会话当前排队的 `event` 帧。
fn drained_events(state: &Arc<AppState>, session: &str) -> Vec<EventEnvelope> {
    let outcome = state.drain_mailbox(session, Timestamp::system_now());
    assert!(!outcome.close, "正常写入不该要求关闭连接");
    outcome
        .frames
        .into_iter()
        .filter_map(|frame| match frame {
            ServerFrame::Event(event) => Some(event),
            _ => None,
        })
        .collect()
}

/// 14) 另一个账号的 `GET /v1/timer` 看不到本账号的状态（流按账号隔离）。
#[tokio::test]
async fn timer_streams_are_isolated_by_account() {
    let state = shared_state();
    let owner = AccountId::new();
    let other = AccountId::new();

    let (status, started) = post_timer(&state, owner, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{started}");

    let (status, snapshot) = get_timer(&state, other).await;
    assert_eq!(status, StatusCode::OK, "{snapshot}");
    assert_eq!(snapshot["status"], "idle", "不得看到别的账号的倒计时");
    assert_eq!(snapshot["revision"], 0);
    assert_eq!(snapshot["cursor"], 0, "别的账号的流与本次请求无关");
    assert_eq!(snapshot["remaining_ms"], Value::Null);

    // 入侵者写自己的流也不会影响 owner。
    let (status, body) = post_timer(&state, other, json!({ "command": "pause" }), None).await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert!(timer_events(&state, other).is_empty());

    let (_, owner_view) = get_timer(&state, owner).await;
    assert_eq!(owner_view["status"], "running");
    assert_eq!(owner_view["revision"], 1);
}

/// 15) 已知 kind 的载荷损坏 → 500（静默跳过会让状态停在旧版本却「看起来完整」）。
#[tokio::test]
async fn corrupt_payload_is_skipped_and_counted() {
    let state = shared_state();
    let account = AccountId::new();
    // `CommandService` 只校验「载荷是非空 object」，不校验 TimerDoc 字段形状。
    //
    // 语义变更：以前读路径对这类事件报 500。问题是**一条坏载荷会让该账号的番茄钟
    // 永久读不出来**，而正确的那条事件永远不会再出现。现在跳过、计数并在响应里
    // 报告 `corrupt_events`——既不假装状态完整，也不把整个账号锁死。
    append_raw_event(
        &state,
        account,
        TIMER_CHANGED,
        json!({ "status": "running" }),
    );

    let (status, body) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "idle", "坏事件不得被应用成状态: {body}");
    assert_eq!(body["corrupt_events"], 1, "坏事件必须被计数，不能静默丢弃");

    // 写路径仍能工作：折叠后文档是 idle，`start` 是合法迁移。
    let (status, body) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "running");
}

/// 16) 历史被裁剪 → 409 `RESYNC_REQUIRED` + `reason = trimmed`，绝不返回残缺状态。
#[tokio::test]
async fn trimmed_history_requires_resync() {
    let state = shared_state();
    let account = AccountId::new();
    let device = DeviceId::new();
    let now = Timestamp::system_now();
    for _ in 0..3 {
        append_raw_event(
            &state,
            account,
            TIMER_CHANGED,
            running_snapshot(device, now),
        );
    }
    let removed = state
        .with_backend_mut(|backend| {
            backend.trim_stream(
                account,
                &StreamId::timer(),
                RetentionPolicy::new(1, 86_400_000),
                Timestamp::system_now(),
            )
        })
        .expect("内存后端裁剪不应失败");
    assert_eq!(removed, 2, "只保留最新一条");

    let (status, body) = get_timer(&state, account).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "被裁剪后不能返回残缺状态: {body}"
    );
    assert_eq!(body["error"], "RESYNC_REQUIRED");
    assert_eq!(body["reason"], "trimmed");
    assert_eq!(body["cursor"], 3, "409 必须告诉客户端服务端高水位");
    assert_eq!(body["stream"], StreamId::timer().to_string());
    assert!(body.get("status").is_none(), "409 不得夹带残段: {body}");
}

/// 17) `skip` 推进阶段与循环计数（长休按 `cycles_before_long_break` 触发）。
#[tokio::test]
async fn skip_advances_phase_and_cycle_index() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = post_timer(
        &state,
        account,
        json!({ "command": "update_config", "config": {
            "focus_ms": 1_500_000,
            "short_break_ms": 300_000,
            "long_break_ms": 900_000,
            "cycles_before_long_break": 2,
        }}),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, _) = post_timer(&state, account, json!({ "command": "start" }), None).await;
    assert_eq!(status, StatusCode::OK);

    // 第 1 次完成专注 → 短休，计数 1。
    let (status, body) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (_, view) = get_timer(&state, account).await;
    assert_eq!(view["mode"], "short_break", "{view}");
    assert_eq!(view["cycle_index"], 1);

    // 短休结束回到专注：计数保持不变。
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let (_, view) = get_timer(&state, account).await;
    assert_eq!(view["mode"], "focus", "{view}");
    assert_eq!(view["cycle_index"], 1);

    // 第 2 次完成专注（2 % 2 == 0）→ 长休，计数 2。
    let (status, _) = post_timer(&state, account, json!({ "command": "skip" }), None).await;
    assert_eq!(status, StatusCode::OK);
    let (_, view) = get_timer(&state, account).await;
    assert_eq!(view["mode"], "long_break", "{view}");
    assert_eq!(view["cycle_index"], 2);
    assert_eq!(
        view["ends_at_server_ms"].as_i64().expect("ends")
            - view["started_at_server_ms"].as_i64().expect("started"),
        900_000,
        "长休必须用 long_break_ms: {view}"
    );
    assert_eq!(timer_events(&state, account).len(), 5);
}

/// 18) 未知 kind 被跳过但 `cursor` 前进；`{"doc": ...}` 包装形状同样能折叠。
#[tokio::test]
async fn unknown_kinds_are_skipped_and_wrapped_payloads_are_accepted() {
    let state = shared_state();
    let account = AccountId::new();
    let device = DeviceId::new();
    // 1) 不属于番茄钟投影的已知 kind（人工排查时写进流里的事件）：跳过。
    append_raw_event(&state, account, "run.delta", json!({ "text": "噪声" }));
    // 2) 包装形状的快照：与裸快照等价。
    append_raw_event(
        &state,
        account,
        TIMER_CHANGED,
        json!({ "doc": running_snapshot(device, Timestamp::system_now()), "command": "start" }),
    );

    let (status, body) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["status"], "running");
    assert_eq!(body["revision"], 1);
    assert_eq!(
        body["cursor"], 2,
        "cursor 必须是流高水位（未知 kind 也占一个 seq）: {body}"
    );
    assert_eq!(timer_events(&state, account).len(), 2);
}

//! `/metrics` 指标端点与写入限流的行为测试。
//!
//! 与 `http.rs` 的分工：那里测协议行为，这里只测两条 L2 发布门槛——
//! **可观测性**（指标内容、顺序、标签转义、会话断开后的清理）与**写入限流**
//! （按账号的令牌桶、超限时的 `RATE_LIMITED`、以及“不分配 seq”这条硬约束）。
//!
//! 限流参数一律**注入**（[`WriteRateLimit`]）而不是改环境变量：Rust 2024 里
//! `std::env::set_var` 是 `unsafe`，而且同一进程里的用例会互相污染。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header::CONTENT_TYPE};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{
    AckStatus, ChannelKind, ClientFrame, Command, ErrorCode, Hello, ServerFrame, Subscribe,
    Subscription,
};
use rein_server::{
    AppState, AuthState, Session, WriteRateLimit, app, handle_client_frame, new_session,
    shared_state,
};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 固定的注入时钟：限流窗口只看这个值，测试因此完全可复现。
fn now() -> Timestamp {
    Timestamp::from_millis(1_796_340_000_000)
}

/// 在注入时钟上往后推 `ms` 毫秒（不真的等待）。
fn later(ms: i64) -> Timestamp {
    Timestamp::from_millis(now().as_millis() + ms)
}

fn hello_frame(account: AccountId, device: DeviceId) -> Hello {
    Hello {
        v: 1,
        device_id: device,
        client_version: "0.1.0-test".to_owned(),
        protocol_version: 1,
        requested_account_id: account,
        known_capability_version: 7,
    }
}

/// 已完成 `hello` 的会话（与 `serve_socket` 内的握手路径一致）。
async fn bound_session(state: &Arc<AppState>, account: AccountId, device: DeviceId) -> Session {
    let hello = hello_frame(account, device);
    let mut session = new_session(state, None, &hello).expect("insecure-dev 模式必然建立会话");
    let frames = handle_client_frame(state, &mut session, ClientFrame::Hello(hello), now()).await;
    assert!(
        matches!(frames.as_slice(), [ServerFrame::Welcome(_)]),
        "hello 必须建立会话，实际: {frames:?}"
    );
    session
}

fn write_frame(op: OpId, stream: &StreamId, kind: &str, payload: Value) -> ClientFrame {
    ClientFrame::Command(Command {
        v: 1,
        op_id: op,
        stream_id: stream.clone(),
        kind: kind.to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload,
    })
}

fn subscribe_frame(stream: &StreamId) -> ClientFrame {
    ClientFrame::Subscribe(Subscribe {
        v: 1,
        request_id: "sub_metrics".to_owned(),
        subscriptions: vec![Subscription {
            channel: stream.clone(),
            kind: ChannelKind::Log,
            cursor: Some(0),
            revision: None,
        }],
    })
}

/// 取回唯一的一条协议错误帧（策略拒绝、归属校验失败走这条路径，**不回 ACK**——
/// 被拒绝的命令没有回执语义）。
fn error_of(frames: Vec<ServerFrame>) -> rein_protocol::ServerError {
    let mut iter = frames.into_iter();
    match (iter.next(), iter.next()) {
        (Some(ServerFrame::Error(error)), None) => error,
        (first, second) => panic!("拒绝应只返回一条 error 帧，实际: {first:?} / {second:?}"),
    }
}

/// 取回唯一的一条 ACK（命令路径只会回 ACK）。
fn ack_of(frames: Vec<ServerFrame>) -> rein_protocol::Ack {
    let mut iter = frames.into_iter();
    match (iter.next(), iter.next()) {
        (Some(ServerFrame::Ack(ack)), None) => ack,
        (first, second) => panic!("命令应只返回一条 ACK，实际: {first:?} / {second:?}"),
    }
}

/// `GET /metrics`：返回状态码、正文与 `Content-Type`。
async fn get_text(state: Arc<AppState>, uri: &str) -> (StatusCode, String, Option<String>) {
    let response = app(state)
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        String::from_utf8(bytes.to_vec()).unwrap(),
        content_type,
    )
}

/// 抓一次 `/metrics`（断言 200 并返回正文）。
async fn metrics_text(state: &Arc<AppState>) -> String {
    let (status, text, _) = get_text(Arc::clone(state), "/metrics").await;
    assert_eq!(status, StatusCode::OK, "GET /metrics 必须返回 200: {text}");
    text
}

/// 从文本里读出某个 series 的样本值（`None` = 该 series 没有样本）。
fn sample_value(text: &str, series: &str) -> Option<f64> {
    text.lines().find_map(|line| {
        line.strip_prefix(series)
            .and_then(|rest| rest.trim().parse::<f64>().ok())
    })
}

/// 粗校验 Prometheus 文本格式：样本行的值必须是数字、标签引号必须成对。
///
/// 这不是完整的 exposition 解析器，但它能抓住“标签里有未转义的引号/换行”这类
/// 会把整批指标变成非法文本的缺陷——那正是抓取端整批丢弃的原因。
fn assert_prometheus_text(text: &str) {
    for line in text.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (head, value) = line
            .rsplit_once(' ')
            .unwrap_or_else(|| panic!("样本行必须形如 `name{{labels}} value`: {line}"));
        value
            .parse::<f64>()
            .unwrap_or_else(|_| panic!("指标值必须是数字: {line}"));
        let mut in_quotes = false;
        let mut escaped = false;
        for ch in head.chars() {
            if escaped {
                escaped = false;
                continue;
            }
            match ch {
                '\\' if in_quotes => escaped = true,
                '"' => in_quotes = !in_quotes,
                _ => {}
            }
        }
        assert!(!in_quotes, "标签引号必须成对: {line}");
        assert!(!escaped, "转义必须在引号内闭合: {line}");
    }
}

/// 注入限流参数的共享状态（不走环境变量）。
fn state_with_limit(limit: WriteRateLimit) -> Arc<AppState> {
    Arc::new(AppState::with_auth_and_write_limit(
        AuthState::insecure_dev(),
        limit,
    ))
}

/// 后端里某条流的高水位（用于断言“限流命令没有分配 seq”）。
fn last_seq(state: &Arc<AppState>, account: AccountId, stream: &StreamId) -> u64 {
    state
        .with_backend_mut(|backend| backend.last_seq(account, stream))
        .expect("内存后端读高水位不会失败")
}

fn post_json(
    state: &Arc<AppState>,
    uri: &str,
    account: AccountId,
    body: &Value,
) -> impl std::future::Future<Output = (StatusCode, Value)> {
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .header("x-rein-account", account.to_string())
        .body(Body::from(body.to_string()))
        .unwrap();
    let router = app(Arc::clone(state));
    async move {
        let response = router.oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let parsed = if bytes.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).unwrap()
        };
        (status, parsed)
    }
}

// ---------------------------------------------------------------------------
// 1) 指标端点
// ---------------------------------------------------------------------------

#[tokio::test]
async fn metrics_endpoint_serves_prometheus_text_without_auth() {
    let state = shared_state();
    let (status, text, content_type) = get_text(state, "/metrics").await;
    assert_eq!(status, StatusCode::OK, "运维端点必须可用: {text}");
    assert_eq!(
        content_type.as_deref(),
        Some("text/plain; version=0.0.4; charset=utf-8"),
        "Content-Type 必须是 Prometheus 文本格式"
    );
    assert!(
        text.contains("rein_uptime_seconds "),
        "运行时长是指标端点的存活证明，必须存在: {text}"
    );
    // 不带任何凭据就能抓：抓取器按设计是无凭据轮询的（理由见 `metrics_endpoint`）。
    assert!(
        !text.contains("UNAUTHORIZED"),
        "指标端点不应要求认证: {text}"
    );
    assert_prometheus_text(&text);
}

// ---------------------------------------------------------------------------
// 2) 命令结果计数
// ---------------------------------------------------------------------------

#[tokio::test]
async fn accepted_command_is_counted_and_appends_one_event() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    let before = metrics_text(&state).await;
    assert_eq!(
        sample_value(&before, "rein_events_appended_total"),
        Some(0.0),
        "没有写命令时事件数必须是 0: {before}"
    );

    let ack = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"title": "写周报"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(ack.status, AckStatus::Accepted);

    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, "rein_commands_total{result=\"accepted\"}"),
        Some(1.0),
        "一次成功命令必须让 accepted 计数为 1: {text}"
    );
    assert_eq!(sample_value(&text, "rein_events_appended_total"), Some(1.0));
    assert_prometheus_text(&text);
}

#[tokio::test]
async fn duplicate_command_is_counted_separately_and_appends_no_event() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;
    let op = OpId::new();
    let command = || {
        write_frame(
            op,
            &stream,
            "agenda.item_upserted",
            json!({"title": "幂等"}),
        )
    };

    let first = ack_of(handle_client_frame(&state, &mut session, command(), now()).await);
    assert_eq!(first.status, AckStatus::Accepted);
    let second = ack_of(handle_client_frame(&state, &mut session, command(), now()).await);
    assert_eq!(second.status, AckStatus::Duplicate);
    assert_eq!(second.seq, Some(1), "重放不得再分配序号");

    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, "rein_commands_total{result=\"accepted\"}"),
        Some(1.0)
    );
    assert_eq!(
        sample_value(&text, "rein_commands_total{result=\"duplicate\"}"),
        Some(1.0)
    );
    assert_eq!(
        sample_value(&text, "rein_events_appended_total"),
        Some(1.0),
        "幂等命中没有写事件，事件数不得增加: {text}"
    );
}

// ---------------------------------------------------------------------------
// 3) 策略拒绝
// ---------------------------------------------------------------------------

#[tokio::test]
async fn policy_rejections_are_counted_with_reason_labels() {
    let state = shared_state();
    let account = AccountId::new();
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    // 已知种类用错流：`agenda:` 流上提交 `timer.changed` → StreamKindMismatch。
    for _ in 0..2 {
        let error = error_of(
            handle_client_frame(
                &state,
                &mut session,
                write_frame(
                    OpId::new(),
                    &StreamId::agenda(account),
                    "timer.changed",
                    json!({"state": "focus"}),
                ),
                now(),
            )
            .await,
        );
        assert_eq!(
            error.code,
            ErrorCode::PluginIncompatible,
            "策略拒绝复用既有错误码，不新增码"
        );
        assert!(!error.retryable, "策略拒绝重试同一请求不会变好");
    }

    // 本端没有投影的前缀：`fitness:` 流 → UnsupportedKind。
    let unknown = StreamId::parse("fitness:plan").expect("流名合法");
    let error = error_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &unknown,
                "agenda.item_upserted",
                json!({"title": "x"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(error.code, ErrorCode::PluginIncompatible);

    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(
            &text,
            "rein_policy_rejections_total{reason=\"stream_kind_mismatch\"}"
        ),
        Some(2.0),
        "按原因分类的拒绝计数必须递增: {text}"
    );
    assert_eq!(
        sample_value(
            &text,
            "rein_policy_rejections_total{reason=\"unsupported_kind\"}"
        ),
        Some(1.0)
    );
    assert_eq!(
        sample_value(&text, "rein_commands_total{result=\"policy\"}"),
        Some(3.0),
        "策略拒绝必须与其它拒绝分开计数: {text}"
    );
    assert_eq!(
        sample_value(&text, "rein_events_appended_total"),
        Some(0.0),
        "被策略拒绝的命令不得写事件"
    );
}

// ---------------------------------------------------------------------------
// 4) 事件数随写入增长
// ---------------------------------------------------------------------------

#[tokio::test]
async fn event_counter_grows_with_each_accepted_write() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    for index in 0..3 {
        let ack = ack_of(
            handle_client_frame(
                &state,
                &mut session,
                write_frame(
                    OpId::new(),
                    &stream,
                    "agenda.item_upserted",
                    json!({"n": index, "title": "x"}),
                ),
                now(),
            )
            .await,
        );
        assert_eq!(ack.status, AckStatus::Accepted);
    }
    let text = metrics_text(&state).await;
    assert_eq!(sample_value(&text, "rein_events_appended_total"), Some(3.0));
    assert_eq!(last_seq(&state, account, &stream), 3);
}

// ---------------------------------------------------------------------------
// 5~7) 写入限流
// ---------------------------------------------------------------------------

/// 突发 = 1 时，第 2、3 条必须被限流，且错误码是 `RATE_LIMITED`。
#[tokio::test]
async fn write_limit_rejects_after_burst_is_exhausted() {
    let state = state_with_limit(WriteRateLimit::new(1, 1));
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    let first = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"title": "1"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(first.status, AckStatus::Accepted, "第一条应放行");

    for index in 2..=3 {
        let ack = ack_of(
            handle_client_frame(
                &state,
                &mut session,
                write_frame(
                    OpId::new(),
                    &stream,
                    "agenda.item_upserted",
                    json!({ "title": index.to_string() }),
                ),
                // 同一时刻：窗口内没有补充，令牌已耗尽。
                now(),
            )
            .await,
        );
        assert_eq!(ack.status, AckStatus::Rejected, "第 {index} 条必须被限流");
        assert_eq!(ack.seq, None, "被限流的命令不得带序号");
        assert!(ack.event.is_none(), "被限流的命令不得带权威事件");
        let error = ack.error.expect("Rejected ACK 必须带错误");
        assert_eq!(error.code, ErrorCode::RateLimited);
        assert!(error.retryable, "限流必须标记为可重试");
        let retry_after_ms = error.retry_after_ms.expect("限流必须给出 retry_after_ms");
        assert!(
            (1..=1000).contains(&retry_after_ms),
            "等待时间应落在 (0, 1000] 毫秒内，实际 {retry_after_ms}"
        );
    }

    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, "rein_commands_total{result=\"rate_limited\"}"),
        Some(2.0),
        "限流命中必须计数: {text}"
    );
    assert_eq!(sample_value(&text, "rein_events_appended_total"), Some(1.0));
}

/// `REIN_WRITE_RATE_LIMIT=1` 的语义（每秒 1 次、突发 2 次）：前两条放行，第三条被限流。
///
/// 这条用例固定“环境变量取值 → 配置”的换算：突发是每秒次数的 2 倍，而不是 1。
#[tokio::test]
async fn env_rate_of_one_per_second_allows_two_then_blocks() {
    let limit = WriteRateLimit::from_raw(Some("1")).expect("正整数是合法取值");
    assert_eq!(limit.per_second_rate(), 1);
    assert_eq!(limit.burst_capacity(), 2);

    let state = state_with_limit(limit);
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    for index in 0..2 {
        let ack = ack_of(
            handle_client_frame(
                &state,
                &mut session,
                write_frame(
                    OpId::new(),
                    &stream,
                    "agenda.item_upserted",
                    json!({ "n": index }),
                ),
                now(),
            )
            .await,
        );
        assert_eq!(
            ack.status,
            AckStatus::Accepted,
            "突发容量内的第 {} 条应放行",
            index + 1
        );
    }
    let ack = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"n": 2}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(ack.status, AckStatus::Rejected);
    assert_eq!(
        ack.error.as_ref().map(|error| error.code),
        Some(ErrorCode::RateLimited)
    );
}

/// 限流的命令**不得**分配 `seq`：否则同流后续事件会从 `seq + 2` 开始，
/// 客户端 cursor 停在 `seq`，整条流永久卡死。
#[tokio::test]
async fn rate_limited_command_allocates_no_sequence() {
    let state = state_with_limit(WriteRateLimit::new(1, 1));
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    let accepted = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"title": "1"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(accepted.seq, Some(1));
    assert_eq!(last_seq(&state, account, &stream), 1);

    let rejected = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"title": "2"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(rejected.status, AckStatus::Rejected);
    assert_eq!(
        last_seq(&state, account, &stream),
        1,
        "被限流的命令不得推进流高水位（否则客户端会看到序号空洞）"
    );

    // 窗口过去之后写入必须接上 seq=2：证明被限流的那条既没占号也没写事件。
    let recovered = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"title": "3"}),
            ),
            later(1_000),
        )
        .await,
    );
    assert_eq!(recovered.status, AckStatus::Accepted);
    assert_eq!(recovered.seq, Some(2), "序号必须连续，不能留下空洞");
}

/// 等待窗口过去后必须恢复：用注入时钟推进，不真的 sleep。
#[tokio::test]
async fn write_limit_recovers_after_retry_window() {
    let state = state_with_limit(WriteRateLimit::new(2, 2));
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut session = bound_session(&state, account, DeviceId::new()).await;

    for index in 0..2 {
        let ack = ack_of(
            handle_client_frame(
                &state,
                &mut session,
                write_frame(
                    OpId::new(),
                    &stream,
                    "agenda.item_upserted",
                    json!({ "n": index }),
                ),
                now(),
            )
            .await,
        );
        assert_eq!(ack.status, AckStatus::Accepted);
    }
    let blocked = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"n": 9}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(blocked.status, AckStatus::Rejected);
    let retry_after_ms = blocked
        .error
        .as_ref()
        .and_then(|error| error.retry_after_ms)
        .expect("限流必须给出等待时间");
    assert!(
        (1..=1_000).contains(&retry_after_ms),
        "2 条/秒的补充速率下，等一个令牌不超过 500ms 量级，实际 {retry_after_ms}"
    );

    // 按建议的等待时间推进注入时钟：必须放行，且不需要真的阻塞测试。
    let ack = ack_of(
        handle_client_frame(
            &state,
            &mut session,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"n": 10}),
            ),
            later(i64::try_from(retry_after_ms).expect("毫秒数在 i64 范围内")),
        )
        .await,
    );
    assert_eq!(
        ack.status,
        AckStatus::Accepted,
        "按 retry_after_ms 重试必须成功，否则客户端会陷入忙等"
    );
}

/// 限流按账号独立：一个账号被挡住时，另一个账号必须不受影响。
#[tokio::test]
async fn write_limit_is_per_account() {
    let state = state_with_limit(WriteRateLimit::new(1, 1));
    let noisy = AccountId::new();
    let quiet = AccountId::new();
    let noisy_stream = StreamId::agenda(noisy);
    let quiet_stream = StreamId::agenda(quiet);
    let mut noisy_session = bound_session(&state, noisy, DeviceId::new()).await;
    let mut quiet_session = bound_session(&state, quiet, DeviceId::new()).await;

    let first = ack_of(
        handle_client_frame(
            &state,
            &mut noisy_session,
            write_frame(
                OpId::new(),
                &noisy_stream,
                "agenda.item_upserted",
                json!({"title": "1"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(first.status, AckStatus::Accepted);
    let blocked = ack_of(
        handle_client_frame(
            &state,
            &mut noisy_session,
            write_frame(
                OpId::new(),
                &noisy_stream,
                "agenda.item_upserted",
                json!({"title": "2"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(blocked.status, AckStatus::Rejected);

    let other = ack_of(
        handle_client_frame(
            &state,
            &mut quiet_session,
            write_frame(
                OpId::new(),
                &quiet_stream,
                "agenda.item_upserted",
                json!({"title": "别连坐"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(
        other.status,
        AckStatus::Accepted,
        "限流必须按账号隔离，不能一个账号写爆就把别人一起挡住"
    );
}

// ---------------------------------------------------------------------------
// 8) 会话断开后的标签清理
// ---------------------------------------------------------------------------

#[tokio::test]
async fn queue_depth_disappears_after_session_ends() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut peer = bound_session(&state, account, DeviceId::new()).await;
    let mut writer = bound_session(&state, account, DeviceId::new()).await;

    let frames = handle_client_frame(&state, &mut peer, subscribe_frame(&stream), now()).await;
    assert!(
        matches!(frames.as_slice(), [ServerFrame::SubscriptionReady(ready)] if ready.cursor == 0),
        "空流订阅应直接 ready: {frames:?}"
    );

    let ack = ack_of(
        handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"title": "x"}),
            ),
            now(),
        )
        .await,
    );
    assert_eq!(ack.status, AckStatus::Accepted);

    let series = format!(
        "rein_subscriber_queue_depth{{session=\"{}\"}}",
        peer.session_id
    );
    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, &series),
        Some(1.0),
        "扇出后订阅者的队列深度必须是 1: {text}"
    );

    // 走生产路径上的同一个清理入口（`serve_socket` 收尾调用的就是它）。
    state.end_session(&peer);
    let text = metrics_text(&state).await;
    assert!(
        !text.contains(&peer.session_id),
        "会话断开后不得再出现它的 queue_depth series（标签表只增不减就是泄漏）: {text}"
    );
    assert_prometheus_text(&text);
}

// ---------------------------------------------------------------------------
// 9) 配置解析（纯函数）
// ---------------------------------------------------------------------------

#[test]
fn rate_limit_config_parsing_matches_documented_semantics() {
    // 未设置 / 空值 / 0 = 默认值（**不是**关闭限流）。
    for raw in [None, Some(""), Some("0"), Some(" 0 ")] {
        assert_eq!(
            WriteRateLimit::from_raw(raw).expect("默认值路径不会失败"),
            WriteRateLimit::standard(),
            "{raw:?} 必须落到默认值"
        );
    }
    assert_eq!(WriteRateLimit::standard().per_second_rate(), 20);
    assert_eq!(WriteRateLimit::standard().burst_capacity(), 40);

    // 正整数 = 每秒次数，突发 = 2×。
    let limit = WriteRateLimit::from_raw(Some(" 5 ")).expect("正整数合法");
    assert_eq!(limit.per_second_rate(), 5);
    assert_eq!(limit.burst_capacity(), 10);

    // 非法值必须让进程拒绝启动，而不是猜一个默认值。
    for raw in ["abc", "-1", "1.5", "0x10", "1 0", "99999999999"] {
        assert!(
            WriteRateLimit::from_raw(Some(raw)).is_err(),
            "{raw:?} 必须被拒绝：静默回落默认值会让部署方以为限流已按意图生效"
        );
    }
}

// ---------------------------------------------------------------------------
// 10) 标签转义
// ---------------------------------------------------------------------------

#[tokio::test]
async fn label_values_are_escaped_through_the_endpoint() {
    let state = shared_state();
    // 会话 ID 在服务端生成，这里刻意注入一个含引号、反斜杠与换行的标签值：
    // 不转义会让这一段把整批指标变成非法文本，抓取端会全部丢弃。
    let session = "sess_\"q\"\\b\nc";
    state.metrics().set_queue_depth(session, 1);

    let text = metrics_text(&state).await;
    assert!(
        text.contains("rein_subscriber_queue_depth{session=\"sess_\\\"q\\\"\\\\b\\nc\"} 1"),
        "标签值必须按 Prometheus 文本格式转义: {text}"
    );
    // 换行被转义成字面量 `\n`：不得把一条样本拆成两行。
    assert_eq!(
        text.lines()
            .filter(|line| line.starts_with("rein_subscriber_queue_depth{"))
            .count(),
        1,
        "转义后的样本必须仍然是一行（HELP/TYPE 不算样本）: {text}"
    );
    assert_prometheus_text(&text);
}

// ---------------------------------------------------------------------------
// 11) 补发分页与 Run 生命周期
// ---------------------------------------------------------------------------

#[tokio::test]
async fn replay_pages_are_counted() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 0..2 {
        let ack = ack_of(
            handle_client_frame(
                &state,
                &mut writer,
                write_frame(
                    OpId::new(),
                    &stream,
                    "agenda.item_upserted",
                    json!({ "n": index }),
                ),
                now(),
            )
            .await,
        );
        assert_eq!(ack.status, AckStatus::Accepted);
    }
    let before = metrics_text(&state).await;
    assert_eq!(sample_value(&before, "rein_replay_pages_total"), Some(0.0));

    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(&state, &mut reader, subscribe_frame(&stream), now()).await;
    // 两条补发事件 + 一条 subscription_ready。
    assert_eq!(frames.len(), 3, "落后订阅必须补发整个保留窗口: {frames:?}");

    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, "rein_replay_pages_total"),
        Some(1.0),
        "一页补发必须记一次: {text}"
    );
}

#[tokio::test]
async fn run_lifecycle_is_counted() {
    let state = shared_state();
    let account = AccountId::new();
    let (status, body) = post_json(
        &state,
        "/v1/conversations",
        account,
        &json!({ "title": "指标测试会话" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "建会话必须成功: {body}");
    let conversation = body["conversation_id"]
        .as_str()
        .expect("必须返回 conversation_id")
        .to_owned();

    let (status, body) = post_json(
        &state,
        "/v1/runs",
        account,
        &json!({ "conversation_id": conversation, "prompt": "指标测试的提示词" }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "Run 请求应返回 202: {body}");
    let run_id = body["run_id"].as_str().expect("必须返回 run_id").to_owned();

    // 202 之前 `run.started` 已落库：started 计数必须已经可观测。
    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, "rein_runs_started_total"),
        Some(1.0),
        "202 返回时 run.started 必须已计入: {text}"
    );

    // 后台任务收尾后 completed 变 1（EchoModel 两步 × 20ms，轮询上限 3 秒）。
    let mut completed = false;
    for _ in 0..200 {
        if sample_value(&metrics_text(&state).await, "rein_runs_completed_total") == Some(1.0) {
            completed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    assert!(completed, "Run {run_id} 未在 3 秒内完成");

    let text = metrics_text(&state).await;
    assert_eq!(
        sample_value(&text, "rein_runs_interrupted_total"),
        Some(0.0),
        "正常完成不得计入中断: {text}"
    );
    assert!(
        sample_value(&text, "rein_events_appended_total").unwrap_or(0.0) > 0.0,
        "Run 产生的每条事件都必须计入事件总数: {text}"
    );
    assert_prometheus_text(&text);
}

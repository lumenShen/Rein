//! 消息 HTTP 读写端点（`POST/GET /v1/conversations/{id}/messages`）的行为测试。
//!
//! 这些用例存在的理由：只有 HTTP `fetch` 的客户端（NSH 壳）把这两个端点当作唯一的
//! 收发通道，因此它们必须覆盖：
//!
//! - 写：201 + `seq`、连续序号、幂等键去重、非法输入不落事件、归属校验的不可区分性、
//!   以及命中 `REIN_WRITE_RATE_LIMIT` 时的 429 + `retry_after_ms`；
//! - 读：分页（`cursor` / `has_more`）、非消息事件跳过但游标前进、轮询超过高水位时的
//!   空页语义，以及真正不可增量读取时的 409 `RESYNC_REQUIRED`。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, ConversationId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{EventEnvelope, EventKind, PROTOCOL_VERSION};
use rein_server::routes_messages::MAX_MESSAGE_CHARS;
use rein_server::{AppState, AuthState, WriteRateLimit, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use rein_server_sync::RetentionPolicy;
use serde_json::{Value, json};
use tower::ServiceExt;

/// 发送一次请求并解析 JSON 响应。
///
/// `account` 为 `None` 时不带 `x-rein-account`（用于断言“没有账号就没有归属”）；
/// `body` 为 `Value::Null` 时发送空请求体（GET）。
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

/// 通过 HTTP 建一个会话（归属登记必须发生在第一次写消息之前）。
async fn create_conversation(state: &Arc<AppState>, account: AccountId) -> ConversationId {
    let (status, body) = call(
        state,
        "POST",
        "/v1/conversations",
        Some(account),
        &[],
        json!({ "title": "HTTP 消息测试" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "建会话必须成功: {body}");
    let raw = body["conversation_id"]
        .as_str()
        .expect("响应必须带 conversation_id");
    ConversationId::parse(raw).expect("返回的会话 ID 必须可解析")
}

/// 发一条消息（可带 `idempotency-key`）。
async fn post_text(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    text: &str,
    idempotency_key: Option<&str>,
) -> (StatusCode, Value) {
    let mut headers = Vec::new();
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key", key));
    }
    post_body(
        state,
        account,
        conversation,
        json!({ "text": text }),
        &headers,
    )
    .await
}

/// 发一条消息（请求体可自定义，用于 role / 缺字段等用例）。
async fn post_body(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    body: Value,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        &format!("/v1/conversations/{conversation}/messages"),
        Some(account),
        headers,
        body,
    )
    .await
}

/// 读一页消息；`query` 为空串时不带 `?`。
async fn get_page(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    query: &str,
) -> (StatusCode, Value) {
    let uri = if query.is_empty() {
        format!("/v1/conversations/{conversation}/messages")
    } else {
        format!("/v1/conversations/{conversation}/messages?{query}")
    };
    call(state, "GET", &uri, Some(account), &[], Value::Null).await
}

/// 直接读后端事件序列（用于断言“被拒绝的请求没有落事件”）。
fn stream_events(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
) -> Vec<EventEnvelope> {
    state
        .with_backend_mut(|backend| {
            backend.events_for(account, &StreamId::conversation(conversation))
        })
        .expect("内存后端读取事件不应失败")
}

/// 1) 建会话 → 发消息 → 201 + `seq = 1`，`GET` 能看到同一条。
#[tokio::test]
async fn post_message_returns_created_seq_and_is_readable() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    let (status, body) = post_text(&state, account, conversation, "你好，HTTP", None).await;
    assert_eq!(status, StatusCode::CREATED, "发消息必须 201: {body}");
    assert_eq!(body["seq"], 1, "首条消息的 seq 必须是 1");
    assert_eq!(
        body["conversation_id"].as_str(),
        Some(conversation.to_string().as_str())
    );
    let message_id = body["message_id"].as_str().expect("201 必须带 message_id");
    assert!(
        message_id.starts_with("msg_"),
        "消息 ID 前缀必须是 msg_: {message_id}"
    );
    assert!(
        body["created_at"].as_i64().is_some_and(|ms| ms > 0),
        "created_at 必须是毫秒时间戳: {body}"
    );

    let (status, page) = get_page(&state, account, conversation, "after_seq=0").await;
    assert_eq!(status, StatusCode::OK, "读消息必须 200: {page}");
    let messages = page["messages"].as_array().expect("messages 必须是数组");
    assert_eq!(messages.len(), 1, "只能看到刚发的一条: {page}");
    assert_eq!(messages[0]["message_id"].as_str(), Some(message_id));
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[0]["text"], "你好，HTTP");
    assert_eq!(messages[0]["seq"], 1);
    assert_eq!(messages[0]["created_at"], body["created_at"]);
    assert_eq!(page["cursor"], 1);
    assert_eq!(page["has_more"], false);
}

/// 2) 再发一条 → `seq = 2`（服务端按流定序，客户端不能自报序号）。
#[tokio::test]
async fn second_message_gets_next_seq() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    let (status, first) = post_text(&state, account, conversation, "第一条", None).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["seq"], 1);

    let (status, second) = post_text(&state, account, conversation, "第二条", None).await;
    assert_eq!(status, StatusCode::CREATED, "{second}");
    assert_eq!(second["seq"], 2, "第二条必须拿到下一个序号");

    let (status, page) = get_page(&state, account, conversation, "").await;
    assert_eq!(status, StatusCode::OK, "{page}");
    let messages = page["messages"].as_array().expect("messages 必须是数组");
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["text"], "第一条");
    assert_eq!(messages[1]["text"], "第二条");
    assert_eq!(page["cursor"], 2);
    assert_eq!(page["has_more"], false);
}

/// 3) 同一 `idempotency-key` 重发 → 仍 201、`seq` 相同、只产生一条事件。
#[tokio::test]
async fn same_idempotency_key_is_deduplicated() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;
    let key = OpId::new().to_string();

    let (status, first) = post_text(&state, account, conversation, "只发一次", Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");
    assert_eq!(first["seq"], 1);

    let (status, duplicate) =
        post_text(&state, account, conversation, "只发一次", Some(&key)).await;
    assert_eq!(
        status,
        StatusCode::CREATED,
        "幂等重发仍必须 201: {duplicate}"
    );
    assert_eq!(duplicate["seq"], first["seq"], "重发必须拿回首次的 seq");
    assert_eq!(
        duplicate["message_id"], first["message_id"],
        "重发必须拿回首次的 message_id"
    );
    assert_eq!(
        duplicate["created_at"], first["created_at"],
        "重发必须拿回首次的 created_at"
    );

    let events = stream_events(&state, account, conversation);
    assert_eq!(events.len(), 1, "幂等重发不得产生第二条事件");

    let (_, page) = get_page(&state, account, conversation, "").await;
    assert_eq!(
        page["messages"].as_array().expect("messages").len(),
        1,
        "GET 只能看到一条消息: {page}"
    );
}

/// 3b) 同一幂等键配不同的正文 → 409 `DUPLICATE_OP`，不得把旧消息再回一次 201。
#[tokio::test]
async fn reused_key_with_different_text_is_duplicate_op() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;
    let key = OpId::new().to_string();

    let (status, first) = post_text(&state, account, conversation, "原消息", Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "{first}");

    let (status, conflict) = post_text(&state, account, conversation, "换了正文", Some(&key)).await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "同一个幂等键配不同请求体必须 409: {conflict}"
    );
    assert_eq!(conflict["error"], "DUPLICATE_OP");

    let (_, page) = get_page(&state, account, conversation, "").await;
    let messages = page["messages"].as_array().expect("messages");
    assert_eq!(messages.len(), 1, "冲突请求不得写入第二条消息: {page}");
    assert_eq!(messages[0]["text"], "原消息");
}

/// 4) 非法 `idempotency-key` → 400，且不产生事件。
#[tokio::test]
async fn invalid_idempotency_key_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    let (status, body) =
        post_text(&state, account, conversation, "坏幂等键", Some("not-an-op")).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "非法幂等键必须 400: {body}"
    );
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
    assert!(
        stream_events(&state, account, conversation).is_empty(),
        "被拒绝的请求不得落事件"
    );
}

/// 5) 空 `text` / 超长 `text` → 400 且不产生事件；恰好 8000 字符仍合法。
#[tokio::test]
async fn empty_and_oversized_text_are_rejected_without_events() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    let (status, body) = post_text(&state, account, conversation, "   ", None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "空正文必须 400: {body}");
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");

    let too_long = "字".repeat(MAX_MESSAGE_CHARS + 1);
    let (status, body) = post_text(&state, account, conversation, &too_long, None).await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "超过字符上限必须 400: {body}"
    );
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("8000")),
        "错误消息必须说明上限（用字符数而不是字节数）: {body}"
    );
    assert!(
        stream_events(&state, account, conversation).is_empty(),
        "被拒绝的请求不得落事件"
    );

    // 边界：恰好 8000 个字符（中文）必须被接受，证明上限按字符而不是字节计算。
    let at_limit = "字".repeat(MAX_MESSAGE_CHARS);
    let (status, body) = post_text(&state, account, conversation, &at_limit, None).await;
    assert_eq!(status, StatusCode::CREATED, "恰好 8000 字符应允许: {body}");
    assert_eq!(body["seq"], 1);
}

/// 6) `role = "assistant"` → 400（HTTP 端点只能写用户消息）。
#[tokio::test]
async fn non_user_role_is_rejected() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    for role in ["assistant", "system", "robot"] {
        let (status, body) = post_body(
            &state,
            account,
            conversation,
            json!({ "text": "伪造角色", "role": role }),
            &[],
        )
        .await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "role={role} 必须 400: {body}"
        );
        assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
    }
    assert!(
        stream_events(&state, account, conversation).is_empty(),
        "非法 role 不得落事件"
    );

    // 省略 role 默认 user。
    let (status, body) = post_text(&state, account, conversation, "默认角色", None).await;
    assert_eq!(status, StatusCode::CREATED, "省略 role 应默认 user: {body}");
    assert_eq!(body["seq"], 1);
}

/// 7) 未登记会话 → 403（写与读都 fail closed）。
#[tokio::test]
async fn unregistered_conversation_is_forbidden_on_both_endpoints() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    let (status, body) = post_text(&state, account, conversation, "写未登记会话", None).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "未登记会话必须 403: {body}");
    assert_eq!(body["error"], "ACCOUNT_MISMATCH");

    let (status, body) = get_page(&state, account, conversation, "").await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "读未登记会话必须 403: {body}"
    );
    assert_eq!(body["error"], "ACCOUNT_MISMATCH");
}

/// 8) 别人的会话 → 403，且响应体与「不存在」完全一致（不泄漏存在性）。
#[tokio::test]
async fn foreign_conversation_is_indistinguishable_from_missing() {
    let state = shared_state();
    let owner = AccountId::new();
    let intruder = AccountId::new();
    let conversation = create_conversation(&state, owner).await;
    let (status, _) = post_text(&state, owner, conversation, "私有消息", None).await;
    assert_eq!(status, StatusCode::CREATED);

    let (foreign_status, foreign_body) =
        post_text(&state, intruder, conversation, "越权写入", None).await;
    let (missing_status, missing_body) =
        post_text(&state, intruder, ConversationId::new(), "越权写入", None).await;
    assert_eq!(foreign_status, StatusCode::FORBIDDEN);
    assert_eq!(missing_status, StatusCode::FORBIDDEN);
    assert_eq!(
        foreign_body, missing_body,
        "别人的会话与不存在的会话必须返回完全一致的响应体（否则就是会话枚举器）"
    );

    let (foreign_status, foreign_body) = get_page(&state, intruder, conversation, "").await;
    let (missing_status, missing_body) =
        get_page(&state, intruder, ConversationId::new(), "").await;
    assert_eq!(foreign_status, StatusCode::FORBIDDEN);
    assert_eq!(missing_status, StatusCode::FORBIDDEN);
    assert_eq!(
        foreign_body, missing_body,
        "读路径同样不得区分“不存在”与“不属于你”"
    );

    // 越权写入没有落进受害者的会话。
    let (_, page) = get_page(&state, owner, conversation, "").await;
    let messages = page["messages"].as_array().expect("messages");
    assert_eq!(messages.len(), 1, "越权请求不得写入: {page}");
    assert_eq!(messages[0]["text"], "私有消息");
}

/// 9) `GET` 分页：`limit=1` 逐页读取，`cursor` 严格前进；`limit=0` 收敛到 500。
#[tokio::test]
async fn get_paginates_with_cursor() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;
    assert_eq!(
        post_text(&state, account, conversation, "第一页", None)
            .await
            .0,
        StatusCode::CREATED
    );
    assert_eq!(
        post_text(&state, account, conversation, "第二页", None)
            .await
            .0,
        StatusCode::CREATED
    );

    let (status, page) = get_page(&state, account, conversation, "after_seq=0&limit=1").await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["messages"].as_array().expect("messages").len(), 1);
    assert_eq!(page["messages"][0]["seq"], 1);
    assert_eq!(page["cursor"], 1);
    assert_eq!(page["has_more"], true, "还有第二条时必须报告 has_more");

    let cursor = page["cursor"].as_u64().expect("cursor 必须是数字");
    let (status, page) = get_page(
        &state,
        account,
        conversation,
        &format!("after_seq={cursor}&limit=1"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["messages"].as_array().expect("messages").len(), 1);
    assert_eq!(page["messages"][0]["seq"], 2);
    assert_eq!(page["cursor"], 2);
    assert_eq!(page["has_more"], false);

    // 追平之后：空页而不是 404/409。
    let (status, page) = get_page(&state, account, conversation, "after_seq=2").await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert!(page["messages"].as_array().expect("messages").is_empty());
    assert_eq!(page["cursor"], 2);
    assert_eq!(page["has_more"], false);

    // `limit=0` 按文档收敛到上限（500），两条都能一次拿到。
    let (status, page) = get_page(&state, account, conversation, "limit=0").await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(page["messages"].as_array().expect("messages").len(), 2);
}

/// 10) `GET` 遇到非 `message.created` 事件时跳过，但 `cursor` 仍要前进。
#[tokio::test]
async fn get_skips_non_message_events_but_advances_cursor() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;
    let stream = StreamId::conversation(conversation);

    // 人工写入一条非消息事件：`CommandService` 的命令策略不允许它，但补发/读路径
    // 必须能容忍历史里混入其它 kind（例如排查时手工写的事件、或未来扩展）。
    state.with_backend_mut(|backend| {
        let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
        assert_eq!(seq, 1);
        let event = EventEnvelope {
            v: PROTOCOL_VERSION,
            account_id: account,
            channel: stream.clone(),
            stream_id: stream.clone(),
            seq,
            kind: EventKind::parse("run.delta").expect("合法事件种类"),
            op_id: None,
            actor_device_id: None,
            causation_id: None,
            correlation_id: None,
            server_ts: Timestamp::system_now(),
            payload: json!({ "text": "这不是消息" }),
        };
        EventSink::append(backend, &event).expect("人工写入非消息事件");
    });

    let (status, body) = post_text(&state, account, conversation, "真正的消息", None).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["seq"], 2, "消息必须拿到下一个序号");

    // 第一页只有非消息事件：messages 为空，但 cursor 前进到 1、has_more 为 true。
    let (status, first) = get_page(&state, account, conversation, "after_seq=0&limit=1").await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert!(
        first["messages"].as_array().expect("messages").is_empty(),
        "非 message.created 事件不得出现在 messages 里: {first}"
    );
    assert_eq!(first["cursor"], 1, "跳过事件时 cursor 仍必须前进");
    assert_eq!(first["has_more"], true);

    // 用 cursor 继续：拿到真正的消息，seq=2。
    let (status, second) = get_page(&state, account, conversation, "after_seq=1&limit=1").await;
    assert_eq!(status, StatusCode::OK, "{second}");
    let messages = second["messages"].as_array().expect("messages");
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0]["seq"], 2);
    assert_eq!(messages[0]["text"], "真正的消息");
    assert_eq!(second["cursor"], 2);
    assert_eq!(second["has_more"], false);
}

/// 11) `after_seq` 超过高水位 → 200 + 空 messages + `cursor = 高水位`。
///
/// 轮询错过窗口是正常现象：客户端拿到空页后把 cursor 对齐到高水位即可继续，
/// **不能**返回 409（那会把正常轮询变成错误）。
#[tokio::test]
async fn after_seq_beyond_high_water_returns_empty_page() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    // 还没有任何消息：高水位是 0。
    let (status, page) = get_page(&state, account, conversation, "after_seq=5").await;
    assert_eq!(status, StatusCode::OK, "空会话轮询必须 200: {page}");
    assert!(page["messages"].as_array().expect("messages").is_empty());
    assert_eq!(page["cursor"], 0, "cursor 必须等于高水位");
    assert_eq!(page["has_more"], false);

    let (status, _) = post_text(&state, account, conversation, "唯一一条", None).await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, page) = get_page(&state, account, conversation, "after_seq=99").await;
    assert_eq!(status, StatusCode::OK, "超过高水位必须 200: {page}");
    assert!(page["messages"].as_array().expect("messages").is_empty());
    assert_eq!(page["cursor"], 1, "cursor 必须回到高水位");
    assert_eq!(page["has_more"], false);
}

/// 12) 限流命中 → 429 + `retry_after_ms`，且被限流的请求不产生事件。
///
/// 用 `REIN_WRITE_RATE_LIMIT=1` 的等价配置（每秒 1 次、突发 2 次）构造。
#[tokio::test]
async fn rate_limit_returns_429_with_retry_after() {
    let state = Arc::new(AppState::with_auth_and_write_limit(
        AuthState::insecure_dev(),
        WriteRateLimit::from_per_second(1),
    ));
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;

    let mut accepted = 0_usize;
    let mut limited = None;
    // 突发容量是 2：最多两次连续写入后必须命中限流。用循环而不是固定第三次，
    // 避免机器极慢时“恰好补充了一个令牌”造成的偶发失败。
    for _ in 0..5 {
        let (status, body) = post_text(&state, account, conversation, "限流测试", None).await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            limited = Some(body);
            break;
        }
        assert_eq!(status, StatusCode::CREATED, "未命中的写入必须 201: {body}");
        accepted += 1;
    }
    let body = limited.expect("连续写入必须命中写限流");
    assert_eq!(body["error"], "RATE_LIMITED");
    assert!(
        body["retry_after_ms"].as_u64().is_some_and(|ms| ms > 0),
        "429 必须带正数 retry_after_ms: {body}"
    );
    assert!(accepted >= 1, "突发容量至少应允许一次写入");

    let (status, page) = get_page(&state, account, conversation, "").await;
    assert_eq!(status, StatusCode::OK, "{page}");
    assert_eq!(
        page["messages"].as_array().expect("messages").len(),
        accepted,
        "被限流的请求不得产生事件: {page}"
    );
}

/// 13) 历史被保留窗口裁剪 → 409 `RESYNC_REQUIRED`（带 reason），而追平/超过高水位仍是 200。
#[tokio::test]
async fn replay_window_requires_resync() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account).await;
    for (index, text) in ["一", "二", "三"].iter().enumerate() {
        let (status, body) = post_text(&state, account, conversation, text, None).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        assert_eq!(body["seq"], index as u64 + 1);
    }

    let removed = state
        .with_backend_mut(|backend| {
            backend.trim_stream(
                account,
                &StreamId::conversation(conversation),
                RetentionPolicy::new(1, 86_400_000),
                Timestamp::system_now(),
            )
        })
        .expect("内存后端裁剪不应失败");
    assert_eq!(removed, 2, "只保留最新一条");

    let (status, body) = get_page(&state, account, conversation, "after_seq=0").await;
    assert_eq!(
        status,
        StatusCode::CONFLICT,
        "超出补发窗口必须 409，不能返回残缺历史: {body}"
    );
    assert_eq!(body["error"], "RESYNC_REQUIRED");
    assert_eq!(body["reason"], "trimmed");
    assert_eq!(body["cursor"], 3, "409 必须告诉客户端服务端高水位");
    assert_eq!(
        body["conversation_id"].as_str(),
        Some(conversation.to_string().as_str())
    );

    // 追平高水位：正常空页。
    let (status, page) = get_page(&state, account, conversation, "after_seq=3").await;
    assert_eq!(status, StatusCode::OK, "追平高水位必须 200: {page}");
    assert!(page["messages"].as_array().expect("messages").is_empty());
    assert_eq!(page["cursor"], 3);

    // 超过高水位：仍然是 200 而不是 409（轮询对齐语义优先于订阅的超前判定）。
    let (status, page) = get_page(&state, account, conversation, "after_seq=4").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "轮询超过高水位必须 200，不能套用订阅的 resync 语义: {page}"
    );
    assert!(page["messages"].as_array().expect("messages").is_empty());
    assert_eq!(page["cursor"], 3);
}

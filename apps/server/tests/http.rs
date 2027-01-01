//! HTTP / WebSocket 网关的行为测试。
//!
//! 覆盖：健康检查、协议自述、握手与心跳、订阅回显、写命令的幂等回执，
//! 以及“未 `hello` 不允许 `command`”的门控。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, RunId, StreamId};
use rein_domain::time::Timestamp;
use rein_identity::{
    DeviceRecord, IdentityError, Platform, SessionTicket, TicketIssuer, VerifiedSession,
};
use rein_protocol::{
    AckStatus, ChannelKind, ClientFrame, Command, ErrorCode, EventEnvelope, EventKind, Hello, Ping,
    ReadyState, Resume, ResyncReason, ServerFrame, StreamCursor, Subscribe, Subscription,
};
use rein_server::{
    AppState, AuthError, AuthState, ReplayResult, SESSION_QUEUE_CAPACITY, Session, app,
    handle_client_frame, handle_frame_with_session, new_session, shared_state,
};
use rein_server_core::RunPublisher;
use rein_server_sync::{RetentionPolicy, StreamSnapshot};
use serde_json::{Value, json};
use tower::ServiceExt;

fn now() -> Timestamp {
    Timestamp::from_millis(1_796_340_000_000)
}

async fn get_json(state: Arc<AppState>, uri: &str) -> (StatusCode, Value) {
    let response = app(state)
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap())
}

/// 只取状态码：非认证路径的响应体可能不是 JSON（例如 WebSocket 升级头校验失败）。
async fn get_status(state: Arc<AppState>, uri: &str) -> StatusCode {
    let response = app(state)
        .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
        .await
        .unwrap();
    response.status()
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

#[tokio::test]
async fn healthz_reports_ok() {
    let (status, body) = get_json(shared_state(), "/healthz").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["service"], "rein-server");
    assert_eq!(body["protocol_version"], 1);
    assert!(body["version"].is_string(), "version 必须是字符串");
    assert!(body["uptime_ms"].is_u64(), "uptime_ms 必须是非负整数");
}

#[tokio::test]
async fn protocol_endpoint_advertises_frames_and_insecure_auth() {
    let (status, body) = get_json(shared_state(), "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["protocol_version"], 1);
    assert_eq!(body["min_supported_version"], 1);
    // 骨架阶段必须诚实暴露“没有真实认证”。
    assert_eq!(body["auth_mode"], "insecure-dev");

    let client_frames = body["client_frames"].as_array().unwrap();
    assert_eq!(client_frames.len(), 6);
    assert!(client_frames.iter().any(|frame| frame == "hello"));
    assert!(client_frames.iter().any(|frame| frame == "command"));

    let server_frames = body["server_frames"].as_array().unwrap();
    assert_eq!(server_frames.len(), 9);
    assert!(server_frames.iter().any(|frame| frame == "welcome"));
    assert!(
        server_frames
            .iter()
            .any(|frame| frame == "subscription_ready")
    );

    let error_codes = body["error_codes"].as_array().unwrap();
    assert!(error_codes.iter().any(|code| code == "AUTH_EXPIRED"));
    assert!(error_codes.iter().any(|code| code == "DUPLICATE_OP"));

    assert_eq!(body["features"]["realtime"], "in-memory");
    assert_eq!(body["features"]["persistence"], "in-memory");
    assert_eq!(body["features"]["ai_runs"], "echo");
}

#[tokio::test]
async fn frame_handling_covers_hello_ping_subscribe_and_command_idempotency() {
    let state = shared_state();
    let account = AccountId::new();
    let device = DeviceId::new();
    let hello = hello_frame(account, device);
    let mut session = new_session(&state, None, &hello).expect("insecure-dev 模式必然建立会话");

    // 1) hello → welcome：会话字段必须落到 session 上。
    let frames = handle_client_frame(&state, &mut session, ClientFrame::Hello(hello), now()).await;
    let welcome = match frames.as_slice() {
        [ServerFrame::Welcome(welcome)] => welcome,
        other => panic!("hello 应只返回 welcome，实际: {other:?}"),
    };
    assert_eq!(welcome.session_id, session.session_id);
    assert_eq!(welcome.account_id, account);
    assert_eq!(welcome.device_id, device);
    assert_eq!(welcome.protocol_version, 1);
    assert_eq!(welcome.capability_version, 7);
    assert_eq!(welcome.server_ts, now());
    assert_eq!(welcome.heartbeat_interval_ms, 25_000);
    assert_eq!(session.account_id, account);
    assert_eq!(session.device_id, device);

    // 2) ping → pong：回显客户端发送时间，服务端时间用注入的 now。
    let client_send_ts = Timestamp::from_millis(1_796_339_999_000);
    let frames = handle_client_frame(
        &state,
        &mut session,
        ClientFrame::Ping(Ping {
            v: 1,
            client_send_ts,
        }),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Pong(pong)] => {
            assert_eq!(pong.client_send_ts, client_send_ts);
            assert_eq!(pong.server_ts, now());
        }
        other => panic!("ping 应返回 pong，实际: {other:?}"),
    }

    // 3) subscribe 两个频道 → 两条 subscription_ready，cursor 缺省按 0。
    let agenda_stream = StreamId::agenda(account);
    let subscribe = Subscribe {
        v: 1,
        request_id: "sub_01".to_owned(),
        subscriptions: vec![
            Subscription {
                channel: StreamId::timer(),
                kind: ChannelKind::Doc,
                cursor: None,
                revision: Some(18),
            },
            Subscription {
                channel: agenda_stream.clone(),
                kind: ChannelKind::Log,
                // 空流只有 cursor == 0 才是“已追平”；大于高水位会被要求重同步（见下方专门用例）。
                cursor: Some(0),
                revision: None,
            },
        ],
    };
    let frames = handle_client_frame(
        &state,
        &mut session,
        ClientFrame::Subscribe(subscribe),
        now(),
    )
    .await;
    assert_eq!(frames.len(), 2, "每个 channel 一条 ready");
    let mut ready: Vec<(StreamId, u64)> = Vec::new();
    for frame in &frames {
        match frame {
            ServerFrame::SubscriptionReady(subscription) => {
                assert_eq!(subscription.request_id, "sub_01");
                assert_eq!(subscription.state, ReadyState::Ready);
                ready.push((subscription.channel.clone(), subscription.cursor));
            }
            other => panic!("subscribe 只应返回 subscription_ready，实际: {other:?}"),
        }
    }
    assert_eq!(
        ready,
        vec![(StreamId::timer(), 0), (agenda_stream.clone(), 0)]
    );

    // 4) command → ack accepted seq 1；同 op 重放 → duplicate seq 1（不再分配序号）。
    let op = OpId::new();
    let command = || {
        ClientFrame::Command(Command {
            v: 1,
            op_id: op,
            stream_id: agenda_stream.clone(),
            kind: "agenda.item_upserted".to_owned(),
            expected_revision: None,
            correlation_id: None,
            payload: json!({"title": "x"}),
        })
    };

    let frames = handle_client_frame(&state, &mut session, command(), now()).await;
    let ack = match frames.as_slice() {
        [ServerFrame::Ack(ack)] => ack,
        other => panic!("command 应只返回 ack，实际: {other:?}"),
    };
    assert_eq!(ack.op_id, op);
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1));
    assert_eq!(ack.stream_id.as_ref(), Some(&agenda_stream));
    let event = ack.event.as_ref().expect("首写 ACK 必须内嵌权威事件");
    assert_eq!(event.seq, 1);
    assert_eq!(event.account_id, account);
    assert_eq!(event.actor_device_id, Some(device));

    let frames = handle_client_frame(&state, &mut session, command(), now()).await;
    let ack = match frames.as_slice() {
        [ServerFrame::Ack(ack)] => ack,
        other => panic!("重放应只返回 ack，实际: {other:?}"),
    };
    assert_eq!(ack.op_id, op);
    assert_eq!(ack.status, AckStatus::Duplicate);
    assert_eq!(ack.seq, Some(1), "重放不得再分配序号");
    assert!(ack.event.is_some(), "重放 ACK 必须带上首次权威事件");
    assert_eq!(
        ack.event.as_ref().map(|event| event.account_id),
        Some(account)
    );
}

#[tokio::test]
async fn second_hello_on_bound_connection_is_rejected_and_keeps_first_account() {
    let state = shared_state();
    let account_a = AccountId::new();
    let device_a = DeviceId::new();
    let account_b = AccountId::new();
    let device_b = DeviceId::new();

    // 1) 未绑定连接完成 Hello A：会话采纳 A。
    let hello_a = hello_frame(account_a, device_a);
    let mut session = new_session(&state, None, &hello_a).expect("insecure-dev 模式必然建立会话");
    let frames =
        handle_client_frame(&state, &mut session, ClientFrame::Hello(hello_a), now()).await;
    assert!(
        matches!(frames.as_slice(), [ServerFrame::Welcome(_)]),
        "首次 hello 必须建立会话，实际: {frames:?}"
    );

    // 2) 已绑定连接再发 Hello B：拒绝切换，且会话字段保持不变。
    let frames = handle_frame_with_session(
        &state,
        Some(&mut session),
        ClientFrame::Hello(hello_frame(account_b, device_b)),
        now(),
    )
    .await;
    let error = match frames.as_slice() {
        [ServerFrame::Error(error)] => error,
        other => panic!("二次 hello 应返回协议错误，实际: {other:?}"),
    };
    assert_eq!(error.code, ErrorCode::ProtocolInvalidFrame);
    assert_eq!(error.message, "连接已绑定账号与设备；切换账号必须新建连接");
    assert!(!error.retryable, "协议错误不能重试");
    assert_eq!(
        error.request_id.as_deref(),
        Some(session.session_id.as_str()),
        "request_id 用会话 ID，便于日志对齐"
    );
    assert_eq!(
        session.account_id, account_a,
        "会话账号不得被二次 hello 覆盖"
    );
    assert_eq!(session.device_id, device_a, "会话设备不得被二次 hello 覆盖");

    // 3) 后续命令仍落在 A：权威事件的账号与设备都来自首次会话。
    let stream = StreamId::agenda(account_a);
    let op = OpId::new();
    let frames = handle_frame_with_session(
        &state,
        Some(&mut session),
        ClientFrame::Command(Command {
            v: 1,
            op_id: op,
            stream_id: stream.clone(),
            kind: "agenda.item_upserted".to_owned(),
            expected_revision: None,
            correlation_id: None,
            payload: json!({"title": "x"}),
        }),
        now(),
    )
    .await;
    let ack = match frames.as_slice() {
        [ServerFrame::Ack(ack)] => ack,
        other => panic!("命令应只返回 ack，实际: {other:?}"),
    };
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.stream_id.as_ref(), Some(&stream));
    let event = ack.event.as_ref().expect("命令 ACK 必须内嵌权威事件");
    assert_eq!(event.account_id, account_a, "命令必须落在首次绑定的账号");
    assert_eq!(event.actor_device_id, Some(device_a), "设备也来自首次会话");
}

#[tokio::test]
async fn command_before_hello_is_rejected_without_session() {
    let state = shared_state();
    let command = ClientFrame::Command(Command {
        v: 1,
        op_id: OpId::new(),
        stream_id: StreamId::timer(),
        kind: "timer.changed".to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload: json!({"state": "running"}),
    });

    let frames = handle_frame_with_session(&state, None, command, now()).await;
    let error = match frames.as_slice() {
        [ServerFrame::Error(error)] => error,
        other => panic!("未 hello 的 command 应返回协议错误，实际: {other:?}"),
    };
    assert_eq!(error.code, ErrorCode::ProtocolInvalidFrame);
    assert_eq!(error.message, "先发送 hello");
    assert!(!error.retryable);
    assert!(error.request_id.is_none());
}

/// 已完成 `hello` 的会话：与 [`serve_socket`] 内的握手路径一致。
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

fn subscribe_frame(stream: &StreamId, cursor: Option<u64>) -> ClientFrame {
    ClientFrame::Subscribe(Subscribe {
        v: 1,
        request_id: "sub_test".to_owned(),
        subscriptions: vec![Subscription {
            channel: stream.clone(),
            kind: ChannelKind::Log,
            cursor,
            revision: None,
        }],
    })
}

fn write_frame(stream: &StreamId, kind: &str, payload: Value) -> ClientFrame {
    ClientFrame::Command(Command {
        v: 1,
        op_id: OpId::new(),
        stream_id: stream.clone(),
        kind: kind.to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload,
    })
}

#[tokio::test]
async fn command_fans_out_to_same_account_subscribers_only() {
    let state = shared_state();
    let account_a = AccountId::new();
    let account_b = AccountId::new();
    // 命令白名单只允许本端可投影的 `agenda:` / `timer:` 流；这里用日程流验证账号隔离。
    let stream = StreamId::agenda(account_a);

    let mut peer = bound_session(&state, account_a, DeviceId::new()).await;
    let mut foreign = bound_session(&state, account_b, DeviceId::new()).await;
    let mut writer = bound_session(&state, account_a, DeviceId::new()).await;

    for session in [&mut peer, &mut foreign] {
        let frames =
            handle_client_frame(&state, session, subscribe_frame(&stream, Some(0)), now()).await;
        assert!(
            matches!(frames.as_slice(), [ServerFrame::SubscriptionReady(ready)] if ready.state == ReadyState::Ready),
            "空流订阅应直接 ready，实际: {frames:?}"
        );
    }

    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(
            &stream,
            "agenda.item_upserted",
            json!({"title": "hi", "account": "x"}),
        ),
        now(),
    )
    .await;
    let ack = match frames.as_slice() {
        [ServerFrame::Ack(ack)] => ack,
        other => panic!("命令应只返回 ACK，实际: {other:?}"),
    };
    assert_eq!(ack.status, AckStatus::Accepted);
    let event = ack.event.as_ref().expect("ACK 必须内嵌权威事件");
    assert_eq!(event.seq, 1);

    let peer_outcome = state.drain_mailbox(&peer.session_id, now());
    assert!(!peer_outcome.close, "正常扇出不关闭连接");
    match peer_outcome.frames.as_slice() {
        [ServerFrame::Event(event)] => {
            assert_eq!(event.seq, 1);
            assert_eq!(event.account_id, account_a);
        }
        other => panic!("同账号订阅者必须收到权威事件，实际: {other:?}"),
    }

    assert!(
        state
            .drain_mailbox(&foreign.session_id, now())
            .frames
            .is_empty(),
        "跨账号不得扇出"
    );
    assert!(
        state
            .drain_mailbox(&writer.session_id, now())
            .frames
            .is_empty(),
        "发送者已从 ACK 拿到事件，不重复投递"
    );
}

#[tokio::test]
async fn subscribe_behind_cursor_replays_backlog_and_reports_cursor() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 0..3 {
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            now(),
        )
        .await;
        assert!(
            matches!(frames.as_slice(), [ServerFrame::Ack(ack)] if ack.status == AckStatus::Accepted)
        );
    }

    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(1)),
        now(),
    )
    .await;
    assert_eq!(frames.len(), 3, "两条补发事件 + 一条 subscription_ready");
    match (&frames[0], &frames[1], &frames[2]) {
        (
            ServerFrame::Event(first),
            ServerFrame::Event(second),
            ServerFrame::SubscriptionReady(ready),
        ) => {
            assert_eq!(first.seq, 2, "cursor 之后的增量从 seq+1 开始");
            assert_eq!(second.seq, 3);
            assert_eq!(ready.state, ReadyState::Ready);
            assert_eq!(ready.cursor, 3, "ready 携带补发到的位置");
            assert_eq!(ready.request_id, "sub_test");
            assert_eq!(ready.channel, stream);
        }
        other => panic!("补发顺序应为 event, event, ready，实际: {other:?}"),
    }
}

#[tokio::test]
async fn subscribe_beyond_retention_requires_resync_or_snapshot() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 0..3 {
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            now(),
        )
        .await;
        assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));
    }

    let removed = state.with_backend_mut(|backend| {
        backend
            .trim_stream(account, &stream, RetentionPolicy::new(1, 86_400_000), now())
            .expect("裁剪不应失败")
    });
    assert_eq!(removed, 2, "只保留最新一条");

    // 1) 没有快照：要求客户端重新同步。
    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(0)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [
            ServerFrame::ResyncRequired(resync),
            ServerFrame::SubscriptionReady(ready),
        ] => {
            assert_eq!(resync.channel, stream);
            assert_eq!(resync.reason, ResyncReason::CursorExpired);
            assert_eq!(ready.state, ReadyState::ResyncRequired);
            assert_eq!(ready.cursor, 3, "告诉客户端服务端高水位");
        }
        other => panic!("超窗订阅必须返回 resync_required，实际: {other:?}"),
    }

    // 2) 有快照：直接发快照，客户端不必重建。
    state.with_backend_mut(|backend| {
        let last_seq = backend
            .last_seq(account, &stream)
            .expect("内存后端读高水位不会失败");
        backend
            .record_snapshot(StreamSnapshot::new(
                account,
                stream.clone(),
                last_seq,
                json!({"status": "idle"}),
                now(),
            ))
            .expect("快照高水位与流 cursor 一致")
    });

    let mut second_reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut second_reader,
        subscribe_frame(&stream, Some(0)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [
            ServerFrame::Snapshot(snapshot),
            ServerFrame::SubscriptionReady(ready),
        ] => {
            assert_eq!(snapshot.cursor, 3);
            assert_eq!(snapshot.channel, stream);
            assert_eq!(snapshot.kind, ChannelKind::Log);
            assert_eq!(snapshot.revision, Some(3), "三次写入推进了三次 revision");
            assert_eq!(ready.state, ReadyState::Ready);
            assert_eq!(ready.cursor, 3);
        }
        other => panic!("有快照时应直接补快照，实际: {other:?}"),
    }
}

#[tokio::test]
async fn critical_overflow_closes_session_with_error_instead_of_dropping_events() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::parse("agenda:conv_overflow").expect("流名合法");
    let mut peer = bound_session(&state, account, DeviceId::new()).await;
    let frames =
        handle_client_frame(&state, &mut peer, subscribe_frame(&stream, Some(0)), now()).await;
    assert!(matches!(
        frames.as_slice(),
        [ServerFrame::SubscriptionReady(_)]
    ));

    let writer = bound_session(&state, account, DeviceId::new()).await;
    // `message.created` 属于 Critical（永不静默丢弃），但本端没有它的投影，命令白名单
    // 现在会正确拒绝这条命令。本用例要验证的是**队列积压**语义而不是写路径，因此直接
    // 构造权威事件走扇出：溢出判定只看事件种类，与事件是否经由 command 提交无关。
    let critical_kind = EventKind::parse("message.created").expect("协议常量必须可解析");
    for index in 0..=SESSION_QUEUE_CAPACITY {
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            u64::try_from(index).unwrap_or(0) + 1,
            critical_kind.clone(),
            now(),
            json!({ "n": index }),
        );
        state.fanout(&writer.session_id, &event);
    }

    let outcome = state.drain_mailbox(&peer.session_id, now());
    assert!(outcome.close, "关键事件放不下必须关闭连接，不能静默丢弃");
    match outcome.frames.as_slice() {
        [ServerFrame::Error(error)] => {
            assert_eq!(error.code, ErrorCode::ResyncRequired);
            assert_eq!(error.request_id.as_deref(), Some(peer.session_id.as_str()));
        }
        other => panic!("溢出时应发送 error 帧后关闭，实际: {other:?}"),
    }
}

/// 空流 + cursor 0：唯一允许直接 ready 的“零历史”情形。
#[tokio::test]
async fn subscribe_empty_stream_with_zero_cursor_is_ready() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::parse("agenda:never_written").expect("流名合法");
    let mut reader = bound_session(&state, account, DeviceId::new()).await;

    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(0)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::SubscriptionReady(ready)] => {
            assert_eq!(ready.state, ReadyState::Ready);
            assert_eq!(ready.cursor, 0, "空流回显客户端 cursor");
            assert_eq!(ready.channel, stream);
        }
        other => panic!("空流 cursor 0 应直接 ready，实际: {other:?}"),
    }
}

/// 已追平（cursor == last_seq）：ready，且不重发历史。
#[tokio::test]
async fn subscribe_at_high_water_is_ready_without_replay() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 0..2 {
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            now(),
        )
        .await;
        assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));
    }

    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(2)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::SubscriptionReady(ready)] => {
            assert_eq!(ready.state, ReadyState::Ready);
            assert_eq!(ready.cursor, 2);
        }
        other => panic!("已追平应只回一条 ready，实际: {other:?}"),
    }
}

/// 客户端 cursor 超过服务端高水位：必须重同步，绝不能回 ready。
///
/// 这是“服务端换实例 / 内存重启 / 回滚”后的真实场景。回 ready 会让客户端相信已追平，
/// 之后每条新事件都被判 Gap，该流永久无法前进。
#[tokio::test]
async fn subscribe_with_cursor_beyond_high_water_requires_resync() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 0..2 {
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            now(),
        )
        .await;
        assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));
    }

    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(5)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [
            ServerFrame::ResyncRequired(resync),
            ServerFrame::SubscriptionReady(ready),
        ] => {
            assert_eq!(resync.channel, stream);
            assert_eq!(
                resync.reason,
                ResyncReason::CursorExpired,
                "已知流但 cursor 越界：客户端重取快照即可"
            );
            assert_eq!(ready.state, ReadyState::ResyncRequired);
            assert_eq!(ready.cursor, 2, "告诉客户端服务端真实高水位");
            assert_eq!(ready.request_id, "sub_test");
        }
        other => panic!("cursor 超过高水位必须 resync_required，实际: {other:?}"),
    }
}

/// `resume` 与 `subscribe` 走同一套三分支判断：cursor 超过高水位同样必须重同步。
#[tokio::test]
async fn resume_with_cursor_beyond_high_water_requires_resync() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(&stream, "agenda.item_upserted", json!({ "title": "x" })),
        now(),
    )
    .await;
    assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));

    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        ClientFrame::Resume(Resume {
            v: 1,
            cursors: vec![StreamCursor {
                stream_id: stream.clone(),
                cursor: 9,
            }],
        }),
        now(),
    )
    .await;
    match frames.as_slice() {
        [
            ServerFrame::ResyncRequired(resync),
            ServerFrame::SubscriptionReady(ready),
        ] => {
            assert_eq!(resync.channel, stream);
            assert_eq!(resync.reason, ResyncReason::CursorExpired);
            assert_eq!(ready.state, ReadyState::ResyncRequired);
            assert_eq!(ready.cursor, 1, "resume 也要回真实高水位");
            assert_eq!(ready.request_id, "resume");
        }
        other => panic!("resume 越界必须 resync_required，实际: {other:?}"),
    }
}

/// 从未建立过的流 + 非零 cursor：服务端没有任何历史，按“本地状态不可信”要求重同步。
#[tokio::test]
async fn subscribe_unknown_stream_with_cursor_requires_resync() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::parse("agenda:never_created").expect("流名合法");
    let mut reader = bound_session(&state, account, DeviceId::new()).await;

    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(3)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [
            ServerFrame::ResyncRequired(resync),
            ServerFrame::SubscriptionReady(ready),
        ] => {
            assert_eq!(resync.channel, stream);
            assert_eq!(
                resync.reason,
                ResyncReason::LocalStateUnusable,
                "服务端不认识该流：本地状态不可信"
            );
            assert_eq!(ready.state, ReadyState::ResyncRequired);
            assert_eq!(ready.cursor, 0);
        }
        other => panic!("未知流 + cursor 必须 resync_required，实际: {other:?}"),
    }
}

/// 未知/不可投影 kind 与非法载荷必须被写路径拒绝，且不分配 seq、不写任何表。
///
/// 静默接受这些命令会让事件进入日志，客户端 `apply_event` 返回 `Unsupported` 且
/// cursor 不前进：该账号该流在所有设备上永久卡死。
#[tokio::test]
async fn command_with_unprojectable_kind_or_bad_payload_is_rejected_without_writing() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;

    // 1) 本端没有 message 投影：拒绝，且不落任何数据。
    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(&stream, "message.created", json!({ "text": "hi" })),
        now(),
    )
    .await;
    let error = match frames.as_slice() {
        [ServerFrame::Error(error)] => error,
        other => panic!("未知 kind 必须被拒绝，实际: {other:?}"),
    };
    assert_eq!(error.code, ErrorCode::PluginIncompatible);
    assert!(!error.retryable, "策略拒绝不能重试同一条命令");
    assert_eq!(
        state.with_backend_mut(|backend| backend
            .last_seq(account, &stream)
            .expect("内存后端读高水位不会失败")),
        0,
        "被拒绝的命令不得分配 seq"
    );

    // 2) 空对象载荷：形状非法，属协议帧错误；同样不得落库。
    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(&stream, "agenda.item_upserted", json!({})),
        now(),
    )
    .await;
    let error = match frames.as_slice() {
        [ServerFrame::Error(error)] => error,
        other => panic!("空载荷必须被拒绝，实际: {other:?}"),
    };
    assert_eq!(error.code, ErrorCode::ProtocolInvalidFrame);
    assert!(!error.retryable);
    assert_eq!(
        state.with_backend_mut(|backend| backend
            .last_seq(account, &stream)
            .expect("内存后端读高水位不会失败")),
        0,
        "非法载荷不得占号"
    );

    // 3) 合法命令仍拿到 seq 1：证明前面的拒绝没有留下空洞或占号。
    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(&stream, "agenda.item_upserted", json!({ "title": "x" })),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Ack(ack)] => {
            assert_eq!(ack.status, AckStatus::Accepted);
            assert_eq!(ack.seq, Some(1));
        }
        other => panic!("合法命令必须被接受，实际: {other:?}"),
    }
    assert_eq!(
        state.with_backend_mut(|backend| backend
            .last_seq(account, &stream)
            .expect("内存后端读高水位不会失败")),
        1
    );
}

// ---------------------------------------------------------------------------
// 票据认证（ticket 模式）
//
// 缺陷背景：`subscribe` 已能按账号补发真实历史事件，如果会话账号仍取
// `hello.requested_account_id`，任何人连上 `/v1/ws` 并发一个 hello 就能读任意账号。
// 下面这些用例固定住修复后的契约：
//   - 票据缺失 / 被篡改 / 过期 → upgrade 阶段 401，连接不建立；
//   - 合法票据 → 会话账号来自票据，hello 只能断言、不能改写；
//   - 未注册设备默认被拒，只有显式打开 `REIN_DEVICE_AUTOREGISTER` 才自动注册。
// ---------------------------------------------------------------------------

/// 测试用服务端密钥（真实部署来自 `REIN_SERVER_SECRET`）。
///
/// 票据一律由 `TicketIssuer::issue` 现签，绝不硬编码签名：写死签名会在算法或字段
/// 变化时让测试继续“通过”，从而掩盖回归。
const TEST_SECRET: [u8; 32] = [7u8; 32];

/// ticket 模式的共享状态，外加同一把密钥的签发器。
fn ticket_state(autoregister: bool) -> (Arc<AppState>, TicketIssuer) {
    let issuer = TicketIssuer::new(TEST_SECRET, 60_000).expect("测试密钥非全零且有效期为正");
    let state = Arc::new(AppState::with_auth(AuthState::ticket(
        issuer.clone(),
        autoregister,
    )));
    (state, issuer)
}

fn device_record(account: AccountId, device: DeviceId) -> DeviceRecord {
    DeviceRecord::new(
        device,
        account,
        Platform::Windows,
        "test-device",
        "0.1.0",
        1,
        Vec::<String>::new(),
        now(),
    )
    .expect("测试设备字段合法")
}

/// 注册一台设备：ticket 校验要求设备存在、未撤销且属于票据账号。
fn register_device(state: &AppState, account: AccountId, device: DeviceId) -> DeviceRecord {
    let record = device_record(account, device);
    state
        .auth
        .register_device(record.clone())
        .expect("首次注册必须成功");
    record
}

/// 票据 → 握手 query 值：`SessionTicket` JSON 的小写十六进制。
fn encode_ticket(ticket: &SessionTicket) -> String {
    let json = serde_json::to_string(ticket).expect("SessionTicket 必须可序列化");
    json.as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// 走与网关 `serve_socket` 相同的路径：票据身份建会话 + hello 握手。
async fn bind_ticket_session(
    state: &Arc<AppState>,
    verified: &VerifiedSession,
    hello: Hello,
) -> (Vec<ServerFrame>, Session) {
    let mut session =
        new_session(state, Some(verified), &hello).expect("ticket 模式下票据身份足以建立会话");
    let frames = handle_client_frame(state, &mut session, ClientFrame::Hello(hello), now()).await;
    (frames, session)
}

#[tokio::test]
async fn ticket_mode_rejects_upgrade_without_ticket() {
    let (state, _issuer) = ticket_state(false);

    // 没有任何升级头也没关系：认证 extractor 排在 WebSocketUpgrade 之前，
    // 未认证的请求必须直接拿到 401，而不是被“缺少升级头”的 400 掩盖。
    let (status, body) = get_json(state, "/v1/ws").await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "缺票据必须拒绝升级: {body}"
    );
    assert_eq!(body["error"], "UNAUTHORIZED");
    let message = body["message"].as_str().unwrap();
    assert!(
        message.contains("ticket"),
        "错误消息要指明缺什么: {message}"
    );
}

#[tokio::test]
async fn ticket_mode_protocol_endpoint_reports_ticket() {
    let (state, _issuer) = ticket_state(false);
    let (status, body) = get_json(state, "/v1/protocol").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["auth_mode"], "ticket",
        "auth_mode 必须反映真实模式，不能继续谎报 insecure-dev"
    );
}

#[tokio::test]
async fn tampered_ticket_signature_is_rejected_with_401() {
    let (state, issuer) = ticket_state(false);
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);

    let mut ticket = issuer
        .issue(account, device, "tk_tampered", Timestamp::system_now())
        .expect("签发票据");
    // 只改签名：其余字段仍然完全合法，证明拒绝来自验签而不是形状检查。
    ticket.signature = "0".repeat(64);

    let uri = format!("/v1/ws?ticket={}", encode_ticket(&ticket));
    let (status, _body) = get_json(state, &uri).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "签名被篡改必须拒绝升级");
}

#[tokio::test]
async fn expired_ticket_is_rejected_with_401() {
    let (state, issuer) = ticket_state(false);
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);

    // 有效期 60s，签发时间往前挪 2 分钟 → `now >= expires_at`。
    let issued_at = Timestamp::from_millis(Timestamp::system_now().as_millis() - 120_000);
    let ticket = issuer
        .issue(account, device, "tk_expired", issued_at)
        .expect("签发票据");
    assert!(
        issued_at.as_millis() + issuer.ttl_ms() < Timestamp::system_now().as_millis(),
        "测试前提：票据已过期"
    );

    let uri = format!("/v1/ws?ticket={}", encode_ticket(&ticket));
    let (status, _body) = get_json(state, &uri).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "过期票据必须拒绝升级");
}

#[tokio::test]
async fn valid_ticket_passes_handshake_auth_layer() {
    let (state, issuer) = ticket_state(false);
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);

    let ticket = issuer
        .issue(account, device, "tk_http_ok", Timestamp::system_now())
        .expect("签发票据");
    let uri = format!("/v1/ws?ticket={}", encode_ticket(&ticket));
    let status = get_status(state, &uri).await;
    // 通过认证后才会轮到 WebSocketUpgrade 检查升级头；这里没有升级头，
    // 因此状态码不应是 401（完整升级需要真实连接，见下一条用例）。
    assert_ne!(status, StatusCode::UNAUTHORIZED, "合法票据不应被认证层拒绝");
}

#[tokio::test]
async fn valid_ticket_handshake_welcomes_ticket_account() {
    let (state, issuer) = ticket_state(false);
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);

    let ticket = issuer
        .issue(account, device, "tk_ok", now())
        .expect("签发票据");
    let verified = state
        .auth
        .verify_ticket(&encode_ticket(&ticket), now())
        .expect("合法票据必须通过校验");
    assert_eq!(verified.account_id, account);
    assert_eq!(verified.device_id, device);

    let (frames, session) =
        bind_ticket_session(&state, &verified, hello_frame(account, device)).await;
    let welcome = match frames.as_slice() {
        [ServerFrame::Welcome(welcome)] => welcome,
        other => panic!("合法票据必须握手成功，实际: {other:?}"),
    };
    assert_eq!(welcome.account_id, account, "welcome 必须回报票据账号");
    assert_eq!(welcome.device_id, device);
    assert_eq!(session.account_id, account);
    assert_eq!(
        session
            .verified
            .as_ref()
            .map(|value| value.ticket_id.as_str()),
        Some("tk_ok"),
        "会话必须保留票据审计线索"
    );
}

#[tokio::test]
async fn hello_account_mismatch_is_rejected_and_session_keeps_ticket_account() {
    let (state, issuer) = ticket_state(false);
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);

    let ticket = issuer
        .issue(account, device, "tk_a", now())
        .expect("签发票据");
    let verified = state
        .auth
        .verify_ticket(&encode_ticket(&ticket), now())
        .expect("合法票据必须通过校验");

    // hello 声称自己是另一个账号：必须回 ACCOUNT_MISMATCH，且会话账号仍是票据账号。
    let victim = AccountId::new();
    let (frames, session) =
        bind_ticket_session(&state, &verified, hello_frame(victim, device)).await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => {
            assert_eq!(
                error.code,
                ErrorCode::AccountMismatch,
                "冒充其它账号必须回 ACCOUNT_MISMATCH"
            );
            assert!(!error.retryable, "同一个连接重试同一请求不会变好");
            assert_eq!(
                error.request_id.as_deref(),
                Some(session.session_id.as_str())
            );
        }
        other => panic!("账号不一致必须被拒绝，实际: {other:?}"),
    }
    assert_eq!(
        session.account_id, account,
        "会话账号必须保持票据账号，绝不能被 hello 改写"
    );
    assert_eq!(session.device_id, device);

    // 后续订阅仍落在票据账号：即使客户端继续发帧，身份也不会漂移。
    let stream = StreamId::agenda(victim);
    let mut bound = session;
    let frames =
        handle_client_frame(&state, &mut bound, subscribe_frame(&stream, Some(0)), now()).await;
    assert!(matches!(
        frames.as_slice(),
        [ServerFrame::SubscriptionReady(_)]
    ));
    assert_eq!(bound.account_id, account);

    // 设备与票据不一致：同样拒绝握手，且不改写会话设备。
    let other_device = DeviceId::new();
    let (frames, session) =
        bind_ticket_session(&state, &verified, hello_frame(account, other_device)).await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => {
            assert_eq!(
                error.code,
                ErrorCode::ProtocolInvalidFrame,
                "设备与票据不一致属于帧内容与已认证绑定冲突"
            );
        }
        other => panic!("设备不一致必须被拒绝，实际: {other:?}"),
    }
    assert_eq!(session.device_id, device, "会话设备必须保持票据设备");
}

#[tokio::test]
async fn ticket_mode_session_without_verified_identity_is_refused() {
    let (state, _issuer) = ticket_state(false);
    let hello = hello_frame(AccountId::new(), DeviceId::new());
    let error = new_session(&state, None, &hello).expect_err("ticket 模式不得回退到客户端自报账号");
    assert!(
        matches!(error, AuthError::SessionNotAuthenticated),
        "实际: {error:?}"
    );
}

#[tokio::test]
async fn device_autoregister_switch_controls_unknown_devices() {
    let account = AccountId::new();
    let device = DeviceId::new();

    // 1) 默认关闭：未注册设备在 ticket 模式下必须被拒。
    let (off, off_issuer) = ticket_state(false);
    let ticket = off_issuer
        .issue(account, device, "tk_autoreg", now())
        .expect("签发票据");
    let encoded = encode_ticket(&ticket);
    let error = off
        .auth
        .verify_ticket(&encoded, now())
        .expect_err("未注册设备必须被拒");
    assert!(
        matches!(error, AuthError::Ticket(IdentityError::UnknownDevice(_))),
        "实际: {error:?}"
    );

    // 2) 开启：首次见到该 (account, device) 自动注册最小记录，随后握手通过。
    let (on, on_issuer) = ticket_state(true);
    let ticket = on_issuer
        .issue(account, device, "tk_autoreg", now())
        .expect("签发票据");
    let encoded = encode_ticket(&ticket);
    let verified = on
        .auth
        .verify_ticket(&encoded, now())
        .expect("自动注册后票据必须通过");
    assert_eq!(verified.account_id, account);
    assert_eq!(verified.device_id, device);
    assert!(
        on.auth.verify_ticket(&encoded, now()).is_ok(),
        "自动注册是持久的：第二次校验仍然通过"
    );

    // 3) 关闭自动注册的那份状态没有被打扰：开关是状态级配置，不是全局副作用。
    assert!(off.auth.verify_ticket(&encoded, now()).is_err());
}

/// 队列丢事件触发的 resync 之后，客户端带原 cursor 重新订阅必须走补发路径。
///
/// 关键回归点：三分支修复后 `cursor < last_seq` 必须进入 replay，绝不能被短路成 ready；
/// 否则客户端拿到了 resync，却永远补不回被丢掉的 seq。
#[tokio::test]
async fn resync_then_resubscribe_replays_dropped_events() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);

    let mut peer = bound_session(&state, account, DeviceId::new()).await;
    let frames =
        handle_client_frame(&state, &mut peer, subscribe_frame(&stream, Some(0)), now()).await;
    assert!(matches!(
        frames.as_slice(),
        [ServerFrame::SubscriptionReady(_)]
    ));

    // 写入超过队列容量的事件：第 capacity + 1 条普通事件放不下，会话被标记为需要重新
    // 快照（与 delta 合并共用同一个 snapshot_requests 出口）。
    let total = u64::try_from(SESSION_QUEUE_CAPACITY).unwrap_or(0) + 1;
    let mut writer = bound_session(&state, account, DeviceId::new()).await;
    for index in 1..=total {
        // 写入限流按账号生效（默认 20 条/秒、突发 40 条）。这里的目的是把队列塞满，而不是
        // 验证“同一瞬间发几百条”的行为，因此让注入时钟随 index 前进：每条间隔 100ms，
        // 远低于默认速率，限流不会介入，队列溢出这条被测语义保持不变。
        let write_now =
            Timestamp::from_millis(now().as_millis() + i64::try_from(index).unwrap_or(0) * 100);
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            write_now,
        )
        .await;
        assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));
    }

    let outcome = state.drain_mailbox(&peer.session_id, now());
    assert!(!outcome.close, "普通事件丢失不关闭连接，只要求重同步");
    match outcome.frames.as_slice() {
        [ServerFrame::ResyncRequired(resync)] => {
            assert_eq!(resync.channel, stream);
            assert_eq!(resync.reason, ResyncReason::CursorExpired);
        }
        other => panic!("丢事件后必须 resync_required，实际: {other:?}"),
    }

    // resync 之后客户端带原 cursor 重新订阅：必须走 replay，按 seq 连续补回。
    let frames =
        handle_client_frame(&state, &mut peer, subscribe_frame(&stream, Some(0)), now()).await;
    let expected = usize::try_from(total).unwrap_or(0);
    assert_eq!(frames.len(), expected + 1, "N 条补发事件 + 一条 ready");
    let replayed: Vec<u64> = frames
        .iter()
        .filter_map(|frame| match frame {
            ServerFrame::Event(event) => Some(event.seq),
            _ => None,
        })
        .collect();
    assert_eq!(
        replayed,
        (1..=total).collect::<Vec<u64>>(),
        "补发必须从 seq 1 开始连续，不能把空洞当成完整历史"
    );
    match frames.last() {
        Some(ServerFrame::SubscriptionReady(ready)) => {
            assert_eq!(ready.state, ReadyState::Ready);
            assert_eq!(ready.cursor, total, "ready 携带补发到的位置");
        }
        other => panic!("补发应以 subscription_ready 结尾，实际: {other:?}"),
    }
}
// ---------------------------------------------------------------------------
// 扇出唤醒、后端存活性与快照可恢复性
//
// 缺陷背景：
//   - `fanout` 曾分两次加锁（先取订阅者、再发布），两次之间注册的会话“被入队却不在
//     唤醒列表里”，事件会一直躺在队列里直到下一次写入；
//   - `with_backend_mut` 在 `f` panic 后不会把后端放回，而全仓加锁都用
//     `PoisonError::into_inner`，进程会带着空后端继续对外服务；
//   - 队列按整会话清空、只对部分频道发 resync，会静默吞掉其它频道的正常事件；
//   - 过期快照（seq 落后于保留窗口）下发了只会让客户端陷入无限重同步循环。
// ---------------------------------------------------------------------------

/// 扇出必须“入队即唤醒”：唤醒集合与入队集合来自同一次加锁。
///
/// 双胞胎对照：注册发生在 publish 之前 → 必须入队且有唤醒信号；
/// 注册发生在 publish 之后 → 本轮既不投递也不唤醒（唤醒本身不该有副作用，
/// 否则“多唤一次”就成了掩盖窗口问题的手段）。
#[tokio::test]
async fn fanout_wakes_exactly_the_sessions_it_enqueues() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::parse("agenda:conv_fanout_wake").expect("流名合法");
    let kind = EventKind::parse("agenda.item_upserted").expect("协议常量必须可解析");
    let event = |seq: u64| {
        EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            kind.clone(),
            now(),
            json!({ "n": seq }),
        )
    };

    // 注册在 publish 之前：订阅关系与唤醒通道都已就绪。
    let (waker, mut waker_rx) = tokio::sync::mpsc::unbounded_channel();
    {
        let mut hub = state.hub.lock().expect("封闭测试里锁不会中毒");
        hub.register(account, stream.as_str(), "sess_before");
    }
    state.register_waker("sess_before", waker);

    let report = state.fanout("sess_writer", &event(1));
    assert_eq!(report.queued, 1, "同账号同频道的会话必须被入队");
    assert!(
        waker_rx.try_recv().is_ok(),
        "入队必须在同一次发布里唤醒会话，否则事件会滞留到下一次写入"
    );
    assert_eq!(
        state.drain_mailbox("sess_before", now()).frames.len(),
        1,
        "唤醒之后队列里必须有对应事件"
    );

    // 注册在 publish 之后：新会话不参与本轮发布，也不该收到“凭空的”唤醒。
    let (late_waker, mut late_rx) = tokio::sync::mpsc::unbounded_channel();
    {
        let mut hub = state.hub.lock().expect("封闭测试里锁不会中毒");
        hub.register(account, stream.as_str(), "sess_after");
    }
    state.register_waker("sess_after", late_waker);
    assert!(
        late_rx.try_recv().is_err(),
        "没有被入队的会话不应被唤醒：唤醒集合必须与入队集合一致"
    );

    // 下一次发布：两个会话都在订阅表里，必须都被入队并唤醒。
    let report = state.fanout("sess_writer", &event(2));
    assert_eq!(report.queued, 2);
    assert!(waker_rx.try_recv().is_ok());
    assert!(late_rx.try_recv().is_ok());
}

/// 真并发：注册与发布交错时，“队列里有事件”的会话一定有唤醒信号。
///
/// 这条用例直接针对旧实现的两次加锁窗口：注册线程与发布线程同时跑，只要某次注册落在
/// 两次加锁之间，旧实现就会出现“入队了但没人唤醒”，本断言会失败；修复后入队与集合在
/// 同一次可变借用里产出，断言恒成立。
#[test]
fn concurrent_registration_never_strands_a_queued_event() {
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ROUNDS: usize = 512;

    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::parse("agenda:conv_race").expect("流名合法");
    let kind = EventKind::parse("agenda.item_upserted").expect("协议常量必须可解析");
    let registered = Arc::new(AtomicUsize::new(0));

    let registering = {
        let state = Arc::clone(&state);
        let stream = stream.clone();
        let registered = Arc::clone(&registered);
        std::thread::spawn(move || {
            let mut receivers = Vec::with_capacity(ROUNDS);
            for index in 0..ROUNDS {
                let session_id = format!("sess_race_{index}");
                let (waker, rx) = tokio::sync::mpsc::unbounded_channel();
                // 顺序与 `serve_socket` 一致：会话建立时先注册唤醒通道，subscribe 帧随后到达。
                // 因此“订阅完成之后”的每一次发布都必须同时入队并唤醒。
                state.register_waker(&session_id, waker);
                {
                    let mut hub = state.hub.lock().expect("封闭测试里锁不会中毒");
                    hub.register(account, stream.as_str(), &session_id);
                }
                receivers.push((session_id, rx));
                // 记录已完成注册数：发布线程据此等到“至少已有一个订阅者”，
                // 否则在负载高的机器上注册线程可能被完全饿死，发布跑完后一个订阅者都没有，
                // 用例的“至少有一个会话拿到事件”前提就不成立（那不是缺陷，只是测试不稳定）。
                registered.fetch_add(1, Ordering::Release);
                // 主动让出时间片，扩大“注册落在发布过程中”的交错概率。
                std::thread::yield_now();
            }
            receivers
        })
    };

    while registered.load(Ordering::Acquire) == 0 {
        std::hint::spin_loop();
    }

    for seq in 1..=u64::try_from(ROUNDS).expect("常量可转换") {
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            kind.clone(),
            now(),
            json!({ "n": seq }),
        );
        state.fanout("sess_writer", &event);
    }

    let receivers = registering.join().expect("注册线程不应 panic");
    assert_eq!(receivers.len(), ROUNDS);
    let mut touched = 0;
    for (session_id, mut rx) in receivers {
        let pending = {
            let hub = state.hub.lock().expect("封闭测试里锁不会中毒");
            hub.mailbox_len(&session_id)
        };
        if pending > 0 {
            touched += 1;
            assert!(
                rx.try_recv().is_ok(),
                "{session_id} 队列里有 {pending} 条事件却没有任何唤醒信号：事件会滞留到下一次写入"
            );
        }
    }
    assert!(
        touched > 0,
        "测试前提：至少有一个会话在发布过程中完成注册并拿到了事件"
    );
}

/// `f` panic 之后后端必须被放回：锁中毒不再等于“后端丢失”。
#[tokio::test]
async fn with_backend_mut_restores_backend_after_panic() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;

    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(
            &stream,
            "agenda.item_upserted",
            json!({ "title": "before" }),
        ),
        now(),
    )
    .await;
    assert!(
        matches!(frames.as_slice(), [ServerFrame::Ack(ack)] if ack.seq == Some(1)),
        "测试前提：先写入一条，让后端有可观测的高水位"
    );

    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        state.with_backend_mut(|backend| {
            // 先真的用一下后端，确认 panic 发生在“后端已被换出”之后。
            let _ = backend.last_seq(account, &stream);
            panic!("注入的 panic：验证后端不会随栈展开被丢弃");
        });
    }));
    assert!(
        panicked.is_err(),
        "f 的 panic 必须在放回后端之后继续向上传播"
    );

    // 后端没有丢：同一账号的流仍从 seq 1 继续，而不是从空后端重新开始。
    let frames = handle_client_frame(
        &state,
        &mut writer,
        write_frame(&stream, "agenda.item_upserted", json!({ "title": "after" })),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Ack(ack)] => {
            assert_eq!(ack.status, AckStatus::Accepted);
            assert_eq!(
                ack.seq,
                Some(2),
                "panic 之后后端仍须保存 seq 1 的高水位，不能从空后端重来"
            );
        }
        other => panic!("panic 之后必须仍能提交命令，实际: {other:?}"),
    }
}

/// 一个频道出现序号空洞时，只丢该频道的残段；其它频道的事件不得静默消失。
///
/// 场景：同一会话同时订阅 `run:*`（delta，会触发合并 → 需要重同步）与 `agenda:*`
/// （普通事件，序号连续）。旧实现会清空整个会话队列并只对 `run:*` 发 resync，
/// `agenda:*` 已排队的事件既发不出去、也不会被要求重同步。
#[tokio::test]
async fn merged_delta_does_not_silently_drop_other_channels() {
    let state = shared_state();
    let account = AccountId::new();
    let run_stream = StreamId::parse("run:run_mixed").expect("流名合法");
    let agenda_stream = StreamId::parse("agenda:conv_mixed").expect("流名合法");
    let session_id = "sess_mixed";

    {
        let mut hub = state.hub.lock().expect("封闭测试里锁不会中毒");
        hub.register(account, run_stream.as_str(), session_id);
        hub.register(account, agenda_stream.as_str(), session_id);
    }

    // 1) `agenda` 的正常事件先入队（它没有任何缺口）。
    let agenda_event = EventEnvelope::new(
        account,
        agenda_stream.clone(),
        1,
        EventKind::parse("agenda.item_upserted").expect("协议常量必须可解析"),
        now(),
        json!({ "title": "keep" }),
    );
    state.fanout("sess_writer", &agenda_event);

    // 2) 用同 run 的 delta 填满队列，队尾保持是 delta。
    let delta_kind = EventKind::parse("run.delta").expect("协议常量必须可解析");
    let delta = |seq: u64| {
        EventEnvelope::new(
            account,
            run_stream.clone(),
            seq,
            delta_kind.clone(),
            now(),
            json!({ "text_append": "x" }),
        )
    };
    for seq in 1..u64::try_from(SESSION_QUEUE_CAPACITY).expect("容量可转换") {
        state.fanout("sess_writer", &delta(seq));
    }
    // 3) 再发一条：队列已满 → 与队尾同 run 的 delta 合并，`run` 频道被标记需要快照。
    let report = state.fanout(
        "sess_writer",
        &delta(u64::try_from(SESSION_QUEUE_CAPACITY).expect("容量可转换") + 1),
    );
    assert_eq!(report.merged, 1, "测试前提：队列满时的 delta 会被合并");

    let outcome = state.drain_mailbox(session_id, now());
    assert!(!outcome.close, "合并只要求重同步，不关闭连接");

    let mut agenda_events = Vec::new();
    let mut resync_channels = Vec::new();
    for frame in &outcome.frames {
        match frame {
            ServerFrame::Event(event) => agenda_events.push(event.stream_id.clone()),
            ServerFrame::ResyncRequired(resync) => resync_channels.push(resync.channel.clone()),
            other => panic!("本用例只应出现 event / resync_required，实际: {other:?}"),
        }
    }
    assert_eq!(
        agenda_events,
        vec![agenda_stream.clone()],
        "其它频道已排队的事件必须照常发送，不能被整会话清空吞掉"
    );
    assert_eq!(
        resync_channels,
        vec![run_stream.clone()],
        "只为真正出现空洞的频道要求重同步"
    );

    let pending = {
        let hub = state.hub.lock().expect("封闭测试里锁不会中毒");
        hub.mailbox_len(session_id)
    };
    assert_eq!(pending, 0, "被标记频道的残段必须清掉，不能带着缺口继续发");
}

/// 快照落后于保留窗口时不能下发：否则客户端会拿着同一份过期快照无限重同步。
#[tokio::test]
async fn snapshot_behind_retention_window_requests_resync_without_looping() {
    let state = shared_state();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut writer = bound_session(&state, account, DeviceId::new()).await;

    for index in 0..3 {
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            now(),
        )
        .await;
        assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));
    }
    // 快照停在 seq 3（记录时的高水位）。
    state.with_backend_mut(|backend| {
        backend
            .record_snapshot(StreamSnapshot::new(
                account,
                stream.clone(),
                3,
                json!({ "status": "stale" }),
                now(),
            ))
            .expect("快照高水位与流 cursor 一致")
    });

    // 再写三条（seq 4..6），快照仍停在 3。
    for index in 3..6 {
        let frames = handle_client_frame(
            &state,
            &mut writer,
            write_frame(
                &stream,
                "agenda.item_upserted",
                json!({ "n": index, "title": "x" }),
            ),
            now(),
        )
        .await;
        assert!(matches!(frames.as_slice(), [ServerFrame::Ack(_)]));
    }
    // 裁剪到只剩最新一条：retained_from = 6，快照 seq 3 已补不齐 4..5。
    let removed = state.with_backend_mut(|backend| {
        backend
            .trim_stream(account, &stream, RetentionPolicy::new(1, 86_400_000), now())
            .expect("裁剪不应失败")
    });
    assert_eq!(removed, 5, "只保留最新一条，其余 5 条被淘汰");

    // 客户端 cursor = 1：增量已被淘汰，且快照也接不上窗口。
    let mut reader = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(1)),
        now(),
    )
    .await;

    let mut saw_snapshot = false;
    let mut resync_reasons = Vec::new();
    let mut ready_cursor = None;
    for frame in &frames {
        match frame {
            ServerFrame::Snapshot(_) => saw_snapshot = true,
            ServerFrame::ResyncRequired(resync) => resync_reasons.push(resync.reason),
            ServerFrame::SubscriptionReady(ready) => {
                assert_eq!(ready.state, ReadyState::ResyncRequired);
                ready_cursor = Some(ready.cursor);
            }
            other => panic!("本用例只应出现 snapshot / resync / ready，实际: {other:?}"),
        }
    }
    assert!(
        !saw_snapshot,
        "快照落后于保留窗口时不得下发：它补不齐 4..5，只会让客户端循环"
    );
    assert_eq!(
        resync_reasons,
        vec![ResyncReason::LocalStateUnusable],
        "原因必须可诊断：客户端持有的快照已不可用"
    );
    assert_eq!(
        ready_cursor,
        Some(6),
        "告诉客户端服务端真实高水位，便于重新生成快照"
    );

    // 客户端按服务端 cursor 重新订阅：必须直接 ready，不再触发第二次重同步（证明不循环）。
    let frames = handle_client_frame(
        &state,
        &mut reader,
        subscribe_frame(&stream, Some(6)),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::SubscriptionReady(ready)] => {
            assert_eq!(ready.state, ReadyState::Ready);
            assert_eq!(ready.cursor, 6);
        }
        other => panic!("追平后应只回 ready，实际: {other:?}"),
    }
}

// ---------------------------------------------------------------------------
// 会话登记端点（POST /v1/conversations）与 Run 端点（POST /v1/runs、GET /v1/runs/{id}）
//
// 这些用例同时覆盖“HTTP 建会话 → WS 写消息”这条真实链路：HTTP 与 WS 必须看到同一份
// 归属表，否则客户端会在建会话之后仍被拒绝写入。
// ---------------------------------------------------------------------------

/// 发送 JSON 请求并解析 JSON 响应。
///
/// `account` 为 `None` 时不带 `X-Rein-Account`，用于断言“insecure-dev 下缺账号必须拒绝”。
async fn call_json(
    state: Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json");
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    let response = app(state)
        .oneshot(builder.body(Body::from(body.to_string())).unwrap())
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

/// 通过 HTTP 建一个会话，返回服务端分配的会话 ID。
async fn http_create_conversation(state: &Arc<AppState>, account: AccountId) -> ConversationId {
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(account),
        json!({ "title": "集成测试会话" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "建会话必须成功: {body}");
    let raw = body["conversation_id"]
        .as_str()
        .expect("响应必须带 conversation_id");
    ConversationId::parse(raw).expect("返回的会话 ID 必须可解析")
}

/// 后端里的会话归属（读路径与写路径用的是同一份表）。
fn conversation_owner(state: &Arc<AppState>, conversation: ConversationId) -> Option<AccountId> {
    let service = state.command.lock().unwrap();
    service.ports().conversation_owner(conversation)
}

/// 直接读后端事件序列，用于与 HTTP 端点返回值对照。
fn backend_run_events(
    state: &Arc<AppState>,
    account: AccountId,
    run_id: RunId,
) -> Vec<EventEnvelope> {
    let service = state.command.lock().unwrap();
    match service
        .ports()
        .replay_page(account, &StreamId::run(run_id), 0, 200)
        .expect("内存后端补发不会失败")
    {
        ReplayResult::Events(page) => page.events,
        other => panic!("已存在的 Run 应可增量读取，实际: {other:?}"),
    }
}

/// 从内存后端读出某个流的全部事件（测试用；与 `backend_run_events` 同一入口）。
fn backend_stream_events(
    state: &Arc<AppState>,
    account: AccountId,
    stream: &StreamId,
) -> Vec<EventEnvelope> {
    let service = state.command.lock().unwrap();
    match service
        .ports()
        .replay_page(account, stream, 0, 500)
        .expect("内存后端补发不会失败")
    {
        ReplayResult::Events(page) => page.events,
        other => panic!("已存在的流应可增量读取，实际: {other:?}"),
    }
}

/// 通过 HTTP 发起一次 dev 回显 Run，断言 202 与 `status: running`，返回 run_id。
async fn http_create_run(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    prompt: &str,
) -> RunId {
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs",
        Some(account),
        json!({ "conversation_id": conversation.to_string(), "prompt": prompt }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "Run 请求应返回 202: {body}");
    assert_eq!(
        body["status"], "running",
        "202 必须如实声明 Run 处于 running: {body}"
    );
    let conversation_text = conversation.to_string();
    assert_eq!(
        body["conversation_id"].as_str(),
        Some(conversation_text.as_str())
    );
    let run_raw = body["run_id"].as_str().expect("必须返回 run_id");
    RunId::parse(run_raw).expect("返回的 Run ID 必须可解析")
}

/// 读一次 Run 的 `GET` 响应（断言 200 并返回响应体）。
async fn http_get_run(state: &Arc<AppState>, account: AccountId, uri: &str) -> Value {
    let (status, body) = call_json(state.clone(), "GET", uri, Some(account), Value::Null).await;
    assert_eq!(status, StatusCode::OK, "读取 Run 必须 200: {body}");
    body
}

/// 轮询 `GET /v1/runs/{id}` 直到 `status` 达到期望值（最多 200 × 15ms = 3 秒）。
///
/// 用轮询而不是固定 `sleep(1s)`：固定等待在慢机器上会偶发失败、在快机器上白等。
/// 后台任务由 `tokio::spawn` 驱动，“观察到状态”才是唯一可判定的完成信号。
async fn wait_for_run_status(
    state: &Arc<AppState>,
    account: AccountId,
    run_id: RunId,
    wanted: &str,
) -> Value {
    let uri = format!("/v1/runs/{run_id}");
    let mut last = Value::Null;
    for _ in 0..200 {
        last = http_get_run(state, account, &uri).await;
        if last["status"].as_str() == Some(wanted) {
            return last;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    panic!("Run {run_id} 在 3 秒内没有到达 {wanted} 状态，最后响应: {last}");
}

#[tokio::test]
async fn http_create_conversation_registers_owner_and_returns_id() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(account),
        json!({ "title": "第一次对话" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "建会话必须返回 201: {body}");
    let raw = body["conversation_id"].as_str().expect("必须返回会话 ID");
    assert!(raw.starts_with("conv_"), "会话 ID 前缀必须是 conv_: {raw}");
    let conversation = ConversationId::parse(raw).expect("返回的 ID 必须可解析");
    assert_eq!(
        conversation_owner(&state, conversation),
        Some(account),
        "登记必须真的落到后端归属表，否则后续 WS 写入仍会被拒"
    );

    // 同一账号重复调用生成新会话（不去重）。
    let (status, second) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(account),
        json!({ "title": "第一次对话" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_ne!(
        second["conversation_id"].as_str(),
        Some(raw),
        "相同标题不得合并会话"
    );
}

#[tokio::test]
async fn http_create_conversation_without_account_header_is_rejected() {
    let state = shared_state();
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        None,
        json!({ "title": "无账号" }),
    )
    .await;
    // 没有账号就没有归属；绝不能默认成某个账号或创建一个无主会话。
    assert_eq!(status, StatusCode::BAD_REQUEST, "缺账号必须 400: {body}");
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("x-rein-account")),
        "错误消息要指明缺哪个头: {body}"
    );
}

#[tokio::test]
async fn ticket_mode_http_endpoint_rejects_missing_ticket() {
    let (state, _issuer) = ticket_state(false);
    // 带上伪造的 X-Rein-Account 也不能通过：ticket 模式下账号只来自票据。
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/conversations",
        Some(AccountId::new()),
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "缺票据必须 401: {body}");
    assert_eq!(body["error"], "UNAUTHORIZED");
}

#[tokio::test]
async fn ticket_mode_http_endpoint_accepts_valid_ticket() {
    let (state, issuer) = ticket_state(false);
    let account = AccountId::new();
    let device = DeviceId::new();
    register_device(&state, account, device);
    let ticket = issuer
        .issue(account, device, "tk_http_conv", Timestamp::system_now())
        .expect("签发票据");
    let uri = format!("/v1/conversations?ticket={}", encode_ticket(&ticket));
    let (status, body) = call_json(state.clone(), "POST", &uri, None, json!({})).await;
    assert_eq!(status, StatusCode::CREATED, "合法票据必须能建会话: {body}");
    let conversation =
        ConversationId::parse(body["conversation_id"].as_str().unwrap()).expect("合法会话 ID");
    assert_eq!(
        conversation_owner(&state, conversation),
        Some(account),
        "ticket 模式下归属必须取票据账号，而不是任何请求头"
    );
}

#[tokio::test]
async fn create_run_rejects_conversation_of_another_account() {
    let state = shared_state();
    let owner = AccountId::new();
    let intruder = AccountId::new();
    let conversation = http_create_conversation(&state, owner).await;

    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs",
        Some(intruder),
        json!({ "conversation_id": conversation.to_string(), "prompt": "越权" }),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "越权请求必须拒绝: {body}");
    assert_eq!(body["error"], "ACCOUNT_MISMATCH");

    // 未登记的会话与“不属于你”必须不可区分（同一个错误码），否则就成了会话枚举器。
    let unknown = ConversationId::new();
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs",
        Some(owner),
        json!({ "conversation_id": unknown.to_string(), "prompt": "未知会话" }),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"], "ACCOUNT_MISMATCH");
}

#[tokio::test]
async fn create_run_publishes_echo_events_replayable_by_subscribe() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let prompt = "你好，世界！这是一次 dev 回显测试。"; // 20 字符 → 3 块
    let conversation_text = conversation.to_string();

    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs",
        Some(account),
        json!({ "conversation_id": conversation.to_string(), "prompt": prompt }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "Run 请求应返回 202: {body}");
    let run_raw = body["run_id"].as_str().expect("必须返回 run_id");
    assert!(
        run_raw.starts_with("run_"),
        "Run ID 前缀必须是 run_: {run_raw}"
    );
    assert_eq!(
        body["conversation_id"].as_str(),
        Some(conversation_text.as_str())
    );
    let run_id = RunId::parse(run_raw).expect("返回的 Run ID 必须可解析");

    // 202 返回前只保证 `run.started` 已落库（不变式），其余事件由后台任务边生成边发布。
    // 等到终态之后再订阅：补发必须给出**完整**序列（started → delta… → completed），
    // 这正是“客户端可以离线，恢复后照样拿到全文”的契约。
    wait_for_run_status(&state, account, run_id, "completed").await;

    let mut session = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut session,
        subscribe_frame(&StreamId::run(run_id), Some(0)),
        now(),
    )
    .await;

    let mut kinds = Vec::new();
    let mut seqs = Vec::new();
    let mut delta_text = String::new();
    let mut final_text = None;
    let mut ready_cursor = None;
    for frame in &frames {
        match frame {
            ServerFrame::Event(event) => {
                kinds.push(event.kind.as_str().to_owned());
                seqs.push(event.seq);
                match event.kind.as_str() {
                    "run.delta" => delta_text.push_str(
                        event.payload["text"]
                            .as_str()
                            .expect("run.delta 必须带文本"),
                    ),
                    "run.completed" => {
                        final_text = event.payload["text"].as_str().map(str::to_owned);
                    }
                    "run.started" => {
                        assert_eq!(event.payload["status"], "running");
                        assert_eq!(
                            event.payload["conversation_id"].as_str(),
                            Some(conversation_text.as_str())
                        );
                    }
                    other => panic!("dev 回显不应产生 {other}"),
                }
            }
            ServerFrame::SubscriptionReady(ready) => {
                assert_eq!(ready.state, ReadyState::Ready);
                ready_cursor = Some(ready.cursor);
            }
            other => panic!("订阅 run 流只应返回事件与 ready，实际: {other:?}"),
        }
    }

    assert_eq!(kinds.first().map(String::as_str), Some("run.started"));
    assert_eq!(kinds.last().map(String::as_str), Some("run.completed"));
    let deltas = kinds
        .iter()
        .filter(|kind| kind.as_str() == "run.delta")
        .count();
    assert!(
        (2..=3).contains(&deltas),
        "20 字符按 8 字符切块应有 3 条 delta，实际 {deltas}"
    );
    assert_eq!(
        seqs,
        (1..=u64::try_from(seqs.len()).unwrap()).collect::<Vec<_>>(),
        "run 流序号必须从 1 连续递增"
    );
    assert_eq!(delta_text, prompt, "delta 拼接必须原样回显 prompt");
    assert_eq!(
        final_text.as_deref(),
        Some(prompt),
        "completed 的终态文本必须是完整回显"
    );
    assert_eq!(
        ready_cursor,
        Some(seqs.len() as u64),
        "ready 必须报告追平位置"
    );
}

#[tokio::test]
async fn get_run_matches_backend_replay() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let (_, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs",
        Some(account),
        json!({ "conversation_id": conversation.to_string(), "prompt": "读取一致性" }),
    )
    .await;
    let run_id = RunId::parse(body["run_id"].as_str().expect("run_id")).expect("合法 Run ID");
    // 事件是异步产生的：先等终态，再比较“端点返回值”与“后端真实序列”。
    let completed = wait_for_run_status(&state, account, run_id, "completed").await;
    assert_eq!(completed["status"], "completed");

    let (status, body) = call_json(
        state.clone(),
        "GET",
        &format!("/v1/runs/{run_id}"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "读取已有 Run 必须 200: {body}");
    let run_text = run_id.to_string();
    assert_eq!(body["run_id"].as_str(), Some(run_text.as_str()));
    assert_eq!(body["status"], "completed", "终态必须由事件推导出来");

    let expected = backend_run_events(&state, account, run_id);
    assert!(
        !expected.is_empty(),
        "Run 至少有 started/completed 两条事件"
    );
    assert_eq!(
        body["events"],
        serde_json::to_value(&expected).unwrap(),
        "HTTP 端点必须与直接 replay 返回完全一致的事件序列"
    );
    assert_eq!(
        body["cursor"].as_u64(),
        expected.last().map(|event| event.seq),
        "cursor 必须是最后一条事件的 seq"
    );
    assert_eq!(body["has_more"], false);
}

#[tokio::test]
async fn get_unknown_run_returns_diagnostic_not_found() {
    let state = shared_state();
    let account = AccountId::new();
    let missing = RunId::new();

    let (status, body) = call_json(
        state.clone(),
        "GET",
        &format!("/v1/runs/{missing}"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "未知 Run 必须 404: {body}");
    assert_eq!(body["error"], "RUN_NOT_ACTIVE");
    assert_eq!(body["reason"], "unknown_stream", "错误体要可诊断");
    let missing_text = missing.to_string();
    assert_eq!(body["run_id"].as_str(), Some(missing_text.as_str()));
    // 关键回归：绝不能返回 200 + 空事件假装“这个 Run 存在但没有内容”。
    assert!(body.get("events").is_none(), "404 响应不应伪装成事件列表");

    // 路径里的 ID 非法 → 400，而不是“查不到”。
    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/runs/not-a-run-id",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
}

#[tokio::test]
async fn run_of_another_account_is_indistinguishable_from_missing() {
    let state = shared_state();
    let owner = AccountId::new();
    let stranger = AccountId::new();
    let conversation = http_create_conversation(&state, owner).await;
    let (_, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs",
        Some(owner),
        json!({ "conversation_id": conversation.to_string(), "prompt": "私有" }),
    )
    .await;
    let run_id = RunId::parse(body["run_id"].as_str().expect("run_id")).expect("合法 Run ID");

    let (status, body) = call_json(
        state.clone(),
        "GET",
        &format!("/v1/runs/{run_id}"),
        Some(stranger),
        Value::Null,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "别人的 Run 对当前账号就是不存在"
    );
    assert_eq!(body["reason"], "unknown_stream");
}

#[tokio::test]
async fn conversation_registered_over_http_accepts_ws_message() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let stream = StreamId::conversation(conversation);

    // 真实的写链路：HTTP 登记归属 → WS 连接（同账号）写 conv:<id>。
    let mut session = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut session,
        write_frame(&stream, "message.created", json!({ "text": "你好，Rein" })),
        now(),
    )
    .await;
    let ack = match frames.as_slice() {
        [ServerFrame::Ack(ack)] => ack,
        other => panic!("登记后的会话写入必须被接受，实际: {other:?}"),
    };
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1), "新会话流的首条事件 seq 必须是 1");
    assert_eq!(ack.stream_id.as_ref(), Some(&stream));
    let event = ack.event.as_ref().expect("首写 ACK 必须内嵌权威事件");
    assert_eq!(event.kind.as_str(), "message.created");
    assert_eq!(event.account_id, account);
}

#[tokio::test]
async fn ws_write_to_unregistered_conversation_fails_closed() {
    let state = shared_state();
    let account = AccountId::new();
    let unregistered = ConversationId::new();
    let stream = StreamId::conversation(unregistered);

    let mut session = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut session,
        write_frame(&stream, "message.created", json!({ "text": "抢占" })),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => {
            assert_eq!(
                error.code,
                ErrorCode::AccountMismatch,
                "未登记会话必须 fail closed"
            );
            assert!(!error.retryable, "同一请求重发不会变好，不可标记可重试");
        }
        other => panic!("未登记会话不得被写入，实际: {other:?}"),
    }
    // 拒绝必须零副作用：不占号、不落事件。
    assert_eq!(
        conversation_owner(&state, unregistered),
        None,
        "拒绝写入绝不能顺手登记归属"
    );
    assert!(
        backend_run_events_len(&state, account, &stream) == 0,
        "被拒绝的写入不得留下事件"
    );
}

#[tokio::test]
async fn other_account_ws_write_to_registered_conversation_is_rejected() {
    let state = shared_state();
    let owner = AccountId::new();
    let other = AccountId::new();
    let conversation = http_create_conversation(&state, owner).await;
    let stream = StreamId::conversation(conversation);

    let mut session = bound_session(&state, other, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut session,
        write_frame(&stream, "message.created", json!({ "text": "串号" })),
        now(),
    )
    .await;
    match frames.as_slice() {
        [ServerFrame::Error(error)] => {
            assert_eq!(error.code, ErrorCode::AccountMismatch);
        }
        other => panic!("跨账号写别人的会话必须拒绝，实际: {other:?}"),
    }
    assert_eq!(
        conversation_owner(&state, conversation),
        Some(owner),
        "归属不得被越权写入改变"
    );
}

/// 某流已有的事件条数（失败路径必须零写入）。
fn backend_run_events_len(state: &Arc<AppState>, account: AccountId, stream: &StreamId) -> usize {
    let service = state.command.lock().unwrap();
    service
        .ports()
        .events_for(account, stream)
        .expect("内存后端读事件列表不会失败")
        .len()
}

// ---------------------------------------------------------------------------
// Run 端点的异步化与实时推送
//
// 这三条不变式必须同时成立，缺一条就会退回旧行为：
//   1. 202 返回时 `run.started` 已落库（立刻 GET 必须看得到）；
//   2. 事件由后台任务继续产生（`status` 最终会变成 completed）；
//   3. 已订阅的会话在运行中就能通过扇出收到 `run.delta`。
// ---------------------------------------------------------------------------

#[tokio::test]
async fn create_run_returns_202_only_after_started_is_persisted() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    let run_id = http_create_run(&state, account, conversation, "202 之前必须落库").await;

    // 立刻 GET，中间不做任何等待：202 的语义就是“流已经存在”。
    let body = http_get_run(&state, account, &format!("/v1/runs/{run_id}")).await;
    assert_eq!(
        body["status"], "running",
        "刚领取的 Run 必须是 running: {body}"
    );
    let events = body["events"].as_array().expect("events 必须是数组");
    assert_eq!(
        events.first().and_then(|event| event["kind"].as_str()),
        Some("run.started"),
        "首条事件必须是 run.started: {body}"
    );
    assert!(
        body["cursor"].as_u64().unwrap_or(0) >= 1,
        "游标至少覆盖 started 这一条: {body}"
    );
    let started = &events[0];
    assert_eq!(started["seq"], 1);
    assert_eq!(started["payload"]["status"], "running");
    assert_eq!(
        started["payload"]["run_id"].as_str(),
        Some(run_id.to_string().as_str())
    );
    assert_eq!(
        started["account_id"].as_str(),
        Some(account.to_string().as_str())
    );
}

#[tokio::test]
async fn run_completes_asynchronously_with_continuous_seq_and_full_text() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    // 32 字符 → 4 条 delta；终态文本必须与 delta 拼接完全一致。
    let prompt = "异步生成：服务端不依赖客户端在线，也要把这段话完整回显出来。";
    let run_id = http_create_run(&state, account, conversation, prompt).await;

    // 先断言“看到过 running”：如果后台任务根本没跑起来，失败信息会直接指向这里，
    // 而不是一个含糊的“3 秒超时”。
    let first = http_get_run(&state, account, &format!("/v1/runs/{run_id}")).await;
    assert_eq!(
        first["status"], "running",
        "202 之后应处于 running: {first}"
    );

    let completed = wait_for_run_status(&state, account, run_id, "completed").await;
    let events = completed["events"].as_array().expect("events 必须是数组");
    let kinds: Vec<&str> = events
        .iter()
        .filter_map(|event| event["kind"].as_str())
        .collect();
    assert_eq!(kinds.first().copied(), Some("run.started"));
    assert_eq!(kinds.last().copied(), Some("run.completed"));
    let deltas = kinds.iter().filter(|kind| **kind == "run.delta").count();
    assert_eq!(deltas, 4, "32 字符按 8 字符切块应有 4 条 delta: {kinds:?}");

    let seqs: Vec<u64> = events
        .iter()
        .filter_map(|event| event["seq"].as_u64())
        .collect();
    assert_eq!(
        seqs,
        (1..=u64::try_from(seqs.len()).unwrap()).collect::<Vec<_>>(),
        "run 流序号必须从 1 连续递增"
    );

    let delta_text: String = events
        .iter()
        .filter(|event| event["kind"].as_str() == Some("run.delta"))
        .filter_map(|event| event["payload"]["text"].as_str())
        .collect();
    assert_eq!(delta_text, prompt, "delta 拼接必须原样回显 prompt");
    assert_eq!(
        events.last().unwrap()["payload"]["text"],
        prompt,
        "completed 的终态文本必须是完整回显"
    );
}

#[tokio::test]
async fn get_run_paginates_with_after_seq_and_limit() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let prompt = "分页读取：每一页都必须按 seq 连续，has_more 要如实告知还有没有后续内容。";
    let run_id = http_create_run(&state, account, conversation, prompt).await;
    wait_for_run_status(&state, account, run_id, "completed").await;

    let total = backend_run_events(&state, account, run_id);
    assert!(
        total.len() > 2,
        "测试前提：事件总数必须多于一页，实际 {}",
        total.len()
    );

    let mut collected: Vec<EventEnvelope> = Vec::new();
    let mut after_seq = 0_u64;
    let mut pages = 0_usize;
    let mut saw_has_more = false;
    loop {
        pages += 1;
        assert!(pages <= 20, "分页没有收敛：after_seq={after_seq}");
        let uri = format!("/v1/runs/{run_id}?after_seq={after_seq}&limit=2");
        let body = http_get_run(&state, account, &uri).await;
        // status 由整条流推导：即便本页只有早期事件，也必须如实报告 completed。
        assert_eq!(
            body["status"], "completed",
            "状态推导不能只看当前页: {body}"
        );

        let page: Vec<EventEnvelope> =
            serde_json::from_value(body["events"].clone()).expect("事件必须可反序列化");
        assert!(page.len() <= 2, "limit=2 不得超页，实际 {}", page.len());
        if pages == 1 {
            assert_eq!(page.len(), 2, "第一页应拿满 2 条");
        }
        let cursor = body["cursor"].as_u64().expect("cursor 必须是数字");
        let has_more = body["has_more"].as_bool().expect("has_more 必须是布尔");
        assert_eq!(
            cursor,
            page.last().map_or(after_seq, |event| event.seq),
            "cursor 必须是本页最后一条的 seq"
        );
        collected.extend(page);
        if has_more {
            saw_has_more = true;
            after_seq = cursor;
            continue;
        }
        break;
    }

    assert!(saw_has_more, "多于一页时必须报告 has_more=true");
    assert!(pages >= 2, "测试前提：必须真的分页");
    assert_eq!(
        collected, total,
        "分页拼接必须与直接 replay 的事件序列完全一致（不重不漏）"
    );
    let seqs: Vec<u64> = collected.iter().map(|event| event.seq).collect();
    assert_eq!(
        seqs,
        (1..=u64::try_from(seqs.len()).unwrap()).collect::<Vec<_>>(),
        "跨页拼接后序号仍必须连续"
    );
}

#[tokio::test]
async fn subscribed_session_receives_run_delta_while_run_is_running() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    // 长 prompt：让后台任务产生足够多的 delta 与足够长的“运行中”窗口。
    let prompt =
        "实时推送：这段文字会被按八字符切块，订阅者必须在运行中就能看到增量，而不是等终态。"
            .repeat(2);
    let run_id = http_create_run(&state, account, conversation, &prompt).await;

    // 202 之后立刻订阅：started 已落库，因此补发必然包含它，游标对齐到 1。
    let mut session = bound_session(&state, account, DeviceId::new()).await;
    let frames = handle_client_frame(
        &state,
        &mut session,
        subscribe_frame(&StreamId::run(run_id), Some(0)),
        now(),
    )
    .await;
    assert!(
        frames
            .iter()
            .any(|frame| matches!(frame, ServerFrame::SubscriptionReady(_))),
        "订阅 run 流必须拿到 subscription_ready，实际: {frames:?}"
    );

    let uri = format!("/v1/runs/{run_id}");
    let mut live_deltas = 0_usize;
    let mut saw_live_while_running = false;
    for _ in 0..200 {
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        let outcome = state.drain_mailbox(&session.session_id, now());
        assert!(!outcome.close, "正常回显不得把订阅者的队列挤爆");
        for frame in outcome.frames {
            if let ServerFrame::Event(event) = frame
                && event.kind.as_str() == "run.delta"
            {
                assert_eq!(event.channel, StreamId::run(run_id));
                live_deltas += 1;
            }
        }
        if live_deltas > 0 {
            let body = http_get_run(&state, account, &uri).await;
            match body["status"].as_str() {
                Some("running") => {
                    saw_live_while_running = true;
                    break;
                }
                Some("completed") | Some("interrupted") => break,
                other => panic!("Run 状态非法: {other:?}"),
            }
        }
    }

    assert!(
        live_deltas > 0,
        "已订阅 run:<id> 的会话必须通过扇出收到 run.delta（这是实时推送的修复点）"
    );
    assert!(
        saw_live_while_running,
        "实时 delta 必须在 Run 仍处于 running 时就到达订阅者，而不是等终态后补发"
    );
}

#[tokio::test]
async fn interrupted_run_keeps_generated_text_and_reports_interrupted() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let run_id = RunId::new();

    // 模型中途失败无法从 HTTP 触发：`EchoModel` 的块大小是编译期常量，端点也不接受
    // “让模型失败”的参数——那会变成一条谁都能用的故障注入后门。因此这里直接走发布
    // 路径（started → delta → interrupted），验证 store 侧的保留语义与状态推导。
    publish_interrupted_run(&state, account, conversation, run_id, "生成到一半");

    let body = http_get_run(&state, account, &format!("/v1/runs/{run_id}")).await;
    assert_eq!(body["status"], "interrupted", "中断必须如实报告: {body}");
    let events = body["events"].as_array().expect("events 必须是数组");
    let kinds: Vec<&str> = events
        .iter()
        .filter_map(|event| event["kind"].as_str())
        .collect();
    assert_eq!(
        kinds,
        vec!["run.started", "run.delta", "run.interrupted"],
        "中断不得伪装成完成（不得出现 run.completed）"
    );
    assert_eq!(
        events[1]["payload"]["text"], "生成到一半",
        "中断前已生成的文本必须保留"
    );
    assert_eq!(events[2]["payload"]["reason"], "模型断流");
}

/// 直接经 [`RunPublisher`] 构造一次“中途中断”的 Run（store 侧验证）。
fn publish_interrupted_run(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    text: &str,
) {
    let now = now();
    state.with_backend_mut(|backend| {
        let mut publisher = RunPublisher::new(std::mem::take(backend));
        let published = (|| -> Result<(), rein_server_core::ServerError> {
            publisher.start(account, run_id, conversation, now)?;
            publisher.delta(account, run_id, conversation, text, now)?;
            publisher.interrupted(account, run_id, conversation, "模型断流", now)?;
            Ok(())
        })();
        *backend = publisher.into_ports();
        published.expect("构造中断场景失败");
    });
}

#[tokio::test]
async fn run_stream_without_started_reports_unknown_status() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let run_id = RunId::new();

    // 只有 delta、没有 run.started 的流：读路径必须说 unknown，而不是把它当成“在运行”。
    state.with_backend_mut(|backend| {
        let mut publisher = RunPublisher::new(std::mem::take(backend));
        let now = now();
        publisher
            .delta(account, run_id, conversation, "孤立增量", now)
            .expect("写 delta");
        *backend = publisher.into_ports();
    });

    let body = http_get_run(&state, account, &format!("/v1/runs/{run_id}")).await;
    assert_eq!(
        body["status"], "unknown",
        "没有 run.started 就无从判断状态: {body}"
    );
    assert_eq!(body["events"].as_array().map(Vec::len), Some(1));
}

#[tokio::test]
async fn get_run_query_parameters_are_lenient_and_capped() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let run_id = http_create_run(&state, account, conversation, "宽松读取：坏参数不该 400。").await;
    wait_for_run_status(&state, account, run_id, "completed").await;
    let total = backend_run_events(&state, account, run_id);

    // limit=0 收敛到上限（500）：读路径宽松，但要保证单页不会无限大。
    let body = http_get_run(&state, account, &format!("/v1/runs/{run_id}?limit=0")).await;
    assert_eq!(
        body["events"].as_array().map(Vec::len),
        Some(total.len()),
        "limit=0 必须收敛到上限而不是返回空页"
    );

    // 非数字参数按缺省处理，绝不返回 400：排障时手敲参数是常见操作。
    let body = http_get_run(
        &state,
        account,
        &format!("/v1/runs/{run_id}?after_seq=abc&limit=xyz"),
    )
    .await;
    assert_eq!(
        body["events"][0]["kind"], "run.started",
        "非法 after_seq 必须回落到 0（从头读）"
    );

    // after_seq 越过服务端高水位：不能谎报“空历史”，必须要求重新同步。
    let (status, body) = call_json(
        state.clone(),
        "GET",
        &format!("/v1/runs/{run_id}?after_seq=9999"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "越过游标必须 409: {body}");
    assert_eq!(body["error"], "RESYNC_REQUIRED");
    assert_eq!(body["reason"], "window_exceeded");
}

// ---------------------------------------------------------------------------
// Run 取消（POST /v1/runs/{id}/cancel）
//
// 取消是控制面动作：端点只置标记，终态由后台任务写入。这些用例锁住三件事：
// 1. 在跑的 Run 会被真正中断（不是只回一个 202）；
// 2. 中断保留已生成文本，且终态是 `run.interrupted` 而不是 `run.completed`；
// 3. 对已结束/不存在的 Run 也回 202，不泄漏"这个 run 是否存在"。
// ---------------------------------------------------------------------------

/// 取消一条正在生成的 Run：终态必须是 `interrupted`，且已生成的 delta 保留在流里。
#[tokio::test]
async fn cancel_run_interrupts_running_run_and_keeps_partial_text() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    // 足够长：每 8 个字符一块、块间 20ms，保证请求取消时后台任务仍在跑。
    let prompt = "取消测试".repeat(200);
    let run_id = http_create_run(&state, account, conversation, &prompt).await;

    // 等第一块 delta 落地再取消：这里要验的是"中途取消保留已生成文本"，
    // 而不是"取消得比第一块还早"（那种情况终态同样正确，但没有文本可保留）。
    for _ in 0..200 {
        let has_delta = backend_run_events(&state, account, run_id)
            .iter()
            .any(|event| event.kind.as_str() == "run.delta");
        if has_delta {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }

    let (status, body) = call_json(
        state.clone(),
        "POST",
        &format!("/v1/runs/{run_id}/cancel"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "取消请求必须 202: {body}");
    assert_eq!(
        body["status"], "cancelling",
        "202 必须如实声明仍在收尾: {body}"
    );
    assert_eq!(body["run_id"].as_str(), Some(run_id.to_string().as_str()));

    let body = wait_for_run_status(&state, account, run_id, "interrupted").await;
    assert_eq!(body["status"], "interrupted");

    let events = backend_run_events(&state, account, run_id);
    let kinds: Vec<&str> = events.iter().map(|event| event.kind.as_str()).collect();
    assert_eq!(
        kinds.first(),
        Some(&"run.started"),
        "首条必须是 started: {kinds:?}"
    );
    assert_eq!(
        kinds.last(),
        Some(&"run.interrupted"),
        "终态必须是 interrupted: {kinds:?}"
    );
    assert!(
        !kinds.contains(&"run.completed"),
        "被取消的 Run 不得写成 completed: {kinds:?}"
    );
    assert!(
        kinds.iter().filter(|kind| **kind == "run.delta").count() > 0,
        "取消前已生成的 delta 必须保留: {kinds:?}"
    );

    let terminal = events.last().expect("至少有一条终态事件");
    assert_eq!(
        terminal.payload["reason"].as_str(),
        Some("用户取消"),
        "终态原因应标明是用户取消: {}",
        terminal.payload
    );
}

/// 重复取消、取消已结束的 Run、取消不存在的 Run：都回 202，不报错也不泄漏存在性。
#[tokio::test]
async fn cancel_run_is_idempotent_and_does_not_enumerate_runs() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    let run_id = http_create_run(&state, account, conversation, "短 prompt").await;
    wait_for_run_status(&state, account, run_id, "completed").await;

    // 已结束：仍然 202。
    let (status, _) = call_json(
        state.clone(),
        "POST",
        &format!("/v1/runs/{run_id}/cancel"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::ACCEPTED,
        "取消已结束的 Run 必须幂等 202"
    );

    // 不存在的 Run：同样 202（否则端点会变成 Run 枚举器）。
    let missing = RunId::new();
    let (status, body) = call_json(
        state.clone(),
        "POST",
        &format!("/v1/runs/{missing}/cancel"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::ACCEPTED,
        "未知 Run 也必须 202，不能泄漏存在性: {body}"
    );

    // 别人的 Run：同样是 202，且不影响它的终态。
    let other = AccountId::new();
    let (status, _) = call_json(
        state.clone(),
        "POST",
        &format!("/v1/runs/{run_id}/cancel"),
        Some(other),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let body = http_get_run(&state, account, &format!("/v1/runs/{run_id}")).await;
    assert_eq!(
        body["status"], "completed",
        "别人的取消不得改变本账号 Run 的终态"
    );
}

/// 非法 run_id 是**请求错误**，不是"不存在"：必须 400 而不是 202。
#[tokio::test]
async fn cancel_run_rejects_malformed_run_id() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/runs/not-a-run-id/cancel",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "非法 ID 必须 400: {body}");
}

// ---------------------------------------------------------------------------
// Run 产物写成 assistant 消息（message.created + message.committed）
// ---------------------------------------------------------------------------

/// 一轮 Run 正常结束后，会话流里必须有这条回复的**两条**事件，且 committed 带 parts。
///
/// 这条用例锁的是"AI 说过什么"从"前端拼字符串"变成"服务端权威事实"这一跃。
#[tokio::test]
async fn completed_run_writes_two_message_events_with_parts() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    let run_id = http_create_run(&state, account, conversation, "写一条消息").await;
    wait_for_run_status(&state, account, run_id, "completed").await;

    // 会话流里：用户消息(created) → assistant created → assistant committed。
    let events = backend_stream_events(&state, account, &StreamId::conversation(conversation));
    let kinds: Vec<&str> = events.iter().map(|event| event.kind.as_str()).collect();
    // 一轮对话 = 用户消息 + assistant 消息，各自 created + committed，共 4 条。
    assert_eq!(
        kinds
            .iter()
            .filter(|kind| **kind == "message.created")
            .count(),
        2,
        "用户与 assistant 各一条 created: {kinds:?}"
    );
    assert_eq!(
        kinds
            .iter()
            .filter(|kind| **kind == "message.committed")
            .count(),
        2,
        "两条消息各提交一次: {kinds:?}"
    );

    let committed = events
        .iter()
        .find(|event| {
            event.kind.as_str() == "message.committed" && event.payload["role"] == "assistant"
        })
        .expect("必须有 assistant 的 message.committed");
    assert_eq!(committed.payload["state"], "final");
    assert_eq!(
        committed.payload["run_id"].as_str(),
        Some(run_id.to_string().as_str()),
        "committed 必须回指生成它的 Run"
    );
    let parts = committed.payload["parts"]
        .as_array()
        .expect("parts 必须是数组");
    assert_eq!(parts.len(), 1, "当前实现只产出正文 part");
    assert_eq!(parts[0]["kind"], "text");
    assert_eq!(
        parts[0]["text"].as_str(),
        Some("写一条消息"),
        "回显模型的正文必须原样进 parts"
    );

    // created 与 committed 必须指向同一条消息，否则客户端会多出一条孤儿消息。
    let created_message_id = events
        .iter()
        .rev()
        .find(|event| {
            event.kind.as_str() == "message.created" && event.payload["role"] == "assistant"
        })
        .and_then(|event| event.payload["message_id"].as_str())
        .expect("assistant created 必须有 message_id");
    assert_eq!(
        committed.payload["message_id"].as_str(),
        Some(created_message_id),
        "两条事件必须描述同一条消息"
    );
}

/// 被取消的 Run 不该产生 assistant 消息：没有"完成的产物"这回事。
#[tokio::test]
async fn cancelled_run_does_not_write_an_assistant_message() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    let prompt = "取消不写消息".repeat(200);
    let run_id = http_create_run(&state, account, conversation, &prompt).await;

    for _ in 0..200 {
        let has_delta = backend_run_events(&state, account, run_id)
            .iter()
            .any(|event| event.kind.as_str() == "run.delta");
        if has_delta {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    let (status, _) = call_json(
        state.clone(),
        "POST",
        &format!("/v1/runs/{run_id}/cancel"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    wait_for_run_status(&state, account, run_id, "interrupted").await;

    let events = backend_stream_events(&state, account, &StreamId::conversation(conversation));
    // 用户说过的话仍然必须留痕（它在 Run 开始前就写好了）。
    assert!(
        events.iter().any(|event| {
            event.kind.as_str() == "message.committed" && event.payload["role"] == "user"
        }),
        "用户消息不因取消而消失"
    );
    // 但中断的 Run 没有"完成的产物"，不得写出 assistant 的 committed。
    assert!(
        events.iter().all(|event| {
            !(event.kind.as_str() == "message.committed" && event.payload["role"] == "assistant")
        }),
        "中断的 Run 不得写出 assistant committed 消息"
    );
}

// ---------------------------------------------------------------------------
// GET /v1/messages/search
// ---------------------------------------------------------------------------

/// 一轮对话之后，用户与 assistant 的消息都能被搜到，且片段带命中标记。
#[tokio::test]
async fn search_finds_both_sides_of_a_turn() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    let run_id = http_create_run(&state, account, conversation, "周末去爬山吧").await;
    wait_for_run_status(&state, account, run_id, "completed").await;

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/messages/search?q=%E7%88%AC%E5%B1%B1",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let hits = body["hits"].as_array().expect("hits 必须是数组");
    assert_eq!(hits.len(), 2, "用户与 assistant 各命中一条: {body}");
    let roles: Vec<&str> = hits.iter().filter_map(|hit| hit["role"].as_str()).collect();
    assert!(
        roles.contains(&"user"),
        "必须能搜到用户自己说的话: {roles:?}"
    );
    assert!(
        roles.contains(&"assistant"),
        "必须能搜到 AI 的回复: {roles:?}"
    );
    for hit in hits {
        let snippet = hit["snippet"].as_str().expect("必须有片段");
        assert!(
            snippet.contains("[爬山]") || snippet.contains("爬山"),
            "片段应带命中词: {snippet}"
        );
        assert_eq!(
            hit["conversation_id"].as_str(),
            Some(conversation.to_string().as_str())
        );
    }
    assert_eq!(body["truncated"], false, "会话数远小于上限");
}

/// 搜不到时必须如实返回空数组，而不是报错或返回别的东西。
#[tokio::test]
async fn search_returns_empty_hits_for_unknown_word() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;
    let run_id = http_create_run(&state, account, conversation, "今天天气不错").await;
    wait_for_run_status(&state, account, run_id, "completed").await;

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/messages/search?q=%E4%B8%8D%E5%AD%98%E5%9C%A8%E7%9A%84%E8%AF%8D",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["hits"].as_array().unwrap().len(), 0);
}

/// 归属校验：别人的会话、非法的会话 ID、空查询都有明确且各不相同的拒绝方式。
#[tokio::test]
async fn search_rejects_missing_query_and_foreign_conversations() {
    let state = Arc::new(AppState::new());
    let owner = AccountId::new();
    let conversation = http_create_conversation(&state, owner).await;

    let (status, _) = call_json(
        state.clone(),
        "GET",
        "/v1/messages/search",
        Some(owner),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "缺少 q 必须 400");

    let (status, _) = call_json(
        state.clone(),
        "GET",
        "/v1/messages/search?q=%20%20",
        Some(owner),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "只有空白的 q 必须 400");

    let stranger = AccountId::new();
    let (status, _) = call_json(
        state.clone(),
        "GET",
        &format!("/v1/messages/search?q=%E8%AF%BE%E8%A1%A8&conversation_id={conversation}"),
        Some(stranger),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "别人的会话必须 403");

    let (status, _) = call_json(
        state.clone(),
        "GET",
        "/v1/messages/search?q=%E8%AF%BE%E8%A1%A8&conversation_id=nope",
        Some(owner),
        Value::Null,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "非法 conversation_id 必须 400"
    );
}

/// 指定会话时只搜它：两个会话各说一句话，限定其中一个只能命中所属的那条。
#[tokio::test]
async fn search_can_be_scoped_to_one_conversation() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let first = http_create_conversation(&state, account).await;
    let second = http_create_conversation(&state, account).await;

    let run_a = http_create_run(&state, account, first, "同一句话").await;
    wait_for_run_status(&state, account, run_a, "completed").await;
    let run_b = http_create_run(&state, account, second, "同一句话").await;
    wait_for_run_status(&state, account, run_b, "completed").await;

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/messages/search?q=%E5%90%8C%E4%B8%80%E5%8F%A5%E8%AF%9D",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["hits"].as_array().unwrap().len(),
        4,
        "两个会话各有用户+assistant 两条: {body}"
    );

    let (status, body) = call_json(
        state.clone(),
        "GET",
        &format!(
            "/v1/messages/search?q=%E5%90%8C%E4%B8%80%E5%8F%A5%E8%AF%9D&conversation_id={first}"
        ),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let hits = body["hits"].as_array().unwrap();
    assert_eq!(hits.len(), 2, "限定会话后只剩这一个会话的两条: {body}");
    for hit in hits {
        assert_eq!(
            hit["conversation_id"].as_str(),
            Some(first.to_string().as_str())
        );
    }
}

/// 读消息列表时必须带上 `parts`：结构化内容只存在于 `message.committed`，
/// 读端如果不合并它，前端拿到的就永远只有正文。
#[tokio::test]
async fn listed_messages_carry_parts_from_committed_events() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let conversation = http_create_conversation(&state, account).await;

    let run_id = http_create_run(&state, account, conversation, "带结构的一条").await;
    wait_for_run_status(&state, account, run_id, "completed").await;

    let (status, body) = call_json(
        state.clone(),
        "GET",
        &format!("/v1/conversations/{conversation}/messages?after_seq=0&limit=50"),
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let messages = body["messages"].as_array().expect("messages 必须是数组");
    assert_eq!(messages.len(), 2, "用户 + assistant 两条: {body}");

    let user = messages
        .iter()
        .find(|message| message["role"] == "user")
        .expect("必须有用户消息");
    assert_eq!(
        user["parts"][0]["kind"], "text",
        "用户消息也要带 parts（否则搜不到自己说过的话）: {user}"
    );
    assert_eq!(user["parts"][0]["text"], "带结构的一条");

    let assistant = messages
        .iter()
        .find(|message| message["role"] == "assistant")
        .expect("必须有 assistant 消息");
    assert_eq!(assistant["state"], "final");
    assert_eq!(
        assistant["run_id"].as_str(),
        Some(run_id.to_string().as_str()),
        "assistant 消息必须回指生成它的 Run"
    );
    assert_eq!(assistant["parts"][0]["kind"], "text");
    assert_eq!(assistant["parts"][0]["text"], "带结构的一条");
}

// ---------------------------------------------------------------------------
// GET /v1/providers
// ---------------------------------------------------------------------------

/// 服务商视图的结构与不变量。
///
/// 不锁具体值：这个接口读的是**进程环境**，测试进程有没有配模型取决于跑测试的机器。
/// 但有一条不变量必须永远成立：**说"配好了"就必须能说出当前用哪个服务商、哪个模型**。
/// 反过来，没配好时不能凭空编出一个 active。
#[tokio::test]
async fn providers_view_is_consistent_with_reported_state() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/providers",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["warnings"].is_array(), "warnings 必须总是数组");

    let configured = body["configured"].as_bool().expect("configured 必须是布尔");
    let providers = body["providers"].as_array().expect("providers 必须是数组");

    if configured {
        let active = body["active"].as_object().expect("配好了就必须有 active");
        assert!(active["provider"].is_string(), "{body}");
        assert!(active["model"].is_string(), "{body}");
        assert!(!providers.is_empty(), "配好了就必须至少有一个服务商");
        for provider in providers {
            // 密钥只能以打码形式出现：任何长度 >= 12 的明文都不允许原样返回。
            let key = provider["api_key"].as_str().unwrap_or_default();
            assert!(
                key.is_empty() || key.contains('•'),
                "密钥必须以打码形式返回: {key}"
            );
            assert!(provider["models"].is_array());
        }
    } else {
        assert!(providers.is_empty(), "没配好就不该有服务商: {body}");
        assert!(body["active"].is_null(), "没配好就不能有 active: {body}");
    }
}

/// 服务商写接口：校验失败时必须 400，且**点名是哪一项**（准则 B）。
///
/// 这些用例只覆盖"被拒绝"的路径——它们在校验阶段就返回，不会碰磁盘上的配置文件，
/// 所以并行跑测试也不会互相污染。真正的落盘行为由 `rein-model-openai` 的单测覆盖
/// （那边用的是临时目录）。
#[tokio::test]
async fn provider_write_rejects_invalid_input_with_a_named_reason() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();

    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/providers",
        Some(account),
        json!({
            "id": "Bad ID",
            "name": "",
            "base_url": "https://example.com/v1",
            "api_key": "sk-test",
            "model_list": "+m"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let message = body["message"].as_str().unwrap_or_default();
    assert!(message.contains("小写"), "必须说清标识的字符集: {message}");

    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/providers",
        Some(account),
        json!({
            "id": "acme",
            "name": "",
            "base_url": "https://example.com/v1/chat/completions",
            "api_key": "sk-test",
            "model_list": "+m"
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let message = body["message"].as_str().unwrap_or_default();
    assert!(
        message.contains("/v1"),
        "必须告诉用户正确的填法，而不是只说'地址错了': {message}"
    );
}

/// 服务商视图必须告诉用户"配置存在哪个文件"——少了它，用户找不到就没法手改。
#[tokio::test]
async fn providers_view_reports_config_location() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();
    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/providers",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let path = body["config_path"].as_str().unwrap_or_default();
    assert!(
        path.ends_with("providers.json"),
        "必须给出配置文件路径: {path}"
    );
}

/// 模型配置扩展接口：过程配置默认值可读、非法模型级设置在写盘前被拒、Key 显示接口对缺失返回 404。
#[tokio::test]
async fn provider_model_settings_and_process_settings_http_contract() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/ai/process-settings",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["thinking_summary_strategy"], "realtime");
    assert_eq!(body["keep_summary_bar_after_round_end"], true);

    // 非法模型级方言在落盘前就被拒绝（不触碰配置文件）。
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/providers",
        Some(account),
        json!({
            "id": "acme-invalid",
            "name": "Acme",
            "base_url": "https://example.com/v1",
            "api_key": "sk-test",
            "model_list": "-all,+m<8192:fc>",
            "model_settings": {
                "m": {
                    "supports_reasoning": true,
                    "reasoning_dialect": "martian",
                    "enabled": true
                }
            }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    let message = body["message"].as_str().unwrap_or_default();
    assert!(message.contains("推理参数格式"), "{message}");

    let (status, _) = call_json(
        state.clone(),
        "POST",
        "/v1/providers/reveal",
        Some(account),
        json!({ "id": "no-such-provider" }),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

/// 账号级「以后都不用问」放行：可列出已注册工具，撤销幂等且按账号隔离。
#[tokio::test]
async fn standing_approvals_http_lists_tools_and_revokes_idempotently() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/approvals/standing",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["standing"].as_array().map(Vec::len), Some(0));
    let tools = body["tools"].as_array().expect("必须返回已注册工具清单");
    assert!(
        tools.iter().any(|t| t["name"] == "notes.save"),
        "工具清单应包含 notes.save: {tools:?}"
    );

    // 幂等撤销未放行的工具：回 200 且 revoked=false，不报错。
    let (status, body) = call_json(
        state.clone(),
        "DELETE",
        "/v1/approvals/standing/notes.save",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["tool"], "notes.save");
    assert_eq!(body["revoked"], false);
}

/// 服务商接口暴露完整云端 + 本地预设表，并校验云端无 Key 拉取模型被拒绝。
#[tokio::test]
async fn providers_http_exposes_cloud_and_local_presets_and_validates_model_fetch() {
    let state = Arc::new(AppState::new());
    let account = AccountId::new();

    let (status, body) = call_json(
        state.clone(),
        "GET",
        "/v1/providers",
        Some(account),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let presets = body["presets"].as_array().expect("必须返回 presets 列表");
    let ids: Vec<&str> = presets.iter().filter_map(|p| p["id"].as_str()).collect();
    for required in [
        "openai",
        "deepseek",
        "moonshot",
        "zhipu",
        "dashscope",
        "siliconflow",
        "opencode_go",
        "amr_link",
        "ollama",
        "lmstudio",
        "vllm",
        "lan_openai",
    ] {
        assert!(ids.contains(&required), "缺少预设 {required}：{ids:?}");
    }
    let ollama = presets.iter().find(|p| p["id"] == "ollama").unwrap();
    assert_eq!(ollama["local"], true);

    // 云端地址无 Key 拉取模型必须 400（不泄露任何密钥，明确指出需要 Key）。
    let (status, body) = call_json(
        state.clone(),
        "POST",
        "/v1/providers/models",
        Some(account),
        json!({ "base_url": "https://api.deepseek.com/v1", "api_key": "" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert!(
        body["message"]
            .as_str()
            .unwrap_or_default()
            .contains("API Key")
    );
}

/// 两阶段选择性记忆系统 HTTP 端到端验证：
/// - 冷启动（N < 4）首轮预注入直通不卡死；
/// - 正常库规模（N >= 4）下，荞麦种植科普不误注荞麦过敏；
/// - 工具检索模式（`tool`）与预注入模式（`preinject`）解耦并按账号隔离；
/// - `search_memory` 工具注册在 `rein.memory` 只读连接器里、免审批。
#[tokio::test]
async fn two_stage_selective_memory_http_and_embedding_endpoints() {
    let state = Arc::new(AppState::new());
    let alice = AccountId::new();
    let bob = AccountId::new();

    // 1. 验证 search_memory 工具与连接器注册。
    let (status, standing) = call_json(
        state.clone(),
        "GET",
        "/v1/approvals/standing",
        Some(alice),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let search_tool = standing["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "search_memory")
        .expect("必须注册 search_memory 工具");
    assert_eq!(search_tool["risk"], "read_only");

    let (status, connectors) = call_json(
        state.clone(),
        "GET",
        "/v1/ai/connectors",
        Some(alice),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let mem_conn = connectors["connectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["id"] == "rein.memory")
        .expect("必须包含 rein.memory 连接器");
    assert_eq!(mem_conn["installed"], true);
    assert_eq!(mem_conn["enabled"], true);

    // 2. 冷启动 N=1：写入过敏记忆后，首轮预注入必须直通并带保守提醒头。
    let (status, _) = call_json(
        state.clone(),
        "POST",
        "/v1/memories",
        Some(alice),
        json!({ "content": "用户对荞麦严重过敏，吃了荞麦面或荞麦茶会起红疹并呼吸不畅" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, cold) = call_json(
        state.clone(),
        "POST",
        "/v1/memories/search",
        Some(alice),
        json!({ "query": "晚饭吃点什么好", "mode": "preinject" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{cold}");
    assert_eq!(cold["count"], 1, "N < 4 冷启动必须直通，不扣 0.82 基线");
    let block = cold["recall_block"].as_str().expect("必须输出保守提醒模板");
    assert!(block.contains("【相关长期记忆（自动召回，可能过时）】"));
    assert!(block.contains("以当前说法为准"));

    // 3. 补足到 N=6，验证荞麦种植科普不误注过敏记忆，且跨账号完全隔离。
    for fact in [
        "用户家住在杭州西湖区，平时通勤坐地铁二号线",
        "用户的父亲是退休教师，周末喜欢去公园下棋",
        "用户偏好上午十点前处理深度工作，下午开会",
        "用户养了一只橘猫叫年糕，今年三岁",
        "用户每天喝咖啡不加糖，偶尔喝美式",
    ] {
        let (st, _) = call_json(
            state.clone(),
            "POST",
            "/v1/memories",
            Some(alice),
            json!({ "content": fact }),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
    }

    let (status, agri) = call_json(
        state.clone(),
        "POST",
        "/v1/memories/search",
        Some(alice),
        json!({ "query": "荞麦在我国怎么种，产量一般多少", "mode": "preinject" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{agri}");
    let agri_results = agri["results"].as_array().unwrap();
    assert!(
        agri_results
            .iter()
            .all(|r| !r["content"].as_str().unwrap_or_default().contains("过敏")),
        "荞麦种植科普不得误注荞麦过敏记忆：{agri_results:?}"
    );

    // 4. 第二阶段宽松工具检索：能命中用户记忆，且 Bob 账号完全看不到 Alice 的记忆。
    let (status, tool_alice) = call_json(
        state.clone(),
        "POST",
        "/v1/memories/search",
        Some(alice),
        json!({ "query": "过敏 荞麦", "mode": "tool", "limit": 5 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{tool_alice}");
    assert!(
        tool_alice["results"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["content"]
                .as_str()
                .unwrap_or_default()
                .contains("荞麦严重过敏")),
        "宽松工具检索应召回过敏记忆：{tool_alice}"
    );

    let (status, tool_bob) = call_json(
        state.clone(),
        "POST",
        "/v1/memories/search",
        Some(bob),
        json!({ "query": "过敏 荞麦", "mode": "tool", "limit": 5 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{tool_bob}");
    assert_eq!(tool_bob["count"], 0, "跨账号记忆必须彻底隔离");

    // 5. 记忆向量模型状态与参数校验端点。
    let (status, emb) = call_json(
        state.clone(),
        "GET",
        "/v1/memories/embedding",
        Some(alice),
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{emb}");
    assert_eq!(emb["local_model"], "multilingual-e5-small");
    assert_eq!(emb["local_dim"], 384);
    assert_eq!(emb["total_memory_count"], 6);

    let (status, bad_emb) = call_json(
        state.clone(),
        "PUT",
        "/v1/memories/embedding",
        Some(alice),
        json!({ "source": "remote", "provider_id": "", "model": "" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad_emb}");

    let (status, bad_import) = call_json(
        state.clone(),
        "POST",
        "/v1/memories/embedding/import",
        Some(alice),
        json!({ "path": "Z:/definitely/does/not/exist/e5.zip" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{bad_import}");
}

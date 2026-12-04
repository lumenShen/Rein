//! HTTP / WebSocket 网关的行为测试。
//!
//! 覆盖：健康检查、协议自述、握手与心跳、订阅回显、写命令的幂等回执，
//! 以及“未 `hello` 不允许 `command`”的门控。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{
    AckStatus, ChannelKind, ClientFrame, Command, ErrorCode, Hello, Ping, ReadyState, ServerFrame,
    Subscribe, Subscription,
};
use rein_server::{
    AppState, app, handle_client_frame, handle_frame_with_session, new_session, shared_state,
};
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
    assert_eq!(body["features"]["ai_runs"], "not_implemented");
}

#[tokio::test]
async fn frame_handling_covers_hello_ping_subscribe_and_command_idempotency() {
    let state = shared_state();
    let account = AccountId::new();
    let device = DeviceId::new();
    let hello = hello_frame(account, device);
    let mut session = new_session(&state, &hello);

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
                cursor: Some(130),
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
        vec![(StreamId::timer(), 0), (agenda_stream.clone(), 130)]
    );

    // 4) command → ack accepted seq 1；同 op 重放 → duplicate seq 1（不再分配序号）。
    let op = OpId::new();
    let command = || {
        ClientFrame::Command(Command {
            v: 1,
            op_id: op,
            stream_id: agenda_stream.clone(),
            kind: "agenda.item_create".to_owned(),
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
    let mut session = new_session(&state, &hello_a);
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
            kind: "agenda.item_create".to_owned(),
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

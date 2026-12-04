//! 协议帧综合测试：fixtures 双向解析、tag 断言、未知字段/未知 kind、版本门禁与错误码表。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeSet;

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::ack::{Ack, AckStatus};
use rein_protocol::channel::{ChannelKind, Subscription};
use rein_protocol::error::{ErrorCode, ProtocolError, ServerError};
use rein_protocol::event::{AGENDA_ITEM_UPSERTED, EventEnvelope, EventKind};
use rein_protocol::frame::{
    CapabilitiesChanged, ClientFrame, Command, Hello, Ping, Pong, ReadyState, Resume, ResyncReason,
    ResyncRequired, ServerFrame, Snapshot, StreamCursor, Subscribe, SubscriptionReady, Unsubscribe,
    Welcome,
};
use rein_protocol::{MIN_SUPPORTED_VERSION, PROTOCOL_VERSION, ensure_supported};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

const ACCOUNT: &str = "acc_0190f0e0-0000-7000-8000-000000000001";
const DEVICE: &str = "dev_0190f0e0-0000-7000-8000-000000000002";
const OP: &str = "op_0190f0e0-0000-7000-8000-000000000003";
const CONVERSATION: &str = "conv:conv_0190f0e0-0000-7000-8000-000000000004";
const RUN: &str = "run:run_0190f0e0-0000-7000-8000-000000000005";
const REQUEST_ID: &str = "req_0190f0e0-0000-7000-8000-000000000007";

fn account() -> AccountId {
    AccountId::parse(ACCOUNT).unwrap()
}

fn device() -> DeviceId {
    DeviceId::parse(DEVICE).unwrap()
}

fn op() -> OpId {
    OpId::parse(OP).unwrap()
}

fn server_ts() -> Timestamp {
    Timestamp::from_millis(1_796_340_000_000)
}

fn parse_client(raw: &str) -> ClientFrame {
    serde_json::from_str(raw).unwrap()
}

fn parse_server(raw: &str) -> ServerFrame {
    serde_json::from_str(raw).unwrap()
}

/// 序列化再解析必须得到完全相同的值（线上形状稳定）。
fn round_trip<T>(value: &T)
where
    T: Serialize + DeserializeOwned + PartialEq + std::fmt::Debug,
{
    let encoded = serde_json::to_string(value).unwrap();
    let decoded: T = serde_json::from_str(&encoded).unwrap_or_else(|error| {
        panic!("无法重新解析 {encoded}: {error}");
    });
    assert_eq!(&decoded, value, "往返后应完全相等: {encoded}");
}

fn frame_tag<T: Serialize>(frame: &T) -> String {
    let json = serde_json::to_value(frame).unwrap();
    json.get("type")
        .and_then(Value::as_str)
        .expect("协议帧必须带 type 字段")
        .to_owned()
}

// ---------------------------------------------------------------- fixtures

#[test]
fn hello_fixture_parses_and_round_trips() {
    let frame = parse_client(include_str!("../../../protocol/fixtures/hello.json"));
    assert_eq!(frame_tag(&frame), "hello");

    let ClientFrame::Hello(hello) = &frame else {
        panic!("fixtures/hello.json 应为 hello 帧");
    };
    assert_eq!(hello.v, PROTOCOL_VERSION);
    assert_eq!(hello.protocol_version, PROTOCOL_VERSION);
    assert_eq!(hello.client_version, "2.0.0");
    assert_eq!(hello.known_capability_version, 7);
    assert_eq!(hello.device_id.to_string(), DEVICE);
    assert_eq!(hello.requested_account_id.to_string(), ACCOUNT);

    // 线上必须带类型前缀（领域类型的内部 serde 形状不是线上契约）。
    let encoded = serde_json::to_value(&frame).unwrap();
    assert_eq!(encoded["device_id"], DEVICE);
    assert_eq!(encoded["requested_account_id"], ACCOUNT);

    // hello.json 里的 future_field 必须被忽略，且不影响往返。
    round_trip(&frame);
}

#[test]
fn subscribe_fixture_parses_and_round_trips() {
    let frame = parse_client(include_str!("../../../protocol/fixtures/subscribe.json"));
    assert_eq!(frame_tag(&frame), "subscribe");

    let ClientFrame::Subscribe(subscribe) = &frame else {
        panic!("fixtures/subscribe.json 应为 subscribe 帧");
    };
    assert_eq!(
        subscribe.request_id,
        "sub_0190f0e0-0000-7000-8000-000000000010"
    );
    assert_eq!(subscribe.subscriptions.len(), 3);

    let timer = &subscribe.subscriptions[0];
    assert_eq!(timer.channel.as_str(), "timer:main");
    assert_eq!(timer.kind, ChannelKind::Doc);
    assert_eq!(timer.revision, Some(18));
    assert_eq!(timer.cursor, None);

    let conversation = &subscribe.subscriptions[1];
    assert_eq!(conversation.channel.as_str(), CONVERSATION);
    assert_eq!(conversation.kind, ChannelKind::Log);
    assert_eq!(conversation.cursor, Some(130));

    let run = &subscribe.subscriptions[2];
    assert_eq!(run.channel.as_str(), RUN);
    assert_eq!(run.kind, ChannelKind::Run);
    assert_eq!(run.cursor, Some(481));

    round_trip(&frame);
}

#[test]
fn command_fixture_parses_and_round_trips() {
    let frame = parse_client(include_str!("../../../protocol/fixtures/command.json"));
    assert_eq!(frame_tag(&frame), "command");

    let ClientFrame::Command(command) = &frame else {
        panic!("fixtures/command.json 应为 command 帧");
    };
    assert_eq!(command.v, PROTOCOL_VERSION);
    assert_eq!(command.op_id.to_string(), OP);
    assert_eq!(command.stream_id.as_str(), "timer:main");
    assert_eq!(command.kind, "timer.start");
    assert_eq!(command.expected_revision, Some(18));
    assert_eq!(command.correlation_id.as_deref(), Some(REQUEST_ID));
    assert_eq!(command.payload["mode"], "focus");

    round_trip(&frame);
}

#[test]
fn event_fixture_parses_and_round_trips() {
    let frame = parse_server(include_str!("../../../protocol/fixtures/event.json"));
    assert_eq!(frame_tag(&frame), "event");

    let ServerFrame::Event(event) = &frame else {
        panic!("fixtures/event.json 应为 event 帧");
    };
    assert_eq!(event.v, PROTOCOL_VERSION);
    assert_eq!(event.account_id.to_string(), ACCOUNT);
    assert_eq!(event.channel, event.stream_id);
    assert_eq!(event.channel.as_str(), CONVERSATION);
    assert_eq!(event.seq, 104);
    assert_eq!(event.kind.as_str(), "message.created");
    assert!(event.kind.is_known());
    assert_eq!(event.op_id, Some(op()));
    assert_eq!(
        event
            .actor_device_id
            .as_ref()
            .map(DeviceId::to_string)
            .as_deref(),
        Some(DEVICE)
    );
    assert_eq!(event.causation_id.as_deref(), Some(OP));
    assert_eq!(event.correlation_id.as_deref(), Some(REQUEST_ID));
    assert_eq!(event.server_ts.as_millis(), 1_796_340_000_000);
    assert_eq!(
        event.payload["message_id"],
        "msg_0190f0e0-0000-7000-8000-000000000006"
    );
    event.validate().unwrap();

    let encoded = serde_json::to_value(&frame).unwrap();
    assert_eq!(encoded["account_id"], ACCOUNT);
    assert_eq!(encoded["op_id"], OP);
    assert_eq!(encoded["actor_device_id"], DEVICE);

    round_trip(&frame);
}

#[test]
fn ack_fixture_parses_and_round_trips() {
    let frame = parse_server(include_str!("../../../protocol/fixtures/ack.json"));
    assert_eq!(frame_tag(&frame), "ack");

    let ServerFrame::Ack(ack) = &frame else {
        panic!("fixtures/ack.json 应为 ack 帧");
    };
    assert_eq!(ack.v, PROTOCOL_VERSION);
    assert_eq!(ack.op_id.to_string(), OP);
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.server_ts.as_millis(), 1_796_340_000_123);
    assert_eq!(
        ack.stream_id.as_ref().map(StreamId::as_str),
        Some("timer:main")
    );
    assert_eq!(ack.seq, Some(42));
    assert_eq!(ack.revision, Some(19));
    assert!(ack.event.is_none());
    assert!(ack.error.is_none());

    let encoded = serde_json::to_value(&frame).unwrap();
    assert_eq!(encoded["op_id"], OP);
    assert_eq!(encoded["stream_id"], "timer:main");

    round_trip(&frame);
}

#[test]
fn error_fixture_parses_and_round_trips() {
    let frame = parse_server(include_str!("../../../protocol/fixtures/error.json"));
    assert_eq!(frame_tag(&frame), "error");

    let ServerFrame::Error(error) = &frame else {
        panic!("fixtures/error.json 应为 error 帧");
    };
    assert_eq!(error.code, ErrorCode::RateLimited);
    assert_eq!(error.code.as_str(), "RATE_LIMITED");
    assert!(error.retryable);
    assert!(!error.message.is_empty());
    assert_eq!(error.request_id.as_deref(), Some(REQUEST_ID));
    assert_eq!(error.retry_after_ms, Some(1500));

    let encoded = serde_json::to_value(&frame).unwrap();
    assert_eq!(encoded["code"], "RATE_LIMITED");

    round_trip(&frame);
}

#[test]
fn snapshot_fixture_parses_and_round_trips() {
    let frame = parse_server(include_str!("../../../protocol/fixtures/snapshot.json"));
    assert_eq!(frame_tag(&frame), "snapshot");

    let ServerFrame::Snapshot(snapshot) = &frame else {
        panic!("fixtures/snapshot.json 应为 snapshot 帧");
    };
    assert_eq!(snapshot.v, PROTOCOL_VERSION);
    assert_eq!(snapshot.channel.as_str(), "timer:main");
    assert_eq!(snapshot.kind, ChannelKind::Doc);
    assert_eq!(snapshot.revision, Some(18));
    assert_eq!(snapshot.cursor, 91);
    assert_eq!(snapshot.payload["config"]["focus_ms"], 1_500_000);
    assert_eq!(snapshot.payload["status"], "running");

    round_trip(&frame);
}

// ---------------------------------------------------------------- serde 行为

#[test]
fn unknown_fields_are_ignored_on_client_and_server_frames() {
    let client: ClientFrame = serde_json::from_str(
        r#"{"type":"ping","v":1,"client_send_ts":10,"future":{"nested":[1,2,3]},"extra":"x"}"#,
    )
    .unwrap();
    assert!(matches!(client, ClientFrame::Ping(_)));

    let server: ServerFrame = serde_json::from_str(
        r#"{"type":"pong","v":1,"client_send_ts":10,"server_ts":12,"extra":[true,null]}"#,
    )
    .unwrap();
    assert!(matches!(server, ServerFrame::Pong(_)));

    // 未知字段在往返后自然消失，但语义不变。
    round_trip(&client);
    round_trip(&server);
}

#[test]
fn unknown_frame_type_is_a_parse_error() {
    assert!(serde_json::from_str::<ClientFrame>(r#"{"type":"teleport","v":1}"#).is_err());
    assert!(serde_json::from_str::<ServerFrame>(r#"{"type":"teleport","v":1}"#).is_err());
    // 缺少必需字段同样报错，不能退化成默认值。
    assert!(serde_json::from_str::<ClientFrame>(r#"{"type":"subscribe","v":1}"#).is_err());
    assert!(serde_json::from_str::<ServerFrame>(r#"{"type":"event","v":1,"seq":3}"#).is_err());
}

#[test]
fn missing_version_defaults_to_one() {
    let frame = parse_client(&format!(
        r#"{{"type":"hello","device_id":"{DEVICE}","client_version":"2.0.0","protocol_version":1,"requested_account_id":"{ACCOUNT}","known_capability_version":3}}"#
    ));
    let ClientFrame::Hello(hello) = &frame else {
        panic!("应解析为 hello 帧");
    };
    assert_eq!(hello.v, PROTOCOL_VERSION);

    let command = parse_client(&format!(
        r#"{{"type":"command","op_id":"{OP}","stream_id":"timer:main","kind":"timer.reset","payload":{{}}}}"#
    ));
    let ClientFrame::Command(command) = &command else {
        panic!("应解析为 command 帧");
    };
    assert_eq!(command.v, 1);
    assert_eq!(command.expected_revision, None);
}

#[test]
fn client_frame_tags_and_round_trip() {
    let frames: Vec<(ClientFrame, &str)> = vec![
        (
            ClientFrame::Hello(Hello {
                v: 1,
                device_id: device(),
                client_version: "2.0.0".to_owned(),
                protocol_version: 1,
                requested_account_id: account(),
                known_capability_version: 7,
            }),
            "hello",
        ),
        (
            ClientFrame::Subscribe(Subscribe {
                v: 1,
                request_id: REQUEST_ID.to_owned(),
                subscriptions: vec![Subscription {
                    channel: StreamId::timer(),
                    kind: ChannelKind::Doc,
                    cursor: None,
                    revision: Some(18),
                }],
            }),
            "subscribe",
        ),
        (
            ClientFrame::Unsubscribe(Unsubscribe {
                v: 1,
                request_id: REQUEST_ID.to_owned(),
                channels: vec![StreamId::timer()],
            }),
            "unsubscribe",
        ),
        (
            ClientFrame::Command(Command {
                v: 1,
                op_id: op(),
                stream_id: StreamId::timer(),
                kind: "timer.start".to_owned(),
                expected_revision: Some(18),
                correlation_id: Some(REQUEST_ID.to_owned()),
                payload: json!({"mode": "focus"}),
            }),
            "command",
        ),
        (
            ClientFrame::Ping(Ping {
                v: 1,
                client_send_ts: server_ts(),
            }),
            "ping",
        ),
        (
            ClientFrame::Resume(Resume {
                v: 1,
                cursors: vec![StreamCursor {
                    stream_id: StreamId::timer(),
                    cursor: 91,
                }],
            }),
            "resume",
        ),
    ];

    for (frame, expected_tag) in frames {
        assert_eq!(frame_tag(&frame), expected_tag);
        round_trip(&frame);
    }
}

#[test]
fn server_frame_tags_and_round_trip() {
    let frames: Vec<(ServerFrame, &str)> = vec![
        (
            ServerFrame::Welcome(Welcome {
                v: 1,
                session_id: "sess_0190f0e0-0000-7000-8000-000000000020".to_owned(),
                account_id: account(),
                device_id: device(),
                server_ts: server_ts(),
                capability_version: 7,
                protocol_version: 1,
                heartbeat_interval_ms: 25_000,
            }),
            "welcome",
        ),
        (
            ServerFrame::Ack(Ack {
                v: 1,
                op_id: op(),
                status: AckStatus::Accepted,
                server_ts: server_ts(),
                stream_id: Some(StreamId::timer()),
                seq: Some(42),
                revision: Some(19),
                event: None,
                error: None,
            }),
            "ack",
        ),
        (
            ServerFrame::Event(EventEnvelope::new(
                account(),
                StreamId::timer(),
                42,
                EventKind::parse("timer.changed").unwrap(),
                server_ts(),
                json!({"revision": 19}),
            )),
            "event",
        ),
        (
            ServerFrame::Snapshot(Snapshot {
                v: 1,
                channel: StreamId::timer(),
                kind: ChannelKind::Doc,
                revision: Some(19),
                cursor: 92,
                payload: json!({"status": "running"}),
            }),
            "snapshot",
        ),
        (
            ServerFrame::SubscriptionReady(SubscriptionReady {
                v: 1,
                request_id: REQUEST_ID.to_owned(),
                channel: StreamId::timer(),
                state: ReadyState::Ready,
                cursor: 92,
            }),
            "subscription_ready",
        ),
        (
            ServerFrame::ResyncRequired(ResyncRequired {
                v: 1,
                channel: StreamId::timer(),
                reason: ResyncReason::CursorExpired,
                server_ts: server_ts(),
            }),
            "resync_required",
        ),
        (
            ServerFrame::CapabilitiesChanged(CapabilitiesChanged {
                v: 1,
                account_id: account(),
                device_id: device(),
                capability_version: 8,
                entitlements: vec!["ai.run".to_owned()],
                revoked_capabilities: vec!["computer.control".to_owned()],
                server_ts: server_ts(),
            }),
            "capabilities_changed",
        ),
        (
            ServerFrame::Error(ServerError::new(
                ErrorCode::RevisionConflict,
                "revision 已过期",
            )),
            "error",
        ),
        (
            ServerFrame::Pong(Pong {
                v: 1,
                client_send_ts: server_ts(),
                server_ts: server_ts(),
            }),
            "pong",
        ),
    ];

    for (frame, expected_tag) in frames {
        assert_eq!(frame_tag(&frame), expected_tag);
        round_trip(&frame);
    }
}

#[test]
fn wire_ids_are_validated_on_deserialize() {
    // 不带类型前缀的 UUID 不是合法线上 ID（领域类型的内部 serde 形状不是契约）。
    let bare_uuid = format!(
        r#"{{"type":"hello","v":1,"device_id":"{DEVICE}","client_version":"2.0.0","protocol_version":1,"requested_account_id":"0190f0e0-0000-7000-8000-000000000001","known_capability_version":3}}"#
    );
    assert!(serde_json::from_str::<ClientFrame>(&bare_uuid).is_err());

    // StreamId 只允许字母数字与 `: _ - .`（简单名允许，空格等非法字符必须拒绝）。
    let bad_stream = format!(
        r#"{{"type":"unsubscribe","v":1,"request_id":"{REQUEST_ID}","channels":["bad kind:x"]}}"#
    );
    assert!(serde_json::from_str::<ClientFrame>(&bad_stream).is_err());

    let good_stream = format!(
        r#"{{"type":"unsubscribe","v":1,"request_id":"{REQUEST_ID}","channels":["timer:main","{CONVERSATION}"]}}"#
    );
    let ClientFrame::Unsubscribe(unsubscribe) = parse_client(&good_stream) else {
        panic!("应解析为 unsubscribe 帧");
    };
    assert_eq!(unsubscribe.channels.len(), 2);
    assert_eq!(unsubscribe.channels[0].as_str(), "timer:main");
    round_trip(&ClientFrame::Unsubscribe(unsubscribe));
}

#[test]
fn resume_frame_shape_is_stable() {
    let frame = ClientFrame::Resume(Resume {
        v: 1,
        cursors: vec![
            StreamCursor {
                stream_id: StreamId::timer(),
                cursor: 91,
            },
            StreamCursor {
                stream_id: StreamId::parse(CONVERSATION).unwrap(),
                cursor: 130,
            },
        ],
    });
    assert_eq!(
        serde_json::to_value(&frame).unwrap(),
        json!({
            "type": "resume",
            "v": 1,
            "cursors": [
                {"stream_id": "timer:main", "cursor": 91},
                {"stream_id": CONVERSATION, "cursor": 130},
            ],
        })
    );
    round_trip(&frame);
}

// ---------------------------------------------------------------- 版本门禁

#[test]
fn version_gate_accepts_supported_versions() {
    assert_eq!(MIN_SUPPORTED_VERSION, 1);
    assert_eq!(PROTOCOL_VERSION, 1);
    ensure_supported(MIN_SUPPORTED_VERSION).unwrap();
    ensure_supported(PROTOCOL_VERSION).unwrap();
}

#[test]
fn version_gate_rejects_unsupported_versions() {
    assert_eq!(
        ensure_supported(99),
        Err(ProtocolError::UnsupportedVersion {
            got: 99,
            supported: PROTOCOL_VERSION,
        })
    );
    assert!(ensure_supported(0).is_err());
    assert!(ensure_supported(PROTOCOL_VERSION + 1).is_err());
}

#[test]
fn version_gate_maps_to_protocol_upgrade_required() {
    let error: ServerError = ensure_supported(99).unwrap_err().into();
    assert_eq!(error.code, ErrorCode::ProtocolUpgradeRequired);
    assert!(!error.retryable);
    assert!(error.message.contains("99"));
}

// ---------------------------------------------------------------- 错误模型

/// 规范 6.2 的 21 个错误码（文档顺序）＋ 2 个需要登记到 `docs/protocol` 的扩展码。
const ALL_ERROR_CODES: [(ErrorCode, &str); 23] = [
    (ErrorCode::AuthExpired, "AUTH_EXPIRED"),
    (ErrorCode::DeviceRevoked, "DEVICE_REVOKED"),
    (ErrorCode::AccountMismatch, "ACCOUNT_MISMATCH"),
    (ErrorCode::PermissionDenied, "PERMISSION_DENIED"),
    (ErrorCode::FeatureDisabled, "FEATURE_DISABLED"),
    (ErrorCode::PluginIncompatible, "PLUGIN_INCOMPATIBLE"),
    (ErrorCode::CapabilityRevoked, "CAPABILITY_REVOKED"),
    (ErrorCode::RateLimited, "RATE_LIMITED"),
    (ErrorCode::DuplicateOp, "DUPLICATE_OP"),
    (ErrorCode::RevisionConflict, "REVISION_CONFLICT"),
    (ErrorCode::SequenceGap, "SEQUENCE_GAP"),
    (ErrorCode::ResyncRequired, "RESYNC_REQUIRED"),
    (ErrorCode::SnapshotExpired, "SNAPSHOT_EXPIRED"),
    (ErrorCode::RunNotActive, "RUN_NOT_ACTIVE"),
    (ErrorCode::RunInterrupted, "RUN_INTERRUPTED"),
    (ErrorCode::DeviceOffline, "DEVICE_OFFLINE"),
    (ErrorCode::ApprovalRequired, "APPROVAL_REQUIRED"),
    (ErrorCode::ApprovalExpired, "APPROVAL_EXPIRED"),
    (ErrorCode::ActionDenied, "ACTION_DENIED"),
    (ErrorCode::PayloadTooLarge, "PAYLOAD_TOO_LARGE"),
    (ErrorCode::InternalRetryable, "INTERNAL_RETRYABLE"),
    (
        ErrorCode::ProtocolUpgradeRequired,
        "PROTOCOL_UPGRADE_REQUIRED",
    ),
    (ErrorCode::ProtocolInvalidFrame, "PROTOCOL_INVALID_FRAME"),
];

#[test]
fn error_codes_cover_spec_6_2() {
    let mut seen = BTreeSet::new();
    for (code, text) in ALL_ERROR_CODES {
        assert_eq!(code.as_str(), text);
        assert!(
            text.chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'),
            "{text} 必须是 SCREAMING_SNAKE_CASE"
        );
        assert!(seen.insert(text), "错误码重复: {text}");

        let encoded = serde_json::to_value(code).unwrap();
        assert_eq!(encoded, Value::String(text.to_owned()));
        let decoded: ErrorCode = serde_json::from_value(encoded).unwrap();
        assert_eq!(decoded, code);
    }
    assert_eq!(seen.len(), 23);
}

#[test]
fn retryable_defaults_match_spec() {
    let retryable: Vec<&str> = ALL_ERROR_CODES
        .iter()
        .filter(|(code, _)| code.is_retryable_default())
        .map(|(_, text)| *text)
        .collect();
    assert_eq!(
        retryable,
        ["RATE_LIMITED", "DEVICE_OFFLINE", "INTERNAL_RETRYABLE"]
    );

    assert!(ServerError::new(ErrorCode::DeviceOffline, "设备离线").retryable);
    assert!(!ServerError::new(ErrorCode::DeviceRevoked, "设备已撤销").retryable);
    assert!(!ServerError::new(ErrorCode::ProtocolInvalidFrame, "帧非法").retryable);
}

#[test]
fn protocol_error_maps_to_server_error() {
    let cases = [
        (
            ProtocolError::UnsupportedVersion {
                got: 99,
                supported: 1,
            },
            ErrorCode::ProtocolUpgradeRequired,
        ),
        (
            ProtocolError::MalformedPayload("bad json".to_owned()),
            ErrorCode::ProtocolInvalidFrame,
        ),
        (
            ProtocolError::UnknownFrame("teleport".to_owned()),
            ErrorCode::ProtocolInvalidFrame,
        ),
        (
            ProtocolError::UnsupportedKind("plugin.unknown".to_owned()),
            ErrorCode::PluginIncompatible,
        ),
    ];
    for (protocol_error, expected_code) in cases {
        let server_error = ServerError::from(protocol_error);
        assert_eq!(server_error.code, expected_code);
        assert!(!server_error.retryable);
        assert!(!server_error.message.is_empty());
    }
}

// ---------------------------------------------------------------- 事件种类

#[test]
fn unknown_event_kind_parses_but_is_not_known() {
    let cap = EventKind::MAX_LEN;
    assert_eq!(cap, 96);

    let raw = format!(
        r#"{{"v":1,"type":"event","account_id":"{ACCOUNT}","channel":"agenda:{ACCOUNT}","stream_id":"agenda:{ACCOUNT}","seq":7,"kind":"plugin.mood_logged","server_ts":1796340000000,"payload":{{"mood":"ok"}}}}"#
    );
    let ServerFrame::Event(event) = parse_server(&raw) else {
        panic!("应解析为 event 帧");
    };
    assert_eq!(event.kind.as_str(), "plugin.mood_logged");
    assert!(!event.kind.is_known(), "未知 kind 必须可解析但标记为未知");
    assert_eq!(event.seq, 7);
    event.validate().unwrap();
}

#[test]
fn event_kind_rejects_invalid_shape() {
    assert!(EventKind::parse("").is_err());
    assert!(EventKind::parse("Message.Created").is_err());
    assert!(EventKind::parse("message created").is_err());
    assert!(EventKind::parse("message/created").is_err());
    assert!(EventKind::parse(&"a".repeat(EventKind::MAX_LEN + 1)).is_err());
    assert!(EventKind::parse(&"a".repeat(EventKind::MAX_LEN)).is_ok());

    // 线上反序列化同样受校验，不能绕过 parse 写入非法 kind。
    assert!(serde_json::from_str::<EventKind>("\"Bad Kind\"").is_err());
    assert!(serde_json::from_str::<EventKind>("\"\"").is_err());
    assert_eq!(
        serde_json::from_str::<EventKind>("\"run.delta\"")
            .unwrap()
            .as_str(),
        "run.delta"
    );

    for kind in [
        "agenda.item_upserted",
        "agenda.item_deleted",
        "message.created",
        "run.started",
        "run.delta",
        "run.snapshot",
        "run.completed",
        "run.interrupted",
        "timer.changed",
    ] {
        assert!(EventKind::parse(kind).unwrap().is_known(), "{kind} 应已知");
    }
}

#[test]
fn event_envelope_requires_positive_seq() {
    let mut envelope = EventEnvelope::new(
        account(),
        StreamId::parse(CONVERSATION).unwrap(),
        1,
        EventKind::parse(AGENDA_ITEM_UPSERTED).unwrap(),
        server_ts(),
        json!({"item_id": "ent_0190f0e0-0000-7000-8000-000000000011"}),
    );
    envelope.validate().unwrap();
    assert_eq!(envelope.channel, envelope.stream_id);
    assert_eq!(envelope.v, PROTOCOL_VERSION);

    envelope.seq = 0;
    assert!(matches!(
        envelope.validate(),
        Err(ProtocolError::MalformedPayload(_))
    ));
}

// ---------------------------------------------------------------- JSON Schema

const EVENT_SCHEMA: &str = include_str!("../../../protocol/json-schema/event-envelope.json");
const ERROR_SCHEMA: &str = include_str!("../../../protocol/json-schema/error.json");

fn json_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(number) if number.is_i64() || number.is_u64() => "integer",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn deref_spec<'a>(schema: &'a Value, spec: &'a Value) -> &'a Value {
    if let Some(reference) = spec.get("$ref").and_then(Value::as_str) {
        let name = reference.rsplit('/').next().unwrap();
        return &schema["definitions"][name];
    }
    spec
}

/// 只覆盖本仓库 schema 用到的 draft-07 子集；不引入运行时校验依赖。
fn assert_document_matches_schema(schema: &Value, document: &Value) {
    for key in schema["required"].as_array().unwrap() {
        let key = key.as_str().unwrap();
        assert!(document.get(key).is_some(), "缺少必需字段: {key}");
    }
    for (key, raw_spec) in schema["properties"].as_object().unwrap() {
        let Some(value) = document.get(key) else {
            continue;
        };
        let spec = deref_spec(schema, raw_spec);
        if let Some(expected_type) = spec["type"].as_str() {
            assert_eq!(json_type(value), expected_type, "字段 {key} 类型不符");
        }
        if let Some(expected) = spec.get("const") {
            assert_eq!(value, expected, "字段 {key} 与 const 不符");
        }
        if let Some(variants) = spec["enum"].as_array() {
            assert!(
                variants.iter().any(|variant| variant == value),
                "字段 {key} 不在 enum 内: {value}"
            );
        }
        if let Some(minimum) = spec["minimum"].as_i64() {
            assert!(
                value.as_i64().unwrap() >= minimum,
                "字段 {key} 小于 minimum={minimum}"
            );
        }
        if let Some(max_length) = spec["maxLength"].as_u64() {
            let text = value.as_str().expect("maxLength 只用于字符串");
            assert!(
                text.chars().count() as u64 <= max_length,
                "字段 {key} 超过 maxLength={max_length}"
            );
        }
        if let Some(pattern) = spec["pattern"].as_str() {
            assert!(
                pattern.starts_with('^') && pattern.ends_with('$'),
                "字段 {key} 的 pattern 必须锚定: {pattern}"
            );
        }
    }
}

fn required_keys(schema: &Value) -> Vec<String> {
    let mut keys: Vec<String> = schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .map(|key| key.as_str().unwrap().to_owned())
        .collect();
    keys.sort_unstable();
    keys
}

fn object_keys(document: &Value) -> Vec<String> {
    let mut keys: Vec<String> = document.as_object().unwrap().keys().cloned().collect();
    keys.sort_unstable();
    keys
}

#[test]
fn event_json_schema_matches_model_and_fixture() {
    let schema: Value = serde_json::from_str(EVENT_SCHEMA).unwrap();
    assert_eq!(schema["$schema"], "http://json-schema.org/draft-07/schema#");
    assert_eq!(
        schema["properties"]["kind"]["maxLength"].as_u64(),
        Some(EventKind::MAX_LEN as u64)
    );

    let fixture: Value =
        serde_json::from_str(include_str!("../../../protocol/fixtures/event.json")).unwrap();
    assert_document_matches_schema(&schema, &fixture);

    // Rust 结构体“总是序列化的字段”必须与 schema 的 required 完全一致。
    let envelope = EventEnvelope::new(
        account(),
        StreamId::parse(CONVERSATION).unwrap(),
        104,
        EventKind::parse("message.created").unwrap(),
        server_ts(),
        json!({"message_id": "msg_0190f0e0-0000-7000-8000-000000000006"}),
    );
    let document = serde_json::to_value(&envelope).unwrap();
    assert_eq!(required_keys(&schema), object_keys(&document));
    assert_document_matches_schema(&schema, &document);
}

#[test]
fn error_json_schema_matches_model_and_fixture() {
    let schema: Value = serde_json::from_str(ERROR_SCHEMA).unwrap();
    assert_eq!(schema["$schema"], "http://json-schema.org/draft-07/schema#");

    let fixture: Value =
        serde_json::from_str(include_str!("../../../protocol/fixtures/error.json")).unwrap();
    assert_document_matches_schema(&schema, &fixture);

    let codes = schema["properties"]["code"]["enum"].as_array().unwrap();
    assert_eq!(codes.len(), ALL_ERROR_CODES.len());
    for (code, text) in ALL_ERROR_CODES {
        assert_eq!(code.as_str(), text);
        assert!(
            codes.iter().any(|value| value.as_str() == Some(text)),
            "schema 缺少错误码: {text}"
        );
    }

    // ServerError 总是序列化的字段必须与 schema 的 required 一致。
    let error = ServerError::new(ErrorCode::AuthExpired, "登录已过期");
    let document = serde_json::to_value(&error).unwrap();
    assert_eq!(required_keys(&schema), object_keys(&document));
    assert_document_matches_schema(&schema, &document);
}

//! server-sync 集成测试：内存后端 + 命令服务 + 订阅扇出（规范 4.4）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::AckStatus;
use rein_server_core::{CommandContext, CommandService, ConversationPort, ServerError, Submission};
use rein_server_sync::{ConversationRegistrationError, Hub, InMemoryBackend};
use serde_json::{Value, json};

const RECEIVED_AT: i64 = 1_796_340_000_000;

fn context(account_id: AccountId, device_id: DeviceId) -> CommandContext {
    CommandContext {
        account_id,
        device_id,
        received_at: Timestamp::from_millis(RECEIVED_AT),
    }
}

fn submission(op_id: OpId, stream_id: &StreamId, payload: Value) -> Submission {
    submission_kind(op_id, stream_id, "timer.changed", payload)
}

/// 指定 kind 的提交：命令策略按“流前缀 × kind”校验，测试必须给出合法组合。
fn submission_kind(op_id: OpId, stream_id: &StreamId, kind: &str, payload: Value) -> Submission {
    Submission {
        op_id,
        stream_id: stream_id.clone(),
        kind: kind.to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload,
    }
}

#[test]
fn commands_are_sequenced_and_replays_do_not_advance_seq() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let ctx = context(account, device);
    let mut service = CommandService::new(InMemoryBackend::new());

    let first_op = OpId::new();
    let first = service
        .submit(&ctx, submission(first_op, &stream, json!({"tick": 1})))
        .unwrap();
    let second = service
        .submit(&ctx, submission(OpId::new(), &stream, json!({"tick": 2})))
        .unwrap();

    assert_eq!(first.status, AckStatus::Accepted);
    assert_eq!(first.seq, Some(1));
    assert_eq!(second.status, AckStatus::Accepted);
    assert_eq!(second.seq, Some(2));

    // 同 op、同载荷重放：ACk 丢失后的恢复路径。
    let replay = service
        .submit(&ctx, submission(first_op, &stream, json!({"tick": 1})))
        .unwrap();
    assert_eq!(replay.status, AckStatus::Duplicate);
    assert_eq!(replay.seq, Some(1), "重复提交返回首次序号");
    assert_eq!(replay.server_ts, first.server_ts);
    assert_eq!(
        replay.revision, first.revision,
        "重放必须返回首次写入后的 revision"
    );
    assert_eq!(
        replay.event, first.event,
        "重放必须带上首次权威事件，客户端才能恢复本地状态"
    );
    assert!(replay.event.is_some(), "重复 ACK 不得丢失权威事件");

    let backend = service.into_ports();
    assert_eq!(
        backend.last_seq(account, &stream),
        2,
        "重放不得推进 last_seq"
    );
    let events = backend.events_for(account, &stream);
    assert_eq!(events.len(), 2, "重放不得追加事件");
    assert_eq!(
        events.iter().map(|event| event.seq).collect::<Vec<_>>(),
        vec![1, 2],
        "补发按 seq 升序"
    );
    assert_eq!(backend.outbox_len(), 2, "重放不得追加 outbox");
}

#[test]
fn two_streams_start_sequencing_independently() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let timer = StreamId::timer();
    // 第二条流必须与 kind 匹配（`agenda:` 流只允许 `agenda.*`），否则会被命令策略拒绝。
    let agenda = StreamId::agenda(account);
    let ctx = context(account, device);
    let mut service = CommandService::new(InMemoryBackend::new());

    let timer_first = service
        .submit(&ctx, submission(OpId::new(), &timer, json!({"n": 1})))
        .unwrap();
    let agenda_first = service
        .submit(
            &ctx,
            submission_kind(
                OpId::new(),
                &agenda,
                "agenda.item_upserted",
                json!({"n": 1}),
            ),
        )
        .unwrap();
    let timer_second = service
        .submit(&ctx, submission(OpId::new(), &timer, json!({"n": 2})))
        .unwrap();

    assert_eq!(timer_first.seq, Some(1));
    assert_eq!(agenda_first.seq, Some(1), "另一个流独立从 1 开始");
    assert_eq!(timer_second.seq, Some(2));

    let backend = service.into_ports();
    assert_eq!(backend.last_seq(account, &timer), 2);
    assert_eq!(backend.last_seq(account, &agenda), 1);
}

#[test]
fn outbox_entries_become_due_then_published() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let ctx = context(account, device);
    let mut service = CommandService::new(InMemoryBackend::new());
    service
        .submit(&ctx, submission(OpId::new(), &stream, json!({"tick": 1})))
        .unwrap();
    let mut backend = service.into_ports();

    let due_at = Timestamp::from_millis(RECEIVED_AT);
    assert!(
        backend
            .due_outbox(Timestamp::from_millis(RECEIVED_AT - 1))
            .is_empty(),
        "未到 available_at 不得被领取"
    );
    let due = backend.due_outbox(due_at);
    assert_eq!(due.len(), 1, "提交后即有 1 条待投递");
    assert_eq!(due[0].event.seq, 1);
    assert!(due[0].published_at.is_none());
    let id = due[0].id;

    backend.mark_published(id, due_at).unwrap();
    assert!(backend.due_outbox(due_at).is_empty(), "已发布不再被领取");
    assert_eq!(backend.outbox_len(), 1, "发布不删除记录，由保留策略清理");
    assert_eq!(backend.published_ids(), &[id]);

    // 发布器崩溃重启可能重复标记：幂等成功而不是报错。
    backend
        .mark_published(id, Timestamp::from_millis(RECEIVED_AT + 1))
        .unwrap();
    assert_eq!(backend.published_ids(), &[id], "重复标记不得重复入账");
}

#[test]
fn hub_fans_out_to_same_account_and_channel_only() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let other_account = AccountId::new();
    // 流与 kind 必须匹配（`agenda:` 流只允许 `agenda.*`）：这里用的是同账号的日程流。
    let stream = StreamId::agenda(account);
    let channel = stream.as_str();
    let mut service = CommandService::new(InMemoryBackend::new());
    let ack = service
        .submit(
            &context(account, device),
            submission_kind(
                OpId::new(),
                &stream,
                "agenda.item_upserted",
                json!({"text": "hi"}),
            ),
        )
        .unwrap();
    let event = ack.event.expect("接受的事件必须内嵌在 ACK 中");
    assert_eq!(event.account_id, account);
    assert_eq!(event.channel.as_str(), channel);

    let mut hub = Hub::new();
    hub.register(account, channel, "session_a");
    hub.register(account, channel, "session_b");
    hub.register(other_account, channel, "session_other_account");
    hub.register(account, "conv:other", "session_other_channel");

    assert_eq!(hub.publish(&event), 2, "只投递同账号同频道的会话");
    assert_eq!(hub.publish(&event), 2, "重复发布不改变订阅数");
    assert_eq!(hub.subscriber_count(account, channel), 2);
    assert_eq!(hub.subscriber_count(other_account, channel), 1);
    assert_eq!(hub.subscriber_count(account, "conv:other"), 1);

    hub.unregister("session_a");
    assert_eq!(hub.subscriber_count(account, channel), 1);
    hub.unregister_channel(account, channel, "session_b");
    assert_eq!(hub.subscriber_count(account, channel), 0);
    assert_eq!(
        hub.publish(&event),
        0,
        "无订阅者时返回 0，事件仍可由 cursor 补发"
    );
}

/// 会话归属只能显式登记：同账号幂等、异账号拒绝且不覆盖、未知会话返回 `None`。
#[test]
fn conversation_ownership_is_explicit_and_immutable() {
    let account = AccountId::new();
    let other = AccountId::new();
    let conversation = ConversationId::new();
    let mut backend = InMemoryBackend::new();

    assert_eq!(
        backend.conversation_owner(conversation),
        None,
        "未登记的会话必须返回 None（不是“无主可写”）"
    );
    assert_eq!(backend.conversation_count(), 0);

    backend
        .register_conversation(account, conversation)
        .unwrap();
    assert_eq!(backend.conversation_owner(conversation), Some(account));
    assert_eq!(backend.conversation_count(), 1, "登记后计数为 1");

    // 同账号重复登记：幂等成功（装配重试、重启后重放登记都会走到这里）。
    backend
        .register_conversation(account, conversation)
        .unwrap();
    assert_eq!(
        backend.conversation_count(),
        1,
        "重复登记不得产生第二条记录"
    );
    assert_eq!(backend.conversation_owner(conversation), Some(account));

    // 不同账号注册同一会话：必须失败，且原所有者保持不变。
    let error = backend
        .register_conversation(other, conversation)
        .unwrap_err();
    assert_eq!(
        error,
        ConversationRegistrationError::OwnedByOther {
            conversation_id: conversation
        }
    );
    assert_eq!(
        backend.conversation_owner(conversation),
        Some(account),
        "归属不得被后来的登记悄悄改写"
    );
    assert_eq!(backend.conversation_count(), 1);
}

/// 会话写入端到端：所有者成功、非所有者与未登记会话统一 `AccountMismatch`，
/// 且被拒绝的请求在端口层 `last_seq` 仍为 0（没有占号，也没有空洞）。
#[test]
fn conversation_writes_require_registered_ownership() {
    let account = AccountId::new();
    let other = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let conversation_stream = StreamId::conversation(conversation);

    let mut backend = InMemoryBackend::new();
    backend
        .register_conversation(account, conversation)
        .unwrap();
    let mut service = CommandService::new(backend);

    // 1) 非所有者：AccountMismatch，且端口层没有任何写入。
    let error = service
        .submit(
            &context(other, device),
            submission_kind(
                OpId::new(),
                &conversation_stream,
                "message.created",
                json!({"text": "越权"}),
            ),
        )
        .unwrap_err();
    assert!(
        matches!(error, ServerError::AccountMismatch),
        "非所有者必须被拒绝，实际: {error:?}"
    );

    // 2) 未登记的会话：同样 AccountMismatch（不能靠写入创建会话）。
    //    先登记再换一个未登记的会话验证，避免登记表被写路径隐式修改。
    let unknown = ConversationId::new();
    let error = service
        .submit(
            &context(other, device),
            submission_kind(
                OpId::new(),
                &StreamId::conversation(unknown),
                "message.created",
                json!({"text": "凭空"}),
            ),
        )
        .unwrap_err();
    assert!(matches!(error, ServerError::AccountMismatch));

    // 3) 已登记会话上的错误种类：策略拒绝，且不占号。
    let error = service
        .submit(
            &context(account, device),
            submission_kind(
                OpId::new(),
                &conversation_stream,
                "run.delta",
                json!({"text": "发错流"}),
            ),
        )
        .unwrap_err();
    assert!(
        matches!(error, ServerError::Policy(_)),
        "conv 流上的 run.delta 必须被策略拒绝，实际: {error:?}"
    );

    let ports = service.ports();
    assert_eq!(
        ports.last_seq(account, &conversation_stream),
        0,
        "被拒绝的写入不得占用 seq"
    );
    assert_eq!(
        ports.last_seq(other, &StreamId::conversation(unknown)),
        0,
        "未登记会话不得产生任何流"
    );
    assert_eq!(ports.outbox_len(), 0, "被拒绝的写入不得入队 outbox");
    assert_eq!(ports.conversation_count(), 1, "写路径不得隐式创建会话归属");

    // 4) 所有者写入成功：seq 1，事件 account 与会话所有者一致。
    let ack = service
        .submit(
            &context(account, device),
            submission_kind(
                OpId::new(),
                &conversation_stream,
                "message.created",
                json!({"text": "你好"}),
            ),
        )
        .unwrap();
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1), "拒绝没有留下空洞，所有者仍从 1 开始");
    let event = ack.event.expect("接受的事件必须内嵌在 ACK 中");
    assert_eq!(event.account_id, account);
    assert_eq!(event.stream_id, conversation_stream);
    assert_eq!(event.kind.as_str(), "message.created");

    let backend = service.into_ports();
    assert_eq!(backend.last_seq(account, &conversation_stream), 1);
    assert_eq!(backend.events_for(account, &conversation_stream).len(), 1);
}

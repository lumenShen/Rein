//! server-sync 集成测试：内存后端 + 命令服务 + 订阅扇出（规范 4.4）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::AckStatus;
use rein_server_core::{CommandContext, CommandService, Submission};
use rein_server_sync::{Hub, InMemoryBackend};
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
    Submission {
        op_id,
        stream_id: stream_id.clone(),
        kind: "timer.changed".to_owned(),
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
    let conversation = StreamId::parse("conv:conv_local").unwrap();
    let ctx = context(account, device);
    let mut service = CommandService::new(InMemoryBackend::new());

    let timer_first = service
        .submit(&ctx, submission(OpId::new(), &timer, json!({"n": 1})))
        .unwrap();
    let conv_first = service
        .submit(
            &ctx,
            submission(OpId::new(), &conversation, json!({"n": 1})),
        )
        .unwrap();
    let timer_second = service
        .submit(&ctx, submission(OpId::new(), &timer, json!({"n": 2})))
        .unwrap();

    assert_eq!(timer_first.seq, Some(1));
    assert_eq!(conv_first.seq, Some(1), "另一个流独立从 1 开始");
    assert_eq!(timer_second.seq, Some(2));

    let backend = service.into_ports();
    assert_eq!(backend.last_seq(account, &timer), 2);
    assert_eq!(backend.last_seq(account, &conversation), 1);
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
    let channel = "conv:conv_local";
    let stream = StreamId::parse(channel).unwrap();
    let mut service = CommandService::new(InMemoryBackend::new());
    let ack = service
        .submit(
            &context(account, device),
            submission(OpId::new(), &stream, json!({"text": "hi"})),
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

//! 写路径端到端测试：定序、幂等重放、冲突与多流独立（规范 4.4）。
//!
//! 用最小的 `FakePorts`（BTreeMap）实现五个 port，验证 [`CommandService`] 的决策顺序：
//! 幂等查询 → revision 校验 → 定序 → 事件 → outbox → 幂等记录。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{AckStatus, EventEnvelope, PROTOCOL_VERSION};
use rein_server_core::{
    CommandContext, CommandService, EventSink, IdempotencyStore, OutboxQueue, RevisionStore,
    Sequencer, ServerError, StoredOp, Submission,
};
use serde_json::{Value, json};

type StreamKey = (AccountId, String);
type OpKey = (AccountId, DeviceId, OpId);

/// 五 port 的最小测试替身。
#[derive(Debug, Default)]
struct FakePorts {
    streams: BTreeMap<StreamKey, u64>,
    ops: BTreeMap<OpKey, StoredOp>,
    events: Vec<EventEnvelope>,
    outbox: Vec<EventEnvelope>,
    revisions: BTreeMap<StreamKey, u64>,
}

impl Sequencer for FakePorts {
    fn next_seq(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, ServerError> {
        let next = self
            .streams
            .entry((account_id, stream_id.as_str().to_owned()))
            .or_insert(0);
        *next += 1;
        Ok(*next)
    }
}

impl IdempotencyStore for FakePorts {
    fn lookup(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        op_id: OpId,
    ) -> Result<Option<StoredOp>, ServerError> {
        Ok(self.ops.get(&(account_id, device_id, op_id)).cloned())
    }

    fn record(&mut self, op: StoredOp) -> Result<(), ServerError> {
        self.ops.insert((op.account_id, op.device_id, op.op_id), op);
        Ok(())
    }
}

impl EventSink for FakePorts {
    fn append(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        self.events.push(event.clone());
        Ok(())
    }
}

impl OutboxQueue for FakePorts {
    fn enqueue(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        self.outbox.push(event.clone());
        Ok(())
    }
}

impl RevisionStore for FakePorts {
    fn revision(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, ServerError> {
        Ok(self
            .revisions
            .get(&(account_id, stream_id.as_str().to_owned()))
            .copied())
    }
}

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
        correlation_id: Some("corr_1".to_owned()),
        payload,
    }
}

fn stream_key(account_id: AccountId, stream_id: &StreamId) -> StreamKey {
    (account_id, stream_id.as_str().to_owned())
}

#[test]
fn first_submission_assigns_seq_one_and_emits_event() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let op = OpId::new();
    let ctx = context(account, device);

    let mut service = CommandService::new(FakePorts::default());
    // payload 里故意塞入其他账号，服务端必须忽略它，只信已认证会话。
    let payload = json!({"state": "focus", "account_id": AccountId::new().to_string()});
    let ack = service
        .submit(&ctx, submission(op, &stream, payload.clone()))
        .unwrap();

    assert_eq!(ack.v, PROTOCOL_VERSION);
    assert_eq!(ack.op_id, op);
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.server_ts, ctx.received_at);
    assert_eq!(ack.stream_id.as_ref(), Some(&stream));
    assert_eq!(ack.seq, Some(1));
    assert!(ack.revision.is_none(), "非文档流不应返回 revision");
    assert!(ack.error.is_none());

    let event = ack.event.as_ref().expect("首次接受必须内嵌权威事件");
    assert!(event.validate().is_ok());
    assert_eq!(event.v, PROTOCOL_VERSION);
    assert_eq!(event.account_id, account, "账号只能来自命令上下文");
    assert_eq!(event.channel, stream);
    assert_eq!(event.stream_id, stream);
    assert_eq!(event.seq, 1);
    assert_eq!(event.kind.as_str(), "timer.changed");
    assert_eq!(event.op_id, Some(op));
    assert_eq!(event.actor_device_id, Some(device));
    assert_eq!(event.correlation_id.as_deref(), Some("corr_1"));
    assert_eq!(event.server_ts, ctx.received_at);
    assert_eq!(event.payload, payload);

    let ports = service.ports();
    assert_eq!(ports.events.len(), 1, "只应写入一条事件");
    assert_eq!(ports.outbox.len(), 1, "outbox 必须与事件同步入队");
    assert_eq!(ports.ops.len(), 1, "应记录幂等结果");
    assert_eq!(ports.streams[&stream_key(account, &stream)], 1);
}

#[test]
fn replay_with_same_payload_returns_duplicate_without_writing() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let op = OpId::new();
    let ctx = context(account, device);
    let payload = json!({"state": "focus"});

    let mut service = CommandService::new(FakePorts::default());
    let first = service
        .submit(&ctx, submission(op, &stream, payload.clone()))
        .unwrap();
    assert_eq!(first.seq, Some(1));

    let replay = service
        .submit(&ctx, submission(op, &stream, payload))
        .unwrap();

    assert_eq!(replay.status, AckStatus::Duplicate);
    assert_eq!(replay.op_id, op);
    assert_eq!(replay.seq, first.seq, "重复 op_id 必须返回首次序号");
    assert_eq!(
        replay.server_ts, first.server_ts,
        "ACK 丢失后要能恢复原结果"
    );
    assert_eq!(replay.stream_id, first.stream_id);
    assert_eq!(
        replay.revision, first.revision,
        "重放必须返回首次写入后的 revision"
    );
    assert_eq!(
        replay.event, first.event,
        "重放必须带上首次权威事件；只回 seq 会让客户端无法恢复本地状态"
    );
    assert!(
        replay.event.is_some(),
        "重复 ACK 不能丢失权威事件（规范 4.4）"
    );
    assert_eq!(replay.status, AckStatus::Duplicate, "状态仍是重复");
    assert_eq!(replay.event.as_ref().map(|event| event.seq), Some(1));

    let ports = service.ports();
    assert_eq!(ports.events.len(), 1, "重复提交不得追加事件");
    assert_eq!(ports.outbox.len(), 1, "重复提交不得追加 outbox");
    assert_eq!(
        ports.streams[&stream_key(account, &stream)],
        1,
        "seq 不得增长"
    );
}

#[test]
fn same_op_with_different_payload_is_an_idempotency_conflict() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let op = OpId::new();
    let ctx = context(account, device);

    let mut service = CommandService::new(FakePorts::default());
    service
        .submit(&ctx, submission(op, &stream, json!({"state": "focus"})))
        .unwrap();

    let error = service
        .submit(&ctx, submission(op, &stream, json!({"state": "break"})))
        .unwrap_err();

    match error {
        ServerError::IdempotencyConflict { op_id } => assert_eq!(op_id, op),
        other => panic!("应返回 IdempotencyConflict，实际: {other:?}"),
    }
    assert_eq!(service.ports().events.len(), 1, "冲突不得写入新事件");
}

#[test]
fn same_op_with_different_expected_revision_is_an_idempotency_conflict() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let op = OpId::new();
    let ctx = context(account, device);
    let payload = json!({"state": "focus"});

    let mut service = CommandService::new(FakePorts::default());
    let first = service
        .submit(&ctx, submission(op, &stream, payload.clone()))
        .unwrap();
    assert_eq!(first.status, AckStatus::Accepted);

    // 同 op、同 payload，但 expected_revision 不同：这是另一次请求意图，
    // 不能返回旧成功结果，否则客户端会误以为 revision 校验已经通过。
    let mut retried = submission(op, &stream, payload);
    retried.expected_revision = Some(0);
    let error = service.submit(&ctx, retried).unwrap_err();

    match error {
        ServerError::IdempotencyConflict { op_id } => assert_eq!(op_id, op),
        other => panic!("应返回 IdempotencyConflict，实际: {other:?}"),
    }
    assert_eq!(
        service.ports().events.len(),
        1,
        "冲突不得追加事件或推进 seq"
    );
}

#[test]
fn expected_revision_mismatch_is_rejected_before_any_write() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let doc_stream = StreamId::parse("doc:timer").unwrap();
    let ctx = context(account, device);

    let mut ports = FakePorts::default();
    ports.revisions.insert(stream_key(account, &doc_stream), 5);
    let mut service = CommandService::new(ports);

    let mut stale = submission(OpId::new(), &doc_stream, json!({"state": "focus"}));
    stale.expected_revision = Some(4);
    let error = service.submit(&ctx, stale).unwrap_err();

    match error {
        ServerError::RevisionConflict { expected, actual } => {
            assert_eq!((expected, actual), (4, 5));
        }
        other => panic!("应返回 RevisionConflict，实际: {other:?}"),
    }
    let ports = service.ports();
    assert!(ports.events.is_empty(), "revision 冲突不得写入事件");
    assert!(ports.outbox.is_empty(), "revision 冲突不得入队 outbox");
    assert!(ports.streams.is_empty(), "revision 冲突不得分配 seq");

    // 命中当前 revision 时接受，并在 ACK 中返回递增后的 revision。
    let mut fresh = submission(OpId::new(), &doc_stream, json!({"state": "break"}));
    fresh.expected_revision = Some(5);
    let ack = service.submit(&ctx, fresh).unwrap();
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.revision, Some(6));
}

#[test]
fn missing_revision_is_treated_as_first_write() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let doc_stream = StreamId::parse("doc:timer").unwrap();
    let mut service = CommandService::new(FakePorts::default());

    let mut first = submission(OpId::new(), &doc_stream, json!({"state": "focus"}));
    first.expected_revision = Some(0);
    let ack = service.submit(&context(account, device), first).unwrap();
    assert_eq!(ack.status, AckStatus::Accepted);
    assert!(ack.revision.is_none(), "尚未建立 revision 时 ACK 不虚报");
}

#[test]
fn streams_are_sequenced_independently() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let timer = StreamId::timer();
    let agenda = StreamId::agenda(account);
    let ctx = context(account, device);

    let mut service = CommandService::new(FakePorts::default());

    let timer_first = service
        .submit(&ctx, submission(OpId::new(), &timer, json!({"n": 1})))
        .unwrap();
    let agenda_first = service
        .submit(&ctx, submission(OpId::new(), &agenda, json!({"n": 1})))
        .unwrap();
    let timer_second = service
        .submit(&ctx, submission(OpId::new(), &timer, json!({"n": 2})))
        .unwrap();

    assert_eq!(timer_first.seq, Some(1), "每个流都从 1 开始");
    assert_eq!(
        agenda_first.seq,
        Some(1),
        "另一个流不得被 timer 的 seq 污染"
    );
    assert_eq!(timer_second.seq, Some(2));

    let ports = service.ports();
    assert_eq!(ports.events.len(), 3, "三个 stream 事件互不覆盖");
}

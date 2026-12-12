//! 写路径端到端测试：定序、幂等重放、冲突与多流独立（规范 4.4）。
//!
//! 用最小的 `FakePorts`（BTreeMap）实现六个 port，验证 [`CommandService`] 的决策顺序：
//! 幂等查询 → revision 校验 → 策略校验 → 归属校验 → 定序 → 事件 → outbox → 幂等记录。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{AckStatus, EventEnvelope, PROTOCOL_VERSION};
use rein_server_core::{
    CommandContext, CommandPolicy, CommandService, ConversationPort, EventSink, IdempotencyStore,
    OutboxQueue, PolicyViolation, RevisionStore, Sequencer, ServerError, StoredOp, Submission,
};
use serde_json::{Value, json};

type StreamKey = (AccountId, String);
type OpKey = (AccountId, DeviceId, OpId);

/// 六 port 的最小测试替身。
#[derive(Debug, Default)]
struct FakePorts {
    streams: BTreeMap<StreamKey, u64>,
    ops: BTreeMap<OpKey, StoredOp>,
    events: Vec<EventEnvelope>,
    outbox: Vec<EventEnvelope>,
    revisions: BTreeMap<StreamKey, u64>,
    /// 会话归属；默认空表 —— 未登记的会话必须被拒绝，测试不能靠“隐式创建”。
    conversations: BTreeMap<ConversationId, AccountId>,
}

impl FakePorts {
    /// 注册助手：把会话登记给某账号（与 `InMemoryBackend::register_conversation` 同序）。
    fn with_conversation(mut self, account_id: AccountId, conversation_id: ConversationId) -> Self {
        self.conversations.insert(conversation_id, account_id);
        self
    }
}

impl ConversationPort for FakePorts {
    fn conversation_owner(&self, conversation_id: ConversationId) -> Option<AccountId> {
        self.conversations.get(&conversation_id).copied()
    }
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

/// `agenda:` 流上的合法命令（白名单只允许 agenda 种类落在 agenda 流上）。
fn agenda_submission(op_id: OpId, stream_id: &StreamId, payload: Value) -> Submission {
    Submission {
        kind: "agenda.item_upserted".to_owned(),
        ..submission(op_id, stream_id, payload)
    }
}

/// 指定事件种类的提交：策略按“流前缀 × 种类”校验，测试必须自己给出组合。
fn submission_kind(op_id: OpId, stream_id: &StreamId, kind: &str, payload: Value) -> Submission {
    Submission {
        kind: kind.to_owned(),
        ..submission(op_id, stream_id, payload)
    }
}

/// `conv:` 流上的合法命令（客户端已有 `message.created` 投影）。
fn message_submission(op_id: OpId, conversation: ConversationId, payload: Value) -> Submission {
    submission_kind(
        op_id,
        &StreamId::conversation(conversation),
        "message.created",
        payload,
    )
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
    // 用 agenda 流验证 revision 语义：白名单只允许 agenda 种类落在 agenda 流上。
    let doc_stream = StreamId::agenda(account);
    let ctx = context(account, device);

    let mut ports = FakePorts::default();
    ports.revisions.insert(stream_key(account, &doc_stream), 5);
    let mut service = CommandService::new(ports);

    let mut stale = agenda_submission(OpId::new(), &doc_stream, json!({"title": "x"}));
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
    let mut fresh = agenda_submission(OpId::new(), &doc_stream, json!({"title": "y"}));
    fresh.expected_revision = Some(5);
    let ack = service.submit(&ctx, fresh).unwrap();
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.revision, Some(6));
}

#[test]
fn missing_revision_is_treated_as_first_write() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let doc_stream = StreamId::agenda(account);
    let mut service = CommandService::new(FakePorts::default());

    let mut first = agenda_submission(OpId::new(), &doc_stream, json!({"title": "x"}));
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
        .submit(
            &ctx,
            agenda_submission(OpId::new(), &agenda, json!({"n": 1})),
        )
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

/// 被策略拒绝的命令必须**什么都不留下**：不占 seq、不写事件 / outbox / 幂等表。
///
/// 这比“返回错误”更关键：一旦分配了 seq 或写了表，拒绝就变成了一条客户端永远无法
/// 应用的空洞，或者一条重放时会被当成“已处理”的幽灵记录。
#[test]
fn policy_rejections_write_nothing() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let ctx = context(account, device);
    let mut service = CommandService::new(FakePorts::default());

    // 1) 已知种类用错流：agenda 流上的 timer.changed。
    let agenda = StreamId::agenda(account);
    let error = service
        .submit(&ctx, submission(OpId::new(), &agenda, json!({"n": 1})))
        .unwrap_err();
    match error {
        ServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
        other => panic!("应返回 StreamKindMismatch，实际: {other:?}"),
    }

    // 2) 本端没有投影的流前缀：插件自有流一律拒绝。
    let plugin_stream = StreamId::parse("fitness").unwrap();
    let error = service
        .submit(
            &ctx,
            submission(OpId::new(), &plugin_stream, json!({"n": 1})),
        )
        .unwrap_err();
    match error {
        ServerError::Policy(PolicyViolation::UnsupportedKind) => {}
        other => panic!("fitness 应返回 UnsupportedKind，实际: {other:?}"),
    }

    // 2.1) `conv:` 已是允许前缀，但种类与频道不匹配时同样是策略拒绝。
    let conv = StreamId::conversation(ConversationId::new());
    let error = service
        .submit(&ctx, submission(OpId::new(), &conv, json!({"n": 1})))
        .unwrap_err();
    match error {
        ServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
        other => panic!("conv: + timer.changed 应返回 StreamKindMismatch，实际: {other:?}"),
    }

    // 2.2) `conv:` 后缀非法同样是策略拒绝（流名伪造）。
    let forged = StreamId::parse("conv:conv_not-a-uuid").unwrap();
    let error = service
        .submit(
            &ctx,
            submission_kind(
                OpId::new(),
                &forged,
                "message.created",
                json!({"text": "hi"}),
            ),
        )
        .unwrap_err();
    match error {
        ServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
        other => panic!("非法会话后缀应返回 StreamKindMismatch，实际: {other:?}"),
    }

    // 3) 载荷不是非空 object。
    let timer = StreamId::timer();
    for payload in [json!({}), json!(null), json!("x")] {
        let error = service
            .submit(&ctx, submission(OpId::new(), &timer, payload))
            .unwrap_err();
        match error {
            ServerError::Policy(PolicyViolation::InvalidPayload) => {}
            other => panic!("应返回 InvalidPayload，实际: {other:?}"),
        }
    }

    let ports = service.ports();
    assert!(ports.events.is_empty(), "被拒绝的命令不得写事件");
    assert!(ports.outbox.is_empty(), "被拒绝的命令不得写 outbox");
    assert!(ports.ops.is_empty(), "被拒绝的命令不得写幂等记录");
    assert!(ports.streams.is_empty(), "被拒绝的命令不得分配 seq");

    // 4) 合法命令仍从 seq 1 开始：拒绝没有留下占号或空洞。
    let ack = service
        .submit(
            &ctx,
            submission(OpId::new(), &timer, json!({"state": "focus"})),
        )
        .unwrap();
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1));
    let ports = service.ports();
    assert_eq!(ports.events.len(), 1);
    assert_eq!(ports.ops.len(), 1);
    assert_eq!(ports.streams[&stream_key(account, &timer)], 1);
}

/// 显式策略构造器与默认策略等价：放开范围必须由调用点明确写出，不能靠隐式默认。
#[test]
fn with_policy_accepts_only_the_configured_policy() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let ctx = context(account, device);
    let timer = StreamId::timer();
    let mut service =
        CommandService::with_policy(FakePorts::default(), CommandPolicy::strict_local());

    let ack = service
        .submit(
            &ctx,
            submission(OpId::new(), &timer, json!({"state": "focus"})),
        )
        .unwrap();
    assert_eq!(ack.seq, Some(1));

    let agenda = StreamId::agenda(account);
    let error = service
        .submit(&ctx, submission(OpId::new(), &agenda, json!({"n": 1})))
        .unwrap_err();
    assert!(matches!(
        error,
        ServerError::Policy(PolicyViolation::StreamKindMismatch)
    ));
}

/// 被拒绝的命令（策略或归属）必须不占号、不写表：`last_seq` 仍为 0。
///
/// 端口层（`FakePorts.streams`）与流层（`InMemoryBackend::last_seq`，见 server-sync 测试）
/// 都断言这一点：任何一个入口提前写表，都会在流里留下客户端永远无法应用的空洞。
fn assert_no_writes(ports: &FakePorts, case: &str) {
    assert!(ports.events.is_empty(), "{case}: 不得写事件");
    assert!(ports.outbox.is_empty(), "{case}: 不得写 outbox");
    assert!(ports.ops.is_empty(), "{case}: 不得写幂等记录");
    assert!(
        ports.streams.is_empty(),
        "{case}: 不得分配 seq（last_seq 仍为 0）"
    );
}

#[test]
fn conversation_owner_can_write_message_created() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let ctx = context(account, device);
    let ports = FakePorts::default().with_conversation(account, conversation);
    let mut service = CommandService::new(ports);

    let payload = json!({"message_id": "msg_1", "text": "你好"});
    let ack = service
        .submit(
            &ctx,
            message_submission(OpId::new(), conversation, payload.clone()),
        )
        .unwrap();

    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1), "会话流从 1 开始定序");
    let event = ack.event.as_ref().expect("首次接受必须内嵌权威事件");
    assert_eq!(event.stream_id, StreamId::conversation(conversation));
    assert_eq!(event.kind.as_str(), "message.created");
    assert_eq!(event.account_id, account, "账号只能来自命令上下文");
    assert_eq!(event.payload, payload);

    let ports = service.ports();
    assert_eq!(ports.events.len(), 1);
    assert_eq!(ports.outbox.len(), 1);
    assert_eq!(
        ports.streams[&stream_key(account, &StreamId::conversation(conversation))],
        1
    );
}

#[test]
fn non_owner_cannot_write_to_conversation() {
    let owner = AccountId::new();
    let intruder = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let ports = FakePorts::default().with_conversation(owner, conversation);
    let mut service = CommandService::new(ports);

    let error = service
        .submit(
            &context(intruder, device),
            message_submission(OpId::new(), conversation, json!({"text": "越权"})),
        )
        .unwrap_err();

    assert!(
        matches!(error, ServerError::AccountMismatch),
        "非所有者写入必须返回 AccountMismatch，实际: {error:?}"
    );
    assert_no_writes(service.ports(), "越权写入");
    // 原所有者的归属不受影响：越权请求既不能写入也不能改归属。
    assert_eq!(
        service.ports().conversation_owner(conversation),
        Some(owner),
        "被拒绝的请求不得改变归属"
    );
}

#[test]
fn unregistered_conversation_cannot_be_created_by_writing() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let mut service = CommandService::new(FakePorts::default());

    let error = service
        .submit(
            &context(account, device),
            message_submission(OpId::new(), conversation, json!({"text": "凭空创建"})),
        )
        .unwrap_err();

    assert!(
        matches!(error, ServerError::AccountMismatch),
        "未登记的会话必须拒绝写入（不能靠第一次写入自动创建），实际: {error:?}"
    );
    assert_no_writes(service.ports(), "未登记会话");
    assert_eq!(
        service.ports().conversation_owner(conversation),
        None,
        "写路径不得隐式登记归属"
    );

    // 显式登记之后同一账号才能写入，且仍是 seq 1：前面的拒绝没有占号。
    let mut service =
        CommandService::new(FakePorts::default().with_conversation(account, conversation));
    let ack = service
        .submit(
            &context(account, device),
            message_submission(OpId::new(), conversation, json!({"text": "登记后写入"})),
        )
        .unwrap();
    assert_eq!(ack.seq, Some(1), "拒绝不得留下空洞");
}

#[test]
fn conv_stream_rejects_kinds_other_than_message_created() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let ctx = context(account, device);
    // 归属已登记：确保拒绝来自策略而不是归属校验（否则测不到策略本身）。
    let ports = FakePorts::default().with_conversation(account, conversation);
    let mut service = CommandService::new(ports);

    for kind in [
        "run.delta",
        "run.completed",
        "agenda.item_upserted",
        "timer.changed",
    ] {
        let error = service
            .submit(
                &ctx,
                submission_kind(
                    OpId::new(),
                    &StreamId::conversation(conversation),
                    kind,
                    json!({"n": 1}),
                ),
            )
            .unwrap_err();
        match error {
            ServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
            other => panic!("{kind} 应返回 StreamKindMismatch，实际: {other:?}"),
        }
    }
    assert_no_writes(service.ports(), "conv 流上的错误种类");
}

#[test]
fn conv_stream_requires_valid_conversation_id() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let ctx = context(account, device);
    let mut service = CommandService::new(FakePorts::default());

    for raw in [
        "conv:",
        "conv:conv_1",
        "conv:acc_00000000-0000-0000-0000-000000000000",
    ] {
        let stream = StreamId::parse(raw).expect("流名本身合法");
        let error = service
            .submit(
                &ctx,
                submission_kind(
                    OpId::new(),
                    &stream,
                    "message.created",
                    json!({"text": "x"}),
                ),
            )
            .unwrap_err();
        match error {
            ServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
            other => panic!("{raw} 应返回 StreamKindMismatch，实际: {other:?}"),
        }
    }
    assert_no_writes(service.ports(), "非法会话后缀");
}

#[test]
fn message_created_on_agenda_stream_is_a_mismatch() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let ctx = context(account, device);
    let agenda = StreamId::agenda(account);
    let mut service = CommandService::new(FakePorts::default());

    let error = service
        .submit(
            &ctx,
            submission_kind(
                OpId::new(),
                &agenda,
                "message.created",
                json!({"text": "x"}),
            ),
        )
        .unwrap_err();
    match error {
        ServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
        other => {
            panic!("message.created 写到 agenda: 流应返回 StreamKindMismatch，实际: {other:?}")
        }
    }
    assert_no_writes(service.ports(), "agenda 流上的 message.created");
}

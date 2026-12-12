//! 会话消息端到端：客户端乐观写入 → 服务端归属校验与定序 → ACK → 另一设备补发 → 拒绝回滚。
//!
//! 只通过公开接口观察行为：本地消息页、outbox 状态、stream cursor 与事件应用结果，
//! 不直接查表——验证的是 [`rein_client_core::ConversationService`] 的契约。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_client_core::{ClientError, ConversationService, KIND_MESSAGE_CREATED, MAX_MESSAGE_CHARS};
use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::RUN_DELTA;
use rein_protocol::{
    Ack, AckStatus, ErrorCode, EventEnvelope, EventKind, PROTOCOL_VERSION, ServerError,
};
use rein_server_core::{
    CommandContext, CommandService, PolicyViolation, ServerError as CoreServerError, Submission,
};
use rein_server_sync::{InMemoryBackend, ReplayOutcome};
use rein_storage::repo::{CursorStore, MessageRole, OutboxStore, PendingOp, PendingOpState};
use rein_storage_sqlite::SqliteStore;

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const NOW_MS: i64 = 1_796_340_000_000;

fn at(offset_ms: i64) -> Timestamp {
    Timestamp::from_millis(NOW_MS + offset_ms)
}

fn migrated_store() -> SqliteStore {
    let store = SqliteStore::open_in_memory().expect("内存库");
    store.migrate().expect("迁移");
    store
}

type Command = CommandService<InMemoryBackend>;

/// 服务端：登记会话归属后再构造命令服务（未登记一律 `AccountMismatch`）。
fn backend(owner: AccountId, conversation: ConversationId) -> Command {
    let mut backend = InMemoryBackend::new();
    backend
        .register_conversation(owner, conversation)
        .expect("登记会话归属");
    CommandService::new(backend)
}

/// 把 outbox 记录还原成线上命令帧（生产里这一步在连接层完成）。
fn submission_from(op: &PendingOp) -> Submission {
    Submission {
        op_id: op.op_id,
        stream_id: op.stream_id.clone(),
        kind: op.kind.clone(),
        expected_revision: op.expected_revision,
        correlation_id: op.correlation_id.clone(),
        payload: op.payload.clone(),
    }
}

fn context(account: AccountId, device: DeviceId, now: Timestamp) -> CommandContext {
    CommandContext {
        account_id: account,
        device_id: device,
        received_at: now,
    }
}

/// 构造一条最小的消息 ACK，测试按需覆盖字段。
fn ack_for(op_id: OpId, conversation: ConversationId, status: AckStatus) -> Ack {
    Ack {
        v: PROTOCOL_VERSION,
        op_id,
        status,
        server_ts: at(1_000),
        stream_id: Some(StreamId::conversation(conversation)),
        seq: None,
        revision: None,
        event: None,
        error: None,
    }
}

/// 构造一条 `message.created` 权威事件（线上载荷形状）。
fn message_event(
    account: AccountId,
    conversation: ConversationId,
    seq: u64,
    message_id: rein_domain::ids::MessageId,
    role: &str,
    text: &str,
    created_at: Timestamp,
) -> EventEnvelope {
    EventEnvelope::new(
        account,
        StreamId::conversation(conversation),
        seq,
        EventKind::parse(KIND_MESSAGE_CREATED).expect("合法种类"),
        at(1_000),
        serde_json::json!({
            "message_id": message_id.to_string(),
            "conversation_id": conversation.to_string(),
            "role": role,
            "text": text,
            "created_at": created_at.as_millis(),
        }),
    )
}

#[test]
fn owner_message_is_accepted_and_replaces_optimistic_row() {
    let account = AccountId::new();
    let device_a = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut server = backend(account, conversation);
    let mut conv_a = ConversationService::new(migrated_store(), account, device_a);

    // 本地乐观写入：seq = 0 表示尚未确认，用户立刻能看到自己的消息。
    let change = conv_a
        .send_message(conversation, "明天见", at(0))
        .expect("发送");
    assert_eq!(change.message.seq, 0);
    assert_eq!(change.message.role, MessageRole::User);
    assert_eq!(change.message.text, "明天见");
    assert_eq!(change.op.kind, KIND_MESSAGE_CREATED);
    assert_eq!(change.op.stream_id, stream);
    assert_eq!(
        change.op.expected_revision, None,
        "消息不看文档 revision：追加事实不存在版本基准"
    );
    assert_eq!(change.op.correlation_id, None);
    assert_eq!(
        change.op.payload["message_id"],
        serde_json::Value::String(change.message.message_id.to_string())
    );
    assert_eq!(
        change.op.payload["created_at"],
        serde_json::Value::from(NOW_MS)
    );
    // ACK 之前：乐观消息必须已经能从首页读到（seq = 0），否则用户刚发的消息会消失。
    let optimistic = conv_a.messages(conversation, 0, 10).unwrap();
    assert_eq!(optimistic.len(), 1);
    assert_eq!(optimistic[0].message_id, change.message.message_id);
    assert_eq!(optimistic[0].seq, 0);
    assert_eq!(conv_a.pending().unwrap().len(), 1);

    // 服务端：归属校验通过、分配 seq=1 并内嵌权威事件。
    let ack = server
        .submit(
            &context(account, device_a, at(10)),
            submission_from(&change.op),
        )
        .expect("提交");
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1));
    let event = ack.event.clone().expect("ACK 必须内嵌权威事件");
    assert_eq!(event.kind.as_str(), KIND_MESSAGE_CREATED);
    assert_eq!(event.stream_id, stream);

    // 应用 ACK：同一 message_id 被真实 seq 覆盖，outbox 清空。
    conv_a.acknowledge(&ack).expect("ACK");
    assert!(conv_a.pending().unwrap().is_empty());
    let settled = conv_a
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Accepted);
    let page = conv_a.messages(conversation, 0, 10).unwrap();
    assert_eq!(page.len(), 1, "同一 message_id 只能有一行");
    assert_eq!(page[0].message_id, change.message.message_id);
    assert_eq!(page[0].seq, 1, "权威事件以真实 seq 覆盖乐观行");
    assert_eq!(page[0].text, "明天见");
    assert_eq!(
        conv_a.store().cursor(account, &stream).unwrap(),
        Some(1),
        "cursor 只由权威事件推进"
    );
}

#[test]
fn second_device_replays_same_message_from_zero() {
    let account = AccountId::new();
    let device_a = DeviceId::new();
    let device_b = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut server = backend(account, conversation);
    let mut conv_a = ConversationService::new(migrated_store(), account, device_a);

    let change = conv_a
        .send_message(conversation, "明天见", at(0))
        .expect("发送");
    let ack = server
        .submit(
            &context(account, device_a, at(10)),
            submission_from(&change.op),
        )
        .expect("提交");
    conv_a.acknowledge(&ack).expect("ACK");

    // 设备 B：从 0 补发拿到同一条消息。
    let mut conv_b = ConversationService::new(migrated_store(), account, device_b);
    let ReplayOutcome::Events { events, cursor, .. } = server
        .ports()
        .replay(account, &stream, 0, 10)
        .expect("补发")
    else {
        panic!("首次补发应返回事件而不是快照要求");
    };
    assert_eq!(cursor, 1);
    assert_eq!(events.len(), 1);
    for event in &events {
        conv_b.apply_authoritative(event).expect("应用事件");
    }

    let page = conv_b.messages(conversation, 0, 10).unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].message_id, change.message.message_id);
    assert_eq!(page[0].text, change.message.text);
    assert_eq!(page[0].role, MessageRole::User);
    assert_eq!(page[0].seq, 1, "B 拿到的必须是权威 seq 而不是本地占位");
    assert_eq!(
        conv_b.store().cursor(account, &stream).unwrap(),
        Some(1),
        "B 应用后 cursor 追平服务端"
    );
    assert_eq!(
        page,
        conv_a.messages(conversation, 0, 10).unwrap(),
        "两端的消息页必须逐字段一致"
    );
}

#[test]
fn non_owner_message_is_account_mismatch_and_stays_pending() {
    let owner = AccountId::new();
    let intruder = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut server = backend(owner, conversation);
    let mut conv = ConversationService::new(migrated_store(), intruder, device);

    // 攻击者在自己的本地库里“发送”成功（本地无法判断归属），服务端必须拒绝。
    let change = conv
        .send_message(conversation, "偷偷写入", at(0))
        .expect("本地发送");

    let error = server
        .submit(
            &context(intruder, device, at(10)),
            submission_from(&change.op),
        )
        .expect_err("非所有者必须被拒绝");
    assert!(
        matches!(error, CoreServerError::AccountMismatch),
        "期望 AccountMismatch，实际 {error:?}"
    );

    // 客户端不能因为提交失败就把 pending 标成已接受：消息从未被服务端提交。
    let pending = conv.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].state, PendingOpState::Pending);
    let settled = conv
        .store()
        .pending_op(intruder, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Pending);

    // 服务端零事件：拒绝发生在分配 seq 之前。
    assert_eq!(server.ports().last_seq(owner, &stream), 0);
    assert_eq!(server.ports().last_seq(intruder, &stream), 0);
    let ReplayOutcome::Events { events, .. } =
        server.ports().replay(owner, &stream, 0, 10).expect("补发")
    else {
        panic!("未建立的流应返回空事件");
    };
    assert!(events.is_empty(), "服务端不得留下任何消息事件");
}

#[test]
fn unregistered_conversation_is_account_mismatch() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    // 故意不调用 register_conversation。
    let mut server = CommandService::new(InMemoryBackend::new());
    let mut conv = ConversationService::new(migrated_store(), account, device);

    let change = conv
        .send_message(conversation, "你好", at(0))
        .expect("本地发送");
    let error = server
        .submit(
            &context(account, device, at(10)),
            submission_from(&change.op),
        )
        .expect_err("未登记会话必须被拒绝");
    assert!(
        matches!(error, CoreServerError::AccountMismatch),
        "“不存在”与“不属于你”必须不可区分，实际 {error:?}"
    );
    assert_eq!(server.ports().last_seq(account, &stream), 0);
    assert_eq!(
        conv.pending().unwrap().len(),
        1,
        "待发记录保留，等待用户处理"
    );
}

#[test]
fn empty_and_oversized_messages_are_rejected_without_outbox() {
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let mut conv = ConversationService::new(migrated_store(), account, DeviceId::new());

    // 只含空白：trim 之后为空，不能写本地也不能进 outbox。
    assert!(matches!(
        conv.send_message(conversation, "   \n\t", at(0)),
        Err(ClientError::Protocol("消息不能为空"))
    ));

    let too_long = "字".repeat(MAX_MESSAGE_CHARS + 1);
    assert!(matches!(
        conv.send_message(conversation, &too_long, at(1)),
        Err(ClientError::Protocol(_))
    ));
    assert!(conv.pending().unwrap().is_empty());
    assert!(conv.messages(conversation, 0, 10).unwrap().is_empty());

    // 正好等于上限是合法的（按字符数而不是字节数：8000 个汉字必须通过）。
    let at_limit = "字".repeat(MAX_MESSAGE_CHARS);
    let change = conv
        .send_message(conversation, &at_limit, at(2))
        .expect("上限内");
    assert_eq!(change.message.text.chars().count(), MAX_MESSAGE_CHARS);
    assert_eq!(conv.pending().unwrap().len(), 1);
}

#[test]
fn run_delta_on_conversation_stream_is_stream_kind_mismatch() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut server = backend(account, conversation);

    let submission = Submission {
        op_id: OpId::new(),
        stream_id: stream.clone(),
        kind: RUN_DELTA.to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload: serde_json::json!({ "text": "增量", "run_id": "run_x" }),
    };
    let error = server
        .submit(&context(account, device, at(0)), submission)
        .expect_err("conv: 流只允许 message.created");
    match error {
        CoreServerError::Policy(PolicyViolation::StreamKindMismatch) => {}
        other => panic!("期望 StreamKindMismatch，实际 {other:?}"),
    }
    assert_eq!(
        server.ports().last_seq(account, &stream),
        0,
        "策略拒绝必须发生在分配 seq 之前"
    );
}

#[test]
fn rejected_ack_discards_optimistic_message_and_keeps_cursor() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut conv = ConversationService::new(migrated_store(), account, device);

    let change = conv
        .send_message(conversation, "这条会失败", at(0))
        .expect("发送");
    let mut ack = ack_for(change.op.op_id, conversation, AckStatus::Rejected);
    ack.error = Some(ServerError::new(ErrorCode::PermissionDenied, "发送被拒绝"));

    // 拒绝之前：这条乐观消息是可见的，删除才可被观测（否则断言“消失”没有意义）。
    let visible = conv.messages(conversation, 0, 10).unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].seq, 0);

    assert_eq!(conv.acknowledge(&ack).unwrap(), None);
    // 服务端从未提交：本地乐观消息必须消失，队列清空，cursor 不动。
    assert!(conv.messages(conversation, 0, 10).unwrap().is_empty());
    assert!(conv.pending().unwrap().is_empty());
    let settled = conv
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
    assert_eq!(settled.last_error.as_deref(), Some("发送被拒绝"));
    assert_eq!(conv.store().cursor(account, &stream).unwrap(), None);

    // ACK 重放：不得报错，也不得“复活”消息。
    assert_eq!(conv.acknowledge(&ack).unwrap(), None);
    assert!(conv.messages(conversation, 0, 10).unwrap().is_empty());
    assert_eq!(conv.store().cursor(account, &stream).unwrap(), None);
}

#[test]
fn rejected_ack_ignores_embedded_event_but_still_discards_message() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut conv = ConversationService::new(migrated_store(), account, device);

    let change = conv
        .send_message(conversation, "这条会失败", at(0))
        .expect("发送");
    // 服务端实现异常：拒绝回执却带了内嵌事件（形状与乐观消息完全一致）。
    let embedded = message_event(
        account,
        conversation,
        1,
        change.message.message_id,
        "user",
        "这条会失败",
        at(0),
    );
    let mut ack = ack_for(change.op.op_id, conversation, AckStatus::Rejected);
    ack.seq = Some(1);
    ack.event = Some(embedded);

    assert_eq!(conv.acknowledge(&ack).unwrap(), None);
    // 内嵌事件被忽略：cursor 仍为 None（若先 apply，就会变成 Some(1) 并留下永久空洞）。
    assert_eq!(conv.store().cursor(account, &stream).unwrap(), None);
    // 消息确实就是本命令的乐观结果，因此仍按“服务端从未提交”撤销。
    assert!(conv.messages(conversation, 0, 10).unwrap().is_empty());
    let settled = conv
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
}

#[test]
fn rejected_ack_keeps_message_already_confirmed_by_another_device() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let mut conv = ConversationService::new(migrated_store(), account, device);

    let change = conv
        .send_message(conversation, "已被另一台设备确认", at(0))
        .expect("发送");
    // 另一台设备的权威事件用同一个 message_id 覆盖了乐观行：role/text/created_at 全等，
    // 只有 seq 从 0 变成 1——这正是“按 id 删除”会误伤的情形。
    let authoritative = message_event(
        account,
        conversation,
        1,
        change.message.message_id,
        "user",
        "已被另一台设备确认",
        at(0),
    );
    conv.apply_authoritative(&authoritative)
        .expect("应用权威事件");
    assert_eq!(conv.store().cursor(account, &stream).unwrap(), Some(1));

    let rejected = ack_for(change.op.op_id, conversation, AckStatus::Rejected);
    assert_eq!(conv.acknowledge(&rejected).unwrap(), None);

    let page = conv.messages(conversation, 0, 10).unwrap();
    assert_eq!(page.len(), 1, "已确认的消息不得被拒绝回执删除");
    assert_eq!(page[0].message_id, change.message.message_id);
    assert_eq!(page[0].seq, 1);
    assert_eq!(page[0].text, "已被另一台设备确认");
    assert_eq!(
        conv.store().cursor(account, &stream).unwrap(),
        Some(1),
        "撤销不触碰 cursor"
    );
    let settled = conv
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
}

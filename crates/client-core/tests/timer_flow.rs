//! 番茄钟写路径与权威事件应用的集成测试（规范 3.4 / 4.6）。
//!
//! 只通过公开接口观察行为：本地文档、outbox 队列、stream cursor 与事件应用结果，不直接
//! 查表——验证的是 [`rein_client_core::TimerService`] 的契约，而不是某条 SQL。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_client_core::{ClientError, KIND_TIMER_CHANGED, TimerService};
use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::timer::{TimerConfig, TimerDoc, TimerMode, TimerStatus};
use rein_protocol::event::{AGENDA_ITEM_UPSERTED, TIMER_CHANGED};
use rein_protocol::{
    Ack, AckStatus, ErrorCode, EventEnvelope, EventKind, PROTOCOL_VERSION, ServerError,
};
use rein_storage::repo::{ApplyOutcome, CursorStore, OutboxStore, PendingOpState};
use rein_storage_sqlite::SqliteStore;

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const NOW_MS: i64 = 1_796_340_000_000;
const MINUTE_MS: i64 = 60_000;
const FOCUS_MS: i64 = 25 * MINUTE_MS;

type Service = TimerService<SqliteStore>;

fn new_service() -> (Service, AccountId, DeviceId) {
    let store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    let account = AccountId::new();
    let device = DeviceId::new();
    (TimerService::new(store, account, device), account, device)
}

fn now(offset_ms: i64) -> Timestamp {
    Timestamp::from_millis(NOW_MS + offset_ms)
}

/// 构造一条 `timer.changed` 事件。`doc.doc_id` 固定为 `timer:main`。
fn timer_event(account_id: AccountId, seq: u64, doc: &TimerDoc) -> EventEnvelope {
    EventEnvelope::new(
        account_id,
        StreamId::timer(),
        seq,
        EventKind::parse(TIMER_CHANGED).unwrap(),
        now(1_000),
        serde_json::to_value(doc).unwrap(),
    )
}

/// 构造一条最小的 ACK，测试按需覆盖字段。
fn ack_for(op_id: OpId, status: AckStatus) -> Ack {
    Ack {
        v: PROTOCOL_VERSION,
        op_id,
        status,
        server_ts: now(1_000),
        stream_id: Some(StreamId::timer()),
        seq: None,
        revision: None,
        event: None,
        error: None,
    }
}

#[test]
fn start_persists_doc_and_outbox_in_one_step() {
    let (mut service, account, device) = new_service();
    // 首次启动：本地没有任何文档，服务必须自己用 TimerDoc::new 初始化。
    assert_eq!(service.doc().unwrap(), None);

    let change = service.start(now(0)).unwrap();
    assert_eq!(change.doc.status, TimerStatus::Running);
    assert_eq!(change.doc.mode, TimerMode::Focus);
    assert_eq!(change.doc.doc_id, StreamId::timer());
    assert_eq!(change.doc.revision, 1);
    assert_eq!(change.doc.updated_by, device);
    assert_eq!(
        change.doc.ends_at_server_ms.unwrap().as_millis(),
        NOW_MS + FOCUS_MS
    );

    // 乐观文档落库，且服务对外暴露的是同一份快照。
    assert_eq!(service.doc().unwrap(), Some(change.doc.clone()));

    // outbox 记录：生产写路径必须使用事件种类，存储层才能在同一白名单里处理回放事件。
    assert_eq!(change.op.kind, KIND_TIMER_CHANGED);
    assert_eq!(change.op.kind, TIMER_CHANGED);
    assert_eq!(change.op.stream_id, StreamId::timer());
    assert_eq!(change.op.account_id, account);
    assert_eq!(change.op.state, PendingOpState::Pending);
    // 同一 op_id 必须对应同一请求体：载荷是操作后的完整快照。
    assert_eq!(
        change.op.payload,
        serde_json::to_value(&change.doc).unwrap()
    );

    let pending = service.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].op_id, change.op.op_id);

    // 第二条命令产生新的 OpId，绝不复用上一条。
    let paused = service.pause(now(MINUTE_MS)).unwrap();
    assert_ne!(paused.op.op_id, change.op.op_id);
    assert_eq!(service.pending().unwrap().len(), 2);
}

#[test]
fn invalid_transition_is_rejected_before_touching_local_state() {
    let (mut service, _account, _device) = new_service();

    // 空闲时 Pause / Resume 都是非法迁移：领域校验失败，不写文档也不入队。
    let error = service.pause(now(0)).unwrap_err();
    assert!(matches!(error, ClientError::Domain(_)), "{error:?}");
    let error = service.resume(now(0)).unwrap_err();
    assert!(matches!(error, ClientError::Domain(_)), "{error:?}");

    assert_eq!(service.doc().unwrap(), None);
    assert!(service.pending().unwrap().is_empty());

    // 配置非法同样在写入之前被拦住。
    let error = service
        .update_config(
            TimerConfig {
                focus_ms: 0,
                ..TimerConfig::default()
            },
            now(0),
        )
        .unwrap_err();
    assert!(matches!(error, ClientError::Domain(_)), "{error:?}");
    assert_eq!(service.doc().unwrap(), None);
    assert!(service.pending().unwrap().is_empty());
}

#[test]
fn pause_and_resume_only_move_the_anchor() {
    let (mut service, _account, _device) = new_service();
    service.start(now(0)).unwrap();

    let paused = service.pause(now(MINUTE_MS)).unwrap();
    assert_eq!(paused.doc.status, TimerStatus::Paused);
    // 暂停时冻结剩余时间并清空锚点：运行中不允许再按锚点算。
    assert_eq!(paused.doc.remaining_ms_on_pause, Some(FOCUS_MS - MINUTE_MS));
    assert_eq!(paused.doc.ends_at_server_ms, None);
    assert_eq!(
        paused.doc.remaining_ms(now(10 * MINUTE_MS)),
        Some(FOCUS_MS - MINUTE_MS)
    );

    // 恢复：按冻结值重算 ends_at_server_ms，暂停时长不会计入专注时间。
    let resumed = service.resume(now(5 * MINUTE_MS)).unwrap();
    assert_eq!(resumed.doc.status, TimerStatus::Running);
    assert_eq!(resumed.doc.remaining_ms_on_pause, None);
    assert_eq!(
        resumed.doc.remaining_ms(now(5 * MINUTE_MS)),
        Some(FOCUS_MS - MINUTE_MS)
    );
    assert_eq!(resumed.doc.revision, 3);
}

#[test]
fn skip_advances_cycle_index_and_reaches_long_break() {
    let (mut service, _account, _device) = new_service();
    // 两个专注后进长休：验证 Skip 走的是领域层的“先加计数再取模”判定。
    let change = service
        .update_config(
            TimerConfig {
                cycles_before_long_break: 2,
                ..TimerConfig::default()
            },
            now(0),
        )
        .unwrap();
    assert_eq!(change.doc.cycle_index, 0);
    service.start(now(0)).unwrap();

    let short = service.skip(now(0)).unwrap();
    assert_eq!(short.doc.mode, TimerMode::ShortBreak);
    assert_eq!(short.doc.cycle_index, 1);

    let focus = service.skip(now(0)).unwrap();
    assert_eq!(focus.doc.mode, TimerMode::Focus);
    // 从休息回到专注时计数保持不变，否则永远进不了长休。
    assert_eq!(focus.doc.cycle_index, 1);

    let long = service.skip(now(0)).unwrap();
    assert_eq!(long.doc.mode, TimerMode::LongBreak);
    assert_eq!(long.doc.cycle_index, 2);
    assert_eq!(long.doc.status, TimerStatus::Running);

    // 每条 Skip 都产生独立的待同步命令。
    assert_eq!(service.pending().unwrap().len(), 5);
}

#[test]
fn update_config_while_running_keeps_current_anchor() {
    let (mut service, _account, _device) = new_service();
    let started = service.start(now(0)).unwrap();
    let ends = started.doc.ends_at_server_ms;

    let configured = service
        .update_config(
            TimerConfig {
                focus_ms: 50 * MINUTE_MS,
                ..TimerConfig::default()
            },
            now(MINUTE_MS),
        )
        .unwrap();
    // 运行中改配置只影响下一阶段：当前锚点不被悄悄改写。
    assert_eq!(configured.doc.config.focus_ms, 50 * MINUTE_MS);
    assert_eq!(configured.doc.ends_at_server_ms, ends);
    assert_eq!(configured.doc.revision, 2);

    // 下一阶段使用新时长。
    let next = service.skip(now(MINUTE_MS)).unwrap();
    assert_eq!(next.doc.mode, TimerMode::ShortBreak);
    assert_eq!(
        next.doc.ends_at_server_ms.unwrap().as_millis(),
        NOW_MS + MINUTE_MS + TimerConfig::default().short_break_ms
    );
}

#[test]
fn accepted_ack_applies_authoritative_snapshot() {
    let (mut service, account, device) = new_service();
    let change = service.start(now(0)).unwrap();

    // 服务端按收到命令的时间重算锚点，并以更大的 revision 回写。
    let mut authoritative = TimerDoc::new(device);
    authoritative.revision = 7;
    authoritative.status = TimerStatus::Running;
    authoritative.mode = TimerMode::Focus;
    authoritative.started_at_server_ms = Some(now(2_000));
    authoritative.ends_at_server_ms = Some(now(2_000 + FOCUS_MS));
    let stream = StreamId::timer();

    let mut ack = ack_for(change.op.op_id, AckStatus::Accepted);
    ack.seq = Some(1);
    ack.revision = Some(7);
    ack.event = Some(timer_event(account, 1, &authoritative));

    // 发送者不能只把 pending 标成功就跳到较大 seq，必须走统一的序号应用逻辑。
    assert_eq!(
        service.acknowledge(&ack).unwrap(),
        Some(ApplyOutcome::Applied { cursor: 1 })
    );
    // 乐观 revision 1 被权威 revision 7 覆盖，锚点也换成服务端时间。
    assert_eq!(service.doc().unwrap(), Some(authoritative));
    assert_eq!(service.store().cursor(account, &stream).unwrap(), Some(1));
    assert!(service.pending().unwrap().is_empty());
    let settled = service
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Accepted);
}

#[test]
fn duplicate_ack_is_idempotent() {
    let (mut service, account, device) = new_service();
    let change = service.start(now(0)).unwrap();

    let mut authoritative = TimerDoc::new(device);
    authoritative.revision = 2;
    authoritative.status = TimerStatus::Running;
    authoritative.ends_at_server_ms = Some(now(FOCUS_MS));

    let mut ack = ack_for(change.op.op_id, AckStatus::Duplicate);
    ack.seq = Some(1);
    ack.event = Some(timer_event(account, 1, &authoritative));

    // 服务端幂等命中：ACK 携带首次事件的权威快照。
    assert_eq!(
        service.acknowledge(&ack).unwrap(),
        Some(ApplyOutcome::Applied { cursor: 1 })
    );
    assert_eq!(service.doc().unwrap(), Some(authoritative.clone()));

    // 同一 ACK 重放：事件变 Duplicate，outbox 状态推进仍然幂等。
    assert_eq!(
        service.acknowledge(&ack).unwrap(),
        Some(ApplyOutcome::Duplicate { cursor: 1 })
    );
    assert_eq!(service.doc().unwrap(), Some(authoritative));
    assert_eq!(
        service.store().cursor(account, &StreamId::timer()).unwrap(),
        Some(1)
    );
    assert!(service.pending().unwrap().is_empty());
}

#[test]
fn rejected_ack_rolls_back_optimistic_doc() {
    let (mut service, account, _device) = new_service();
    let change = service.start(now(0)).unwrap();
    assert!(service.doc().unwrap().is_some());

    let mut ack = ack_for(change.op.op_id, AckStatus::Rejected);
    ack.error = Some(ServerError::new(
        ErrorCode::RevisionConflict,
        "revision 已过期",
    ));

    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    // 被拒绝的命令从未在服务端提交：本地乐观文档必须撤销，队列也必须清空。
    assert_eq!(service.doc().unwrap(), None);
    assert!(service.pending().unwrap().is_empty());
    let settled = service
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
    assert_eq!(settled.last_error.as_deref(), Some("revision 已过期"));

    // ACK 重放：文档已删除，重复处理不得报错，也不得“复活”文档。
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    assert_eq!(service.doc().unwrap(), None);

    // 撤销后可以重新开始，新命令从空闲文档重新计数。
    let restarted = service.start(now(MINUTE_MS)).unwrap();
    assert_eq!(restarted.doc.revision, 1);
    assert_eq!(restarted.doc.cycle_index, 0);
}

#[test]
fn rejected_ack_does_not_delete_authoritative_snapshot_with_same_revision() {
    let (mut service, account, device) = new_service();
    let other_device = DeviceId::new();

    // 两台设备从同一基线 revision 1 出发：跨设备的 revision 必然碰撞。
    let mut base = TimerDoc::new(other_device);
    base.revision = 1;
    base.status = TimerStatus::Idle;
    assert_eq!(
        service
            .apply_authoritative(&timer_event(account, 1, &base))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // A 按 start：乐观 revision 2 入队，作者是本机。
    let change = service.start(now(0)).unwrap();
    assert_eq!(change.doc.revision, 2);
    assert_eq!(change.doc.updated_by, device);

    // B 也按 start 并被服务端接受（seq 2）：同样是 revision 2，但作者与内容都不同。
    let mut from_b = TimerDoc::new(other_device);
    from_b.revision = 2;
    from_b.status = TimerStatus::Paused;
    from_b.mode = TimerMode::LongBreak;
    from_b.cycle_index = 3;
    from_b.remaining_ms_on_pause = Some(7_000);
    assert_eq!(
        service
            .apply_authoritative(&timer_event(account, 2, &from_b))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 2 }
    );
    assert_eq!(service.doc().unwrap(), Some(from_b.clone()));

    // A 的命令被拒绝：revision 相等绝不能作为“本地仍是本命令乐观结果”的证据。
    let mut ack = ack_for(change.op.op_id, AckStatus::Rejected);
    ack.error = Some(ServerError::new(
        ErrorCode::RevisionConflict,
        "revision 已过期",
    ));
    assert_eq!(service.acknowledge(&ack).unwrap(), None);

    // B 的权威快照必须保留，cursor 也不能因为撤销而回退或前进。
    assert_eq!(
        service.doc().unwrap(),
        Some(from_b),
        "B 的权威快照不得被 A 的拒绝回执删除"
    );
    assert_eq!(
        service.store().cursor(account, &StreamId::timer()).unwrap(),
        Some(2)
    );
    let settled = service
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
}

#[test]
fn rejected_ack_ignores_embedded_event() {
    let (mut service, account, _device) = new_service();
    let change = service.start(now(0)).unwrap();

    // 拒绝回执本不应携带事件；携带说明服务端实现异常，事件内容不可信。
    let mut embedded = TimerDoc::new(DeviceId::new());
    embedded.revision = 9;
    embedded.status = TimerStatus::Running;

    let mut ack = ack_for(change.op.op_id, AckStatus::Rejected);
    ack.seq = Some(1);
    ack.event = Some(timer_event(account, 1, &embedded));
    ack.error = Some(ServerError::new(
        ErrorCode::RevisionConflict,
        "revision 已过期",
    ));

    // 内嵌事件被忽略：不应用、不推进 cursor，绝不能“先落权威快照再把它删掉”。
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    assert_eq!(
        service.store().cursor(account, &StreamId::timer()).unwrap(),
        None
    );
    // 本地文档确实就是本命令的乐观结果，因此仍按“服务端从未提交”撤销。
    assert_eq!(service.doc().unwrap(), None);
    let settled = service
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
}

#[test]
fn rejected_ack_deletes_only_exact_optimistic_doc() {
    let (mut service, account, _device) = new_service();
    let started = service.start(now(0)).unwrap();
    let paused = service.pause(now(MINUTE_MS)).unwrap();

    // 当前文档是 pause 的乐观结果（revision 2）；start 的记录更旧、内容不同，
    // 它的拒绝回执不得误删当前快照。
    let stale = ack_for(started.op.op_id, AckStatus::Rejected);
    assert_eq!(service.acknowledge(&stale).unwrap(), None);
    assert_eq!(service.doc().unwrap(), Some(paused.doc.clone()));

    // 当前文档与 pause 载荷逐字段相同：这才是本命令的乐观结果，撤销是安全的。
    let exact = ack_for(paused.op.op_id, AckStatus::Rejected);
    assert_eq!(service.acknowledge(&exact).unwrap(), None);
    assert_eq!(service.doc().unwrap(), None);
    assert!(service.pending().unwrap().is_empty());
    let settled = service
        .store()
        .pending_op(account, paused.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
    assert_eq!(settled.last_error.as_deref(), None);
}

#[test]
fn rejected_ack_is_idempotent() {
    let (mut service, account, _device) = new_service();
    let change = service.start(now(0)).unwrap();

    let mut ack = ack_for(change.op.op_id, AckStatus::Rejected);
    ack.error = Some(ServerError::new(
        ErrorCode::RevisionConflict,
        "revision 已过期",
    ));
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    assert_eq!(service.doc().unwrap(), None);

    // 同一拒绝回执重放：文档已撤销、outbox 已是 Rejected，第二次只记日志，
    // 不报错、不误删（此时本地无文档，撤销分支直接跳过）。
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    assert_eq!(service.doc().unwrap(), None);
    assert!(service.pending().unwrap().is_empty());
    let settled = service
        .store()
        .pending_op(account, change.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
    assert_eq!(settled.last_error.as_deref(), Some("revision 已过期"));

    // 撤销后仍可重新开始，不影响后续命令。
    let restarted = service.start(now(MINUTE_MS)).unwrap();
    assert_eq!(restarted.doc.revision, 1);
    assert!(service.doc().unwrap().is_some());
}

#[test]
fn ack_event_account_mismatch_is_rejected_without_writing() {
    let (mut service, account, device) = new_service();
    let change = service.start(now(0)).unwrap();

    let mut foreign = TimerDoc::new(device);
    foreign.revision = 9;
    foreign.status = TimerStatus::Paused;
    let foreign_account = AccountId::new();

    let mut ack = ack_for(change.op.op_id, AckStatus::Accepted);
    ack.seq = Some(1);
    ack.event = Some(timer_event(foreign_account, 1, &foreign));

    let error = service.acknowledge(&ack).unwrap_err();
    assert!(
        matches!(error, ClientError::AccountMismatch { .. }),
        "{error:?}"
    );

    // 账号不一致属于安全事故：不写库、不推进 cursor、不改 outbox 状态。
    assert_eq!(service.doc().unwrap(), Some(change.doc.clone()));
    assert_eq!(
        service.store().cursor(account, &StreamId::timer()).unwrap(),
        None
    );
    let pending = service.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].state, PendingOpState::Pending);
}

#[test]
fn ack_event_with_wrong_kind_or_stream_is_rejected() {
    let (mut service, account, device) = new_service();
    let change = service.start(now(0)).unwrap();

    let mut authoritative = TimerDoc::new(device);
    authoritative.revision = 3;
    let stream = StreamId::timer();

    // 胡 kind：同一存储实现也认识 agenda.*，服务层必须拦住，避免写错投影。
    let mut wrong_kind = timer_event(account, 1, &authoritative);
    wrong_kind.kind = EventKind::parse(AGENDA_ITEM_UPSERTED).unwrap();
    let error = service.apply_authoritative(&wrong_kind).unwrap_err();
    assert!(matches!(error, ClientError::Protocol(_)), "{error:?}");

    // 胡 stream：番茄钟只允许落在 timer:main。
    let mut wrong_stream = timer_event(account, 1, &authoritative);
    wrong_stream.stream_id = StreamId::parse("timer:other").unwrap();
    wrong_stream.channel = wrong_stream.stream_id.clone();
    let error = service.apply_authoritative(&wrong_stream).unwrap_err();
    assert!(matches!(error, ClientError::Protocol(_)), "{error:?}");

    // 两次拒绝都不写库：cursor 未建、文档仍是乐观快照。
    assert_eq!(service.store().cursor(account, &stream).unwrap(), None);
    assert_eq!(service.doc().unwrap(), Some(change.doc));
    assert_eq!(service.pending().unwrap().len(), 1);
}

#[test]
fn gapped_ack_does_not_mark_pending_accepted() {
    let (mut service, account, device) = new_service();
    let change = service.start(now(0)).unwrap();

    let mut first = TimerDoc::new(device);
    first.revision = 1;
    first.status = TimerStatus::Running;
    assert_eq!(
        service
            .apply_authoritative(&timer_event(account, 1, &first))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // 缺少 seq 2：ACK 的 seq 3 不能应用，pending 也不能标记为已接受。
    let mut jumped = TimerDoc::new(device);
    jumped.revision = 5;
    let mut ack = ack_for(change.op.op_id, AckStatus::Accepted);
    ack.seq = Some(3);
    ack.event = Some(timer_event(account, 3, &jumped));

    assert_eq!(
        service.acknowledge(&ack).unwrap(),
        Some(ApplyOutcome::Gap { cursor: 1, got: 3 })
    );
    assert_eq!(service.doc().unwrap(), Some(first));
    assert_eq!(
        service.store().cursor(account, &StreamId::timer()).unwrap(),
        Some(1)
    );
    let pending = service.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].state, PendingOpState::Pending);
}

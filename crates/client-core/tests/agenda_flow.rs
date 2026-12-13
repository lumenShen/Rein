//! 日程写路径与权威事件应用的集成测试（规范 3.4 / 4.4）。
//!
//! 只通过公开接口观察行为：本地投影、outbox 队列、stream cursor 与事件应用结果，
//! 不直接查表——验证的是 [`rein_client_core::AgendaService`] 的契约，而不是某条 SQL。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_client_core::{AgendaService, ClientError, KIND_AGENDA_ITEM_UPSERTED, NewAgendaItem};
use rein_domain::agenda::{AgendaItem, Priority};
use rein_domain::ids::{AccountId, DeviceId, PluginId, StreamId};
use rein_domain::time::{TimeZoneId, Timestamp};
use rein_protocol::event::AGENDA_ITEM_UPSERTED;
use rein_protocol::{
    Ack, AckStatus, ErrorCode, EventEnvelope, EventKind, PROTOCOL_VERSION, ServerError,
};
use rein_storage::{AgendaRepository, ApplyOutcome, CursorStore, OutboxStore, PendingOpState};
use rein_storage_sqlite::SqliteStore;

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const NOW_MS: i64 = 1_796_340_000_000;
const HOUR_MS: i64 = 3_600_000;

type Service = AgendaService<SqliteStore>;

fn new_service() -> (Service, AccountId, DeviceId) {
    let store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    let account = AccountId::new();
    let device = DeviceId::new();
    (AgendaService::new(store, account, device), account, device)
}

fn draft() -> NewAgendaItem {
    NewAgendaItem {
        title: "数据结构".to_owned(),
        start_at_utc: Timestamp::from_millis(NOW_MS),
        end_at_utc: Timestamp::from_millis(NOW_MS + HOUR_MS),
        time_zone: Some(TimeZoneId::parse("Asia/Shanghai").unwrap()),
        all_day: false,
        priority: Priority::High,
        action_route: Some("/timetable/course/42".to_owned()),
        source_plugin: PluginId::parse("rein.timetable").unwrap(),
        source_entity_id: "course-42".to_owned(),
        series_id: None,
        recurrence: None,
        note: Some("带上讲义".to_owned()),
        location: Some("三教 304".to_owned()),
        attachments: Vec::new(),
        check_in: Some(rein_domain::agenda::AgendaCheckIn {
            count: 1,
            need: 3,
            last_completed_at: None,
        }),
        detail: None,
        sync_mode: None,
    }
}

fn upsert_event(
    account_id: AccountId,
    stream_id: &StreamId,
    seq: u64,
    item: &AgendaItem,
) -> EventEnvelope {
    EventEnvelope::new(
        account_id,
        stream_id.clone(),
        seq,
        EventKind::parse(AGENDA_ITEM_UPSERTED).unwrap(),
        Timestamp::from_millis(NOW_MS),
        serde_json::to_value(item).unwrap(),
    )
}

/// 构造一条最小的 ACK，测试按需覆盖字段。
fn ack_for(op_id: rein_domain::ids::OpId, status: AckStatus) -> Ack {
    Ack {
        v: PROTOCOL_VERSION,
        op_id,
        status,
        server_ts: Timestamp::from_millis(NOW_MS + 1_000),
        stream_id: None,
        seq: None,
        revision: None,
        event: None,
        error: None,
    }
}

#[test]
fn create_item_persists_optimistically_and_enqueues_outbox() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();

    // 乐观数据：revision 0 表示本地未确认，不得伪造服务端版本。
    assert_eq!(created.item.account_id, account);
    assert_eq!(created.item.revision, 0);
    assert_eq!(created.op.state, PendingOpState::Pending);
    // 生产写路径必须使用事件种类，存储层才能在同一白名单里处理回放事件。
    assert_eq!(created.op.kind, "agenda.item_upserted");

    let stored = service
        .store()
        .get_agenda_item(account, created.item.id)
        .unwrap();
    assert_eq!(stored, Some(created.item.clone()));

    let pending = service.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].op_id, created.op.op_id);
    assert_eq!(pending[0].account_id, account);
    // 同一 op_id 必须对应同一请求体：outbox 里保存的是乐观投影的完整快照。
    assert_eq!(
        pending[0].payload,
        serde_json::to_value(&created.item).unwrap()
    );
}

#[test]
fn invalid_draft_is_rejected_before_touching_local_state() {
    let (mut service, account, _device) = new_service();
    let mut bad = draft();
    bad.title = "   ".to_owned();

    let error = service
        .create_item(bad, Timestamp::from_millis(NOW_MS))
        .unwrap_err();
    assert!(matches!(error, ClientError::Domain(_)));
    // 校验失败不写投影、也不入队 outbox：非法条目永远不该出现在本地时间轴或待发队列。
    assert!(service.pending().unwrap().is_empty());
    assert!(
        service
            .store()
            .list_agenda_between(
                account,
                Timestamp::from_millis(0),
                Timestamp::from_millis(NOW_MS + HOUR_MS),
            )
            .unwrap()
            .is_empty()
    );
}

#[test]
fn authoritative_event_replaces_optimistic_revision_and_advances_cursor() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    let mut authoritative = created.item.clone();
    authoritative.revision = 5;
    authoritative.title = "数据结构（改期）".to_owned();

    let outcome = service
        .apply_authoritative(&upsert_event(account, &stream, 1, &authoritative))
        .unwrap();
    assert_eq!(outcome, ApplyOutcome::Applied { cursor: 1 });

    let stored = service
        .store()
        .get_agenda_item(account, created.item.id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.revision, 5);
    assert_eq!(stored.title, "数据结构（改期）");
    assert_eq!(service.store().cursor(account, &stream).unwrap(), Some(1));
}

#[test]
fn replayed_event_is_duplicate_and_keeps_cursor() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);
    let envelope = upsert_event(account, &stream, 1, &created.item);

    assert_eq!(
        service.apply_authoritative(&envelope).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    // 至少一次投递语义：同一事件再来一次只做去重确认，不再写业务数据。
    assert_eq!(
        service.apply_authoritative(&envelope).unwrap(),
        ApplyOutcome::Duplicate { cursor: 1 }
    );
    assert_eq!(service.store().cursor(account, &stream).unwrap(), Some(1));
}

#[test]
fn out_of_order_event_reports_gap_without_writing_business_data() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    let mut first = created.item.clone();
    first.revision = 1;
    assert_eq!(
        service
            .apply_authoritative(&upsert_event(account, &stream, 1, &first))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // seq=5 到的太早：暂停该流，cursor 不动，业务数据也不得被后到事件覆盖。
    let mut jumped = created.item.clone();
    jumped.revision = 9;
    jumped.title = "不应生效".to_owned();
    assert_eq!(
        service
            .apply_authoritative(&upsert_event(account, &stream, 5, &jumped))
            .unwrap(),
        ApplyOutcome::Gap { cursor: 1, got: 5 }
    );
    assert_eq!(service.store().cursor(account, &stream).unwrap(), Some(1));
    let stored = service
        .store()
        .get_agenda_item(account, created.item.id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.revision, 1);
    assert_eq!(stored.title, "数据结构");
}

#[test]
fn accepted_ack_marks_pending_accepted_and_leaves_queue() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();

    let mut ack = ack_for(created.op.op_id, AckStatus::Accepted);
    ack.stream_id = Some(StreamId::agenda(account));
    ack.seq = Some(1);

    // ACK 未内嵌权威事件：只更新 outbox 状态，权威事件稍后经扇出到达。
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    // `pending_ops` 只返回 pending/sending，Accepted 后队列必须清空。
    assert!(service.pending().unwrap().is_empty());
    // 原 op_id 重复入队是幂等的，不会把已接受的操作复活成 pending。
    service.store_mut().enqueue_pending(&created.op).unwrap();
    assert!(service.pending().unwrap().is_empty());

    // ACK 重放：pending 记录已离开可见队列，更新状态仍必须幂等成功。
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
}

#[test]
fn rejected_ack_removes_optimistic_item_and_clears_queue() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    assert!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap()
            .is_some()
    );

    let mut ack = ack_for(created.op.op_id, AckStatus::Rejected);
    ack.error = Some(ServerError::new(
        ErrorCode::RevisionConflict,
        "revision 已过期",
    ));

    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    // 被拒绝的写操作从未在服务端提交：本地乐观投影必须消失，队列也必须清空。
    assert_eq!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap(),
        None
    );
    assert!(service.pending().unwrap().is_empty());
    let settled = service
        .store()
        .pending_op(account, created.op.op_id)
        .unwrap()
        .unwrap();
    assert_eq!(settled.state, PendingOpState::Rejected);
    assert_eq!(settled.last_error.as_deref(), Some("revision 已过期"));

    // ACK 重放：条目已删除、状态已终止，重复处理不得报错。
    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    assert_eq!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap(),
        None
    );
}

#[test]
fn ack_with_embedded_event_applies_authoritative_result() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);
    // outbox 与 ACK 事件必须使用同一个生产路径的事件种类。
    assert_eq!(created.op.kind, AGENDA_ITEM_UPSERTED);

    let mut authoritative = created.item.clone();
    authoritative.revision = 2;
    authoritative.title = "数据结构（服务端确认）".to_owned();

    let event = upsert_event(account, &stream, 1, &authoritative);
    assert_eq!(created.op.kind, event.kind.as_str());

    let mut ack = ack_for(created.op.op_id, AckStatus::Accepted);
    ack.stream_id = Some(stream.clone());
    ack.seq = Some(1);
    ack.event = Some(event);

    // 发送者不能只把 pending 标成功就跳到较大 seq，必须走统一的序号应用逻辑。
    assert_eq!(
        service.acknowledge(&ack).unwrap(),
        Some(ApplyOutcome::Applied { cursor: 1 })
    );
    let stored = service
        .store()
        .get_agenda_item(account, created.item.id)
        .unwrap()
        .unwrap();
    // 乐观 revision 0 被权威 revision 覆盖。
    assert_eq!(stored.revision, 2);
    assert_eq!(stored.title, "数据结构（服务端确认）");
    assert!(service.pending().unwrap().is_empty());
    assert_eq!(service.store().cursor(account, &stream).unwrap(), Some(1));
}

#[test]
fn ack_with_gapped_event_does_not_mark_pending_accepted() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    let mut authoritative = created.item.clone();
    authoritative.revision = 3;

    let mut ack = ack_for(created.op.op_id, AckStatus::Accepted);
    ack.stream_id = Some(stream.clone());
    ack.seq = Some(3);
    ack.event = Some(upsert_event(account, &stream, 3, &authoritative));

    // 缺少 seq 1、2：cursor 不前进，pending 也不能标记为已接受。
    assert_eq!(
        service.acknowledge(&ack).unwrap(),
        Some(ApplyOutcome::Gap { cursor: 0, got: 3 })
    );
    let pending = service.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].state, PendingOpState::Pending);
    assert_eq!(service.store().cursor(account, &stream).unwrap(), None);
    // 乐观投影保留，等待补发后由权威事件覆盖。
    assert_eq!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap()
            .unwrap()
            .revision,
        0
    );
}

#[test]
fn unsupported_protocol_version_is_rejected_without_writing() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    let mut event = upsert_event(account, &stream, 1, &created.item);
    // 当前只支持 PROTOCOL_VERSION，下一主版本必须拒绝连接式处理（规范 4.2）。
    event.v = PROTOCOL_VERSION + 1;

    let error = service.apply_authoritative(&event).unwrap_err();
    assert!(matches!(error, ClientError::Protocol(_)), "{error:?}");
    assert_eq!(service.store().cursor(account, &stream).unwrap(), None);
    assert_eq!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap()
            .unwrap()
            .revision,
        0
    );
}

#[test]
fn zero_seq_event_is_rejected_without_writing() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    let mut event = upsert_event(account, &stream, 1, &created.item);
    event.seq = 0;

    let error = service.apply_authoritative(&event).unwrap_err();
    assert!(matches!(error, ClientError::Protocol(_)), "{error:?}");
    // seq=0 不会落库，也不会推进 cursor。
    assert_eq!(service.store().cursor(account, &stream).unwrap(), None);
}

#[test]
fn create_item_outbox_kind_matches_storage_event_kind() {
    let (mut service, _account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();

    // 生产写路径必须直接使用事件种类，否则服务端回放的事件在存储层会被白名单拒绝。
    assert_eq!(created.op.kind, "agenda.item_upserted");
    assert_eq!(created.op.kind, KIND_AGENDA_ITEM_UPSERTED);
    let pending = service.pending().unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].kind, created.op.kind);
}

#[test]
fn conflicting_projection_leaves_no_outbox_entry() {
    let (mut service, _account, _device) = new_service();
    service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();

    // 同一投影键（插件 + 来源实体 + occurrence）第二次创建必然冲突：
    // 投影写入与 outbox 入队必须整体回滚，不能留下永远发不出去的记录。
    let error = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap_err();
    assert!(matches!(error, ClientError::Storage(_)), "{error:?}");
    assert_eq!(service.pending().unwrap().len(), 1);
}

#[test]
fn foreign_account_event_is_rejected_before_any_write() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();

    let other = AccountId::new();
    let other_stream = StreamId::agenda(other);
    let mut foreign = created.item.clone();
    foreign.account_id = other;

    let error = service
        .apply_authoritative(&upsert_event(other, &other_stream, 1, &foreign))
        .unwrap_err();
    assert!(matches!(
        error,
        ClientError::AccountMismatch { expected, got } if expected == account && got == other
    ));
    // 串号事件不得写库：对方流的 cursor 也没有被推进。
    assert_eq!(service.store().cursor(other, &other_stream).unwrap(), None);
    assert_eq!(
        service
            .store()
            .cursor(account, &StreamId::agenda(account))
            .unwrap(),
        None
    );
}

#[test]
fn rejected_ack_ignores_embedded_event_and_keeps_cursor() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    // 服务端在拒绝回执里塞了事件：这是实现异常，不能因此推进 cursor 或落库。
    let mut ack = ack_for(created.op.op_id, AckStatus::Rejected);
    ack.event = Some(upsert_event(account, &stream, 1, &created.item));

    assert_eq!(service.acknowledge(&ack).unwrap(), None);
    assert_eq!(
        service.store().cursor(account, &stream).unwrap(),
        None,
        "拒绝回执不得推进 cursor"
    );
    // 逐字段等价的乐观投影仍应被撤销（它从未被服务端接受）。
    assert_eq!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap(),
        None
    );
}

#[test]
fn rejected_ack_keeps_authoritative_item_overwritten_by_other_device() {
    let (mut service, account, _device) = new_service();
    let created = service
        .create_item(draft(), Timestamp::from_millis(NOW_MS))
        .unwrap();
    let stream = StreamId::agenda(account);

    // 另一台设备对同一个实体先提交成功：本地投影被权威结果覆盖（内容不同）。
    let mut authoritative = created.item.clone();
    authoritative.title = "数据结构（改期）".to_owned();
    authoritative.start_at_utc = Timestamp::from_millis(NOW_MS + HOUR_MS);
    authoritative.end_at_utc = Timestamp::from_millis(NOW_MS + 2 * HOUR_MS);
    authoritative.revision = 7;
    service
        .apply_authoritative(&upsert_event(account, &stream, 1, &authoritative))
        .unwrap();

    // 本设备那条创建随后被拒绝：不能按 id 删除已确认的权威条目。
    let mut ack = ack_for(created.op.op_id, AckStatus::Rejected);
    ack.error = Some(ServerError::new(ErrorCode::RevisionConflict, "已过期"));
    assert_eq!(service.acknowledge(&ack).unwrap(), None);

    assert_eq!(
        service
            .store()
            .get_agenda_item(account, created.item.id)
            .unwrap(),
        Some(authoritative),
        "已被权威事件覆盖的条目必须保留"
    );
    assert_eq!(
        service.store().cursor(account, &stream).unwrap(),
        Some(1),
        "已应用的权威序号不得回退"
    );
}

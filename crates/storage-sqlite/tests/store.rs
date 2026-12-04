//! SQLite 仓储的集成测试：迁移幂等、日程投影、outbox、cursor 与事件应用事务。
//!
//! 测试只通过公开 trait 观察行为，不直接查表：验证的是存储接口契约，
//! 而不是某个 SQL 语句的写法。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{AccountId, DeviceId, EntityId, OpId, PluginId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::{
    AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED, MESSAGE_CREATED, TIMER_CHANGED,
};
use rein_protocol::{EventEnvelope, EventKind};
use rein_storage::error::StorageError;
use rein_storage::repo::{
    AgendaRepository, AppliedOpStore, ApplyOutcome, CursorStore, EventStore, OutboxStore,
    PendingOp, PendingOpState,
};
use rein_storage_sqlite::SqliteStore;

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const BASE: i64 = 1_796_340_000_000;
const MINUTE: i64 = 60_000;

fn store() -> SqliteStore {
    let store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    store
}

/// 每个测试用独立的临时目录，避免并行测试共用同一个库文件。
fn temp_db_path() -> (PathBuf, PathBuf) {
    static NEXT_ID: AtomicU64 = AtomicU64::new(0);
    let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!(
        "rein-storage-sqlite-{}-{unique}",
        std::process::id()
    ));
    let path = root.join("nested").join("rein.sqlite3");
    (root, path)
}

fn agenda_item(
    account_id: AccountId,
    id: EntityId,
    source_entity_id: &str,
    start: i64,
    end: i64,
) -> AgendaItem {
    AgendaItem {
        id,
        account_id,
        source_plugin: PluginId::parse("rein.timetable").unwrap(),
        source_entity_id: source_entity_id.to_owned(),
        series_id: None,
        title: format!("课程 {source_entity_id}"),
        start_at_utc: Timestamp::from_millis(start),
        end_at_utc: Timestamp::from_millis(end),
        time_zone: None,
        all_day: false,
        recurrence: None,
        status: AgendaStatus::Confirmed,
        priority: Priority::Normal,
        action_route: None,
        revision: 1,
    }
}

fn pending_op(
    account_id: AccountId,
    op_id: OpId,
    created_at: i64,
    state: PendingOpState,
) -> PendingOp {
    PendingOp {
        account_id,
        op_id,
        stream_id: StreamId::timer(),
        kind: "timer.start".to_owned(),
        payload: serde_json::json!({ "command": "timer.start" }),
        state,
        created_at: Timestamp::from_millis(created_at),
        retry_count: 0,
        last_error: None,
    }
}

fn envelope(
    account_id: AccountId,
    stream_id: &StreamId,
    seq: u64,
    kind: &str,
    payload: serde_json::Value,
) -> EventEnvelope {
    EventEnvelope::new(
        account_id,
        stream_id.clone(),
        seq,
        EventKind::parse(kind).unwrap(),
        Timestamp::from_millis(BASE + MINUTE),
        payload,
    )
}

#[test]
fn store_is_send_and_sync() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<SqliteStore>();
}

#[test]
fn migrate_is_idempotent_and_reaches_latest_version() {
    let store = SqliteStore::open_in_memory().unwrap();
    assert_eq!(store.schema_version().unwrap(), 0);

    store.migrate().unwrap();
    assert_eq!(store.schema_version().unwrap(), 3);

    store.migrate().unwrap();
    assert_eq!(store.schema_version().unwrap(), 3);
}

#[test]
fn open_creates_parent_directories_and_survives_reopen() {
    let (root, path) = temp_db_path();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);

    {
        let mut store = SqliteStore::open(&path).unwrap();
        assert_eq!(store.path(), Some(path.as_path()));
        store.migrate().unwrap();
        store.set_cursor(account, &stream, 9).unwrap();
    }

    {
        let reopened = SqliteStore::open(&path).unwrap();
        assert_eq!(reopened.schema_version().unwrap(), 3);
        assert_eq!(reopened.cursor(account, &stream).unwrap(), Some(9));
    }

    // Windows 上必须等连接（含 -wal/-shm 文件句柄）关闭后再删目录。
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn rejects_database_created_by_newer_schema() {
    let (root, path) = temp_db_path();
    {
        let store = SqliteStore::open(&path).unwrap();
        store.migrate().unwrap();
    }
    {
        // 模拟“更新版本的程序写过这个库”：迁移只向前，旧程序必须拒绝继续使用。
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.pragma_update(None, "user_version", 99u32).unwrap();
    }
    {
        let store = SqliteStore::open(&path).unwrap();
        assert_eq!(store.schema_version().unwrap(), 99);
        assert!(matches!(store.migrate(), Err(StorageError::Unsupported(_))));
    }

    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn agenda_upsert_get_list_and_delete() {
    let account = AccountId::new();
    let mut store = store();

    // 三条互不重叠的投影，故意乱序写入，验证按 start_at_utc 排序。
    let early = agenda_item(
        account,
        EntityId::new(),
        "course-early",
        BASE,
        BASE + 60 * MINUTE,
    );
    let late = agenda_item(
        account,
        EntityId::new(),
        "course-late",
        BASE + 120 * MINUTE,
        BASE + 180 * MINUTE,
    );
    let middle = agenda_item(
        account,
        EntityId::new(),
        "course-middle",
        BASE + 90 * MINUTE,
        BASE + 150 * MINUTE,
    );
    store.upsert_agenda_item(&late).unwrap();
    store.upsert_agenda_item(&early).unwrap();
    store.upsert_agenda_item(&middle).unwrap();

    assert_eq!(
        store.get_agenda_item(account, early.id).unwrap(),
        Some(early.clone())
    );
    assert_eq!(
        store.get_agenda_item(account, EntityId::new()).unwrap(),
        None
    );

    // 区间裁剪：只返回与 [from, to) 有交集的投影，并跳过未相交的 late。
    let window = store
        .list_agenda_between(
            account,
            Timestamp::from_millis(BASE + 30 * MINUTE),
            Timestamp::from_millis(BASE + 105 * MINUTE),
        )
        .unwrap();
    assert_eq!(window, vec![early.clone(), middle.clone()]);

    // 严格不等式：早场结束时刻正好等于 from 时不返回，晚场开始时刻等于 to 时也不返回。
    let touching = store
        .list_agenda_between(
            account,
            Timestamp::from_millis(BASE + 60 * MINUTE),
            Timestamp::from_millis(BASE + 120 * MINUTE),
        )
        .unwrap();
    assert_eq!(touching, vec![middle.clone()]);

    // 更新同 id：覆盖而不是新增。
    let mut updated = early.clone();
    updated.title = "课程改期".to_owned();
    updated.revision = 2;
    updated.start_at_utc = Timestamp::from_millis(BASE + 10 * MINUTE);
    store.upsert_agenda_item(&updated).unwrap();
    assert_eq!(
        store.get_agenda_item(account, early.id).unwrap(),
        Some(updated)
    );

    assert!(store.delete_agenda_item(account, early.id).unwrap());
    assert_eq!(store.get_agenda_item(account, early.id).unwrap(), None);
    assert!(!store.delete_agenda_item(account, early.id).unwrap());
}

#[test]
fn agenda_projection_key_belongs_to_single_id() {
    let account = AccountId::new();
    let mut store = store();
    let first = agenda_item(
        account,
        EntityId::new(),
        "course-42",
        BASE,
        BASE + 60 * MINUTE,
    );
    store.upsert_agenda_item(&first).unwrap();

    // 同一来源实体 + 同一 occurrence，换了 id：必须报冲突，不能静默覆盖。
    let mut rival = first.clone();
    rival.id = EntityId::new();
    rival.title = "重复投影".to_owned();
    let error = store.upsert_agenda_item(&rival).unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");

    // 原记录保持不变。
    assert_eq!(
        store.get_agenda_item(account, first.id).unwrap(),
        Some(first)
    );
    // 冲突的行没有落库。
    assert_eq!(store.get_agenda_item(account, rival.id).unwrap(), None);
}

#[test]
fn outbox_exposes_only_pending_and_sending() {
    let account = AccountId::new();
    let mut store = store();

    let late = pending_op(
        account,
        OpId::new(),
        BASE + 2 * MINUTE,
        PendingOpState::Pending,
    );
    let early = pending_op(account, OpId::new(), BASE + MINUTE, PendingOpState::Pending);
    let rejected = pending_op(account, OpId::new(), BASE, PendingOpState::Rejected);

    store.enqueue_pending(&late).unwrap();
    store.enqueue_pending(&early).unwrap();
    store.enqueue_pending(&rejected).unwrap();

    // 按 created_at 升序，rejected 不再重发。
    let visible = store.pending_ops(account).unwrap();
    assert_eq!(visible, vec![early.clone(), late.clone()]);

    // 同一 op_id 重复入队保持幂等：保留首次入队的请求体，避免重试时改写 payload。
    let mut duplicate = late.clone();
    duplicate.payload = serde_json::json!({ "command": "timer.reset" });
    store.enqueue_pending(&duplicate).unwrap();
    let visible = store.pending_ops(account).unwrap();
    assert_eq!(visible.len(), 2);
    assert_eq!(visible[1].payload, late.payload);

    store
        .update_pending_state(account, early.op_id, PendingOpState::Accepted, None)
        .unwrap();
    let visible = store.pending_ops(account).unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].op_id, late.op_id);

    // 已离开可见队列的记录仍可按 op_id 读取（ACK 处理需要回溯原始请求体）。
    let settled = store.pending_op(account, early.op_id).unwrap().unwrap();
    assert_eq!(settled.state, PendingOpState::Accepted);
    assert_eq!(settled.payload, early.payload);
    assert_eq!(store.pending_op(account, OpId::new()).unwrap(), None);

    store
        .update_pending_state(
            account,
            late.op_id,
            PendingOpState::Sending,
            Some("timeout"),
        )
        .unwrap();
    let visible = store.pending_ops(account).unwrap();
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].state, PendingOpState::Sending);
    assert_eq!(visible[0].last_error.as_deref(), Some("timeout"));

    let missing = store.update_pending_state(account, OpId::new(), PendingOpState::Accepted, None);
    // ACK 重放/记录已清理：更新不存在的 pending 是幂等成功，不报 NotFound。
    missing.unwrap();
    let visible = store.pending_ops(account).unwrap();
    assert_eq!(visible.len(), 1);
}

#[test]
fn cursor_is_scoped_per_stream_and_account() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let mut store = store();
    let stream = StreamId::agenda(account);

    assert_eq!(store.cursor(account, &stream).unwrap(), None);

    store.set_cursor(account, &stream, 42).unwrap();
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(42));

    // 覆盖写入（重连后用快照重设）不报错。
    store.set_cursor(account, &stream, 7).unwrap();
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(7));

    // 其它账号/流互不影响。
    assert_eq!(store.cursor(other_account, &stream).unwrap(), None);
    assert_eq!(store.cursor(account, &StreamId::timer()).unwrap(), None);
}

#[test]
fn applying_agenda_event_writes_projection_op_and_cursor() {
    let (root, path) = temp_db_path();
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let item = agenda_item(
        account,
        EntityId::new(),
        "course-1",
        BASE,
        BASE + 60 * MINUTE,
    );
    let op_id = OpId::new();
    let device = DeviceId::new();
    let mut event = envelope(
        account,
        &stream,
        1,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&item).unwrap(),
    );
    event.op_id = Some(op_id);
    event.actor_device_id = Some(device);
    // 服务端生成的事件没有来源设备与 op_id，用于验证空串与 seq 占位逻辑。
    // 只使用已实现投影的事件种类（存储层对未知/未实现种类显式失败，不再静默记账）。
    let generated = envelope(
        account,
        &stream,
        2,
        AGENDA_ITEM_DELETED,
        serde_json::json!({ "id": item.id.to_string() }),
    );

    {
        let mut store = SqliteStore::open(&path).unwrap();
        store.migrate().unwrap();
        assert_eq!(
            store.apply_event(&event).unwrap(),
            ApplyOutcome::Applied { cursor: 1 }
        );
        assert_eq!(
            store.get_agenda_item(account, item.id).unwrap(),
            Some(item.clone())
        );
        assert!(store.is_applied(account, op_id).unwrap());
        assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));

        assert_eq!(
            store.apply_event(&generated).unwrap(),
            ApplyOutcome::Applied { cursor: 2 }
        );
        assert_eq!(store.get_agenda_item(account, item.id).unwrap(), None);
        assert_eq!(store.cursor(account, &stream).unwrap(), Some(2));
    }

    // 直接查表确认 applied_ops 落库：有来源设备写设备 ID，无来源写空串。
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        let actor: String = conn
            .query_row(
                "SELECT actor_device_id FROM applied_ops WHERE account_id = ?1 AND op_id = ?2",
                rusqlite::params![account.to_string(), op_id.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(actor, device.to_string());

        let (actor, placeholder): (String, String) = conn
            .query_row(
                "SELECT actor_device_id, op_id FROM applied_ops
                 WHERE account_id = ?1 AND stream_id = ?2 AND seq = 2",
                rusqlite::params![account.to_string(), stream.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(actor, "");
        assert_eq!(placeholder, format!("seq:{stream}:2"));
    }

    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn duplicate_and_gap_events_do_not_touch_state() {
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut store = store();
    let first = agenda_item(
        account,
        EntityId::new(),
        "course-1",
        BASE,
        BASE + 60 * MINUTE,
    );
    let event = envelope(
        account,
        &stream,
        1,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&first).unwrap(),
    );
    assert_eq!(
        store.apply_event(&event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // 重复投递：返回当前 cursor，且不重复写投影。
    let mut duplicate = event.clone();
    duplicate.payload = serde_json::to_value(agenda_item(
        account,
        EntityId::new(),
        "course-1",
        BASE,
        BASE + 60 * MINUTE,
    ))
    .unwrap();
    assert_eq!(
        store.apply_event(&duplicate).unwrap(),
        ApplyOutcome::Duplicate { cursor: 1 }
    );
    assert_eq!(
        store.get_agenda_item(account, first.id).unwrap(),
        Some(first.clone())
    );

    // 序号空洞：不写投影、不推进 cursor。
    let skipped = agenda_item(
        account,
        EntityId::new(),
        "course-3",
        BASE + 120 * MINUTE,
        BASE + 180 * MINUTE,
    );
    let gap = envelope(
        account,
        &stream,
        3,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&skipped).unwrap(),
    );
    assert_eq!(
        store.apply_event(&gap).unwrap(),
        ApplyOutcome::Gap { cursor: 1, got: 3 }
    );
    assert_eq!(store.get_agenda_item(account, skipped.id).unwrap(), None);
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));

    // 补上 seq=2 的删除事件后，seq=3 才能按序应用。
    let delete = envelope(
        account,
        &stream,
        2,
        AGENDA_ITEM_DELETED,
        serde_json::json!({ "id": first.id.to_string() }),
    );
    assert_eq!(
        store.apply_event(&delete).unwrap(),
        ApplyOutcome::Applied { cursor: 2 }
    );
    assert_eq!(store.get_agenda_item(account, first.id).unwrap(), None);
    assert_eq!(
        store.apply_event(&gap).unwrap(),
        ApplyOutcome::Applied { cursor: 3 }
    );
    assert_eq!(
        store.get_agenda_item(account, skipped.id).unwrap(),
        Some(skipped.clone())
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(3));

    // 载荷里的 id 也接受裸 UUID（AgendaItem 的 serde 形状），避免表示差异卡住同步。
    let bare_id_delete = envelope(
        account,
        &stream,
        4,
        AGENDA_ITEM_DELETED,
        serde_json::json!({ "id": skipped.id.as_uuid().to_string() }),
    );
    assert_eq!(
        store.apply_event(&bare_id_delete).unwrap(),
        ApplyOutcome::Applied { cursor: 4 }
    );
    assert_eq!(store.get_agenda_item(account, skipped.id).unwrap(), None);
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(4));
}

#[test]
fn account_mismatch_rolls_back_and_keeps_cursor() {
    let account = AccountId::new();
    let other_account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut store = store();
    let foreign = agenda_item(
        other_account,
        EntityId::new(),
        "course-foreign",
        BASE,
        BASE + 60 * MINUTE,
    );
    let op_id = OpId::new();
    let mut event = envelope(
        account,
        &stream,
        1,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&foreign).unwrap(),
    );
    event.op_id = Some(op_id);

    let error = store.apply_event(&event).unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");

    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert_eq!(
        store.get_agenda_item(other_account, foreign.id).unwrap(),
        None
    );
    assert!(!store.is_applied(account, op_id).unwrap());

    // 回滚后仍可在同一连接上正常按序应用合法事件。
    let ok = agenda_item(
        account,
        EntityId::new(),
        "course-ok",
        BASE,
        BASE + 60 * MINUTE,
    );
    let ok_event = envelope(
        account,
        &stream,
        1,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&ok).unwrap(),
    );
    assert_eq!(
        store.apply_event(&ok_event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
}

#[test]
fn unknown_or_unimplemented_kind_is_rejected_without_cursor_advance() {
    let account = AccountId::new();
    // message.created / timer.changed 是协议已知但本端尚未实现投影的种类；
    // plugin.custom_thing 是完全未知的种类。两者都必须显式失败（规范 4.2）。
    let cases = [
        (
            StreamId::agenda(account),
            MESSAGE_CREATED,
            serde_json::json!({ "text": "hi" }),
        ),
        (
            StreamId::timer(),
            TIMER_CHANGED,
            serde_json::json!({ "state": "running" }),
        ),
        (
            StreamId::timer(),
            "plugin.custom_thing",
            serde_json::json!({}),
        ),
    ];

    for (stream, kind, payload) in cases {
        let mut store = store();
        let event = envelope(account, &stream, 1, kind, payload);
        let error = store.apply_event(&event).unwrap_err();
        assert!(
            matches!(error, StorageError::Unsupported(_)),
            "{kind} 必须被拒绝：{error:?}"
        );
        // 未实现的事件不得静默推进 cursor，否则投影会永久缺失。
        assert_eq!(
            store.cursor(account, &stream).unwrap().unwrap_or(0),
            0,
            "{kind}"
        );
    }
}

#[test]
fn zero_seq_event_is_rejected_without_cursor_advance() {
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut store = store();
    let item = agenda_item(
        account,
        EntityId::new(),
        "course-zero",
        BASE,
        BASE + 60 * MINUTE,
    );
    let event = envelope(
        account,
        &stream,
        0,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&item).unwrap(),
    );

    let error = store.apply_event(&event).unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert_eq!(store.get_agenda_item(account, item.id).unwrap(), None);
}

#[test]
fn same_op_id_on_multiple_events_is_applied() {
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut store = store();
    let op_id = OpId::new();
    let first = agenda_item(
        account,
        EntityId::new(),
        "course-1",
        BASE,
        BASE + 60 * MINUTE,
    );
    let second = agenda_item(
        account,
        EntityId::new(),
        "course-2",
        BASE + 120 * MINUTE,
        BASE + 180 * MINUTE,
    );
    let mut first_event = envelope(
        account,
        &stream,
        1,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&first).unwrap(),
    );
    first_event.op_id = Some(op_id);
    let mut second_event = envelope(
        account,
        &stream,
        2,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&second).unwrap(),
    );
    second_event.op_id = Some(op_id);

    assert_eq!(
        store.apply_event(&first_event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    // 同一 op 的多个事件各占一条事件级记录，不能再撞 applied_ops 主键。
    assert_eq!(
        store.apply_event(&second_event).unwrap(),
        ApplyOutcome::Applied { cursor: 2 }
    );
    assert!(store.is_applied(account, op_id).unwrap());
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(2));
    assert_eq!(
        store.get_agenda_item(account, second.id).unwrap(),
        Some(second)
    );
}

#[test]
fn replaying_old_seq_after_cursor_reset_is_idempotent() {
    let account = AccountId::new();
    let stream = StreamId::agenda(account);
    let mut store = store();
    let item = agenda_item(
        account,
        EntityId::new(),
        "course-replay",
        BASE,
        BASE + 60 * MINUTE,
    );
    let event = envelope(
        account,
        &stream,
        1,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&item).unwrap(),
    );

    assert_eq!(
        store.apply_event(&event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // 快照重同步会把 cursor 调低；此后重放旧 seq 不得因为 applied_ops 主键冲突
    // 让事务回滚、同步永久卡住。
    store.set_cursor(account, &stream, 0).unwrap();
    assert_eq!(
        store.apply_event(&event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));
    assert_eq!(store.get_agenda_item(account, item.id).unwrap(), Some(item));
}

#[test]
fn create_agenda_item_with_pending_is_atomic_and_rejects_duplicate_op() {
    let account = AccountId::new();
    let mut store = store();
    let item = agenda_item(
        account,
        EntityId::new(),
        "course-atomic",
        BASE,
        BASE + 60 * MINUTE,
    );
    let op = pending_op(account, OpId::new(), BASE, PendingOpState::Pending);

    store.create_agenda_item_with_pending(&item, &op).unwrap();
    assert_eq!(
        store.get_agenda_item(account, item.id).unwrap(),
        Some(item.clone())
    );
    assert_eq!(store.pending_ops(account).unwrap(), vec![op.clone()]);

    // 同一 op_id 再次使用：必须报冲突，且新投影不得落库（整体回滚）。
    let rival = agenda_item(
        account,
        EntityId::new(),
        "course-rival",
        BASE + 120 * MINUTE,
        BASE + 180 * MINUTE,
    );
    let error = store
        .create_agenda_item_with_pending(&rival, &op)
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");
    assert_eq!(store.get_agenda_item(account, rival.id).unwrap(), None);
    assert_eq!(store.pending_ops(account).unwrap(), vec![op]);
}

#[test]
fn create_agenda_item_with_pending_rolls_back_outbox_on_projection_conflict() {
    let account = AccountId::new();
    let mut store = store();
    let first = agenda_item(
        account,
        EntityId::new(),
        "course-42",
        BASE,
        BASE + 60 * MINUTE,
    );
    store.upsert_agenda_item(&first).unwrap();

    // 换 id 抢占同一投影键：投影写入失败，outbox 入队也必须一起回滚。
    let mut rival = first.clone();
    rival.id = EntityId::new();
    let op = pending_op(account, OpId::new(), BASE, PendingOpState::Pending);
    let error = store
        .create_agenda_item_with_pending(&rival, &op)
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");
    assert!(store.pending_ops(account).unwrap().is_empty());
    assert_eq!(store.get_agenda_item(account, rival.id).unwrap(), None);
}

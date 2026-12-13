//! SQLite 仓储的集成测试：迁移幂等、日程投影、outbox、cursor、事件应用事务，
//! 以及会话归属与消息正文投影（v7）。
//!
//! 测试只通过公开 trait 观察行为，不直接查表：验证的是存储接口契约，
//! 而不是某个 SQL 语句的写法。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{
    AccountId, ConversationId, DeviceId, EntityId, MessageId, OpId, PluginId, RunId, StreamId,
};
use rein_domain::task::{Task, TaskStatus};
use rein_domain::time::Timestamp;
use rein_domain::timer::{TimerDoc, TimerMode, TimerStatus};
use rein_protocol::event::{
    AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED, MESSAGE_CREATED, RUN_COMPLETED, RUN_DELTA,
    RUN_INTERRUPTED, RUN_SNAPSHOT, RUN_STARTED, TIMER_CHANGED,
};
use rein_protocol::{EventEnvelope, EventKind};
use rein_storage::error::StorageError;
use rein_storage::repo::{
    AgendaRepository, AppliedOpStore, ApplyOutcome, CONVERSATION_TITLE_MAX_LEN,
    ConversationRepository, ConversationView, CursorStore, EventStore, MessageRepository,
    MessageRole, MessageView, OutboxStore, PendingOp, PendingOpState, ProjectionSync,
    RunRepository, RunView, TaskRepository, TimerRepository,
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
        note: None,
        related_item_id: None,
        workout: None,
        location: None,
        attachments: Vec::new(),
        check_in: None,
        detail: None,
        sync_mode: None,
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
        expected_revision: None,
        correlation_id: None,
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
    assert_eq!(store.schema_version().unwrap(), 10);

    store.migrate().unwrap();
    assert_eq!(store.schema_version().unwrap(), 10);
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
        assert_eq!(reopened.schema_version().unwrap(), 10);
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
    // message.created 是协议已知但本端尚未实现投影的种类；timer.changed 已实现，但
    // 非法载荷同样无法安全忽略；plugin.custom_thing 是完全未知的种类。
    // 三者都必须显式失败（规范 4.2）。
    let cases = [
        (
            StreamId::agenda(account),
            MESSAGE_CREATED,
            serde_json::json!({ "text": "hi" }),
        ),
        (
            StreamId::timer(),
            TIMER_CHANGED,
            // 番茄钟投影已实现，但这份载荷不是 TimerDoc 快照：属于“本端无法理解”，
            // 仍须显式失败而不是猜着写。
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

// ---------- 番茄钟文档投影 ----------

/// 构造一份指定 revision 的番茄钟快照。测试只关心版本与投影行为，
/// 因此内容用默认配置，需要时再改 `status` / `mode`。
fn timer_doc(revision: u64) -> TimerDoc {
    let mut doc = TimerDoc::new(DeviceId::new());
    doc.revision = revision;
    doc
}

fn timer_pending(account_id: AccountId, op_id: OpId, revision: u64) -> PendingOp {
    PendingOp {
        account_id,
        op_id,
        stream_id: StreamId::timer(),
        kind: TIMER_CHANGED.to_owned(),
        expected_revision: Some(revision.saturating_sub(1)),
        correlation_id: None,
        payload: serde_json::to_value(timer_doc(revision)).unwrap(),
        state: PendingOpState::Pending,
        created_at: Timestamp::from_millis(BASE),
        retry_count: 0,
        last_error: None,
    }
}

fn payload_revision(payload: &serde_json::Value) -> u64 {
    serde_json::from_value::<TimerDoc>(payload.clone())
        .unwrap()
        .revision
}

#[test]
fn timer_doc_round_trips_and_revision_never_goes_backwards() {
    let account = AccountId::new();
    let mut store = store();
    let doc_id = StreamId::timer();

    // 首次启动：本地没有文档不是错误，调用方用 TimerDoc::new 初始化。
    assert_eq!(store.get_timer_doc(account, doc_id.as_str()).unwrap(), None);

    let first = timer_doc(1);
    store.upsert_timer_doc(account, &first).unwrap();
    assert_eq!(
        store.get_timer_doc(account, doc_id.as_str()).unwrap(),
        Some(first.clone())
    );

    // 相等 revision 允许覆盖：同一 revision 的重放是幂等的。
    store.upsert_timer_doc(account, &first).unwrap();

    let mut newest = timer_doc(3);
    newest.status = TimerStatus::Running;
    newest.mode = TimerMode::LongBreak;
    store.upsert_timer_doc(account, &newest).unwrap();
    assert_eq!(
        store.get_timer_doc(account, doc_id.as_str()).unwrap(),
        Some(newest.clone())
    );

    // 旧 revision 不得回退：返回 Conflict，且库内快照保持不动。
    let error = store.upsert_timer_doc(account, &timer_doc(2)).unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");
    assert_eq!(
        store.get_timer_doc(account, doc_id.as_str()).unwrap(),
        Some(newest)
    );

    // 账号隔离：别的账号看不到这份文档。
    assert_eq!(
        store
            .get_timer_doc(AccountId::new(), doc_id.as_str())
            .unwrap(),
        None
    );
}

#[test]
fn update_timer_doc_with_pending_is_atomic_and_rejects_duplicate_op() {
    let account = AccountId::new();
    let mut store = store();
    let doc_id = StreamId::timer();
    let mut doc = timer_doc(1);
    doc.status = TimerStatus::Running;
    let op = timer_pending(account, OpId::new(), 1);

    store
        .update_timer_doc_with_pending(account, &doc, &op)
        .unwrap();
    assert_eq!(
        store.get_timer_doc(account, doc_id.as_str()).unwrap(),
        Some(doc.clone())
    );
    assert_eq!(store.pending_ops(account).unwrap(), vec![op.clone()]);

    // 同一 op_id 复用：必须 Conflict，且事务整体回滚——文档不能先前进到 revision 2。
    let mut advanced = timer_doc(2);
    advanced.status = TimerStatus::Paused;
    let reuse = timer_pending(account, op.op_id, 2);
    let error = store
        .update_timer_doc_with_pending(account, &advanced, &reuse)
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");
    assert_eq!(
        store.get_timer_doc(account, doc_id.as_str()).unwrap(),
        Some(doc.clone())
    );
    let pending = store.pending_ops(account).unwrap();
    assert_eq!(pending.len(), 1);
    // 已入队记录的请求体不得被新请求覆盖。
    assert_eq!(payload_revision(&pending[0].payload), 1);
}

#[test]
fn update_timer_doc_with_pending_rejects_foreign_stream_or_account() {
    let account = AccountId::new();
    let mut store = store();
    let doc = timer_doc(1);

    // 写错流：ACK 与事件投影会对不上，必须拒绝。
    let mut wrong_stream = timer_pending(account, OpId::new(), 1);
    wrong_stream.stream_id = StreamId::parse("timer:other").unwrap();
    let error = store
        .update_timer_doc_with_pending(account, &doc, &wrong_stream)
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");

    // 账号串号：本端不能替另一个账号排队。
    let foreign_op = timer_pending(AccountId::new(), OpId::new(), 1);
    let error = store
        .update_timer_doc_with_pending(account, &doc, &foreign_op)
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");

    // 两次拒绝都发生在任何写入之前：文档与 outbox 都为空。
    assert_eq!(
        store
            .get_timer_doc(account, StreamId::timer().as_str())
            .unwrap(),
        None
    );
    assert!(store.pending_ops(account).unwrap().is_empty());
}

#[test]
fn applying_timer_changed_event_writes_doc_op_and_cursor() {
    let account = AccountId::new();
    let stream = StreamId::timer();
    let mut store = store();

    let mut authoritative = timer_doc(4);
    authoritative.status = TimerStatus::Running;
    authoritative.mode = TimerMode::ShortBreak;
    let op_id = OpId::new();
    let mut event = envelope(
        account,
        &stream,
        1,
        TIMER_CHANGED,
        serde_json::to_value(&authoritative).unwrap(),
    );
    event.op_id = Some(op_id);

    assert_eq!(
        store.apply_event(&event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    assert_eq!(
        store.get_timer_doc(account, stream.as_str()).unwrap(),
        Some(authoritative.clone())
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));
    assert!(store.is_applied(account, op_id).unwrap());

    // 重复投递：只做去重确认，绝不用后到载荷改写已应用快照。
    let mut later = timer_doc(9);
    later.mode = TimerMode::LongBreak;
    let duplicate = envelope(
        account,
        &stream,
        1,
        TIMER_CHANGED,
        serde_json::to_value(&later).unwrap(),
    );
    assert_eq!(
        store.apply_event(&duplicate).unwrap(),
        ApplyOutcome::Duplicate { cursor: 1 }
    );
    assert_eq!(
        store.get_timer_doc(account, stream.as_str()).unwrap(),
        Some(authoritative)
    );
}

#[test]
fn timer_payload_accepts_doc_wrapper_shape() {
    let account = AccountId::new();
    let stream = StreamId::timer();
    let mut store = store();
    let authoritative = timer_doc(2);

    // 服务端可能把命令元信息与快照放在同一帧：{ "doc": {...} } 也必须能投影。
    let event = envelope(
        account,
        &stream,
        1,
        TIMER_CHANGED,
        serde_json::json!({ "command": "skip", "doc": authoritative }),
    );
    assert_eq!(
        store.apply_event(&event).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    assert_eq!(
        store.get_timer_doc(account, stream.as_str()).unwrap(),
        Some(authoritative)
    );
}

#[test]
fn gapped_timer_event_does_not_advance_cursor() {
    let account = AccountId::new();
    let stream = StreamId::timer();
    let mut store = store();
    let first = timer_doc(1);

    assert_eq!(
        store
            .apply_event(&envelope(
                account,
                &stream,
                1,
                TIMER_CHANGED,
                serde_json::to_value(&first).unwrap(),
            ))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // seq=3 来得太早：cursor 停在 1，业务快照也不得被后到事件覆盖。
    let jumped = timer_doc(5);
    assert_eq!(
        store
            .apply_event(&envelope(
                account,
                &stream,
                3,
                TIMER_CHANGED,
                serde_json::to_value(&jumped).unwrap(),
            ))
            .unwrap(),
        ApplyOutcome::Gap { cursor: 1, got: 3 }
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));
    assert_eq!(
        store.get_timer_doc(account, stream.as_str()).unwrap(),
        Some(first)
    );
}

#[test]
fn timer_payload_stream_mismatch_is_unsupported() {
    let account = AccountId::new();
    let mut store = store();
    let other_doc_id = StreamId::parse("timer:other").unwrap();

    // 案 1：事件流是 timer:main，载荷却属于另一份文档。
    let mut foreign_doc = timer_doc(1);
    foreign_doc.doc_id = other_doc_id.clone();
    let error = store
        .apply_event(&envelope(
            account,
            &StreamId::timer(),
            1,
            TIMER_CHANGED,
            serde_json::to_value(&foreign_doc).unwrap(),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");

    // 案 2：流与载荷自洽，但不是本端唯一的番茄钟文档（timer:main）。
    let error = store
        .apply_event(&envelope(
            account,
            &other_doc_id,
            1,
            TIMER_CHANGED,
            serde_json::to_value(&foreign_doc).unwrap(),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");

    // 两种拒绝都不推进任何 cursor，也不写文档。
    assert_eq!(store.cursor(account, &StreamId::timer()).unwrap(), None);
    assert_eq!(store.cursor(account, &other_doc_id).unwrap(), None);
    assert_eq!(
        store
            .get_timer_doc(account, StreamId::timer().as_str())
            .unwrap(),
        None
    );
}

#[test]
fn malformed_timer_payload_is_unsupported_without_cursor_advance() {
    let account = AccountId::new();
    let stream = StreamId::timer();
    let mut store = store();

    for payload in [
        serde_json::json!({ "state": "running" }),
        serde_json::json!({ "doc": { "revision": 1 } }),
        serde_json::json!("timer"),
    ] {
        let error = store
            .apply_event(&envelope(account, &stream, 1, TIMER_CHANGED, payload))
            .unwrap_err();
        assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");
        assert_eq!(store.cursor(account, &stream).unwrap(), None);
        assert_eq!(store.get_timer_doc(account, stream.as_str()).unwrap(), None);
    }
}

// ---------- 任务与投影同步 ----------

/// 构造一条任务；截止时间为 `None` 表示清单项（不占时间轴）。
fn make_task(account: AccountId, title: &str, due_at: Option<i64>, created_at: i64) -> Task {
    Task {
        id: EntityId::new(),
        account_id: account,
        title: title.to_owned(),
        notes: None,
        status: TaskStatus::Todo,
        priority: Priority::Normal,
        due_at: due_at.map(Timestamp::from_millis),
        estimated_ms: Some(30 * MINUTE),
        project: None,
        source_plugin: None,
        source_entity_id: None,
        revision: 1,
        created_at: Timestamp::from_millis(created_at),
        updated_at: Timestamp::from_millis(created_at),
    }
}

fn task_pending(account: AccountId, op_id: OpId) -> PendingOp {
    PendingOp {
        account_id: account,
        op_id,
        stream_id: StreamId::agenda(account),
        kind: "agenda.item_upserted".to_owned(),
        expected_revision: None,
        correlation_id: None,
        // 载荷由存储层按投影重新生成，这里的占位值不得被原样入队。
        payload: serde_json::json!({ "placeholder": true }),
        state: PendingOpState::Pending,
        created_at: Timestamp::from_millis(BASE),
        retry_count: 0,
        last_error: None,
    }
}

#[test]
fn task_upsert_get_and_list_orders_by_due_then_created() {
    let account = AccountId::new();
    let mut store = store();
    let late = make_task(account, "晚", Some(BASE + 3 * 60 * MINUTE), BASE);
    let early = make_task(account, "早", Some(BASE + 60 * MINUTE), BASE + MINUTE);
    let undated = make_task(account, "清单项", None, BASE - 10 * MINUTE);

    // 故意乱序写入。
    store.upsert_task(&undated).unwrap();
    store.upsert_task(&late).unwrap();
    store.upsert_task(&early).unwrap();

    assert_eq!(
        store.get_task(account, early.id).unwrap(),
        Some(early.clone())
    );
    assert_eq!(store.get_task(account, EntityId::new()).unwrap(), None);
    assert_eq!(store.get_task(AccountId::new(), early.id).unwrap(), None);

    // 有截止时间的按 due_at 升序在前，无截止时间排最后。
    assert_eq!(
        store.list_tasks(account, 0).unwrap(),
        vec![early.clone(), late.clone(), undated.clone()]
    );

    // 覆盖写同 id：不新增记录。
    let mut renamed = early.clone();
    renamed.title = "改标题".to_owned();
    renamed.revision = 2;
    store.upsert_task(&renamed).unwrap();
    let listed = store.list_tasks(account, 0).unwrap();
    assert_eq!(listed.len(), 3);
    assert_eq!(listed[0], renamed);
    assert!(store.list_tasks(AccountId::new(), 0).unwrap().is_empty());
}

#[test]
fn first_task_projection_is_written_and_reported() {
    let account = AccountId::new();
    let mut store = store();
    let task = make_task(account, "写周报", Some(BASE + 2 * 60 * MINUTE), BASE);
    let expected = task.to_agenda_projection().unwrap().unwrap();

    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Projected
    );
    assert_eq!(
        store.get_agenda_item(account, task.id).unwrap(),
        Some(expected)
    );
    assert_eq!(store.get_task(account, task.id).unwrap(), Some(task));
}

#[test]
fn repeated_projection_is_unchanged_until_content_changes() {
    let account = AccountId::new();
    let mut store = store();
    let task = make_task(account, "写周报", Some(BASE + 2 * 60 * MINUTE), BASE);
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Projected
    );

    // 完全相同的任务重复同步：键与内容都没变，不产生新写入。
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Unchanged {
            reason: "投影键与内容均未变化"
        }
    );

    // 只改标题（同 occurrence，键不变）：覆盖写投影内容。
    let mut retitled = task.clone();
    retitled.title = "写周报（第二版）".to_owned();
    retitled.revision = 2;
    retitled.updated_at = Timestamp::from_millis(BASE + MINUTE);
    assert_eq!(
        store.upsert_task_with_projection(&retitled).unwrap(),
        ProjectionSync::Projected
    );
    let item = store.get_agenda_item(account, task.id).unwrap().unwrap();
    assert_eq!(item.title, retitled.title);
    assert_eq!(item.revision, 2);
}

#[test]
fn rescheduling_removes_old_projection_row_and_updates_bookkeeping() {
    let account = AccountId::new();
    let mut store = store();
    let due = BASE + 2 * 60 * MINUTE;
    let mut task = make_task(account, "改期", Some(due), BASE);
    store.upsert_task_with_projection(&task).unwrap();
    let old_item = store.get_agenda_item(account, task.id).unwrap().unwrap();

    // 改期两小时：投影键（含 start_at_utc）换新。
    task.due_at = Some(Timestamp::from_millis(due + 120 * MINUTE));
    task.revision = 2;
    task.updated_at = Timestamp::from_millis(BASE + MINUTE);
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Projected
    );

    let new_item = store.get_agenda_item(account, task.id).unwrap().unwrap();
    assert_eq!(
        new_item.start_at_utc,
        old_item
            .start_at_utc
            .checked_add_millis(120 * MINUTE)
            .unwrap()
    );
    assert_ne!(new_item.projection_key(), old_item.projection_key());

    // 旧时段必须空：旧行是按旧键删除的，不是与新行共存。
    let old_window = store
        .list_agenda_between(account, old_item.start_at_utc, old_item.end_at_utc)
        .unwrap();
    assert!(old_window.is_empty(), "旧投影未被删除：{old_window:?}");
    let new_window = store
        .list_agenda_between(account, new_item.start_at_utc, new_item.end_at_utc)
        .unwrap();
    assert_eq!(new_window, vec![new_item]);

    // 记账已更新为新键：再同步一次是 Unchanged，而不是把旧行又删一遍或重复写入。
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Unchanged {
            reason: "投影键与内容均未变化"
        }
    );
}

#[test]
fn cancelling_task_removes_projection_and_clears_bookkeeping() {
    let account = AccountId::new();
    let mut store = store();
    let mut task = make_task(account, "要取消", Some(BASE + 60 * MINUTE), BASE);
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Projected
    );

    task.status = TaskStatus::Cancelled;
    task.revision = 2;
    task.updated_at = Timestamp::from_millis(BASE + MINUTE);
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Removed
    );
    assert_eq!(store.get_agenda_item(account, task.id).unwrap(), None);
    assert_eq!(
        store.get_task(account, task.id).unwrap(),
        Some(task.clone())
    );
    assert!(
        store
            .list_agenda_between(
                account,
                Timestamp::from_millis(0),
                Timestamp::from_millis(i64::MAX)
            )
            .unwrap()
            .is_empty()
    );

    // 取消是终态：再次同步没有旧键可删，状态稳定。
    assert!(matches!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Unchanged { .. }
    ));
}

#[test]
fn undated_task_never_projects_and_clears_existing_projection() {
    let account = AccountId::new();
    let mut store = store();
    let mut task = make_task(account, "有截止", Some(BASE + 60 * MINUTE), BASE);
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Projected
    );

    // 去掉截止时间：任务退回清单项，投影必须一起消失。
    task.due_at = None;
    task.revision = 2;
    task.updated_at = Timestamp::from_millis(BASE + MINUTE);
    assert_eq!(
        store.upsert_task_with_projection(&task).unwrap(),
        ProjectionSync::Removed
    );
    assert_eq!(store.get_agenda_item(account, task.id).unwrap(), None);

    // 从没投影过的清单项：不写投影，也不算错误。
    let fresh = make_task(account, "清单项", None, BASE);
    assert!(matches!(
        store.upsert_task_with_projection(&fresh).unwrap(),
        ProjectionSync::Unchanged { .. }
    ));
    assert_eq!(store.get_agenda_item(account, fresh.id).unwrap(), None);
}

#[test]
fn plain_task_upsert_keeps_projection_bookkeeping() {
    let account = AccountId::new();
    let mut store = store();
    let due = BASE + 2 * 60 * MINUTE;
    let task = make_task(account, "原始", Some(due), BASE);
    store.upsert_task_with_projection(&task).unwrap();
    let original = store.get_agenda_item(account, task.id).unwrap().unwrap();

    // 普通覆盖写只改任务行，不碰投影，也不得清空投影键。
    let mut edited = task.clone();
    edited.title = "普通写改标题".to_owned();
    edited.revision = 2;
    store.upsert_task(&edited).unwrap();
    assert_eq!(
        store.get_agenda_item(account, task.id).unwrap(),
        Some(original.clone())
    );

    // 之后再改期：仍能按旧键删除旧投影。
    let mut rescheduled = edited.clone();
    rescheduled.due_at = Some(Timestamp::from_millis(due + 180 * MINUTE));
    rescheduled.revision = 3;
    assert_eq!(
        store.upsert_task_with_projection(&rescheduled).unwrap(),
        ProjectionSync::Projected
    );
    let old_window = store
        .list_agenda_between(account, original.start_at_utc, original.end_at_utc)
        .unwrap();
    assert!(old_window.is_empty(), "旧投影未被删除：{old_window:?}");
}

#[test]
fn create_task_with_pending_writes_task_projection_and_outbox() {
    let account = AccountId::new();
    let mut store = store();
    let task = make_task(account, "开会", Some(BASE + 2 * 60 * MINUTE), BASE);
    let op = task_pending(account, OpId::new());

    assert_eq!(
        store.create_task_with_pending(&task, &op).unwrap(),
        ProjectionSync::Projected
    );
    assert_eq!(
        store.get_task(account, task.id).unwrap(),
        Some(task.clone())
    );
    let projection = task.to_agenda_projection().unwrap().unwrap();
    assert_eq!(
        store.get_agenda_item(account, task.id).unwrap(),
        Some(projection.clone())
    );

    let queued = store.pending_ops(account).unwrap();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].op_id, op.op_id);
    assert_eq!(queued[0].kind, "agenda.item_upserted");
    assert_eq!(queued[0].stream_id, StreamId::agenda(account));
    // 载荷必须是投影后的 AgendaItem，而不是调用方塞进来的占位值。
    let payload: AgendaItem = serde_json::from_value(queued[0].payload.clone()).unwrap();
    assert_eq!(payload, projection);
}

#[test]
fn create_task_with_pending_rolls_back_everything_on_duplicate_op() {
    let account = AccountId::new();
    let mut store = store();
    let first = make_task(account, "第一条", Some(BASE + 60 * MINUTE), BASE);
    let op = task_pending(account, OpId::new());
    store.create_task_with_pending(&first, &op).unwrap();

    // 同一 op_id 用于另一条任务：必须在任何写入之前失败。
    let second = make_task(account, "第二条", Some(BASE + 3 * 60 * MINUTE), BASE);
    let error = store.create_task_with_pending(&second, &op).unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");

    // 三张表都不能留下第二笔写入：任务行回滚、投影未写、outbox 仍只有一条。
    assert_eq!(store.get_task(account, second.id).unwrap(), None);
    assert_eq!(store.get_agenda_item(account, second.id).unwrap(), None);
    let queued = store.pending_ops(account).unwrap();
    assert_eq!(queued.len(), 1);
    let payload: AgendaItem = serde_json::from_value(queued[0].payload.clone()).unwrap();
    assert_eq!(payload.id, first.id);
    assert_eq!(payload.source_entity_id, first.id.to_string());
}

#[test]
fn create_task_with_pending_rejects_account_mismatch() {
    let account = AccountId::new();
    let mut store = store();
    let task = make_task(account, "串号", Some(BASE + 60 * MINUTE), BASE);
    let foreign_op = task_pending(AccountId::new(), OpId::new());

    let error = store
        .create_task_with_pending(&task, &foreign_op)
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");

    // 本端不能替另一个账号排队，也不能留下任务或投影。
    assert_eq!(store.get_task(account, task.id).unwrap(), None);
    assert_eq!(store.get_agenda_item(account, task.id).unwrap(), None);
    assert!(store.pending_ops(account).unwrap().is_empty());
    assert!(store.pending_ops(foreign_op.account_id).unwrap().is_empty());
}

#[test]
fn create_task_with_pending_rejects_foreign_kind() {
    let account = AccountId::new();
    let mut store = store();
    let task = make_task(account, "种类写错", Some(BASE + 60 * MINUTE), BASE);
    let mut op = task_pending(account, OpId::new());
    op.kind = "timer.start".to_owned();

    let error = store.create_task_with_pending(&task, &op).unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");
    assert_eq!(store.get_task(account, task.id).unwrap(), None);
    assert!(store.pending_ops(account).unwrap().is_empty());
}

#[test]
fn create_task_with_pending_skips_outbox_for_unprojectable_tasks() {
    let account = AccountId::new();
    let mut store = store();

    // 取消的任务：本地没有投影可同步，op 视为已被本地消化，不入队。
    let mut cancelled = make_task(account, "已取消", Some(BASE + 60 * MINUTE), BASE);
    cancelled.status = TaskStatus::Cancelled;
    let op = task_pending(account, OpId::new());
    assert_eq!(
        store.create_task_with_pending(&cancelled, &op).unwrap(),
        ProjectionSync::Removed
    );
    assert_eq!(
        store.get_task(account, cancelled.id).unwrap(),
        Some(cancelled.clone())
    );
    assert_eq!(store.get_agenda_item(account, cancelled.id).unwrap(), None);
    assert!(store.pending_ops(account).unwrap().is_empty());

    // 无截止时间的清单项同样不投影、不入队。
    let undated = make_task(account, "清单项", None, BASE);
    let undated_op = task_pending(account, OpId::new());
    assert_eq!(
        store
            .create_task_with_pending(&undated, &undated_op)
            .unwrap(),
        ProjectionSync::Removed
    );
    assert_eq!(
        store.get_task(account, undated.id).unwrap(),
        Some(undated.clone())
    );
    assert!(
        store
            .get_agenda_item(account, undated.id)
            .unwrap()
            .is_none()
    );
    assert!(store.pending_ops(account).unwrap().is_empty());
}

#[test]
fn delete_task_reports_hits_and_leaves_no_orphan_projection() {
    let account = AccountId::new();
    let mut store = store();
    let task = make_task(account, "删除我", Some(BASE + 60 * MINUTE), BASE);
    store.upsert_task_with_projection(&task).unwrap();
    assert!(store.get_agenda_item(account, task.id).unwrap().is_some());

    assert!(store.delete_task(account, task.id).unwrap());
    assert_eq!(store.get_task(account, task.id).unwrap(), None);
    assert_eq!(store.get_agenda_item(account, task.id).unwrap(), None);
    assert!(
        store
            .list_agenda_between(
                account,
                Timestamp::from_millis(0),
                Timestamp::from_millis(i64::MAX)
            )
            .unwrap()
            .is_empty()
    );

    // 第二次删除没有命中。
    assert!(!store.delete_task(account, task.id).unwrap());

    // 账号串号不会误删别账号的任务与投影。
    let other = AccountId::new();
    let foreign = make_task(other, "别人的", Some(BASE + 60 * MINUTE), BASE);
    store.upsert_task_with_projection(&foreign).unwrap();
    assert!(!store.delete_task(account, foreign.id).unwrap());
    assert_eq!(
        store.get_task(other, foreign.id).unwrap(),
        Some(foreign.clone())
    );
    assert!(store.get_agenda_item(other, foreign.id).unwrap().is_some());
}

#[test]
fn migrated_database_exposes_writable_tasks_table() {
    let (root, path) = temp_db_path();
    let account = AccountId::new();
    let task = make_task(account, "迁移后写入", Some(BASE + 60 * MINUTE), BASE);

    {
        let mut store = SqliteStore::open(&path).unwrap();
        store.migrate().unwrap();
        assert_eq!(store.schema_version().unwrap(), 10);
        store.upsert_task_with_projection(&task).unwrap();
    }

    // 重新打开：迁移幂等，数据仍在，说明 v5 的表结构确实落到了磁盘。
    {
        let store = SqliteStore::open(&path).unwrap();
        store.migrate().unwrap();
        assert_eq!(store.schema_version().unwrap(), 10);
        assert_eq!(
            store.get_task(account, task.id).unwrap(),
            Some(task.clone())
        );
    }

    // 直接查表确认 v5 的列齐全，投影记账已落盘。
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        let (status, due, key): (String, Option<i64>, Option<String>) = conn
            .query_row(
                "SELECT status, due_at, last_projection_key FROM tasks
                 WHERE account_id = ?1 AND id = ?2",
                rusqlite::params![account.to_string(), task.id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(status, "todo");
        assert_eq!(due, task.due_at.map(Timestamp::as_millis));
        assert_eq!(
            key.as_deref(),
            task.projection_key()
                .unwrap()
                .map(|key| key.to_string())
                .as_deref()
        );
    }

    std::fs::remove_dir_all(&root).unwrap();
}

// ---------- AI Run 投影（迁移 v6） ----------

/// `run.*` 事件载荷的线上形状。
fn run_payload(run_id: RunId, conversation_id: ConversationId, text: &str) -> serde_json::Value {
    serde_json::json!({
        "run_id": run_id.to_string(),
        "conversation_id": conversation_id.to_string(),
        "text": text,
    })
}

#[test]
fn run_views_round_trip_and_list_by_conversation() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    let older = RunView {
        run_id: RunId::new(),
        conversation_id: conversation,
        status: "completed".to_owned(),
        text: "旧回答".to_owned(),
        last_seq: 9,
        updated_at: Timestamp::from_millis(BASE),
    };
    let newer = RunView {
        run_id: RunId::new(),
        conversation_id: conversation,
        status: "running".to_owned(),
        text: "新回答".to_owned(),
        last_seq: 4,
        updated_at: Timestamp::from_millis(BASE + MINUTE),
    };

    store.upsert_run(account, &older).unwrap();
    store.upsert_run(account, &newer).unwrap();

    assert_eq!(
        store.get_run(account, older.run_id).unwrap(),
        Some(older.clone())
    );
    // 会话内按 updated_at 升序：调用方可以按“先来后到”追加渲染。
    assert_eq!(
        store.list_runs(account, conversation).unwrap(),
        vec![older.clone(), newer.clone()]
    );

    // 账号隔离：同一 run_id 在别的账号下不可见。
    let other = AccountId::new();
    assert!(store.get_run(other, older.run_id).unwrap().is_none());
    assert!(store.list_runs(other, conversation).unwrap().is_empty());

    // 覆盖写：同一 run_id 只保留一行，状态与文本整体替换。
    let mut updated = newer.clone();
    updated.status = "interrupted".to_owned();
    updated.text.push_str("（断流）");
    store.upsert_run(account, &updated).unwrap();
    assert_eq!(store.get_run(account, newer.run_id).unwrap(), Some(updated));
    assert_eq!(store.list_runs(account, conversation).unwrap().len(), 2);
}

#[test]
fn run_events_project_text_status_and_cursor_in_one_transaction() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let run_id = RunId::new();
    let stream = StreamId::run(run_id);

    // run.started 不改文本：正文只由 delta/snapshot 累积。
    let started = envelope(
        account,
        &stream,
        1,
        RUN_STARTED,
        serde_json::json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation.to_string(),
            "status": "running",
        }),
    );
    assert_eq!(
        store.apply_event(&started).unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    let view = store.get_run(account, run_id).unwrap().unwrap();
    assert_eq!(view.status, "running");
    assert_eq!(view.text, "");

    // delta 追加。
    store
        .apply_event(&envelope(
            account,
            &stream,
            2,
            RUN_DELTA,
            run_payload(run_id, conversation, "你"),
        ))
        .unwrap();
    store
        .apply_event(&envelope(
            account,
            &stream,
            3,
            RUN_DELTA,
            run_payload(run_id, conversation, "好"),
        ))
        .unwrap();
    let view = store.get_run(account, run_id).unwrap().unwrap();
    assert_eq!(view.text, "你好");
    assert_eq!(view.last_seq, 3, "投影水位跟着事件 seq 走");

    // snapshot 替换（快照是完整文本，不是追加）。
    store
        .apply_event(&envelope(
            account,
            &stream,
            4,
            RUN_SNAPSHOT,
            run_payload(run_id, conversation, "你好，世界"),
        ))
        .unwrap();
    assert_eq!(
        store.get_run(account, run_id).unwrap().unwrap().text,
        "你好，世界"
    );

    // interrupted 的空文本不得清空投影：这是用户唯一能复制的半截回答。
    store
        .apply_event(&envelope(
            account,
            &stream,
            5,
            RUN_INTERRUPTED,
            run_payload(run_id, conversation, ""),
        ))
        .unwrap();
    let view = store.get_run(account, run_id).unwrap().unwrap();
    assert_eq!(view.status, "interrupted");
    assert_eq!(view.text, "你好，世界");

    // 终态之后迟到的 delta：文本照常追加（seq 权威），但状态不回退。
    store
        .apply_event(&envelope(
            account,
            &stream,
            6,
            RUN_DELTA,
            run_payload(run_id, conversation, "（迟到）"),
        ))
        .unwrap();
    let view = store.get_run(account, run_id).unwrap().unwrap();
    assert_eq!(view.text, "你好，世界（迟到）");
    assert_eq!(view.status, "interrupted");
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(6));

    // completed 携带最终文本：整体替换，并封存终态。
    store
        .apply_event(&envelope(
            account,
            &stream,
            7,
            RUN_COMPLETED,
            run_payload(run_id, conversation, "最终文本"),
        ))
        .unwrap();
    let view = store.get_run(account, run_id).unwrap().unwrap();
    assert_eq!(view.text, "最终文本");
    assert_eq!(view.status, "completed");
    assert_eq!(view.last_seq, 7);
}

#[test]
fn run_event_with_mismatched_stream_is_unsupported_and_cursor_stays_put() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let run_id = RunId::new();
    let other = RunId::new();
    let stream = StreamId::run(run_id);

    // 载荷 run_id 与 run: 后缀不一致。
    let error = store
        .apply_event(&envelope(
            account,
            &stream,
            1,
            RUN_DELTA,
            run_payload(other, conversation, "不该落库"),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)));
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert!(store.get_run(account, run_id).unwrap().is_none());
    assert!(store.get_run(account, other).unwrap().is_none());

    // 根本不是 run:* 流（例如把 run.delta 写到 agenda 流上）同样拒绝。
    let agenda_stream = StreamId::agenda(account);
    let error = store
        .apply_event(&envelope(
            account,
            &agenda_stream,
            1,
            RUN_DELTA,
            run_payload(run_id, conversation, "x"),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)));
    assert_eq!(store.cursor(account, &agenda_stream).unwrap(), None);
}

#[test]
fn run_payload_declared_account_must_match_event_account() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let run_id = RunId::new();
    let stream = StreamId::run(run_id);
    let foreign = AccountId::new();

    // 载荷显式声明账号时必须与事件账号一致（防串号），不一致按 Conflict 拒绝。
    let error = store
        .apply_event(&envelope(
            account,
            &stream,
            1,
            RUN_DELTA,
            serde_json::json!({
                "run_id": run_id.to_string(),
                "conversation_id": conversation.to_string(),
                "text": "x",
                "account_id": foreign.to_string(),
            }),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)));
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert!(store.get_run(account, run_id).unwrap().is_none());
}

#[test]
fn run_snapshot_without_text_is_refused_instead_of_clearing_the_projection() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let run_id = RunId::new();
    let stream = StreamId::run(run_id);

    store
        .apply_event(&envelope(
            account,
            &stream,
            1,
            RUN_DELTA,
            run_payload(run_id, conversation, "已有文本"),
        ))
        .unwrap();

    // 缺 `text` 的快照按载荷非法处理：静默替换成空串会清空整段回答。
    let error = store
        .apply_event(&envelope(
            account,
            &stream,
            2,
            RUN_SNAPSHOT,
            serde_json::json!({
                "run_id": run_id.to_string(),
                "conversation_id": conversation.to_string(),
            }),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Serialization(_)));
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));
    assert_eq!(
        store.get_run(account, run_id).unwrap().unwrap().text,
        "已有文本"
    );
}

// ---------- 会话与消息投影（迁移 v7） ----------

fn conversation_view(
    id: ConversationId,
    title: Option<&str>,
    created_at: i64,
    updated_at: i64,
) -> ConversationView {
    ConversationView {
        conversation_id: id,
        title: title.map(str::to_owned),
        created_at: Timestamp::from_millis(created_at),
        updated_at: Timestamp::from_millis(updated_at),
    }
}

fn message_view(
    conversation_id: ConversationId,
    message_id: MessageId,
    role: MessageRole,
    text: &str,
    seq: u64,
    created_at: i64,
) -> MessageView {
    MessageView {
        message_id,
        conversation_id,
        role,
        text: text.to_owned(),
        created_at: Timestamp::from_millis(created_at),
        seq,
    }
}

/// `message.created` 事件载荷的线上形状。
fn message_payload(
    conversation_id: ConversationId,
    message_id: MessageId,
    role: &str,
    text: &str,
    created_at: i64,
) -> serde_json::Value {
    serde_json::json!({
        "message_id": message_id.to_string(),
        "conversation_id": conversation_id.to_string(),
        "role": role,
        "text": text,
        "created_at": created_at,
    })
}

#[test]
fn conversation_upsert_get_and_list_orders_by_updated_at() {
    let mut store = store();
    let account = AccountId::new();

    let old = ConversationId::new();
    let middle = ConversationId::new();
    let newest = ConversationId::new();

    // 故意乱序写入，验证列表按 updated_at 升序而不是写入顺序。
    let newest_view = conversation_view(newest, Some("最新"), BASE, BASE + 2 * MINUTE);
    let old_view = conversation_view(old, None, BASE, BASE);
    let middle_view = conversation_view(middle, Some("中间"), BASE, BASE + MINUTE);
    store.upsert_conversation(account, &newest_view).unwrap();
    store.upsert_conversation(account, &old_view).unwrap();
    store.upsert_conversation(account, &middle_view).unwrap();

    assert_eq!(
        store.get_conversation(account, middle).unwrap(),
        Some(middle_view.clone())
    );
    // `title: None` 表示尚未命名，不能被读取路径补成空串或占位文案。
    assert_eq!(
        store.get_conversation(account, old).unwrap(),
        Some(old_view.clone())
    );
    assert_eq!(
        store.list_conversations(account, 0).unwrap(),
        vec![old_view.clone(), middle_view.clone(), newest_view.clone()]
    );

    // 覆盖写：同一 conversation_id 只有一行，内容整体替换。
    let renamed = conversation_view(newest, Some("改过的标题"), BASE, BASE + 3 * MINUTE);
    store.upsert_conversation(account, &renamed).unwrap();
    assert_eq!(
        store.get_conversation(account, newest).unwrap(),
        Some(renamed.clone())
    );
    assert_eq!(store.list_conversations(account, 0).unwrap().len(), 3);

    // 账号隔离：同一 conversation_id 在别的账号下不可见。
    let other = AccountId::new();
    assert!(store.get_conversation(other, newest).unwrap().is_none());
    assert!(store.list_conversations(other, 0).unwrap().is_empty());
}

#[test]
fn conversation_title_over_limit_is_corrupt_and_nothing_is_written() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    let too_long = "标".repeat(CONVERSATION_TITLE_MAX_LEN + 1);
    let error = store
        .upsert_conversation(
            account,
            &conversation_view(conversation, Some(&too_long), BASE, BASE),
        )
        .unwrap_err();
    assert!(matches!(error, StorageError::Corrupt(_)), "{error:?}");
    assert!(
        store
            .get_conversation(account, conversation)
            .unwrap()
            .is_none()
    );

    // 正好等于上限是合法的（按字符数而不是字节数：120 个汉字必须通过）。
    let at_limit = "标".repeat(CONVERSATION_TITLE_MAX_LEN);
    store
        .upsert_conversation(
            account,
            &conversation_view(conversation, Some(&at_limit), BASE, BASE),
        )
        .unwrap();
    assert_eq!(
        store
            .get_conversation(account, conversation)
            .unwrap()
            .unwrap()
            .title,
        Some(at_limit)
    );
}

#[test]
fn messages_append_get_and_page_by_seq() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let ids: Vec<MessageId> = (0..5).map(|_| MessageId::new()).collect();

    // 乱序写入：读取必须按 seq 升序，而不是按写入顺序。
    // seq 取 1..=5：线上事件序号从 1 开始，0 是“尚未分配”的保留值。
    for (index, slot) in [3_usize, 0, 4, 1, 2].iter().enumerate() {
        let seq = u64::try_from(*slot).unwrap() + 1;
        store
            .append_message(
                account,
                &message_view(
                    conversation,
                    ids[*slot],
                    MessageRole::User,
                    &format!("第 {seq} 条"),
                    seq,
                    BASE + i64::try_from(index).unwrap(),
                ),
            )
            .unwrap();
    }

    let all = store
        .list_messages(account, conversation, 0, usize::MAX)
        .unwrap();
    // 超过上限的 limit 被截断而不是报错（读路径宽松），因此 5 条全部返回。
    assert_eq!(
        all.iter().map(|view| view.seq).collect::<Vec<u64>>(),
        vec![1, 2, 3, 4, 5]
    );

    // after_seq_exclusive 是开区间：after=1 的第一条是 seq=2。
    let page = store.list_messages(account, conversation, 1, 2).unwrap();
    assert_eq!(
        page.iter().map(|view| view.seq).collect::<Vec<u64>>(),
        vec![2, 3]
    );
    let tail = store.list_messages(account, conversation, 3, 1000).unwrap();
    assert_eq!(
        tail.iter().map(|view| view.seq).collect::<Vec<u64>>(),
        vec![4, 5]
    );

    // limit == 0 返回空（只探测“有没有新消息”的常见用法），超界游标也返回空。
    assert!(
        store
            .list_messages(account, conversation, 0, 0)
            .unwrap()
            .is_empty()
    );
    assert!(
        store
            .list_messages(account, conversation, u64::MAX, 10)
            .unwrap()
            .is_empty()
    );

    let single = store
        .get_message(account, conversation, ids[2])
        .unwrap()
        .unwrap();
    assert_eq!(single.text, "第 3 条");
    assert_eq!(single.role, MessageRole::User);

    // 账号或会话隔离：换账号、换会话都读不到。
    let other = AccountId::new();
    assert!(
        store
            .get_message(other, conversation, ids[2])
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .list_messages(other, conversation, 0, 10)
            .unwrap()
            .is_empty()
    );
    assert!(
        store
            .list_messages(account, ConversationId::new(), 0, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn repeated_message_append_overwrites_single_row() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let message_id = MessageId::new();

    store
        .append_message(
            account,
            &message_view(
                conversation,
                message_id,
                MessageRole::User,
                "旧内容",
                1,
                BASE,
            ),
        )
        .unwrap();
    // 同一 message_id 覆盖写且不报错：事件重放（cursor 回退、补发重叠）必须幂等。
    store
        .append_message(
            account,
            &message_view(
                conversation,
                message_id,
                MessageRole::User,
                "新内容",
                1,
                BASE + MINUTE,
            ),
        )
        .unwrap();

    let all = store.list_messages(account, conversation, 0, 100).unwrap();
    assert_eq!(all.len(), 1, "同一 message_id 只能有一行");
    assert_eq!(all[0].text, "新内容");
    assert_eq!(all[0].created_at, Timestamp::from_millis(BASE + MINUTE));
}

#[test]
fn message_created_projects_message_and_conversation() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let user_message = MessageId::new();
    let assistant_message = MessageId::new();

    assert_eq!(
        store
            .apply_event(&envelope(
                account,
                &stream,
                1,
                MESSAGE_CREATED,
                message_payload(
                    conversation,
                    user_message,
                    "user",
                    "帮我排一下这周的复习",
                    BASE,
                ),
            ))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );

    // 消息落库。
    let projected = store
        .get_message(account, conversation, user_message)
        .unwrap()
        .unwrap();
    assert_eq!(projected.role, MessageRole::User);
    assert_eq!(projected.text, "帮我排一下这周的复习");
    assert_eq!(projected.seq, 1);
    assert_eq!(projected.created_at, Timestamp::from_millis(BASE));

    // 会话行同时出现：否则 B 打开会话列表根本看不到它。
    let created = store
        .get_conversation(account, conversation)
        .unwrap()
        .expect("消息投影必须同时创建会话行");
    assert_eq!(created.title, None);
    assert_eq!(created.created_at, Timestamp::from_millis(BASE));
    assert_eq!(created.updated_at, Timestamp::from_millis(BASE));
    assert_eq!(
        store.list_conversations(account, 0).unwrap(),
        vec![created],
        "会话必须出现在列表里"
    );

    // 用户改过标题后，后续消息事件不得清掉标题，也不得把 created_at 推到最新消息上。
    store
        .upsert_conversation(
            account,
            &conversation_view(conversation, Some("复习计划"), BASE, BASE),
        )
        .unwrap();

    let second_at = BASE + 5 * MINUTE;
    store
        .apply_event(&envelope(
            account,
            &stream,
            2,
            MESSAGE_CREATED,
            message_payload(
                conversation,
                assistant_message,
                "assistant",
                "先做数学，再做英语",
                second_at,
            ),
        ))
        .unwrap();

    let touched = store
        .get_conversation(account, conversation)
        .unwrap()
        .unwrap();
    assert_eq!(touched.title, Some("复习计划".to_owned()));
    assert_eq!(touched.created_at, Timestamp::from_millis(BASE));
    assert_eq!(touched.updated_at, Timestamp::from_millis(second_at));

    let messages = store.list_messages(account, conversation, 0, 10).unwrap();
    assert_eq!(
        messages
            .iter()
            .map(|view| (view.seq, view.role))
            .collect::<Vec<_>>(),
        vec![(1, MessageRole::User), (2, MessageRole::Assistant)]
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(2));

    // 另一账号完全看不到这个会话与这些消息。
    let other = AccountId::new();
    assert!(
        store
            .get_conversation(other, conversation)
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .list_messages(other, conversation, 0, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn message_created_with_mismatched_stream_is_unsupported_and_cursor_stays_put() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let other_conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let message_id = MessageId::new();

    // 流是 conv:A，载荷却声明 conversation_id = B：写进去会污染两个会话的历史。
    let error = store
        .apply_event(&envelope(
            account,
            &stream,
            1,
            MESSAGE_CREATED,
            message_payload(other_conversation, message_id, "user", "不该落库", BASE),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert!(
        store
            .get_message(account, conversation, message_id)
            .unwrap()
            .is_none()
    );
    assert!(
        store
            .list_messages(account, other_conversation, 0, 10)
            .unwrap()
            .is_empty()
    );
    assert!(store.list_conversations(account, 0).unwrap().is_empty());
}

#[test]
fn message_payload_with_missing_or_unknown_role_is_unsupported() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let message_id = MessageId::new();

    // 缺 role：不能默认成 user，错角色会污染 AI 上下文。
    let mut missing_role = message_payload(conversation, message_id, "user", "x", BASE);
    missing_role.as_object_mut().unwrap().remove("role");
    let error = store
        .apply_event(&envelope(
            account,
            &stream,
            1,
            MESSAGE_CREATED,
            missing_role,
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");

    // role 非法：同样拒绝，而不是挑一个近似值。
    let error = store
        .apply_event(&envelope(
            account,
            &stream,
            1,
            MESSAGE_CREATED,
            message_payload(conversation, message_id, "robot", "x", BASE),
        ))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");

    // 缺 message_id：无法定幂等键。
    let mut missing_id = message_payload(conversation, message_id, "user", "x", BASE);
    missing_id.as_object_mut().unwrap().remove("message_id");
    let error = store
        .apply_event(&envelope(account, &stream, 1, MESSAGE_CREATED, missing_id))
        .unwrap_err();
    assert!(matches!(error, StorageError::Unsupported(_)), "{error:?}");

    // 三次失败都没有推进 cursor，也没有写入任何行。
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .is_empty()
    );
    assert!(store.list_conversations(account, 0).unwrap().is_empty());
}

#[test]
fn message_payload_declared_account_must_match_event_account() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let message_id = MessageId::new();
    let foreign = AccountId::new();

    let mut payload = message_payload(conversation, message_id, "user", "冒充", BASE);
    payload["account_id"] = serde_json::Value::String(foreign.to_string());

    let error = store
        .apply_event(&envelope(account, &stream, 1, MESSAGE_CREATED, payload))
        .unwrap_err();
    assert!(matches!(error, StorageError::Conflict(_)), "{error:?}");
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert!(
        store
            .get_message(account, conversation, message_id)
            .unwrap()
            .is_none()
    );
    assert!(store.list_conversations(account, 0).unwrap().is_empty());
}

#[test]
fn duplicate_message_event_is_duplicate_and_not_inserted_twice() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let message_id = MessageId::new();

    let event = envelope(
        account,
        &stream,
        1,
        MESSAGE_CREATED,
        message_payload(conversation, message_id, "user", "只应有一条", BASE),
    );
    store.apply_event(&event).unwrap();
    // 同一条事件再来一次：cursor 挡住，返回 Duplicate，不重复插入。
    assert_eq!(
        store.apply_event(&event).unwrap(),
        ApplyOutcome::Duplicate { cursor: 1 }
    );

    assert_eq!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), Some(1));
}

#[test]
fn gapped_message_event_does_not_advance_cursor() {
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let first = MessageId::new();
    let second = MessageId::new();

    // 先来 seq=2：空洞，必须暂停这条流而不是先应用后继事件。
    assert_eq!(
        store
            .apply_event(&envelope(
                account,
                &stream,
                2,
                MESSAGE_CREATED,
                message_payload(conversation, second, "assistant", "后一条", BASE + MINUTE),
            ))
            .unwrap(),
        ApplyOutcome::Gap { cursor: 0, got: 2 }
    );
    assert_eq!(store.cursor(account, &stream).unwrap(), None);
    assert!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .is_empty()
    );
    assert!(store.list_conversations(account, 0).unwrap().is_empty());

    // 补上 seq=1 之后，seq=2 才能应用。
    assert_eq!(
        store
            .apply_event(&envelope(
                account,
                &stream,
                1,
                MESSAGE_CREATED,
                message_payload(conversation, first, "user", "前一条", BASE),
            ))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 1 }
    );
    assert_eq!(
        store
            .apply_event(&envelope(
                account,
                &stream,
                2,
                MESSAGE_CREATED,
                message_payload(conversation, second, "assistant", "后一条", BASE + MINUTE),
            ))
            .unwrap(),
        ApplyOutcome::Applied { cursor: 2 }
    );
    assert_eq!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .iter()
            .map(|view| view.seq)
            .collect::<Vec<u64>>(),
        vec![1, 2]
    );
}

#[test]
fn migrated_database_exposes_writable_conversations_and_messages_tables() {
    let (root, path) = temp_db_path();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let message_id = MessageId::new();
    let view = conversation_view(conversation, Some("迁移后写入"), BASE, BASE);

    {
        let mut store = SqliteStore::open(&path).unwrap();
        store.migrate().unwrap();
        assert_eq!(store.schema_version().unwrap(), 10);
        store.upsert_conversation(account, &view).unwrap();
        store
            .append_message(
                account,
                &message_view(
                    conversation,
                    message_id,
                    MessageRole::System,
                    "系统提示",
                    1,
                    BASE,
                ),
            )
            .unwrap();
    }

    // 重新打开：迁移幂等、版本仍是 7、数据仍在，说明 v7 的表确实落到了磁盘。
    {
        let store = SqliteStore::open(&path).unwrap();
        store.migrate().unwrap();
        assert_eq!(store.schema_version().unwrap(), 10);
        assert_eq!(
            store.get_conversation(account, conversation).unwrap(),
            Some(view)
        );
        assert_eq!(
            store
                .get_message(account, conversation, message_id)
                .unwrap(),
            Some(message_view(
                conversation,
                message_id,
                MessageRole::System,
                "系统提示",
                1,
                BASE,
            ))
        );
    }

    // 直接查表确认 v7 的列齐全（role 以规范字符串落库）。
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        let (role, text, seq): (String, String, i64) = conn
            .query_row(
                "SELECT role, text, seq FROM messages
                 WHERE account_id = ?1 AND conversation_id = ?2 AND message_id = ?3",
                rusqlite::params![
                    account.to_string(),
                    conversation.to_string(),
                    message_id.to_string()
                ],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(role, "system");
        assert_eq!(text, "系统提示");
        assert_eq!(seq, 1);

        let title: Option<String> = conn
            .query_row(
                "SELECT title FROM conversations WHERE account_id = ?1 AND conversation_id = ?2",
                rusqlite::params![account.to_string(), conversation.to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title.as_deref(), Some("迁移后写入"));
    }

    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn append_message_with_pending_makes_conversation_visible_immediately() {
    // 回归：之前 `append_message_with_pending` 只写 messages 不写 conversations，
    // 于是「新建会话 -> 发第一条消息」期间会话在侧边栏里消失，直到服务端事件回环。
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    let message = message_view(
        conversation,
        MessageId::new(),
        MessageRole::User,
        "hi",
        0,
        1_700_000_000_000,
    );
    let op = PendingOp {
        account_id: account,
        op_id: OpId::new(),
        stream_id: StreamId::conversation(conversation),
        kind: "message.created".to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload: serde_json::json!({ "text": "hi" }),
        state: PendingOpState::Pending,
        created_at: Timestamp::from_millis(1_700_000_000_000),
        retry_count: 0,
        last_error: None,
    };
    store
        .append_message_with_pending(account, &message, &op)
        .expect("写入消息");

    let listed = store.list_conversations(account, 0).expect("列出会话");
    assert_eq!(listed.len(), 1, "新建会话必须在发第一条消息后立刻可见");
    assert_eq!(listed[0].conversation_id, conversation);
    assert!(listed[0].title.is_none(), "乐观写入不应凭空造标题");

    // 同一会话的第二条消息不应产生第二个会话行。
    let second = message_view(
        conversation,
        MessageId::new(),
        MessageRole::User,
        "hi again",
        0,
        1_700_000_001_000,
    );
    let second_op = PendingOp {
        account_id: account,
        op_id: OpId::new(),
        stream_id: StreamId::conversation(conversation),
        kind: "message.created".to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload: serde_json::json!({ "text": "hi again" }),
        state: PendingOpState::Pending,
        created_at: Timestamp::from_millis(1_700_000_001_000),
        retry_count: 0,
        last_error: None,
    };
    store
        .append_message_with_pending(account, &second, &second_op)
        .expect("写入第二条");
    assert_eq!(store.list_conversations(account, 0).expect("列出").len(), 1);
}

#[test]
fn list_tasks_orders_by_due_then_created_and_honours_limit() {
    // v8 把排序从「全表加载后 Rust 端排」改成 SQL `ORDER BY`。
    // 顺序必须与旧实现完全一致：有 due 的按 due 升序，无 due 的排最后。
    let mut store = store();
    let account = AccountId::new();

    let no_due = make_task(account, "no-due", None, 3_000);
    let late_due = make_task(account, "due-100", Some(100), 2_000);
    let early_due = make_task(account, "due-50", Some(50), 1_000);
    // 故意以无序插入，确保排序来自查询而不是插入顺序。
    store.upsert_task(&late_due).expect("写入 due-100");
    store.upsert_task(&no_due).expect("写入 no-due");
    store.upsert_task(&early_due).expect("写入 due-50");

    let all = store.list_tasks(account, 0).expect("列出任务");
    let titles: Vec<&str> = all.iter().map(|task| task.title.as_str()).collect();
    assert_eq!(titles, vec!["due-50", "due-100", "no-due"]);

    let limited = store.list_tasks(account, 2).expect("限量列出");
    assert_eq!(limited.len(), 2, "limit 必须在 SQL 层截断");
    assert_eq!(limited[0].title, "due-50");
    assert_eq!(limited[1].title, "due-100");
}

#[test]
fn list_unconfirmed_returns_only_seq_zero_in_creation_order() {
    // 回归：会话首页曾经用 `pending_ops` 全量扫描 + 每条一次 `get_message` 的 N+1，
    // 离线积压 100 条消息时就是 100 次额外点查。现在由一条带索引的查询完成。
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    let confirmed = message_view(
        conversation,
        MessageId::new(),
        MessageRole::Assistant,
        "confirmed",
        1,
        1_000,
    );
    store
        .append_message(account, &confirmed)
        .expect("写入已确认");

    let newer = message_view(
        conversation,
        MessageId::new(),
        MessageRole::User,
        "newer",
        0,
        2_000,
    );
    let older = message_view(
        conversation,
        MessageId::new(),
        MessageRole::User,
        "older",
        0,
        1_500,
    );
    store.append_message(account, &newer).expect("写入 newer");
    store.append_message(account, &older).expect("写入 older");

    let pending = store
        .list_unconfirmed(account, conversation, 10)
        .expect("列出未确认");
    assert_eq!(pending.len(), 2, "只返回 seq = 0 的本地未确认消息");
    assert_eq!(pending[0].text, "older", "按 created_at 升序");
    assert_eq!(pending[1].text, "newer");

    assert!(
        store
            .list_unconfirmed(account, conversation, 0)
            .expect("limit=0")
            .is_empty(),
        "limit = 0 表示只探测，不返回内容"
    );

    // 另一会话的未确认消息不得串进来。
    assert!(
        store
            .list_unconfirmed(account, ConversationId::new(), 10)
            .expect("另一会话")
            .is_empty()
    );
}

#[test]
fn run_delta_appends_in_engine_and_terminal_text_wins() {
    // v8 把 `run.delta` 从「读全文 -> clone -> push_str -> 整行回写」改成
    // `UPDATE runs SET text = text || ?`。语义必须不变：
    // 追加、snapshot 替换、终态文本优先。
    let mut store = store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let run_id = RunId::new();
    let stream = StreamId::run(run_id);

    let started = envelope(
        account,
        &stream,
        1,
        RUN_STARTED,
        serde_json::json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation.to_string(),
            "status": "running",
        }),
    );
    store.apply_event(&started).expect("启动");

    for (seq, chunk) in [(2u64, "你"), (3, "好"), (4, "世界")] {
        store
            .apply_event(&envelope(
                account,
                &stream,
                seq,
                RUN_DELTA,
                run_payload(run_id, conversation, chunk),
            ))
            .expect("追加 delta");
    }
    let view = store
        .get_run(account, run_id)
        .expect("读 run")
        .expect("存在");
    assert_eq!(view.text, "你好世界");
    assert_eq!(view.last_seq, 4);

    // 终态事件携带完整文本：之后到达的 delta 不得覆盖终态文本。
    store
        .apply_event(&envelope(
            account,
            &stream,
            5,
            RUN_COMPLETED,
            serde_json::json!({
                "run_id": run_id.to_string(),
                "conversation_id": conversation.to_string(),
                "text": "你好世界！",
            }),
        ))
        .expect("完成");
    let terminal = store
        .get_run(account, run_id)
        .expect("读 run")
        .expect("存在");
    assert_eq!(terminal.text, "你好世界！");
    assert_eq!(terminal.status, "completed");
}

// ---------------------------------------------------------------------------
// 消息结构化内容（v9）+ 全文索引（v10）
// ---------------------------------------------------------------------------

#[test]
fn message_content_round_trips_and_feeds_the_full_text_index() {
    use rein_domain::message::{MessagePart, MessageState, TextFormat};
    use rein_storage::repo::MessageContent;

    let store = {
        let mut store = SqliteStore::open_in_memory().unwrap();
        store.migrate().unwrap();
        store
    };
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let message_id = MessageId::new();

    let mut store = store;
    store
        .upsert_conversation(
            account,
            &conversation_view(conversation, Some("结构化"), BASE, BASE),
        )
        .unwrap();
    store
        .append_message(
            account,
            &message_view(
                conversation,
                message_id,
                MessageRole::Assistant,
                "我看了一下。",
                1,
                BASE,
            ),
        )
        .unwrap();

    let content = MessageContent {
        parts: vec![
            MessagePart::Text {
                text: "我看了一下。".to_owned(),
                format: TextFormat::Markdown,
            },
            MessagePart::Step {
                title: "查看今天的日程".to_owned(),
                tool: "agenda.query".to_owned(),
                status: rein_domain::message::StepStatus::Completed,
            },
            MessagePart::Card {
                card: rein_domain::message::CardPayload {
                    kind: "agenda_item".to_owned(),
                    title: "计算机网络".to_owned(),
                    body: "3-401 十点上课".to_owned(),
                    route: Some("/agenda/today".to_owned()),
                },
            },
        ],
        state: MessageState::Final,
        run_id: Some(RunId::new()),
    };

    // 1) 写回：必须命中已有消息行。
    assert!(
        store
            .put_message_content(account, conversation, message_id, &content)
            .unwrap()
    );

    // 2) 读回：parts 逐字段相等（含 state 与 run_id）。
    let read = store
        .get_message_content(account, conversation, message_id)
        .unwrap()
        .expect("刚写进去的内容必须读得出来");
    assert_eq!(read, content);

    // 3) 索引：卡片正文里的三字片段能被 MATCH 命中——证明"卡片进索引"不是纸面承诺。
    let hits = store
        .search_messages(account, "十点上课", None, 10)
        .unwrap();
    assert_eq!(hits.len(), 1, "卡片正文必须进全文索引");
    assert_eq!(hits[0].message_id, message_id);
    assert!(
        hits[0].snippet.contains("十点上课"),
        "命中片段必须带出关键词：{}",
        hits[0].snippet
    );

    // 两字查询走 LIKE 降级：trigram 匹配不到两字，但它仍然必须搜得到。
    let short = store.search_messages(account, "上课", None, 10).unwrap();
    assert_eq!(short.len(), 1, "两字查询必须降级到 LIKE 并命中");

    // 4) 覆盖写要能把旧词从索引里删掉（否则搜索会命中"已经不存在的内容"）。
    let mut narrowed = content.clone();
    narrowed
        .parts
        .retain(|part| !matches!(part, MessagePart::Card { .. }));
    narrowed.parts.push(MessagePart::Text {
        text: "改成了别的说法".to_owned(),
        format: TextFormat::Plain,
    });
    assert!(
        store
            .put_message_content(account, conversation, message_id, &narrowed)
            .unwrap()
    );
    let stale = store
        .search_messages(account, "十点上课", None, 10)
        .unwrap();
    assert!(stale.is_empty(), "被删掉的 part 必须同时从索引里消失");
    let fresh = store
        .search_messages(account, "别的说法", None, 10)
        .unwrap();
    assert_eq!(fresh.len(), 1, "新内容必须立刻可搜");
}

#[test]
fn message_content_falls_back_to_text_for_rows_written_before_v9() {
    use rein_domain::message::MessageState;

    let mut store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let legacy = MessageId::new();

    store
        .upsert_conversation(
            account,
            &conversation_view(conversation, Some("老消息"), BASE, BASE),
        )
        .unwrap();
    // 只写正文、不写 parts：模拟 v9 之前写入的行。
    store
        .append_message(
            account,
            &message_view(
                conversation,
                legacy,
                MessageRole::User,
                "升级前的一条消息",
                1,
                BASE,
            ),
        )
        .unwrap();

    let content = store
        .get_message_content(account, conversation, legacy)
        .unwrap()
        .expect("老消息必须能读出来");
    assert_eq!(
        content.state,
        MessageState::Final,
        "老消息不能被标成还在生成"
    );
    assert_eq!(content.parts.len(), 1, "老消息合成单段正文");
    match &content.parts[0] {
        rein_domain::message::MessagePart::Text { text, .. } => {
            assert_eq!(text, "升级前的一条消息", "正文不能丢")
        }
        other => panic!("老消息必须合成 Text part，实际是 {other:?}"),
    }
}

#[test]
fn put_message_content_reports_missing_message_row_instead_of_creating_one() {
    use rein_domain::message::MessageState;
    use rein_storage::repo::MessageContent;

    let mut store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    // 没有 conversation / message 行：必须返回 false，而不是凭空插入一条没有 seq 的消息。
    let updated = store
        .put_message_content(
            account,
            conversation,
            MessageId::new(),
            &MessageContent {
                parts: vec![rein_domain::message::MessagePart::Text {
                    text: "孤儿内容".to_owned(),
                    format: rein_domain::message::TextFormat::Plain,
                }],
                state: MessageState::Final,
                run_id: None,
            },
        )
        .unwrap();
    assert!(
        !updated,
        "没有消息行时必须返回 false（顺序错了，不该默默插一行）"
    );
    assert!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .is_empty(),
        "不允许因为写内容而多出一条消息"
    );
}

/// `message.committed` 的投影：补齐 parts、刷新索引，且**不**新建消息行。
#[test]
fn message_committed_event_fills_parts_and_index_without_creating_rows() {
    use rein_domain::message::{MessagePart, MessageState, TextFormat};
    use rein_protocol::event::MESSAGE_COMMITTED;

    let mut store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let message = MessageId::new();
    let stream = StreamId::conversation(conversation);

    store
        .upsert_conversation(
            account,
            &conversation_view(conversation, Some("提交"), BASE, BASE),
        )
        .unwrap();

    // 先有 message.created（带 seq），再谈 message.committed。
    let created = envelope(
        account,
        &stream,
        1,
        rein_protocol::event::MESSAGE_CREATED,
        message_payload(conversation, message, "assistant", "我看看。", BASE),
    );
    store.apply_event(&created).unwrap();

    // 结构化内容在第二轮事件里到达。
    let committed = envelope(
        account,
        &stream,
        2,
        MESSAGE_COMMITTED,
        serde_json::json!({
            "message_id": message.to_string(),
            "conversation_id": conversation.to_string(),
            "role": "assistant",
            "state": "final",
            "run_id": null,
            "parts": [
                { "kind": "text", "text": "我看看。", "format": "markdown" },
                { "kind": "step", "title": "查看今天的日程", "tool": "agenda.query", "status": "completed" }
            ]
        }),
    );
    assert_eq!(
        store.apply_event(&committed).unwrap(),
        ApplyOutcome::Applied { cursor: 2 }
    );

    let content = store
        .get_message_content(account, conversation, message)
        .unwrap()
        .expect("消息必须存在");
    assert_eq!(content.state, MessageState::Final);
    assert_eq!(content.parts.len(), 2);
    assert_eq!(
        content.parts[0],
        MessagePart::Text {
            text: "我看看。".to_owned(),
            format: TextFormat::Markdown
        }
    );

    // 只有 step 里才有的词必须能搜到——证明投影确实刷新了索引。
    let hits = store
        .search_messages(account, "今天的日程", None, 10)
        .unwrap();
    assert_eq!(hits.len(), 1, "步骤内容必须进索引");
    assert_eq!(hits[0].message_id, message);

    // 不允许因为 committed 而多出一条消息。
    assert_eq!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .len(),
        1
    );
}

/// `message.committed` 在没有 `message.created` 时必须显式失败，而不是补插一行。
#[test]
fn message_committed_without_created_is_rejected_and_keeps_cursor() {
    use rein_protocol::event::MESSAGE_COMMITTED;

    let mut store = SqliteStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);

    let orphan = envelope(
        account,
        &stream,
        1,
        MESSAGE_COMMITTED,
        serde_json::json!({
            "message_id": MessageId::new().to_string(),
            "conversation_id": conversation.to_string(),
            "role": "assistant",
            "state": "final",
            "parts": [{ "kind": "text", "text": "孤儿" }]
        }),
    );

    assert!(
        store.apply_event(&orphan).is_err(),
        "找不到消息行必须报错，不能凭空插入"
    );
    assert_eq!(
        store.cursor(account, &stream).unwrap(),
        None,
        "失败时 cursor 不得推进"
    );
    assert!(
        store
            .list_messages(account, conversation, 0, 10)
            .unwrap()
            .is_empty()
    );
}

//! `ServerStore::delete_account_data` 的行为测试：删得干净、只删自己的、失败整体回滚。
//!
//! 这些用例锁定的是「不可逆删除」的几条硬约束：
//!
//! - 十张表里的**每一行**都属于这次删除（包括幂等表里的正文、outbox 里的事件引用）；
//! - 另一个账号的每一行都**原样保留**（事件、流、会话、投影、水位、revison、outbox）；
//! - 再次删除是幂等的，返回全 0 计数；
//! - 删除中途失败（用 SQLite 触发器注入）时**整体回滚**，一行都不能少；
//! - 删除落盘：重新打开同一个文件后数据仍然不在。
//!
//! 测试通过公开 API 与端口 trait 观察行为；唯一的例外是注入失败的那条——它必须绕过
//! 所有写入路径才能制造“删到一半出错”，这与 `tests/projection.rs` 用 `rusqlite` 直接
//! 构造坏行是同一类手法。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{AccountId, ConversationId, DeviceId, EntityId, OpId, PluginId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::timer::{TimerCommand, TimerDoc};
use rein_protocol::event::{AGENDA_ITEM_UPSERTED, TIMER_CHANGED};
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::ports::StoredOp;
use rein_server_core::{
    ConversationPort, EventSink, IdempotencyStore, OutboxQueue, RevisionStore, Sequencer,
};
use rein_server_store::{AccountDeletionReport, ReplayOutcome, ServerStore, StoreError};
use serde_json::{Value, json};

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const BASE_MS: i64 = 1_796_340_000_000;

/// 每个测试独立的临时目录；`Drop` 时连同 WAL 附属文件一起删掉。
struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "rein-server-store-account-delete-{tag}-{}-{unique}",
            std::process::id()
        ));
        // 上一次异常退出可能留下同名目录（pid 复用）：先删再建，保证用例从空目录开始。
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }

    fn db_path(&self) -> PathBuf {
        self.root.join("server.sqlite3")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // 清理失败不影响断言结论；`Drop` 里不能 panic。
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn memory_store() -> ServerStore {
    let store = ServerStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    store
}

fn file_store(path: &Path) -> ServerStore {
    let store = ServerStore::open(path).unwrap();
    store.migrate().unwrap();
    store
}

/// 该账号在一次种子写入里产生的数据，供删除后逐表核对。
struct Seeded {
    device: DeviceId,
    conversation: ConversationId,
    op_ids: Vec<OpId>,
    events: [EventEnvelope; 3],
}

/// 往一条流追加一条事件，同时写 outbox（与真实写路径的“事件 + 扇出缓冲”一致）。
fn append_and_enqueue(
    store: &mut ServerStore,
    account: AccountId,
    stream: &StreamId,
    kind: &str,
    payload: Value,
) -> EventEnvelope {
    let seq = store.next_seq(account, stream).unwrap();
    let event = EventEnvelope::new(
        account,
        stream.clone(),
        seq,
        EventKind::parse(kind).unwrap(),
        Timestamp::from_millis(BASE_MS + i64::try_from(seq).unwrap()),
        payload,
    );
    EventSink::append(store, &event).unwrap();
    OutboxQueue::enqueue(store, &event).unwrap();
    event
}

/// 为一条已经写入的事件补一条幂等记录（模拟真实写命令的 `record`）。
fn record_op(store: &mut ServerStore, device: DeviceId, event: &EventEnvelope) -> OpId {
    let op_id = OpId::new();
    let op = StoredOp {
        account_id: event.account_id,
        device_id: device,
        op_id,
        request_hash: format!("hash-{}-{}", event.stream_id, event.seq),
        stream_id: event.stream_id.clone(),
        seq: event.seq,
        server_ts: event.server_ts,
        event: event.clone(),
        revision: Some(1),
        kind: event.kind.as_str().to_owned(),
        payload: event.payload.clone(),
    };
    IdempotencyStore::record(store, op).unwrap();
    op_id
}

fn agenda_item(account: AccountId, id: EntityId, title: &str) -> AgendaItem {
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
        account_id: account,
        source_plugin: PluginId::parse("rein.timetable").unwrap(),
        source_entity_id: format!("course-{id}"),
        series_id: None,
        title: title.to_owned(),
        start_at_utc: Timestamp::from_millis(BASE_MS),
        end_at_utc: Timestamp::from_millis(BASE_MS + 3_600_000),
        time_zone: None,
        all_day: false,
        recurrence: None,
        status: AgendaStatus::Confirmed,
        priority: Priority::Normal,
        action_route: None,
        revision: 1,
    }
}

fn timer_doc() -> TimerDoc {
    let device = DeviceId::new();
    let mut doc = TimerDoc::new(device);
    doc.apply(
        &TimerCommand::Start,
        Timestamp::from_millis(BASE_MS),
        device,
    )
    .unwrap();
    doc
}

/// 给账号种下三类数据：日程（投影 + 水位）、番茄钟（投影）、一个会话（归属 + 索引 + 消息）。
///
/// 三条事件都写 outbox、三条都记录幂等：删除后这些“附属表”必须与事件一起消失。
fn seed_account(store: &mut ServerStore, account: AccountId, tag: &str) -> Seeded {
    let device = DeviceId::new();
    let agenda_stream = StreamId::agenda(account);
    let timer_stream = StreamId::timer();
    let conversation = ConversationId::new();
    let conversation_stream = StreamId::conversation(conversation);

    // 归属与索引：与 `POST /v1/conversations` 的写入顺序一致（先授权、后展示）。
    store.register_conversation(account, conversation).unwrap();
    store
        .upsert_conversation(
            account,
            conversation,
            Some(&format!("会话-{tag}")),
            Timestamp::from_millis(BASE_MS),
            false,
        )
        .unwrap();

    let agenda = append_and_enqueue(
        store,
        account,
        &agenda_stream,
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(agenda_item(
            account,
            EntityId::new(),
            &format!("日程-{tag}"),
        ))
        .unwrap(),
    );
    let timer = append_and_enqueue(
        store,
        account,
        &timer_stream,
        TIMER_CHANGED,
        serde_json::to_value(timer_doc()).unwrap(),
    );
    let message = append_and_enqueue(
        store,
        account,
        &conversation_stream,
        "message.created",
        json!({ "text": format!("正文-{tag}") }),
    );

    let op_ids = vec![
        record_op(store, device, &agenda),
        record_op(store, device, &timer),
        record_op(store, device, &message),
    ];

    Seeded {
        device,
        conversation,
        op_ids,
        events: [agenda, timer, message],
    }
}

/// 断言账号的数据已经**全部**消失：事件、流、归属、索引、投影、水位、幂等、revision 都查不到。
fn assert_account_is_gone(store: &ServerStore, account: AccountId, seeded: &Seeded) {
    for event in &seeded.events {
        assert_eq!(
            store.event_count(account, &event.stream_id).unwrap(),
            0,
            "事件表里还留着 {}",
            event.stream_id
        );
        assert_eq!(
            store.last_seq(account, &event.stream_id).unwrap(),
            0,
            "流高水位还留着 {}",
            event.stream_id
        );
        match store.replay(account, &event.stream_id, 0, 10).unwrap() {
            ReplayOutcome::Events {
                events,
                cursor,
                has_more,
            } => {
                assert!(events.is_empty(), "删除后仍能补发到事件: {events:?}");
                assert_eq!(cursor, 0);
                assert!(!has_more);
            }
            other => panic!("删除后不应再返回快照要求: {other:?}"),
        }
        assert!(
            RevisionStore::revision(store, account, &event.stream_id)
                .unwrap()
                .is_none(),
            "revision 还留着 {}",
            event.stream_id
        );
    }

    assert!(
        store.list_conversations(account, 0).unwrap().is_empty(),
        "会话索引还留着该账号的标题"
    );
    assert_eq!(
        ConversationPort::conversation_owner(store, seeded.conversation),
        None,
        "会话归属还留着该账号"
    );
    assert!(
        store.agenda_projection(account, 0).unwrap().is_empty(),
        "日程投影还留着条目"
    );
    assert!(
        store.timer_projection(account).unwrap().is_none(),
        "番茄钟投影还留着"
    );
    assert!(
        store.agenda_watermark(account).unwrap().is_none(),
        "投影水位还留着"
    );
    for op_id in &seeded.op_ids {
        assert!(
            IdempotencyStore::lookup(store, account, seeded.device, *op_id)
                .unwrap()
                .is_none(),
            "幂等记录还留着（正文也在里面）"
        );
    }
}

/// 1) 删除只清该账号，十张表都清到，另一个账号一行不少。
#[test]
fn delete_clears_every_table_for_one_account_and_keeps_the_other() {
    let mut store = memory_store();
    let doomed = AccountId::new();
    let kept = AccountId::new();
    let doomed_data = seed_account(&mut store, doomed, "doomed");
    let kept_data = seed_account(&mut store, kept, "kept");

    // 种子阶段：两个账号各 3 条事件、3 条流、1 个会话。
    assert_eq!(store.conversation_count().unwrap(), 2);

    let report = store.delete_account_data(doomed).unwrap();
    assert_eq!(
        report,
        AccountDeletionReport {
            events: 3,
            streams: 3,
            conversation_index: 1,
            conversations: 1,
            agenda_items: 1,
            timer_projection: 1,
            projection_state: 1,
            idempotency: 3,
            revisions: 3,
            outbox: 3,
        },
        "各表删除行数必须与实际种下的数据一致"
    );
    assert_eq!(report.total(), 20);

    assert_account_is_gone(&store, doomed, &doomed_data);

    // 归属表只剩 kept 的那一行；outbox 只剩 kept 的 3 条（全局计数，没有账号参数）。
    assert_eq!(store.conversation_count().unwrap(), 1);
    assert_eq!(store.outbox_len().unwrap(), 3);

    // kept 的数据必须原样还在：事件、流、会话、投影、水位、revision 都逐项核对。
    for event in &kept_data.events {
        assert_eq!(store.event_count(kept, &event.stream_id).unwrap(), 1);
        assert_eq!(store.last_seq(kept, &event.stream_id).unwrap(), event.seq);
        assert!(
            RevisionStore::revision(&store, kept, &event.stream_id)
                .unwrap()
                .is_some()
        );
    }
    let conversations = store.list_conversations(kept, 0).unwrap();
    assert_eq!(conversations.len(), 1);
    assert_eq!(conversations[0].conversation_id, kept_data.conversation);
    assert_eq!(
        ConversationPort::conversation_owner(&store, kept_data.conversation),
        Some(kept)
    );
    assert_eq!(store.agenda_projection(kept, 0).unwrap().len(), 1);
    assert!(store.timer_projection(kept).unwrap().is_some());
    assert!(store.agenda_watermark(kept).unwrap().is_some());
    for op_id in &kept_data.op_ids {
        assert!(
            IdempotencyStore::lookup(&store, kept, kept_data.device, *op_id)
                .unwrap()
                .is_some(),
            "另一个账号的幂等记录被误删了"
        );
    }

    // 删除后的账号可以用同一个账号 id 重新开始：序号从 1 分配，不与旧数据串号。
    let mut store = store;
    assert_eq!(
        store.next_seq(doomed, &StreamId::agenda(doomed)).unwrap(),
        1
    );
}

/// 2) 再删一次是幂等的：不报错，所有计数为 0。
#[test]
fn deleting_twice_reports_zero_rows() {
    let mut store = memory_store();
    let account = AccountId::new();
    seed_account(&mut store, account, "twice");

    let first = store.delete_account_data(account).unwrap();
    assert!(first.events > 0);

    let second = store.delete_account_data(account).unwrap();
    assert_eq!(
        second,
        AccountDeletionReport::default(),
        "第二次删除不应再匹配到任何行"
    );
    assert_eq!(second.total(), 0);
}

/// 3) 删除落盘：重新打开同一个文件后，账号数据仍然不在。
#[test]
fn delete_persists_across_reopen() {
    let dir = TempDir::new("reopen");
    let path = dir.db_path();
    let account = AccountId::new();
    let seeded;

    {
        let mut store = file_store(&path);
        seeded = seed_account(&mut store, account, "reopen");
        let report = store.delete_account_data(account).unwrap();
        assert_eq!(report.events, 3);
    }

    // 句柄已释放：下面的断言只能来自磁盘上的库。
    let store = file_store(&path);
    assert_account_is_gone(&store, account, &seeded);
    assert_eq!(store.delete_account_data(account).unwrap().total(), 0);
}

/// 4) 事务性：删到一半失败（SQLite 触发器注入）→ 整个事务回滚，一行都不能少。
///
/// 用触发器而不是“删一半再 panic”：触发器是**稳定**的失败点（每次都在同一条 DELETE
/// 上触发），不依赖时序，也不需要在生产代码里留测试钩子。它证明的不只是“错误被返回”，
/// 而是前面已经执行过的 DELETE 也被回滚了。
#[test]
fn failed_delete_rolls_back_every_table() {
    let dir = TempDir::new("rollback");
    let path = dir.db_path();
    let mut store = file_store(&path);
    let account = AccountId::new();
    let seeded = seed_account(&mut store, account, "rollback");

    // 在事务中途的某一条 DELETE 上注入失败：`timer_projection` 排在 `events` / `streams` /
    // 会话表之后，因此走到它时前面几张表已经“删过”了——正好检验回滚。
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail_timer_projection_delete
             BEFORE DELETE ON timer_projection
             BEGIN
                 SELECT RAISE(ABORT, 'injected account deletion failure');
             END;",
        )
        .unwrap();
    }

    let error = store.delete_account_data(account).unwrap_err();
    assert!(
        matches!(error, StoreError::Conflict(_)),
        "触发器 ABORT 应折叠成存储冲突，实际: {error:?}"
    );

    // 回滚后每一张表都必须与种子状态一致。
    for event in &seeded.events {
        assert_eq!(
            store.event_count(account, &event.stream_id).unwrap(),
            1,
            "事件在失败删除后被回滚丢掉了: {}",
            event.stream_id
        );
        assert_eq!(
            store.last_seq(account, &event.stream_id).unwrap(),
            event.seq,
            "流高水位被失败的删除弄丢了: {}",
            event.stream_id
        );
    }
    let conversations = store.list_conversations(account, 0).unwrap();
    assert_eq!(conversations.len(), 1, "会话索引被失败的删除丢掉了");
    assert_eq!(conversations[0].conversation_id, seeded.conversation);
    assert_eq!(
        ConversationPort::conversation_owner(&store, seeded.conversation),
        Some(account),
        "会话归属被失败的删除丢掉了"
    );
    assert_eq!(store.agenda_projection(account, 0).unwrap().len(), 1);
    assert!(store.timer_projection(account).unwrap().is_some());
    assert_eq!(
        store.agenda_watermark(account).unwrap(),
        Some((1, 0)),
        "投影水位被失败的删除丢掉了"
    );
    for op_id in &seeded.op_ids {
        assert!(
            IdempotencyStore::lookup(&store, account, seeded.device, *op_id)
                .unwrap()
                .is_some(),
            "幂等记录在失败删除后被回滚丢掉了"
        );
    }
    assert_eq!(
        store.outbox_len().unwrap(),
        3,
        "outbox 行被失败的删除丢掉了"
    );
}

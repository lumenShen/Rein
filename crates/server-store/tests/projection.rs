//! v3 投影表的集成测试：迁移、同事务维护、回填与「高水位落后」的可检测性。
//!
//! 测试只通过公开 API 与（少数必要的）原始 SQL 观察行为：
//!
//! - 写入一律走 `Sequencer::next_seq` + `EventSink::append`（与 `CommandService` 的真实
//!   写路径同形），因此测的是「写路径有没有维护投影」，而不是某个私有函数；
//! - 「v2 时代的库」用原始 SQL 把投影表删掉、把 `user_version` 改回 2 来构造：这正是
//!   升级前的磁盘状态，且不需要为测试在生产代码里开后门。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{AccountId, DeviceId, EntityId, PluginId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::timer::{TimerCommand, TimerDoc};
use rein_protocol::event::{AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED, TIMER_CHANGED};
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::{ConversationPort, EventSink, Sequencer};
use rein_server_store::{MIGRATIONS, ServerStore};
use serde_json::{Value, json};

/// 固定的基准时间（UTC 毫秒），避免测试依赖运行机器的时钟。
const BASE_MS: i64 = 1_700_000_000_000;

/// 每个测试独立的临时目录；`Drop` 时连同 WAL 附属文件一起删掉。
struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("rein-projection-{}-{unique}", std::process::id()));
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

/// 往某条流追加一条事件，返回分配到的 `seq`。
fn append(
    store: &mut ServerStore,
    account: AccountId,
    stream: &StreamId,
    kind: &str,
    payload: Value,
) -> u64 {
    let seq = store.next_seq(account, stream).unwrap();
    let event = EventEnvelope::new(
        account,
        stream.clone(),
        seq,
        EventKind::parse(kind).unwrap(),
        Timestamp::from_millis(BASE_MS + i64::try_from(seq).unwrap() * 10),
        payload,
    );
    EventSink::append(store, &event).unwrap();
    seq
}

fn agenda_item(account: AccountId, id: EntityId, title: &str, revision: u64) -> AgendaItem {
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
        revision,
    }
}

fn append_upsert(store: &mut ServerStore, account: AccountId, item: &AgendaItem) -> u64 {
    append(
        store,
        account,
        &StreamId::agenda(account),
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(item).unwrap(),
    )
}

fn append_delete(store: &mut ServerStore, account: AccountId, item_id: EntityId) -> u64 {
    append(
        store,
        account,
        &StreamId::agenda(account),
        AGENDA_ITEM_DELETED,
        json!({ "id": item_id.as_uuid().to_string() }),
    )
}

/// 一份已经 `start` 的番茄钟快照（与写端点落库的形状一致：裸快照）。
fn timer_doc(revision: u64) -> TimerDoc {
    let device = DeviceId::new();
    let mut doc = TimerDoc::new(device);
    doc.revision = revision;
    doc.apply(
        &TimerCommand::Start,
        Timestamp::from_millis(BASE_MS),
        device,
    )
    .unwrap();
    // `apply` 会自增 revision；固定成调用方要的值，方便断言「投影记的是载荷里的 revision」。
    doc.revision = revision;
    doc
}

fn append_timer(store: &mut ServerStore, account: AccountId, doc: &TimerDoc) -> u64 {
    append(
        store,
        account,
        &StreamId::timer(),
        TIMER_CHANGED,
        serde_json::to_value(doc).unwrap(),
    )
}

/// 把一份 v3 库退回「v2 时代」的磁盘状态：删掉投影表、`user_version` 改回 2。
///
/// 这就是升级前真实存在的库形状——回填逻辑只应在迁移 v3 时运行一次，用这个状态才能
/// 测到它，而不是测得「新写入的投影看起来对」。
fn downgrade_to_v2(path: &Path) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute_batch(
        "DROP TABLE IF EXISTS agenda_projection;
         DROP TABLE IF EXISTS timer_projection;
         PRAGMA user_version = 2;",
    )
    .unwrap();
}

/// 原始 SQL 读一行投影的高水位（我们在生产代码里只暴露了聚合值，这里要构造「丢一行」）。
fn delete_projection_row(path: &Path, account: AccountId, item_id: EntityId) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute(
        "DELETE FROM agenda_projection WHERE account_id = ?1 AND item_id = ?2",
        rusqlite::params![account.to_string(), item_id.to_string()],
    )
    .unwrap();
}

fn rewind_watermark(path: &Path, account: AccountId, seq: i64) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute(
        "UPDATE projection_state SET agenda_seq = ?2 WHERE account_id = ?1",
        rusqlite::params![account.to_string(), seq],
    )
    .unwrap();
}

/// 1) 迁移到 v3：版本号写进 `user_version`，v1/v2 的表与数据都还在。
#[test]
fn migration_v3_records_version_and_keeps_earlier_tables() {
    let dir = TempDir::new();
    let account = AccountId::new();
    let conversation = rein_domain::ids::ConversationId::new();
    let stream = StreamId::conversation(conversation);

    let latest = MIGRATIONS.last().unwrap().version;
    assert_eq!(latest, 4, "v4 是投影水位表");
    assert_eq!(
        MIGRATIONS.iter().map(|m| m.version).collect::<Vec<_>>(),
        vec![1, 2, 3, 4],
        "迁移版本号必须从 1 连续递增"
    );

    {
        let mut store = file_store(&dir.db_path());
        assert_eq!(store.schema_version().unwrap(), 4);
        // v1 的归属表与事件表仍然可用。
        store.register_conversation(account, conversation).unwrap();
        append(
            &mut store,
            account,
            &stream,
            "message.created",
            json!({ "text": "你好" }),
        );
        // v2 的会话索引仍然可用。
        store
            .upsert_conversation(
                account,
                conversation,
                Some("迁移测试"),
                Timestamp::from_millis(BASE_MS),
                false,
            )
            .unwrap();
    }

    // 重新打开：迁移幂等，v1/v2 数据都还在。
    let store = file_store(&dir.db_path());
    assert_eq!(store.schema_version().unwrap(), 4);
    assert_eq!(
        ConversationPort::conversation_owner(&store, conversation),
        Some(account)
    );
    assert_eq!(store.event_count(account, &stream).unwrap(), 1);
    let rows = store.list_conversations(account, 200).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].title.as_deref(), Some("迁移测试"));
}

/// 2) `agenda.item_upserted` → 投影有行，`revision` / `seq` / 高水位都对。
#[test]
fn agenda_upsert_writes_projection_row() {
    let mut store = memory_store();
    let account = AccountId::new();
    let item = agenda_item(account, EntityId::new(), "早课", 1);
    let seq = append_upsert(&mut store, account, &item);

    let rows = store.agenda_projection(account, 0).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].item_id, item.id);
    assert_eq!(rows[0].revision, 1);
    assert_eq!(rows[0].seq, seq);
    assert_eq!(
        serde_json::from_str::<AgendaItem>(&rows[0].payload_json).unwrap(),
        item,
        "投影里必须是完整条目（与事件载荷同一份领域 serde）"
    );
    assert_eq!(
        store.agenda_item_revision(account, item.id).unwrap(),
        Some((1, seq))
    );
    assert_eq!(
        store.agenda_projection_high_water(account).unwrap(),
        Some(seq)
    );
    assert_eq!(
        store.agenda_projection_high_water(account).unwrap(),
        Some(store.last_seq(account, &StreamId::agenda(account)).unwrap()),
        "维护正常时，投影高水位必须追平流高水位"
    );
}

/// 3) 同 id 再写一次 → 覆盖（不新增行），revision 与 seq 前进。
#[test]
fn second_upsert_replaces_row_and_advances_revision() {
    let mut store = memory_store();
    let account = AccountId::new();
    let id = EntityId::new();
    let first = agenda_item(account, id, "早课", 1);
    let second = agenda_item(account, id, "早课（改）", 2);
    assert_eq!(append_upsert(&mut store, account, &first), 1);
    assert_eq!(append_upsert(&mut store, account, &second), 2);

    let rows = store.agenda_projection(account, 0).unwrap();
    assert_eq!(rows.len(), 1, "同 id 必须覆盖而不是新增行");
    assert_eq!(rows[0].revision, 2);
    assert_eq!(rows[0].seq, 2);
    let stored: AgendaItem = serde_json::from_str(&rows[0].payload_json).unwrap();
    assert_eq!(stored.title, "早课（改）");
    assert_eq!(
        store.agenda_item_revision(account, id).unwrap(),
        Some((2, 2))
    );
}

/// 4) `agenda.item_deleted` → 投影行消失；删除本身不推进高水位（记录这一代价）。
#[test]
fn delete_removes_projection_row() {
    let mut store = memory_store();
    let account = AccountId::new();
    let kept = agenda_item(account, EntityId::new(), "保留", 1);
    let doomed = agenda_item(account, EntityId::new(), "删掉", 1);
    append_upsert(&mut store, account, &kept);
    append_upsert(&mut store, account, &doomed);
    let delete_seq = append_delete(&mut store, account, doomed.id);

    let rows = store.agenda_projection(account, 0).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].item_id, kept.id);
    assert_eq!(
        store.agenda_item_revision(account, doomed.id).unwrap(),
        None
    );

    // v4 之前这里是「高水位停在最后一条仍存在的行上 → 读路径永久回退折叠」。
    // 那是个真实的性能缺陷（删除之后每次读都变成 O(事件数)），已由 `projection_state`
    // 水位表修掉：删除也推进水位，所以高水位必须**追平**流高水位。
    assert_eq!(
        store.agenda_projection_high_water(account).unwrap(),
        Some(delete_seq),
        "删除也必须推进水位，否则读路径永久回退折叠"
    );
    assert_eq!(
        store.agenda_projection_high_water(account).unwrap(),
        Some(store.last_seq(account, &StreamId::agenda(account)).unwrap()),
        "删除后投影水位必须追平流高水位"
    );
}

/// 5) `timer.changed` → 单行覆盖，revision 与 seq 取最新一条。
#[test]
fn timer_changed_overwrites_single_row() {
    let mut store = memory_store();
    let account = AccountId::new();
    let first = timer_doc(1);
    let second = timer_doc(2);
    assert_eq!(append_timer(&mut store, account, &first), 1);
    assert_eq!(append_timer(&mut store, account, &second), 2);

    let row = store
        .timer_projection(account)
        .unwrap()
        .expect("投影必须存在");
    assert_eq!(row.revision, 2);
    assert_eq!(row.seq, 2);
    let stored: TimerDoc = serde_json::from_str(&row.payload_json).unwrap();
    assert_eq!(stored, second, "投影里必须是完整 TimerDoc（整份覆盖）");

    // 另一个账号看不到这份投影（按账号隔离）。
    assert_eq!(store.timer_projection(AccountId::new()).unwrap(), None);
}

/// 6) 回填：v2 库里的历史事件在迁移到 v3 时折进投影。
#[test]
fn backfill_rebuilds_projection_from_existing_events() {
    let dir = TempDir::new();
    let account = AccountId::new();
    let id = EntityId::new();
    let kept = agenda_item(account, id, "第一次", 1);
    let updated = agenda_item(account, id, "第二次", 2);
    let doomed = agenda_item(account, EntityId::new(), "会被删掉", 1);
    let doc = timer_doc(3);

    {
        let mut store = file_store(&dir.db_path());
        append_upsert(&mut store, account, &kept);
        append_upsert(&mut store, account, &updated);
        append_upsert(&mut store, account, &doomed);
        append_delete(&mut store, account, doomed.id);
        append_timer(&mut store, account, &doc);
    }
    // 退回 v2：投影表消失，历史事件仍在。
    downgrade_to_v2(&dir.db_path());

    let store = file_store(&dir.db_path());
    assert_eq!(store.schema_version().unwrap(), 4);
    let report = store.last_backfill().expect("迁移 v3 必须报告回填结果");
    assert_eq!(report.skipped, 0, "没有坏载荷就不该跳过任何事件");
    assert_eq!(
        report.applied, 5,
        "4 条日程事件 + 1 条番茄钟事件都应当被应用"
    );

    let rows = store.agenda_projection(account, 0).unwrap();
    assert_eq!(rows.len(), 1, "被删除的条目不该出现在回填结果里");
    assert_eq!(rows[0].item_id, id);
    assert_eq!(rows[0].revision, 2, "同 id 必须按流序覆盖到最后一条");
    assert_eq!(rows[0].seq, 2);
    let stored: AgendaItem = serde_json::from_str(&rows[0].payload_json).unwrap();
    assert_eq!(stored.title, "第二次");

    let timer = store
        .timer_projection(account)
        .unwrap()
        .expect("番茄钟投影");
    assert_eq!(timer.revision, 3);
    assert_eq!(timer.seq, 1);
}

/// 7) 回填遇到坏载荷：跳过、计数，迁移照常成功。
#[test]
fn backfill_skips_corrupt_payloads_and_still_migrates() {
    let dir = TempDir::new();
    let account = AccountId::new();
    let valid = agenda_item(account, EntityId::new(), "好条目", 1);
    let doc = timer_doc(1);

    {
        let mut store = file_store(&dir.db_path());
        append_upsert(&mut store, account, &valid);
        // 写入口不会产生这种载荷（它先用领域 serde 校验），但历史/插件直写可能有。
        append(
            &mut store,
            account,
            &StreamId::agenda(account),
            AGENDA_ITEM_UPSERTED,
            json!({ "title": "缺少 id 与账号" }),
        );
        append_timer(&mut store, account, &doc);
    }
    downgrade_to_v2(&dir.db_path());

    // 迁移必须成功（一条坏载荷不能让整库停在 v2），并如实计数。
    let store = file_store(&dir.db_path());
    assert_eq!(store.schema_version().unwrap(), 4);
    let report = store.last_backfill().expect("迁移 v3 必须报告回填结果");
    assert_eq!(report.skipped, 1, "坏载荷必须被计数，而不是静默忽略");
    assert_eq!(report.applied, 2);

    let rows = store.agenda_projection(account, 0).unwrap();
    assert_eq!(rows.len(), 1, "坏条目不该在投影里留下半条记录");
    assert_eq!(rows[0].item_id, valid.id);
    assert!(store.timer_projection(account).unwrap().is_some());
}

/// 8) 投影高水位落后（人为删掉最新的一行）→ 可检测。
#[test]
fn stale_projection_high_water_is_detectable() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let older = agenda_item(account, EntityId::new(), "旧条目", 1);
    let newest = agenda_item(account, EntityId::new(), "新条目", 1);

    {
        let mut store = file_store(&path);
        append_upsert(&mut store, account, &older);
        append_upsert(&mut store, account, &newest);
    }
    // 模拟「投影维护在某一点之后停掉了 / 数据被外部改动」：最新的一行没了，
    // **水位也跟着回退**。v4 之后高水位读的是 `projection_state`，只删投影行
    // 已经不足以制造 stale——那正是这次修复的意义（删行不再等于「投影停摆」）。
    delete_projection_row(&path, account, newest.id);
    rewind_watermark(&path, account, 1);

    let store = file_store(&path);
    let last_seq = store.last_seq(account, &StreamId::agenda(account)).unwrap();
    let high_water = store.agenda_projection_high_water(account).unwrap();
    assert_eq!(last_seq, 2);
    assert_eq!(high_water, Some(1));
    assert_ne!(
        high_water.unwrap_or(0),
        last_seq,
        "水位对不上时读路径必须回退折叠（判据见 backend::agenda_projection）"
    );
}

/// 9) 重启后投影仍在（它必须是磁盘上的事实，而不是进程内的缓存）。
#[test]
fn projection_survives_restart() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let item = agenda_item(account, EntityId::new(), "跨重启", 4);
    let doc = timer_doc(2);

    {
        let mut store = file_store(&path);
        append_upsert(&mut store, account, &item);
        append_timer(&mut store, account, &doc);
    }

    let store = file_store(&path);
    assert_eq!(
        store.agenda_item_revision(account, item.id).unwrap(),
        Some((4, 1))
    );
    assert_eq!(
        store.agenda_projection_high_water(account).unwrap(),
        Some(1)
    );
    assert_eq!(
        store.timer_projection(account).unwrap().unwrap().revision,
        2
    );
}

/// 10) 投影按账号隔离：一个账号的写入不影响另一个账号的高水位与行。
#[test]
fn projections_are_isolated_by_account() {
    let mut store = memory_store();
    let alice = AccountId::new();
    let bob = AccountId::new();
    let alice_item = agenda_item(alice, EntityId::new(), "Alice", 1);
    let bob_item = agenda_item(bob, EntityId::new(), "Bob", 1);
    append_upsert(&mut store, alice, &alice_item);
    append_upsert(&mut store, bob, &bob_item);
    // Bob 多写一条，高水位与 Alice 不同。
    append_upsert(
        &mut store,
        bob,
        &agenda_item(bob, EntityId::new(), "Bob 2", 1),
    );

    assert_eq!(store.agenda_projection(alice, 0).unwrap().len(), 1);
    assert_eq!(store.agenda_projection(bob, 0).unwrap().len(), 2);
    assert_eq!(store.agenda_projection_high_water(alice).unwrap(), Some(1));
    assert_eq!(store.agenda_projection_high_water(bob).unwrap(), Some(2));
    assert_eq!(
        store.agenda_item_revision(alice, bob_item.id).unwrap(),
        None
    );
}

/// 11) 只有落在对应流上的事件才进投影：写串流的事件不能污染投影。
///
/// 折叠只看得见 `agenda:<本账号>` / `timer:main`；投影若把别处的事件也算进来，就会多出
/// 一个折叠永远看不到的条目，而「投影与折叠等价」正是回退策略成立的前提。
#[test]
fn events_outside_their_stream_are_not_projected() {
    let mut store = memory_store();
    let account = AccountId::new();
    let item = agenda_item(account, EntityId::new(), "写错流", 1);
    let conversation = rein_domain::ids::ConversationId::new();
    // 把一条 agenda upsert 写进会话流（模拟上游写错流）。
    append(
        &mut store,
        account,
        &StreamId::conversation(conversation),
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&item).unwrap(),
    );
    // 把一条 timer.changed 写进日程流。
    append(
        &mut store,
        account,
        &StreamId::agenda(account),
        TIMER_CHANGED,
        serde_json::to_value(timer_doc(1)).unwrap(),
    );

    assert!(
        store.agenda_projection(account, 0).unwrap().is_empty(),
        "写错流的 agenda 事件不该进日程投影"
    );
    assert_eq!(store.timer_projection(account).unwrap(), None);
}

/// 12) 载荷账号与事件账号不一致：不写投影（投影只认本账号的条目）。
#[test]
fn foreign_account_payload_is_not_projected() {
    let mut store = memory_store();
    let account = AccountId::new();
    let foreign = AccountId::new();
    let item = agenda_item(foreign, EntityId::new(), "别人的日程", 1);
    append(
        &mut store,
        account,
        &StreamId::agenda(account),
        AGENDA_ITEM_UPSERTED,
        serde_json::to_value(&item).unwrap(),
    );

    assert!(
        store.agenda_projection(account, 0).unwrap().is_empty(),
        "载荷账号对不上说明数据写串了，必须跳过（与折叠的 corrupt_events 语义一致）"
    );
    // 但事件本身仍在流里：投影跳过不等于丢弃权威事实。
    assert_eq!(
        store
            .event_count(account, &StreamId::agenda(account))
            .unwrap(),
        1
    );
}

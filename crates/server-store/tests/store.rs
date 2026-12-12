//! `rein-server-store` 集成测试：迁移幂等、定序、六端口语义，以及**重启**后的持久性。
//!
//! 测试只通过公开 API 与 trait 观察行为，不直接查表（唯一的例外是“构造坏行”那条：
//! 它必须绕过写入路径才能制造出写入路径永远无法产生的数据）。
//!
//! 重启的写法统一为：写 → 丢句柄 → 重新 `open` 同一文件 → 读。这是本 crate 存在的理由，
//! 因此每条持久性断言都真的换了一个连接，而不是复用内存里的状态。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::ports::{ReplayWindow, StoredOp};
use rein_server_core::{
    CommandContext, CommandService, ConversationPort, EventSink, IdempotencyStore, OutboxQueue,
    RevisionStore, Sequencer, Submission,
};
use rein_server_store::{
    MIGRATIONS, RegistrationError, ReplayGapReason, ReplayOutcome, ServerStore, StoreError,
};
use serde_json::{Value, json};

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const BASE: i64 = 1_796_340_000_000;

/// 每个测试独立的临时目录；`Drop` 时连同 WAL 附属文件一起删掉。
struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("rein-server-store-{}-{unique}", std::process::id()));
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

fn file_store(path: &PathBuf) -> ServerStore {
    let store = ServerStore::open(path).unwrap();
    store.migrate().unwrap();
    store
}

/// 一条字段齐全的事件：重启后必须逐字段相等，缺任一列都算丢数据。
fn event(account: AccountId, stream: &StreamId, seq: u64, device: DeviceId) -> EventEnvelope {
    let mut event = EventEnvelope::new(
        account,
        stream.clone(),
        seq,
        EventKind::parse("message.created").unwrap(),
        Timestamp::from_millis(BASE + i64::try_from(seq).unwrap()),
        json!({ "seq": seq, "text": format!("消息 {seq}") }),
    );
    event.actor_device_id = Some(device);
    event.op_id = Some(OpId::new());
    event.correlation_id = Some(format!("corr-{seq}"));
    event.causation_id = Some(format!("cause-{seq}"));
    event
}

fn stored_op(
    account: AccountId,
    device: DeviceId,
    op_id: OpId,
    request_hash: &str,
    stream: &StreamId,
    seq: u64,
) -> StoredOp {
    StoredOp {
        account_id: account,
        device_id: device,
        op_id,
        request_hash: request_hash.to_owned(),
        stream_id: stream.clone(),
        seq,
        server_ts: Timestamp::from_millis(BASE + 7),
        event: event(account, stream, seq, device),
        revision: Some(1),
        kind: "message.created".to_owned(),
        payload: json!({ "text": "首次提交" }),
    }
}

fn submission(op_id: OpId, stream: &StreamId, kind: &str, payload: Value) -> Submission {
    Submission {
        op_id,
        stream_id: stream.clone(),
        kind: kind.to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload,
    }
}

#[test]
fn migration_is_idempotent_and_records_latest_version() {
    let store = ServerStore::open_in_memory().unwrap();
    assert_eq!(store.schema_version().unwrap(), 0, "打开后尚未迁移");
    store.migrate().unwrap();
    // 用 `MIGRATIONS.last()` 而不是写死数字：新增迁移时这条用例不该变成维护负担，
    // 它检查的是“迁移把版本推到了当前链条的末尾”。
    let latest = MIGRATIONS.last().map_or(0, |migration| migration.version);
    assert_eq!(store.schema_version().unwrap(), latest);
    // 重复迁移必须是无操作：服务每次启动都会调用它。
    store.migrate().unwrap();
    assert_eq!(store.schema_version().unwrap(), latest);
}

#[test]
fn next_seq_starts_at_one_and_is_monotonic() {
    let mut store = memory_store();
    let account = AccountId::new();
    let timer = StreamId::timer();
    let agenda = StreamId::agenda(account);

    assert_eq!(store.next_seq(account, &timer).unwrap(), 1);
    assert_eq!(store.next_seq(account, &timer).unwrap(), 2);
    assert_eq!(store.next_seq(account, &timer).unwrap(), 3);
    // 序号按流独立分配：另一个流从 1 开始。
    assert_eq!(store.next_seq(account, &agenda).unwrap(), 1);
    // 跨账号隔离。
    assert_eq!(store.next_seq(AccountId::new(), &timer).unwrap(), 1);
    assert_eq!(store.last_seq(account, &timer).unwrap(), 3);
}

#[test]
fn restart_keeps_events_and_high_water() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let written: Vec<EventEnvelope> = (1..=3u64)
        .map(|seq| event(account, &stream, seq, device))
        .collect();

    {
        let mut store = file_store(&path);
        for event in &written {
            // 定序与追加是两次调用（端口形状如此），测试按真实写路径的顺序执行。
            assert_eq!(store.next_seq(account, &stream).unwrap(), event.seq);
            store.append(event).unwrap();
        }
    }

    // 句柄已释放：下面的断言只能来自磁盘上的库。
    let store = file_store(&path);
    assert_eq!(
        store.high_water(account, &stream).unwrap(),
        3,
        "重启后序号必须接着原来的高水位，客户端 cursor 才对得上"
    );
    assert_eq!(store.last_seq(account, &stream).unwrap(), 3);
    assert_eq!(store.event_count(account, &stream).unwrap(), 3);

    let outcome = store.replay(account, &stream, 0, 10).unwrap();
    match outcome {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert_eq!(events, written, "读回的事件必须逐字段等于写入的事件");
            assert_eq!(cursor, 3);
            assert!(!has_more);
        }
        other => panic!("应返回连续增量，实际: {other:?}"),
    }
}

#[test]
fn restart_keeps_idempotency_records() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let op_id = OpId::new();
    let op = stored_op(account, device, op_id, "hash-aaa", &stream, 1);

    {
        let mut store = file_store(&path);
        store.record(op.clone()).unwrap();
    }

    let mut store = file_store(&path);
    let found = store.lookup(account, device, op_id).unwrap().unwrap();
    assert_eq!(found.request_hash, "hash-aaa", "首次记录不得被覆盖");
    assert_eq!(found.seq, 1);
    assert_eq!(found.server_ts, op.server_ts);
    assert_eq!(found.revision, Some(1));
    assert_eq!(found.kind, "message.created");
    assert_eq!(found.payload, json!({ "text": "首次提交" }));
    assert_eq!(
        found.event, op.event,
        "幂等记录必须带回首次权威事件，客户端才能替换本地乐观数据"
    );

    // 重启后重复写入同一结果仍然幂等；不同请求体才是协议冲突。
    store.record(op.clone()).unwrap();
    let mut conflicting = op.clone();
    conflicting.request_hash = "hash-bbb".to_owned();
    assert!(matches!(
        store.record(conflicting),
        Err(rein_server_core::ServerError::IdempotencyConflict { op_id: conflict }) if conflict == op_id
    ));
    assert_eq!(
        store
            .lookup(account, device, op_id)
            .unwrap()
            .unwrap()
            .request_hash,
        "hash-aaa",
        "冲突不得覆盖首次记录"
    );
}

#[test]
fn restart_keeps_revision() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let stream = StreamId::timer();

    {
        let store = file_store(&path);
        assert_eq!(store.revision(account, &stream).unwrap(), None);
        store.set_revision(account, &stream, 3).unwrap();
    }

    let store = file_store(&path);
    assert_eq!(
        store.revision(account, &stream).unwrap(),
        Some(3),
        "重启后必须保留 revision，否则乐观并发控制会把并发写当成无冲突"
    );
}

#[test]
fn restart_keeps_conversation_ownership() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    {
        let store = file_store(&path);
        store.register_conversation(account, conversation).unwrap();
        // 同账号重复登记是幂等成功（重启后重放登记会走到这里）。
        store.register_conversation(account, conversation).unwrap();
    }

    let store = file_store(&path);
    assert_eq!(
        store.conversation_owner(conversation),
        Some(account),
        "重启后会话归属必须还在，否则 `conv:` 写入会被误拒或误放"
    );
    assert_eq!(store.conversation_count().unwrap(), 1);
    assert_eq!(store.conversation_owner(ConversationId::new()), None);
}

#[test]
fn set_revision_rejects_rollback() {
    let store = memory_store();
    let account = AccountId::new();
    let stream = StreamId::timer();

    store.set_revision(account, &stream, 3).unwrap();
    // 等值重复是幂等成功。
    store.set_revision(account, &stream, 3).unwrap();
    let error = store.set_revision(account, &stream, 2).unwrap_err();
    assert!(
        matches!(
            error,
            StoreError::RevisionRegression {
                current: 3,
                attempted: 2,
                ..
            }
        ),
        "回退必须被拒绝，实际: {error:?}"
    );
    assert_eq!(
        store.revision(account, &stream).unwrap(),
        Some(3),
        "拒绝后不得改写"
    );
    // 0 表示“未建立”，不能写进表里冒充真实版本。
    assert!(store.set_revision(account, &stream, 0).is_err());
}

#[test]
fn append_rejects_duplicate_seq() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let first = event(account, &stream, 1, device);

    assert_eq!(store.next_seq(account, &stream).unwrap(), 1);
    store.append(&first).unwrap();
    let error = store.append(&first).unwrap_err();
    assert!(
        matches!(error, rein_server_core::ServerError::Backend(_)),
        "重复序号必须报错，而不是静默覆盖：{error:?}"
    );
    assert_eq!(store.event_count(account, &stream).unwrap(), 1);
    let events = match store.replay(account, &stream, 0, 10).unwrap() {
        ReplayOutcome::Events { events, .. } => events,
        other => panic!("应返回增量，实际: {other:?}"),
    };
    assert_eq!(events, vec![first], "已落库的事件不得被覆盖");
}

#[test]
fn replay_returns_contiguous_events_with_cursor() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    for seq in 1..=4u64 {
        store.append(&event(account, &stream, seq, device)).unwrap();
        store.next_seq(account, &stream).unwrap();
    }

    match store.replay(account, &stream, 0, 2).unwrap() {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert_eq!(
                events.iter().map(|event| event.seq).collect::<Vec<_>>(),
                vec![1, 2]
            );
            assert_eq!(cursor, 2);
            assert!(has_more, "还有后续事件时必须显式告知调用方");
        }
        other => panic!("应返回增量，实际: {other:?}"),
    }
    match store.replay(account, &stream, 2, 10).unwrap() {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert_eq!(
                events.iter().map(|event| event.seq).collect::<Vec<_>>(),
                vec![3, 4]
            );
            assert_eq!(cursor, 4);
            assert!(!has_more);
        }
        other => panic!("应返回增量，实际: {other:?}"),
    }
    // 已追平：空增量，cursor 停在请求位置。
    match store.replay(account, &stream, 4, 10).unwrap() {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert!(events.is_empty());
            assert_eq!(cursor, 4);
            assert!(!has_more);
        }
        other => panic!("已追平时应返回空增量，实际: {other:?}"),
    }
}

#[test]
fn replay_requires_snapshot_when_middle_seq_is_missing() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    // 分配了 4 个序号，但第 3 条“追加失败”（崩溃留下的洞）。
    for seq in 1..=4u64 {
        store.next_seq(account, &stream).unwrap();
        if seq == 3 {
            continue;
        }
        store.append(&event(account, &stream, seq, device)).unwrap();
    }

    match store.replay(account, &stream, 0, 10).unwrap() {
        ReplayOutcome::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 4, "快照至少要覆盖到当前高水位");
            assert_eq!(reason, ReplayGapReason::Trimmed, "中段空洞不可增量恢复");
        }
        other => panic!("残缺历史不能冒充完整补发，实际: {other:?}"),
    }
    // 请求起点正好落在空洞上也一样。
    match store.replay(account, &stream, 2, 10).unwrap() {
        ReplayOutcome::SnapshotRequired { reason, .. } => {
            assert_eq!(reason, ReplayGapReason::Trimmed);
        }
        other => panic!("起点缺号必须要求快照，实际: {other:?}"),
    }
}

#[test]
fn replay_of_unknown_stream_is_empty_or_snapshot() {
    let store = memory_store();
    let account = AccountId::new();
    let stream = StreamId::timer();

    match store.replay(account, &stream, 0, 10).unwrap() {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert!(events.is_empty(), "从未建立的流没有可丢的历史");
            assert_eq!(cursor, 0);
            assert!(!has_more);
        }
        other => panic!("应从 0 开始返回空增量，实际: {other:?}"),
    }
    // 客户端声称自己已有历史，而服务端从未建立该流：状态不一致，必须重快照。
    match store.replay(account, &stream, 5, 10).unwrap() {
        ReplayOutcome::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 0);
            assert_eq!(reason, ReplayGapReason::UnknownStream);
        }
        other => panic!("未知流 + 非零 cursor 必须要求快照，实际: {other:?}"),
    }
}

#[test]
fn replay_beyond_high_water_requires_snapshot() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    store.next_seq(account, &stream).unwrap();
    store.append(&event(account, &stream, 1, device)).unwrap();

    match store.replay(account, &stream, 9, 10).unwrap() {
        ReplayOutcome::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 1);
            assert_eq!(reason, ReplayGapReason::WindowExceeded);
        }
        other => panic!("cursor 超过高水位必须要求快照，实际: {other:?}"),
    }
}

#[test]
fn corrupt_kind_row_fails_loudly() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    store_one(&path, account, device, &stream);

    // 写入路径永远写不出坏 kind，只能直接改库来模拟“被外部写坏的数据”。
    {
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute(
            "UPDATE events SET kind = 'Not A Kind' WHERE account_id = ?1 AND stream_id = ?2",
            rusqlite::params![account.to_string(), stream.as_str()],
        )
        .unwrap();
    }

    let store = file_store(&path);
    let error = store.replay(account, &stream, 0, 10).unwrap_err();
    assert!(
        matches!(error, StoreError::Corrupt(_)),
        "坏行必须失败而不是跳过（跳过等于静默漏事件），实际: {error:?}"
    );
}

/// 写一条事件（供坏行测试复用写路径，保证其余列都是合法值）。
fn store_one(path: &PathBuf, account: AccountId, device: DeviceId, stream: &StreamId) {
    let mut store = file_store(path);
    store.next_seq(account, stream).unwrap();
    store.append(&event(account, stream, 1, device)).unwrap();
}

#[test]
fn conversation_ownership_is_not_transferred() {
    let store = memory_store();
    let owner = AccountId::new();
    let intruder = AccountId::new();
    let conversation = ConversationId::new();

    store.register_conversation(owner, conversation).unwrap();
    let error = store
        .register_conversation(intruder, conversation)
        .unwrap_err();
    assert!(
        matches!(
            error,
            RegistrationError::OwnedByOther { conversation_id } if conversation_id == conversation
        ),
        "换所有者是数据迁移而不是注册，必须被拒绝，实际: {error:?}"
    );
    assert_eq!(
        store.conversation_owner(conversation),
        Some(owner),
        "原归属不变"
    );
    assert_eq!(store.conversation_count().unwrap(), 1);
}

#[test]
fn gaps_reports_missing_sequences() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    // 模拟“分配了序号但事件没写”的崩溃中间态：1、3、5 落库，2、4 缺失。
    for seq in [1u64, 3, 5] {
        store.next_seq(account, &stream).unwrap();
        store.append(&event(account, &stream, seq, device)).unwrap();
    }

    assert_eq!(store.gaps(account, &stream).unwrap(), vec![2, 4]);
    assert_eq!(store.last_seq(account, &stream).unwrap(), 3, "3 次分配");
    assert!(
        store
            .gaps(account, &StreamId::agenda(account))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn outbox_enqueue_is_idempotent_and_drain_returns_events() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let first = event(account, &stream, 1, device);
    let second = event(account, &stream, 2, device);

    store.append(&first).unwrap();
    store.enqueue(&first).unwrap();
    store.append(&second).unwrap();
    store.enqueue(&second).unwrap();
    // 重复入队不得让写命令失败（至少一次投递，发布器按 (account, stream, seq) 去重）。
    store.enqueue(&first).unwrap();
    assert_eq!(store.outbox_len().unwrap(), 2);

    let drained = store.drain_outbox(1).unwrap();
    assert_eq!(drained, vec![first.clone()]);
    assert_eq!(store.outbox_len().unwrap(), 1);
    assert_eq!(store.drain_outbox(10).unwrap(), vec![second]);
    assert_eq!(store.outbox_len().unwrap(), 0);
    assert!(store.drain_outbox(10).unwrap().is_empty());
}

#[test]
fn command_service_round_trip_survives_restart() {
    let dir = TempDir::new();
    let path = dir.db_path();
    let account = AccountId::new();
    let device = DeviceId::new();
    let stream = StreamId::timer();
    let ctx = CommandContext {
        account_id: account,
        device_id: device,
        received_at: Timestamp::from_millis(BASE),
    };
    let first_op = OpId::new();

    let first_seq;
    {
        let mut service = CommandService::new(file_store(&path));
        let first = service
            .submit(
                &ctx,
                submission(first_op, &stream, "timer.changed", json!({"tick": 1})),
            )
            .unwrap();
        assert_eq!(first.seq, Some(1));
        first_seq = first.seq;
        service
            .submit(
                &ctx,
                submission(OpId::new(), &stream, "timer.changed", json!({"tick": 2})),
            )
            .unwrap();
    }

    // 重启后：序号接着走，重放能补出全部事件，重复提交拿回首次结果。
    let mut service = CommandService::new(file_store(&path));
    let duplicate = service
        .submit(
            &ctx,
            submission(first_op, &stream, "timer.changed", json!({"tick": 1})),
        )
        .unwrap();
    assert_eq!(duplicate.status, rein_protocol::AckStatus::Duplicate);
    assert_eq!(duplicate.seq, first_seq, "重复提交返回首次序号，不再分配");
    let third = service
        .submit(
            &ctx,
            submission(OpId::new(), &stream, "timer.changed", json!({"tick": 3})),
        )
        .unwrap();
    assert_eq!(third.seq, Some(3), "重启后序号从 3 继续");

    let store = service.into_ports();
    match store.replay(account, &stream, 0, 10).unwrap() {
        ReplayOutcome::Events { events, cursor, .. } => {
            assert_eq!(
                events.iter().map(|event| event.seq).collect::<Vec<_>>(),
                vec![1, 2, 3]
            );
            assert_eq!(cursor, 3);
        }
        other => panic!("应返回连续增量，实际: {other:?}"),
    }
}

#[test]
fn open_refuses_missing_parent_directory() {
    let dir = TempDir::new();
    let missing = dir
        .db_path()
        .parent()
        .unwrap()
        .join("does-not-exist")
        .join("db.sqlite3");
    let error = ServerStore::open(&missing).unwrap_err();
    assert!(
        matches!(error, StoreError::Backend(_)),
        "父目录不存在必须报错而不是自动建目录，实际: {error:?}"
    );
    assert!(!missing.parent().unwrap().exists(), "不得顺手创建目录");
}

#[test]
fn counts_reflect_written_rows() {
    let mut store = memory_store();
    let account = AccountId::new();
    let device = DeviceId::new();
    let timer = StreamId::timer();
    let agenda = StreamId::agenda(account);

    store.append(&event(account, &timer, 1, device)).unwrap();
    store.append(&event(account, &timer, 2, device)).unwrap();
    store.append(&event(account, &agenda, 1, device)).unwrap();
    assert_eq!(store.event_count(account, &timer).unwrap(), 2);
    assert_eq!(store.event_count(account, &agenda).unwrap(), 1);
    assert_eq!(store.event_count(AccountId::new(), &timer).unwrap(), 0);

    store
        .register_conversation(account, ConversationId::new())
        .unwrap();
    store
        .register_conversation(account, ConversationId::new())
        .unwrap();
    assert_eq!(store.conversation_count().unwrap(), 2);
}

#[test]
fn concurrent_sequencing_never_repeats_a_seq() {
    let dir = TempDir::new();
    let path = dir.db_path();
    // 先单线程迁移：多个线程同时迁移虽然也是幂等的，但会让本测试的失败原因变得难以分辨。
    file_store(&path);

    let account = AccountId::new();
    let stream = StreamId::timer();
    let mut handles = Vec::new();
    for _ in 0..4 {
        let path = path.clone();
        let stream = stream.clone();
        handles.push(std::thread::spawn(move || {
            // 每个线程一个独立连接：并行写同一个库文件，靠 SQLite 的写锁串行化。
            let mut store = ServerStore::open(&path).unwrap();
            let mut seqs = Vec::new();
            for _ in 0..10 {
                seqs.push(store.next_seq(account, &stream).unwrap());
            }
            seqs
        }));
    }
    let mut assigned: Vec<u64> = handles
        .into_iter()
        .flat_map(|handle| handle.join().unwrap())
        .collect();
    assigned.sort_unstable();
    assert_eq!(
        assigned,
        (1..=40).collect::<Vec<_>>(),
        "并发定序必须给出 1..=40 的一个排列；重复值说明读-改-写跑在事务外"
    );

    let store = file_store(&path);
    assert_eq!(store.last_seq(account, &stream).unwrap(), 40);
}

#[test]
fn retained_from_is_always_one_and_store_is_send_sync() {
    fn assert_send_sync<T: Send + Sync>() {}
    // `ConversationPort: Send + Sync`，装配层要把后端放进 `Mutex` 跨线程共享。
    assert_send_sync::<ServerStore>();

    let store = memory_store();
    let account = AccountId::new();
    let stream = StreamId::timer();
    assert_eq!(
        store.retained_from(account, &stream).unwrap(),
        1,
        "保留窗口裁剪未实现，完整历史永远可增量补发"
    );
    assert_eq!(store.high_water(account, &stream).unwrap(), 0);
}

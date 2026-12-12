//! `rein-server-store` 的会话列表索引测试（v2 迁移 + `upsert_conversation` /
//! `list_conversations` / `last_message_text`）。
//!
//! 这些用例固定的是“侧栏能不能如实回答”这件事：
//!
//! - 空库必须返回空列表，而不是报错；
//! - 同一会话反复写只保留一行，`created_at` 不被改写、`updated_at` 严格前进；
//! - `touch_only`（发消息）**不得**覆盖标题——一次幂等重试不能把用户命名的会话变回未命名；
//! - 排序与 `limit` 在存储层就是确定的，装配层不需要再猜；
//! - 账号之间互相隔离：查询条件始终带 `account_id`。
//!
//! 预览（`last_message_text`）单独一组：它读的是 `conv:` 流里的最后一条 `message.created`，
//! 不是索引表里的副本——权威内容只有事件。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::ids::{AccountId, ConversationId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::EventSink;
use rein_server_core::ports::ConversationPort;
use rein_server_store::{
    MAX_CONVERSATION_LIMIT, MIGRATIONS, ServerStore, clamp_conversation_limit,
};
use serde_json::json;

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const BASE: i64 = 1_796_340_000_000;

fn at(offset_ms: i64) -> Timestamp {
    Timestamp::from_millis(BASE + offset_ms)
}

fn memory_store() -> ServerStore {
    let store = ServerStore::open_in_memory().unwrap();
    store.migrate().unwrap();
    store
}

/// 每个测试独立的临时目录（与 `tests/store.rs` 同一写法：不引第三方 tempfile）。
struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("rein-conv-index-{}-{unique}", std::process::id()));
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

fn file_store(path: &PathBuf) -> ServerStore {
    let store = ServerStore::open(path).unwrap();
    store.migrate().unwrap();
    store
}

#[test]
fn empty_store_lists_no_conversations() {
    let store = memory_store();
    let account = AccountId::new();

    let rows = store.list_conversations(account, 200).unwrap();
    assert!(
        rows.is_empty(),
        "空库必须返回空列表（不是错误），实际 {} 行",
        rows.len()
    );
}

#[test]
fn upsert_twice_keeps_one_row_created_at_and_title() {
    let store = memory_store();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    store
        .upsert_conversation(account, conversation, Some("AI 对话"), at(0), false)
        .unwrap();
    // 第二次 `title = None`：保留已有标题（幂等重放/装配重放会这样调用）。
    store
        .upsert_conversation(account, conversation, None, at(5_000), false)
        .unwrap();

    let rows = store.list_conversations(account, 200).unwrap();
    assert_eq!(rows.len(), 1, "同一会话只能有一行: {rows:?}");
    assert_eq!(rows[0].conversation_id, conversation);
    assert_eq!(
        rows[0].title.as_deref(),
        Some("AI 对话"),
        "第二次 upsert 传 None 时不得清掉已有标题"
    );
    assert_eq!(rows[0].created_at, at(0), "创建时间必须保持首次写入的值");
    assert_eq!(rows[0].updated_at, at(5_000), "updated_at 必须前进");
}

#[test]
fn touch_only_advances_updated_at_without_overwriting_title() {
    let store = memory_store();
    let account = AccountId::new();
    let conversation = ConversationId::new();

    store
        .upsert_conversation(account, conversation, Some("保留的标题"), at(0), false)
        .unwrap();
    store
        .upsert_conversation(account, conversation, None, at(1_000), true)
        .unwrap();

    let rows = store.list_conversations(account, 200).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].title.as_deref(),
        Some("保留的标题"),
        "发消息只推进时间，没有改标题的权限"
    );
    assert_eq!(rows[0].created_at, at(0));
    assert_eq!(rows[0].updated_at, at(1_000));

    // v1 时代登记、没有索引行的会话：发消息时插入一行，标题为 None（不是空字符串）。
    let legacy = ConversationId::new();
    store
        .upsert_conversation(account, legacy, Some("不该被写入"), at(2_000), true)
        .unwrap();
    let rows = store.list_conversations(account, 200).unwrap();
    let legacy_row = rows
        .iter()
        .find(|row| row.conversation_id == legacy)
        .expect("touch_only 必须让老会话进入列表");
    assert_eq!(
        legacy_row.title, None,
        "touch_only 的插入分支不带标题，也不能凭空造一个"
    );
    assert_eq!(legacy_row.created_at, at(2_000));
}

#[test]
fn list_is_ordered_by_updated_at_desc_and_honours_limit() {
    let store = memory_store();
    let account = AccountId::new();
    let first = ConversationId::new();
    let second = ConversationId::new();
    let third = ConversationId::new();

    // `updated_at` 是**服务端写入顺序时间**（`max(at, 账号当前最大值 + 1)`）：
    // 即使调用方传入更早的时刻，也不会让会话回退——否则时钟回拨会把刚发过消息的会话
    // 甩到列表底部。这里故意用 3000 → 1000 → 2000 的输入顺序，断言三行的时间戳严格
    // 递增、列表按写入顺序倒序（最新活动在前）。
    store
        .upsert_conversation(account, first, Some("第一次活动"), at(3_000), false)
        .unwrap();
    store
        .upsert_conversation(account, second, Some("第二次活动"), at(1_000), false)
        .unwrap();
    store
        .upsert_conversation(account, third, Some("第三次活动"), at(2_000), false)
        .unwrap();

    let all = store.list_conversations(account, 10).unwrap();
    assert_eq!(
        all.iter()
            .map(|row| row.conversation_id)
            .collect::<Vec<_>>(),
        vec![third, second, first],
        "必须按 updated_at 降序返回"
    );
    assert_eq!(
        all.iter().map(|row| row.updated_at).collect::<Vec<_>>(),
        vec![at(3_002), at(3_001), at(3_000)],
        "每次写入都必须严格前进，且不得回退到调用方传入的更早时刻"
    );

    let page = store.list_conversations(account, 2).unwrap();
    assert_eq!(page.len(), 2, "limit 必须截断");
    assert_eq!(
        page.iter()
            .map(|row| row.conversation_id)
            .collect::<Vec<_>>(),
        vec![third, second],
        "截断必须发生在排序之后"
    );
}

#[test]
fn accounts_are_isolated() {
    let store = memory_store();
    let owner = AccountId::new();
    let other = AccountId::new();
    let owned = ConversationId::new();
    let foreign = ConversationId::new();

    store
        .upsert_conversation(owner, owned, Some("我的会话"), at(0), false)
        .unwrap();
    store
        .upsert_conversation(other, foreign, Some("别人的会话"), at(1_000), false)
        .unwrap();

    let mine = store.list_conversations(owner, 200).unwrap();
    assert_eq!(mine.len(), 1);
    assert_eq!(mine[0].conversation_id, owned);

    let theirs = store.list_conversations(other, 200).unwrap();
    assert_eq!(theirs.len(), 1);
    assert_eq!(theirs[0].conversation_id, foreign);

    let stranger = AccountId::new();
    assert!(
        store.list_conversations(stranger, 200).unwrap().is_empty(),
        "没有任何会话的账号必须拿到空列表"
    );
}

#[test]
fn migrations_keep_v1_tables_and_record_latest_version() {
    let dir = TempDir::new();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);
    let latest = MIGRATIONS.last().map_or(0, |migration| migration.version);

    // 版本号必须从 1 连续；v2 是本 crate 自己的第二条迁移（客户端 storage 的 v9
    // 与本 crate 的迁移链无关）。用 `MIGRATIONS.last()` 取最新版本，新增迁移时这条
    // 用例检查的仍是「链连续且版本被推进到末尾」，而不是写死的数字。
    assert_eq!(
        MIGRATIONS
            .iter()
            .map(|migration| migration.version)
            .collect::<Vec<_>>(),
        (1..=latest).collect::<Vec<_>>(),
        "迁移版本号必须从 1 连续递增"
    );
    assert!(latest >= 2, "会话索引是 v2；这条用例守着它之后的所有迁移");

    {
        let mut store = file_store(&dir.db_path());
        assert_eq!(store.schema_version().unwrap(), latest);
        // v1 的两张权威表在任何迁移之后仍然可用：归属与事件都要能读回。
        store.register_conversation(account, conversation).unwrap();
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            1,
            EventKind::parse("message.created").unwrap(),
            at(0),
            json!({ "text": "你好" }),
        );
        EventSink::append(&mut store, &event).unwrap();
        store
            .upsert_conversation(account, conversation, Some("迁移测试"), at(0), false)
            .unwrap();
    }

    // 重新打开并再次迁移：迁移必须幂等，v1 数据（归属、事件）与 v2 索引都还在。
    let store = file_store(&dir.db_path());
    assert_eq!(store.schema_version().unwrap(), latest);
    assert_eq!(
        ConversationPort::conversation_owner(&store, conversation),
        Some(account),
        "后续迁移不得影响 v1 的会话归属表"
    );
    assert_eq!(
        store.event_count(account, &stream).unwrap(),
        1,
        "后续迁移不得影响 v1 的 events 表"
    );
    let rows = store.list_conversations(account, 200).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].title.as_deref(), Some("迁移测试"));
}

#[test]
fn limit_zero_and_above_cap_are_clamped_to_the_hard_cap() {
    let store = memory_store();
    let account = AccountId::new();
    for _ in 0..=MAX_CONVERSATION_LIMIT {
        store
            .upsert_conversation(account, ConversationId::new(), None, at(0), false)
            .unwrap();
    }

    assert_eq!(
        store.list_conversations(account, 0).unwrap().len(),
        MAX_CONVERSATION_LIMIT,
        "limit=0 必须取上限（不是 0 条，也不是无限）"
    );
    assert_eq!(
        store.list_conversations(account, 10_000).unwrap().len(),
        MAX_CONVERSATION_LIMIT,
        "超过上限的 limit 必须夹到上限"
    );
    assert_eq!(clamp_conversation_limit(0), MAX_CONVERSATION_LIMIT);
    assert_eq!(clamp_conversation_limit(7), 7);
}

#[test]
fn last_message_text_reads_the_latest_message_event() {
    let store = memory_store();
    let account = AccountId::new();
    let conversation = ConversationId::new();
    let stream = StreamId::conversation(conversation);

    assert_eq!(
        store.last_message_text(account, conversation).unwrap(),
        None,
        "没有消息的会话必须没有预览（不是空字符串）"
    );

    let mut store = store; // `EventSink::append` 需要 `&mut self`（端口形状）
    for (seq, text) in [(1_u64, "第一条消息"), (2, "第二条消息")] {
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            EventKind::parse("message.created").unwrap(),
            at(i64::try_from(seq).unwrap() * 10),
            json!({ "text": text }),
        );
        EventSink::append(&mut store, &event).unwrap();
    }

    assert_eq!(
        store
            .last_message_text(account, conversation)
            .unwrap()
            .as_deref(),
        Some("第二条消息"),
        "预览必须是最后一条 message.created 的正文"
    );

    // 没有 `text` 的消息事件只让预览退化为“没有”，不能让整个列表失败。
    let without_text = EventEnvelope::new(
        account,
        stream.clone(),
        3,
        EventKind::parse("message.created").unwrap(),
        at(30),
        json!({ "message_id": "msg_without_text" }),
    );
    EventSink::append(&mut store, &without_text).unwrap();
    assert_eq!(
        store.last_message_text(account, conversation).unwrap(),
        None
    );

    // 另一个账号读同一会话 ID 时什么也看不到（事件按账号隔离）。
    assert_eq!(
        store
            .last_message_text(AccountId::new(), conversation)
            .unwrap(),
        None
    );
}

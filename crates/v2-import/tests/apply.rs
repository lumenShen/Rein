//! 写入器（[`rein_v2_import::apply_plan`]）与命令行（`v2-migrate`）的集成测试。
//!
//! 覆盖四件事：
//!
//! 1. **落库正确**：写进去的日程能从投影读出来、消息按计划顺序能补发出来、标题与时间
//!    落在会话索引上；
//! 2. **幂等**：同一份计划应用两次，第二次写入全 0、跳过数等于第一次的写入数，库里
//!    不产生重复条目/会话/消息；
//! 3. **可重跑**：中途只写了一部分（会话在、消息缺）时，重跑只补缺的那些；
//! 4. **失败可解释**：非法条目报 `AgendaInvalid` 并带 `source_entity_id`，CLI 对
//!    “选错库”给退出码 2、`--report-json` 的 stdout 能被 `serde_json` 解析。
//!
//! 全部数据都在临时目录里现场造，不读用户真实的 v2 库（文档 §7 的测试策略）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{AccountId, ConversationId, EntityId, MessageId, PluginId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_protocol::event::{AGENDA_ITEM_UPSERTED, EventKind};
use rein_server_core::{EventSink, Sequencer};
use rein_server_store::{ReplayOutcome, ServerStore};
use rein_v2_import::{
    ApplyError, ApplyOptions, ImportPlan, ImportReport, PlannedConversation, PlannedMessage,
    apply_plan, plan_import,
};
use rusqlite::Connection;
use serde_json::Value;

/// 与验收命令一致的账号：迁移出来的数据都归它。
const ACCOUNT: &str = "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813";

/// 2026-03-01T01:00:00Z，测试里的时间基准。
const BASE_MS: i64 = 1_772_326_800_000;

fn account() -> AccountId {
    AccountId::parse(ACCOUNT).unwrap()
}

fn options(dry_run: bool) -> ApplyOptions {
    ApplyOptions {
        account_id: account(),
        dry_run,
        attachments_dir: None,
    }
}

// ---------------------------------------------------------------------------
// 临时目录与存储
// ---------------------------------------------------------------------------

/// 每个测试一个独立临时目录；离开作用域时整个目录删掉（Windows 上文件必须已经关闭）。
struct Scratch {
    dir: PathBuf,
}

impl Scratch {
    fn new(tag: &str) -> Self {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "rein-v2-apply-{}-{unique}-{tag}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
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

// ---------------------------------------------------------------------------
// 计划构造
// ---------------------------------------------------------------------------

/// 一条日程；`index` 只用来派生稳定的实体 ID 与时间。
fn item(index: u64, source: &str, title: &str) -> AgendaItem {
    let start = BASE_MS + i64::try_from(index).unwrap() * 3_600_000;
    AgendaItem {
        id: EntityId::parse(&format!("ent_0190a5b4-1f2e-7d3c-8a4b-{index:012x}")).unwrap(),
        account_id: account(),
        source_plugin: PluginId::parse("rein.v2").unwrap(),
        source_entity_id: source.to_owned(),
        series_id: None,
        title: title.to_owned(),
        start_at_utc: Timestamp::from_millis(start),
        end_at_utc: Timestamp::from_millis(start + 1_800_000),
        time_zone: None,
        all_day: false,
        recurrence: None,
        status: AgendaStatus::Confirmed,
        priority: Priority::Normal,
        action_route: Some("v2://category/work".to_owned()),
        note: None,
        related_item_id: None,
        // 这些测试不涉及训练明细。
        workout: None,
        location: None,
        attachments: Vec::new(),
        check_in: None,
        detail: None,
        sync_mode: None,
        revision: 0,
    }
}

/// 一个会话；消息按 `texts` 的既有顺序排列（`role` 交替 user/assistant）。
fn conversation(index: u64, title: &str, texts: &[&str]) -> PlannedConversation {
    let created = Timestamp::from_millis(BASE_MS + i64::try_from(index).unwrap() * 60_000);
    let messages = texts
        .iter()
        .enumerate()
        .map(|(position, text)| {
            let position = u64::try_from(position).unwrap();
            PlannedMessage {
                message_id: MessageId::parse(&format!(
                    "msg_0190a5b4-1f2e-7d3c-8a4b-{:012x}",
                    index.saturating_mul(1000).saturating_add(position)
                ))
                .unwrap(),
                source_message_id: format!("m-{index}-{position}"),
                seq: position + 1,
                role: if position % 2 == 0 {
                    "user"
                } else {
                    "assistant"
                }
                .to_owned(),
                text: (*text).to_owned(),
                image_base64: None,
                image_mime: None,
                created_at: Timestamp::from_millis(
                    created.as_millis() + i64::try_from(position).unwrap() * 1_000,
                ),
            }
        })
        .collect();
    PlannedConversation {
        conversation_id: ConversationId::parse(&format!(
            "conv_0190a5b4-1f2e-7d3c-8a4b-{index:012x}"
        ))
        .unwrap(),
        source_chat_id: format!("chat-{index}"),
        title: title.to_owned(),
        created_at: created,
        updated_at: Timestamp::from_millis(created.as_millis() + 300_000),
        messages,
    }
}

fn make_plan(items: Vec<AgendaItem>, conversations: Vec<PlannedConversation>) -> ImportPlan {
    // `report` 是规划阶段的产物，写入器不看它；这里给默认值，避免测试去编一份假报告。
    ImportPlan {
        agenda: items,
        conversations,
        report: ImportReport::default(),
    }
}

/// 手工往日程流追加一条 `agenda.item_upserted`，用来模拟“v3 里已经有这一条”。
fn seed_agenda_item(store: &mut ServerStore, value: &AgendaItem) -> u64 {
    let stream = StreamId::agenda(account());
    let seq = store.next_seq(account(), &stream).unwrap();
    let event = EventEnvelope::new(
        account(),
        stream,
        seq,
        EventKind::parse(AGENDA_ITEM_UPSERTED).unwrap(),
        Timestamp::system_now(),
        serde_json::to_value(value).unwrap(),
    );
    EventSink::append(store, &event).unwrap();
    seq
}

// ---------------------------------------------------------------------------
// 1. 基本落库
// ---------------------------------------------------------------------------

#[test]
fn applies_agenda_conversations_and_messages() {
    let mut store = memory_store();
    let plan = make_plan(
        vec![
            item(1, "v2:todo:1", "写迁移报告"),
            item(2, "v2:todo:2", "读《迁移之后》"),
            item(3, "v2:focus:1", "专注 25 分钟"),
        ],
        vec![conversation(1, "迁移演练", &["你好", "在的", "谢谢"])],
    );

    let report = apply_plan(&mut store, &plan, &options(false)).unwrap();

    assert_eq!(report.agenda_written, 3);
    assert_eq!(report.conversations_written, 1);
    assert_eq!(report.messages_written, 3);
    assert_eq!(report.agenda_skipped_existing, 0);
    assert_eq!(report.conversations_skipped_existing, 0);
    assert_eq!(report.messages_skipped_existing, 0);
    assert!(report.wrote_anything());

    // 三个投影行、一个会话、三条消息事件——“报告里的数字”与“库里的行数”必须一致。
    assert_eq!(store.agenda_projection(account(), 0).unwrap().len(), 3);
    assert_eq!(store.list_conversations(account(), 0).unwrap().len(), 1);
    assert_eq!(
        store
            .event_count(account(), &StreamId::agenda(account()))
            .unwrap(),
        3
    );
    assert_eq!(
        store
            .event_count(
                account(),
                &StreamId::conversation(plan.conversations[0].conversation_id)
            )
            .unwrap(),
        3
    );
    // 归属登记也发生了：会话必须能被 `ConversationPort` 认出来（否则客户端发不了消息）。
    assert_eq!(store.conversation_count().unwrap(), 1);
}

// ---------------------------------------------------------------------------
// 2. 幂等：同一份计划应用两次
// ---------------------------------------------------------------------------

#[test]
fn second_apply_writes_nothing_and_keeps_totals() {
    // 用文件库而不是内存库：判重走的是“只读连接直查 conversation_index”这条真实路径。
    let scratch = Scratch::new("idempotent");
    let path = scratch.path("v3.db");
    let mut store = file_store(&path);
    let plan = make_plan(
        vec![
            item(1, "v2:todo:1", "写迁移报告"),
            item(2, "v2:focus:1", "专注 25 分钟"),
        ],
        vec![
            conversation(1, "迁移演练", &["你好", "在的"]),
            conversation(2, "空对话", &[]),
        ],
    );

    let first = apply_plan(&mut store, &plan, &options(false)).unwrap();
    let before = totals(&store, &plan);

    let second = apply_plan(&mut store, &plan, &options(false)).unwrap();
    assert_eq!(second.agenda_written, 0);
    assert_eq!(second.conversations_written, 0);
    assert_eq!(second.messages_written, 0);
    assert_eq!(second.agenda_skipped_existing, first.agenda_written);
    assert_eq!(
        second.conversations_skipped_existing,
        first.conversations_written
    );
    assert_eq!(second.messages_skipped_existing, first.messages_written);
    assert!(!second.wrote_anything());
    // 总数不变：没有重复条目、会话或消息。
    assert_eq!(totals(&store, &plan), before);
    assert_eq!(before.0, 2);
    assert_eq!(before.1, 2);
    assert_eq!(before.2, 2);
}

/// `(日程条目数, 会话数, 消息事件总数)`——幂等性看这三个数就够了。
fn totals(store: &ServerStore, plan: &ImportPlan) -> (usize, usize, u64) {
    let agenda = store.agenda_projection(account(), 0).unwrap().len();
    let conversations = store.list_conversations(account(), 0).unwrap().len();
    let messages = plan
        .conversations
        .iter()
        .map(|chat| {
            store
                .last_seq(account(), &StreamId::conversation(chat.conversation_id))
                .unwrap()
        })
        .sum::<u64>();
    (agenda, conversations, messages)
}

// ---------------------------------------------------------------------------
// 3. dry-run
// ---------------------------------------------------------------------------

#[test]
fn dry_run_leaves_the_store_untouched() {
    let mut store = memory_store();
    let plan = make_plan(
        vec![item(1, "v2:todo:1", "写迁移报告")],
        vec![conversation(1, "迁移演练", &["你好", "在的"])],
    );

    let report = apply_plan(&mut store, &plan, &options(true)).unwrap();

    // dry-run 报告“将要写多少”，数字与真正应用时一致。
    assert_eq!(report.agenda_written, 1);
    assert_eq!(report.conversations_written, 1);
    assert_eq!(report.messages_written, 2);
    // 但库里什么也没发生：没有事件、没有投影、没有归属、没有索引。
    assert!(store.agenda_projection(account(), 0).unwrap().is_empty());
    assert!(store.list_conversations(account(), 0).unwrap().is_empty());
    assert_eq!(
        store
            .event_count(account(), &StreamId::agenda(account()))
            .unwrap(),
        0
    );
    assert_eq!(
        store
            .last_seq(
                account(),
                &StreamId::conversation(plan.conversations[0].conversation_id)
            )
            .unwrap(),
        0
    );
    assert_eq!(store.conversation_count().unwrap(), 0);

    // 再真的跑一遍：dry-run 没有改变任何判重结论，全部照写。
    let applied = apply_plan(&mut store, &plan, &options(false)).unwrap();
    assert_eq!(applied.agenda_written, 1);
    assert_eq!(applied.agenda_skipped_existing, 0);
}

// ---------------------------------------------------------------------------
// 4. 读路径：写入的日程必须能从投影读出来（不是只写了事件）
// ---------------------------------------------------------------------------

#[test]
fn written_items_are_visible_through_the_projection() {
    let mut store = memory_store();
    let mut first = item(1, "v2:todo:1", "写迁移报告");
    first.status = AgendaStatus::Cancelled;
    let plan = make_plan(
        vec![first.clone(), item(2, "v2:todo:2", "读《迁移之后》")],
        vec![],
    );

    apply_plan(&mut store, &plan, &options(false)).unwrap();

    // 投影追平了流：写路径把投影与事件放在同一个事务里，这里验证的不是“有没有写事件”，
    // 而是“读路径能不能直接拿到它”。
    let ag = store.agenda_watermark(account()).unwrap().unwrap();
    let last = store
        .last_seq(account(), &StreamId::agenda(account()))
        .unwrap();
    assert_eq!(ag, (last, 0), "投影水位必须追平日程流");

    let projected = store.agenda_projection(account(), 0).unwrap();
    assert_eq!(projected.len(), 2);
    let decoded: Vec<AgendaItem> = projected
        .iter()
        .map(|row| serde_json::from_str(&row.payload_json).unwrap())
        .collect();
    assert_eq!(decoded[0].source_entity_id, "v2:todo:1");
    assert_eq!(decoded[0].title, "写迁移报告");
    // 三处语义损失之一是 `done → Cancelled`：写入不得把它“修正”回 Confirmed。
    assert_eq!(decoded[0].status, AgendaStatus::Cancelled);
    assert_eq!(decoded[1].source_entity_id, "v2:todo:2");

    // 单条查询也走投影：`(revision, seq)` 是写路径算下一个 revision 的来源。
    let revision = store
        .agenda_item_revision(account(), first.id)
        .unwrap()
        .unwrap();
    assert_eq!(revision.0, 0, "迁移不伪造 revision");
    assert_eq!(revision.1, 1);
}

// ---------------------------------------------------------------------------
// 5. 消息顺序与正文
// ---------------------------------------------------------------------------

#[test]
fn messages_keep_plan_order_and_text() {
    let mut store = memory_store();
    let chat = conversation(1, "迁移演练", &["第一句", "第二句", "第三句", "第四句"]);
    let conversation_id = chat.conversation_id;
    let plan = make_plan(vec![], vec![chat]);

    apply_plan(&mut store, &plan, &options(false)).unwrap();

    let stream = StreamId::conversation(conversation_id);
    let ReplayOutcome::Events { events, cursor, .. } =
        store.replay(account(), &stream, 0, 100).unwrap()
    else {
        panic!("刚写完的会话流必须能补发");
    };
    assert_eq!(cursor, 4);
    assert_eq!(events.len(), 4);
    for (position, event) in events.iter().enumerate() {
        // 序号从 1 连续递增：写序列没有重排、没有空洞。
        assert_eq!(event.seq, u64::try_from(position).unwrap() + 1);
        assert_eq!(event.kind.as_str(), "message.created");
        let expected = &plan.conversations[0].messages[position];
        assert_eq!(event.payload["text"], Value::String(expected.text.clone()));
        assert_eq!(event.payload["role"], Value::String(expected.role.clone()));
        assert_eq!(
            event.payload["message_id"],
            Value::String(expected.message_id.to_string())
        );
        assert_eq!(
            event.payload["created_at"].as_i64(),
            Some(expected.created_at.as_millis())
        );
        assert_eq!(
            event.payload["conversation_id"],
            Value::String(conversation_id.to_string())
        );
    }
}

// ---------------------------------------------------------------------------
// 6. 会话标题与时间
// ---------------------------------------------------------------------------

#[test]
fn conversation_title_and_times_are_stored() {
    let mut store = memory_store();
    let chat = conversation(1, "迁移演练（含长标题也要原样保留）", &["你好"]);
    let created_at = chat.created_at;
    let updated_at = chat.updated_at;
    let plan = make_plan(vec![], vec![chat]);

    apply_plan(&mut store, &plan, &options(false)).unwrap();

    let rows = store.list_conversations(account(), 0).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0].title.as_deref(),
        Some("迁移演练（含长标题也要原样保留）")
    );
    assert_eq!(rows[0].created_at, created_at, "创建时间不能被消息时间改写");
    // 索引的 `updated_at` 是「写入顺序时间」：取 max(给定时刻, 已有最大值 + 1)，
    // 因此只会 ≥ v2 的最后活动时间。
    assert!(rows[0].updated_at >= updated_at);
}

// ---------------------------------------------------------------------------
// 7. 空计划
// ---------------------------------------------------------------------------

#[test]
fn empty_plan_reports_zero_and_succeeds() {
    let mut store = memory_store();
    let report = apply_plan(&mut store, &make_plan(vec![], vec![]), &options(false)).unwrap();
    assert_eq!(report.agenda_written, 0);
    assert_eq!(report.conversations_written, 0);
    assert_eq!(report.messages_written, 0);
    assert_eq!(report.agenda_skipped_existing, 0);
    assert_eq!(report.conversations_skipped_existing, 0);
    assert_eq!(report.messages_skipped_existing, 0);
    assert!(!report.wrote_anything());
    assert_eq!(
        store
            .event_count(account(), &StreamId::agenda(account()))
            .unwrap(),
        0
    );
}

// ---------------------------------------------------------------------------
// 8. 非法日程条目
// ---------------------------------------------------------------------------

#[test]
fn blank_title_is_rejected_with_source_entity_id() {
    let mut store = memory_store();
    // 领域层对 title 的规则只有“去空白后不能为空”（没有长度上限），所以用纯空白标题
    // 构造 `AgendaItem::validate` 失败。
    let ok = item(1, "v2:todo:1", "写迁移报告");
    let bad = item(2, "v2:todo:2", "   ");
    let plan = make_plan(vec![ok, bad], vec![]);

    let error = apply_plan(&mut store, &plan, &options(false)).unwrap_err();
    match &error {
        ApplyError::AgendaInvalid {
            source_entity_id,
            written,
            ..
        } => {
            assert_eq!(source_entity_id, "v2:todo:2");
            // 第一条已经写进去了：校验在写序列里逐条做，错误必须如实报告进度。
            assert_eq!(written.agenda, 1);
        }
        other => panic!("预期 AgendaInvalid，实际 {other:?}"),
    }
    assert!(error.to_string().contains("v2:todo:2"), "{error}");
    assert!(error.is_rerunnable(), "{error}");
    assert_eq!(store.agenda_projection(account(), 0).unwrap().len(), 1);

    // 修好计划后重跑：已写入的第一条被跳过，只补第二条。
    let fixed = make_plan(
        vec![
            item(1, "v2:todo:1", "写迁移报告"),
            item(2, "v2:todo:2", "读《迁移之后》"),
        ],
        vec![],
    );
    let report = apply_plan(&mut store, &fixed, &options(false)).unwrap();
    assert_eq!(report.agenda_written, 1);
    assert_eq!(report.agenda_skipped_existing, 1);
    assert_eq!(store.agenda_projection(account(), 0).unwrap().len(), 2);
}

#[test]
fn overlong_source_entity_id_is_rejected() {
    let mut store = memory_store();
    // `validate` 的硬上限是 200 字节（`DomainError::InvalidId`），超长的来源 ID 说明
    // v2 库被手工改过；不拦下来会把一个读不回去的投影写进 v3。
    let mut bad = item(1, "x", "读《迁移之后》");
    bad.source_entity_id = "v2:todo:".to_owned() + &"9".repeat(300);
    let expected = bad.source_entity_id.clone();
    let plan = make_plan(vec![bad], vec![]);

    let error = apply_plan(&mut store, &plan, &options(false)).unwrap_err();
    assert!(matches!(
        &error,
        ApplyError::AgendaInvalid { source_entity_id, .. } if source_entity_id == &expected
    ));
    assert!(error.to_string().contains(&expected), "{error}");
}

// ---------------------------------------------------------------------------
// 9. v3 里已有同 source_entity_id 的条目
// ---------------------------------------------------------------------------

#[test]
fn existing_source_entity_id_is_skipped_and_the_rest_written() {
    let mut store = memory_store();
    let existing = item(1, "v2:todo:1", "手工写进去的旧标题");
    seed_agenda_item(&mut store, &existing);

    let plan = make_plan(
        // 同一个来源实体，但计划里标题不同：判重看 source_entity_id，不看标题，
        // 因此它必须被跳过，且**不能**覆盖已经写进去的那条。
        vec![
            item(1, "v2:todo:1", "计划里的新标题"),
            item(2, "v2:todo:2", "新条目"),
        ],
        vec![],
    );
    let report = apply_plan(&mut store, &plan, &options(false)).unwrap();

    assert_eq!(report.agenda_written, 1);
    assert_eq!(report.agenda_skipped_existing, 1);
    assert_eq!(report.agenda_written + report.agenda_skipped_existing, 2);

    let projected = store.agenda_projection(account(), 0).unwrap();
    assert_eq!(projected.len(), 2, "不能因为重跑多出一条");
    let titles: Vec<String> = projected
        .iter()
        .map(|row| {
            serde_json::from_str::<AgendaItem>(&row.payload_json)
                .unwrap()
                .title
        })
        .collect();
    assert!(
        titles.contains(&"手工写进去的旧标题".to_owned()),
        "{titles:?}"
    );
    assert!(titles.contains(&"新条目".to_owned()), "{titles:?}");
}

// ---------------------------------------------------------------------------
// 10. 会话已存在、消息只写了一半
// ---------------------------------------------------------------------------

#[test]
fn existing_conversation_resumes_the_missing_messages() {
    let mut store = memory_store();
    let partial = conversation(1, "迁移演练", &["第一句"]);
    let conversation_id = partial.conversation_id;
    apply_plan(
        &mut store,
        &make_plan(vec![], vec![partial]),
        &options(false),
    )
    .unwrap();

    // 第二次计划里有同一会话的三条消息（前两条是新的）。
    let full = conversation(1, "迁移演练", &["第一句", "第二句", "第三句"]);
    let report = apply_plan(&mut store, &make_plan(vec![], vec![full]), &options(false)).unwrap();

    assert_eq!(report.conversations_written, 0);
    assert_eq!(report.conversations_skipped_existing, 1);
    assert_eq!(report.messages_skipped_existing, 1);
    assert_eq!(report.messages_written, 2);
    assert_eq!(
        store
            .last_seq(account(), &StreamId::conversation(conversation_id))
            .unwrap(),
        3
    );

    let ReplayOutcome::Events { events, .. } = store
        .replay(account(), &StreamId::conversation(conversation_id), 0, 100)
        .unwrap()
    else {
        panic!("会话流必须能补发");
    };
    let texts: Vec<&str> = events
        .iter()
        .map(|event| event.payload["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["第一句", "第二句", "第三句"]);
}

// ---------------------------------------------------------------------------
// 11. v3 客户端解不开的消息角色
// ---------------------------------------------------------------------------

#[test]
fn unsupported_role_fails_with_the_v2_chat_id() {
    let mut store = memory_store();
    let mut chat = conversation(1, "迁移演练", &["你好", "机器人发言"]);
    chat.messages[1].role = "robot".to_owned();
    let plan = make_plan(vec![], vec![chat]);

    let error = apply_plan(&mut store, &plan, &options(false)).unwrap_err();
    match &error {
        ApplyError::ConversationFailed {
            source_chat_id,
            reason,
            written,
        } => {
            // 错误必须指回 v2 的会话主键，用户才知道该去看哪段对话。
            assert_eq!(source_chat_id, "chat-1");
            assert!(reason.contains("robot"), "{reason}");
            // 会话与第一条消息已经写进去了：进度必须如实报告。
            assert_eq!(written.conversations, 1);
            assert_eq!(written.messages, 1);
        }
        other => panic!("预期 ConversationFailed，实际 {other:?}"),
    }
    assert!(error.is_rerunnable(), "{error}");

    // 把角色修好（v2 里手工改成 assistant）后重跑：第一条消息按 seq 跳过，只补第二条。
    let fixed = conversation(1, "迁移演练", &["你好", "机器人发言"]);
    let report = apply_plan(&mut store, &make_plan(vec![], vec![fixed]), &options(false)).unwrap();
    assert_eq!(report.messages_skipped_existing, 1);
    assert_eq!(report.messages_written, 1);
}

// ---------------------------------------------------------------------------
// 12. CLI：--report-json
// ---------------------------------------------------------------------------
/// v2 的四张表（与 `tests/import.rs` / `examples/minimal_v2_db.rs` 同一份 DDL）。
const V2_SCHEMA: &str = r#"
CREATE TABLE todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT, date TEXT,
  start_min INTEGER, duration_min INTEGER, category TEXT NOT NULL DEFAULT 'general',
  priority INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'todo',
  completed_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE ai_chats (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'AI 对话',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE ai_chat_messages (id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  role TEXT NOT NULL, kind TEXT NOT NULL, text TEXT, image_base64 TEXT, mime TEXT,
  payload TEXT, created_at TEXT NOT NULL, UNIQUE(chat_id, seq));
CREATE TABLE pomodoro_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT,
  todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL, started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL, focus_min REAL NOT NULL, break_min REAL NOT NULL,
  completed INTEGER NOT NULL DEFAULT 1);
"#;

/// 2 条待办 + 1 个专注块 + 1 个会话（2 条消息）。
const V2_ROWS: &str = r#"
INSERT INTO todos (title, notes, date, start_min, duration_min, category, priority, status,
                   created_at) VALUES
  ('写迁移报告', '别忘记附上测试输出', '2026-03-01', 540, 45, 'work', 2, 'todo',
   '2026-02-28T23:30:00.123456789+00:00'),
  ('读完《迁移之后》', NULL, '2026-03-02', NULL, NULL, 'study', 9, 'done',
   '2026-03-01T09:00:00+00:00');

INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES
  ('chat-001', '迁移演练', '2026-03-01T10:00:00+00:00', '2026-03-01T10:05:00+00:00');

INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES
  ('msg-001', 'chat-001', 1, 'user', 'text', '第一句', '2026-03-01T10:00:30+00:00'),
  ('msg-002', 'chat-001', 2, 'assistant', 'text', '第二句', '2026-03-01T10:05:00+00:00');

INSERT INTO pomodoro_sessions (todo_id, started_at, ended_at, focus_min, break_min, completed)
VALUES (1, '2026-03-01T14:00:00+00:00', '2026-03-01T14:25:00+00:00', 25.0, 5.0, 1);
"#;

fn seed_v2(path: &Path) {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(V2_SCHEMA).unwrap();
    conn.execute_batch(V2_ROWS).unwrap();
    drop(conn);
}

fn run_cli(arguments: &[&OsStr]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_v2-migrate"))
        .args(arguments)
        .output()
        .unwrap()
}

#[test]
fn cli_report_json_is_parseable_and_idempotent() {
    let scratch = Scratch::new("cli");
    let v2 = scratch.path("v2.sqlite");
    let v3 = scratch.path("v3.db");
    seed_v2(&v2);

    let args: Vec<&OsStr> = vec![
        OsStr::new("--v2"),
        v2.as_os_str(),
        OsStr::new("--v3"),
        v3.as_os_str(),
        OsStr::new("--account"),
        OsStr::new(ACCOUNT),
        OsStr::new("--offset-minutes"),
        OsStr::new("480"),
        OsStr::new("--report-json"),
    ];

    let first = run_cli(&args);
    assert!(
        first.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&first.stderr)
    );
    let json: Value = serde_json::from_slice(&first.stdout).expect("stdout 必须是合法 JSON");
    assert_eq!(json["dry_run"], Value::Bool(false));
    assert_eq!(json["import"]["agenda_items"], 3);
    assert_eq!(json["import"]["conversations"], 1);
    assert_eq!(json["import"]["messages"], 2);
    assert_eq!(json["import"]["focus_blocks"], 1);
    assert_eq!(json["import"]["dropped_notes"], 1);
    assert_eq!(json["import"]["done_as_completed"], 1);
    assert_eq!(json["apply"]["agenda_written"], 3);
    assert_eq!(json["apply"]["conversations_written"], 1);
    assert_eq!(json["apply"]["messages_written"], 2);
    assert_eq!(json["apply"]["agenda_skipped_existing"], 0);
    // 人类可读信息必须在 stderr，不能污染 stdout 的 JSON。
    assert!(String::from_utf8_lossy(&first.stderr).contains("v3 写入报告"));

    // 第二次运行：全部跳过，stdout 仍然只有 JSON。
    let second = run_cli(&args);
    assert!(
        second.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&second.stderr)
    );
    let json: Value = serde_json::from_slice(&second.stdout).expect("stdout 必须是合法 JSON");
    assert_eq!(json["apply"]["agenda_written"], 0);
    assert_eq!(json["apply"]["conversations_written"], 0);
    assert_eq!(json["apply"]["messages_written"], 0);
    assert_eq!(json["apply"]["agenda_skipped_existing"], 3);
    assert_eq!(json["apply"]["conversations_skipped_existing"], 1);
    assert_eq!(json["apply"]["messages_skipped_existing"], 2);
    assert!(
        String::from_utf8_lossy(&second.stderr).contains("没有写入任何东西"),
        "stderr: {}",
        String::from_utf8_lossy(&second.stderr)
    );

    // v3 里确实只有一份数据。
    let store = file_store(&v3);
    assert_eq!(store.agenda_projection(account(), 0).unwrap().len(), 3);
    assert_eq!(store.list_conversations(account(), 0).unwrap().len(), 1);
}

#[test]
fn cli_returns_exit_code_two_for_a_non_v2_database() {
    let scratch = Scratch::new("cli-wrong");
    // 一个“v3 形状”的库：没有 todos / ai_chats，规划阶段必须拒绝它。
    let wrong = scratch.path("wrong.sqlite");
    let v3 = scratch.path("v3.db");
    {
        let conn = Connection::open(&wrong).unwrap();
        conn.execute_batch("CREATE TABLE events (stream TEXT, seq INTEGER);")
            .unwrap();
    }

    let output = run_cli(&[
        OsStr::new("--v2"),
        wrong.as_os_str(),
        OsStr::new("--v3"),
        v3.as_os_str(),
        OsStr::new("--account"),
        OsStr::new(ACCOUNT),
    ]);
    assert_eq!(output.status.code(), Some(2), "选错库必须是 2");
    assert!(String::from_utf8_lossy(&output.stderr).contains("todos"));
    // 规划失败时绝不能顺手把 v3 库建出来。
    assert!(!v3.exists(), "选错库时不允许碰 --v3");
}

#[test]
fn cli_help_is_available() {
    let output = run_cli(&[OsStr::new("--help")]);
    assert!(output.status.success());
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("--v2"), "{text}");
    assert!(text.contains("--dry-run"), "{text}");
    assert!(text.contains("退出码"), "{text}");
}

#[test]
fn cli_dry_run_reports_but_does_not_create_data() {
    let scratch = Scratch::new("cli-dry");
    let v2 = scratch.path("v2.sqlite");
    let v3 = scratch.path("v3.db");
    seed_v2(&v2);

    let output = run_cli(&[
        OsStr::new("--v2"),
        v2.as_os_str(),
        OsStr::new("--v3"),
        v3.as_os_str(),
        OsStr::new("--account"),
        OsStr::new(ACCOUNT),
        OsStr::new("--offset-minutes"),
        OsStr::new("480"),
        OsStr::new("--dry-run"),
        OsStr::new("--report-json"),
    ]);
    assert!(
        output.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let json: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(json["dry_run"], Value::Bool(true));
    assert_eq!(json["apply"]["agenda_written"], 3);
    assert_eq!(json["import"]["agenda_items"], 3);

    // dry-run 连 v3 库都不该建出来：预演不该在磁盘上留下任何东西。
    assert!(!v3.exists(), "dry-run 不允许创建 v3 库");

    let store = file_store(&v3);
    assert!(store.agenda_projection(account(), 0).unwrap().is_empty());
    assert!(store.list_conversations(account(), 0).unwrap().is_empty());
}

/// `plan_import` 与 `apply_plan` 的组合在同一个进程里也能跑通（CLI 走的是同一条路）。
///
/// 这条测试同时保证：规划器产出的计划**不需要**任何“写入器专用”的修补就能被应用。
#[test]
fn planned_v2_database_applies_without_manual_fixups() {
    let scratch = Scratch::new("planned");
    let v2 = scratch.path("v2.sqlite");
    seed_v2(&v2);

    let import_options = rein_v2_import::ImportOptions {
        utc_offset_minutes: 480,
        account_id: account(),
        dry_run: true,
    };
    let plan = plan_import(&v2, &import_options).unwrap();
    let mut store = memory_store();
    let report = apply_plan(&mut store, &plan, &options(false)).unwrap();

    assert_eq!(report.agenda_written, plan.agenda.len());
    assert_eq!(report.messages_written, plan.report.messages);
    assert_eq!(
        store.agenda_projection(account(), 0).unwrap().len(),
        plan.report.agenda_items
    );
}

// ---------------------------------------------------------------------------
// 内嵌图片 → 文件
// ---------------------------------------------------------------------------

/// 1×1 的 PNG（base64）。用真图而不是随便一段 base64：
/// 断言「解码后的前四字节是 PNG 魔数」才有意义。
const PNG_BASE64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

fn conversation_with_image(index: u64) -> PlannedConversation {
    let created = Timestamp::from_millis(BASE_MS + i64::try_from(index).unwrap() * 60_000);
    PlannedConversation {
        conversation_id: ConversationId::parse(&format!(
            "conv_0190a5b4-1f2e-7d3c-8a4b-{index:012x}"
        ))
        .unwrap(),
        source_chat_id: format!("chat-{index}"),
        title: "带截图".to_owned(),
        created_at: created,
        updated_at: created,
        messages: vec![PlannedMessage {
            message_id: MessageId::parse(&format!("msg_0190a5b4-1f2e-7d3c-8a4b-{index:012x}"))
                .unwrap(),
            source_message_id: format!("m-{index}-0"),
            seq: 1,
            role: "user".to_owned(),
            text: "看看这张图".to_owned(),
            created_at: created,
            image_base64: Some(PNG_BASE64.to_owned()),
            image_mime: Some("image/png".to_owned()),
        }],
    }
}

// v2 把聊天截图以 base64 存进消息行。v3 的消息模型只有文本，所以写路径把它
// 解码成文件放到 `attachments_dir`——内容不丢、用户能打开，且不动 v3 的表结构。
#[test]
fn chat_images_are_exported_as_files() {
    let scratch = Scratch::new("attach");
    let mut store = file_store(&scratch.path("v3.db"));
    let plan = make_plan(Vec::new(), vec![conversation_with_image(1)]);
    let attachments = scratch.path("attachments");

    let options = ApplyOptions {
        account_id: account(),
        dry_run: false,
        attachments_dir: Some(attachments.clone()),
    };
    let report = apply_plan(&mut store, &plan, &options).expect("写库应当成功");

    assert_eq!(report.attachments_written, 1, "一张图应当落成一个文件");
    assert_eq!(report.attachments_failed, 0);

    let files: Vec<_> = std::fs::read_dir(&attachments)
        .expect("目录应当存在")
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .collect();
    assert_eq!(files.len(), 1, "只应当有一个文件");
    assert_eq!(
        files[0].extension().and_then(|value| value.to_str()),
        Some("png"),
        "MIME 是 image/png，扩展名应当是 .png"
    );
    // PNG 的魔数前四字节：89 50 4E 47
    let bytes = std::fs::read(&files[0]).expect("读得到文件");
    assert_eq!(&bytes[..4], &[0x89, 0x50, 0x4E, 0x47], "解码后应当是 PNG");

    // 再跑一次：消息被判重跳过，但**图片仍然要导出**。
    //
    // 这是 2026-12-11 修过的一个真实缺陷：图片导出原本写在「消息已存在就跳过」
    // 之后，于是「第一次没传 --attachments-dir、第二次补上」永远导不出图。
    // 导出是幂等的（同名覆盖），所以这里期望 1 而不是 0。
    let again = apply_plan(&mut store, &plan, &options).expect("重跑应当成功");
    assert_eq!(
        again.attachments_written, 1,
        "重跑也要导出图片：否则补一次 --attachments-dir 就永远拿不到图"
    );
    assert_eq!(again.messages_skipped_existing, 1, "消息本身仍应判重跳过");
    let count = std::fs::read_dir(&attachments)
        .expect("目录应当存在")
        .filter_map(Result::ok)
        .count();
    assert_eq!(count, 1, "覆盖同名文件，不能堆积");
}

// 不传 `attachments_dir` 时不导出图片——与旧行为一致，不偷偷写文件。
#[test]
fn images_are_skipped_without_an_output_directory() {
    let scratch = Scratch::new("noattach");
    let mut store = file_store(&scratch.path("v3.db"));
    let plan = make_plan(Vec::new(), vec![conversation_with_image(1)]);

    let report = apply_plan(&mut store, &plan, &options(false)).expect("写库应当成功");
    assert_eq!(report.attachments_written, 0);
    assert_eq!(report.attachments_failed, 0);
}

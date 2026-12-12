//! AI Run 端到端：Worker 侧发布 → 服务端定序 → 客户端投影 → B 中途打开续接。
//!
//! 这是“AI Run 接线”的验收测试。它把三块真实组件串起来：
//! `RunPublisher`（`run.*` 定序与事件构造）、`InMemoryBackend`（事件与 outbox 存储）、
//! 两端的 `SqliteStore`（事件应用事务 + Run 投影）。不涉及网络、UI 与真实模型。
//!
//! 重点覆盖两个容易在“看起来能跑”的实现里丢掉的语义：
//!
//! - **中断必须保留文本**：断流时把半截回答抹掉，用户就再也分不清“答完了”与
//!   “答到一半断了”，B 中途打开也只会看到一个空的“已中断”；
//! - **终态后迟到的 delta 只追加文本、不把状态改回 running**：否则客户端会永远等一个
//!   不会到来的完成事件。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_client_core::{ClientError, RunTracker};
use rein_domain::ids::{AccountId, ConversationId, RunId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::RUN_DELTA;
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::RunPublisher;
use rein_server_sync::InMemoryBackend;
use rein_storage::StorageError;
use rein_storage::repo::{ApplyOutcome, CursorStore};
use rein_storage_sqlite::SqliteStore;

/// 2026-12-03T10:00:00Z，固定基准避免测试依赖当前时钟。
const BASE: i64 = 1_796_340_000_000;

fn at(offset_ms: i64) -> Timestamp {
    Timestamp::from_millis(BASE + offset_ms)
}

fn migrated_store() -> SqliteStore {
    let store = SqliteStore::open_in_memory().expect("内存库");
    store.migrate().expect("迁移");
    store
}

/// 一次端到端场景的固定装置：同一账号、同一 Run、同一会话，服务端是内存后端。
struct Rig {
    account: AccountId,
    run_id: RunId,
    conversation: ConversationId,
    publisher: RunPublisher<InMemoryBackend>,
}

impl Rig {
    fn new() -> Self {
        Self {
            account: AccountId::new(),
            run_id: RunId::new(),
            conversation: ConversationId::new(),
            publisher: RunPublisher::new(InMemoryBackend::new()),
        }
    }

    fn stream(&self) -> StreamId {
        StreamId::run(self.run_id)
    }

    /// 已发布到 `run:{run_id}` 流上的全部事件，按 seq 升序。
    fn events(&self) -> Vec<EventEnvelope> {
        self.publisher
            .ports()
            .events_for(self.account, &self.stream())
    }

    fn start(&mut self, offset_ms: i64) -> u64 {
        self.publisher
            .start(self.account, self.run_id, self.conversation, at(offset_ms))
            .expect("发布 run.started")
    }

    fn delta(&mut self, text: &str, offset_ms: i64) -> u64 {
        self.publisher
            .delta(
                self.account,
                self.run_id,
                self.conversation,
                text,
                at(offset_ms),
            )
            .expect("发布 run.delta")
    }

    fn snapshot(&mut self, text: &str, offset_ms: i64) -> u64 {
        self.publisher
            .snapshot(
                self.account,
                self.run_id,
                self.conversation,
                text,
                at(offset_ms),
            )
            .expect("发布 run.snapshot")
    }

    fn completed(&mut self, offset_ms: i64) -> u64 {
        self.publisher
            .completed(
                self.account,
                self.run_id,
                self.conversation,
                None,
                at(offset_ms),
            )
            .expect("发布 run.completed")
    }

    fn interrupted(&mut self, reason: &str, offset_ms: i64) -> u64 {
        self.publisher
            .interrupted(
                self.account,
                self.run_id,
                self.conversation,
                reason,
                at(offset_ms),
            )
            .expect("发布 run.interrupted")
    }

    /// 新起一台设备（独立本地库）并应用指定的部分事件。
    fn device(&self) -> RunTracker<SqliteStore> {
        RunTracker::new(migrated_store(), self.account)
    }
}

/// 把一批事件应用到某台设备，逐个断言“真的按序提交了”，避免测试在 Gap 上静默通过。
fn apply_all(tracker: &mut RunTracker<SqliteStore>, events: &[EventEnvelope]) {
    for event in events {
        match tracker.apply(event).expect("应用事件") {
            ApplyOutcome::Applied { cursor } => assert_eq!(cursor, event.seq),
            other => panic!("期望按序应用，实际 {other:?}（seq={}）", event.seq),
        }
    }
}

#[test]
fn deltas_are_appended_and_status_is_running() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    rig.start(0);
    rig.delta("你好", 10);
    rig.delta("，世界", 20);
    rig.delta("！", 30);

    apply_all(&mut a, &rig.events());

    let view = a.view(rig.run_id).unwrap().expect("Run 投影应存在");
    // delta 是追加语义：拼接结果必须与模型输出的原文一致。
    assert_eq!(view.text, "你好，世界！");
    assert_eq!(view.status, "running");
    assert_eq!(view.conversation_id, rig.conversation);
    assert_eq!(view.last_seq, 4, "投影水位应等于最后一条事件的 seq");
}

#[test]
fn completed_keeps_text_and_marks_terminal() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    rig.delta("答", 10);
    rig.delta("案", 20);
    rig.completed(30);

    apply_all(&mut a, &rig.events());

    let view = a.view(rig.run_id).unwrap().expect("Run 投影应存在");
    // 终态事件不带文本（`None`）时**保留**已累积文本：终态不是正文，重发全文只会翻倍。
    assert_eq!(view.text, "答案");
    assert_eq!(view.status, "completed");
    assert!(a.is_terminal(rig.run_id).unwrap());
}

#[test]
fn interrupted_does_not_clear_generated_text() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    rig.delta("生成到一半", 10);
    rig.interrupted("模型返回错误（FinishReason::Error）", 20);

    apply_all(&mut a, &rig.events());

    let view = a.view(rig.run_id).unwrap().expect("Run 投影应存在");
    // 中断必须保留文本：这是用户唯一能复制的内容，也是“断了也能续”的前提。
    assert_eq!(view.text, "生成到一半");
    assert_eq!(view.status, "interrupted");
    assert!(a.is_terminal(rig.run_id).unwrap());
}

#[test]
fn late_delta_after_terminal_appends_text_without_reverting_status() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    rig.delta("前半", 10);
    rig.completed(20);
    // 终态之后迟到的 delta：服务端 seq 仍是权威，文本必须照常追加。
    rig.delta("尾巴", 30);

    apply_all(&mut a, &rig.events());

    let view = a.view(rig.run_id).unwrap().expect("Run 投影应存在");
    assert_eq!(view.text, "前半尾巴");
    // 但状态**不得**回到 running，否则客户端会一直等一个不会到来的完成事件。
    assert_eq!(view.status, "completed");
    assert!(a.is_terminal(rig.run_id).unwrap());
}

#[test]
fn second_device_replaying_from_zero_matches_first_device_exactly() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    let mut b = rig.device();

    rig.start(0);
    rig.delta("A", 10);
    rig.delta("I", 20);
    rig.snapshot("AI", 30);
    rig.delta(" 回答", 40);
    rig.completed(50);

    apply_all(&mut a, &rig.events());
    // B 从 cursor 0 开始补发：seq 恰好从 1 连续，因此全部按序应用。
    apply_all(&mut b, &rig.events());

    let text_a = a.resume_text(rig.run_id).unwrap().expect("A 有文本");
    let text_b = b.resume_text(rig.run_id).unwrap().expect("B 有文本");
    assert_eq!(text_a, "AI 回答");
    // 逐字符一致：两端看到的是同一段回答，而不是“谁补发得早谁多一段”。
    assert_eq!(
        text_a.chars().collect::<Vec<_>>(),
        text_b.chars().collect::<Vec<_>>()
    );
    assert_eq!(
        a.view(rig.run_id).unwrap().unwrap().status,
        b.view(rig.run_id).unwrap().unwrap().status
    );
    assert_eq!(
        a.view(rig.run_id).unwrap().unwrap().last_seq,
        b.view(rig.run_id).unwrap().unwrap().last_seq
    );
}

#[test]
fn resume_text_at_interruption_point_gives_complete_produced_text() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    rig.delta("断流前的", 10);
    rig.delta("完整文本", 20);
    let interrupt_seq = rig.interrupted("模型断流", 30);
    // 中断之后服务端仍然补发了一条迟到 delta（例如合帧缓冲在中断后才冲刷）。
    rig.delta("（迟到）", 40);

    apply_all(&mut a, &rig.events());

    // B 只 replay 到中断点：这正是“中途打开”的真实情形——它拿不到中断之后的事件。
    let mut b = rig.device();
    let up_to_interrupt: Vec<EventEnvelope> = rig
        .events()
        .into_iter()
        .filter(|event| event.seq <= interrupt_seq)
        .collect();
    apply_all(&mut b, &up_to_interrupt);

    assert_eq!(
        b.resume_text(rig.run_id).unwrap().as_deref(),
        Some("断流前的完整文本")
    );
    assert!(b.is_terminal(rig.run_id).unwrap());
    // A 因为还有那条迟到 delta，文本比 B 多一截；B 追平后与 A 完全一致。
    assert_eq!(
        a.resume_text(rig.run_id).unwrap().as_deref(),
        Some("断流前的完整文本（迟到）")
    );

    let late: Vec<EventEnvelope> = rig
        .events()
        .into_iter()
        .filter(|event| event.seq > interrupt_seq)
        .collect();
    apply_all(&mut b, &late);
    assert_eq!(
        b.resume_text(rig.run_id).unwrap(),
        a.resume_text(rig.run_id).unwrap()
    );
    assert_eq!(
        b.view(rig.run_id).unwrap().unwrap().status,
        "interrupted",
        "迟到 delta 不得把终态改回 running"
    );
}

#[test]
fn snapshot_replaces_previously_coalesced_deltas() {
    let mut rig = Rig::new();
    let mut a = rig.device();
    rig.delta("hel", 10);
    rig.delta("lo", 20);
    rig.snapshot("hello, world", 30);

    apply_all(&mut a, &rig.events());

    // snapshot 是“服务端认为的完整文本”，因此结果等于 snapshot 文本而不是拼接。
    assert_eq!(
        a.resume_text(rig.run_id).unwrap().as_deref(),
        Some("hello, world")
    );
    assert_eq!(a.view(rig.run_id).unwrap().unwrap().status, "running");
}

#[test]
fn payload_run_id_must_match_stream_suffix_and_cursor_stays_put() {
    let rig = Rig::new();
    let mut a = rig.device();
    let other = RunId::new();
    // 事件被投到 A 的流上，载荷却指向另一个 Run：任何“择一采信”都会污染另一条记录。
    let envelope = EventEnvelope::new(
        rig.account,
        rig.stream(),
        1,
        EventKind::parse(RUN_DELTA).unwrap(),
        at(10),
        serde_json::json!({
            "run_id": other.to_string(),
            "conversation_id": rig.conversation.to_string(),
            "text": "不该落库",
        }),
    );

    let error = a.apply(&envelope).expect_err("流与载荷不一致必须拒绝");
    assert!(
        matches!(error, ClientError::Storage(StorageError::Unsupported(_))),
        "实际错误：{error:?}"
    );

    // 拒绝必须发生在事务内：cursor 不前进，投影也没有被写。
    assert_eq!(a.store().cursor(rig.account, &rig.stream()).unwrap(), None);
    assert!(a.view(rig.run_id).unwrap().is_none());
}

#[test]
fn event_for_another_account_is_rejected_without_touching_the_store() {
    let rig = Rig::new();
    let mut a = rig.device();
    let foreign = AccountId::new();
    let envelope = EventEnvelope::new(
        foreign,
        rig.stream(),
        1,
        EventKind::parse(RUN_DELTA).unwrap(),
        at(10),
        serde_json::json!({
            "run_id": rig.run_id.to_string(),
            "conversation_id": rig.conversation.to_string(),
            "text": "别人的回答",
        }),
    );

    let error = a.apply(&envelope).expect_err("跨账号事件必须拒绝");
    assert!(
        matches!(error, ClientError::AccountMismatch { .. }),
        "实际错误：{error:?}"
    );
    assert!(a.view(rig.run_id).unwrap().is_none());
    assert_eq!(a.store().cursor(rig.account, &rig.stream()).unwrap(), None);
    assert_eq!(a.store().cursor(foreign, &rig.stream()).unwrap(), None);
}

#[test]
fn empty_delta_is_refused_instead_of_producing_an_event() {
    let mut rig = Rig::new();
    let error = rig
        .publisher
        .delta(rig.account, rig.run_id, rig.conversation, "", at(10))
        .expect_err("空 delta 不得产生事件");
    // 选择“报错”而不是“静默跳过”：静默跳过会让调用方拿不到 seq 却以为已经发布。
    assert!(matches!(error, rein_server_core::ServerError::Protocol(_)));
    assert!(rig.events().is_empty(), "空 delta 不应占用流序号");
    assert_eq!(
        rig.publisher.ports().last_seq(rig.account, &rig.stream()),
        0
    );
}

//! 番茄钟端到端：客户端命令 → 服务端定序 → ACK → 另一设备补发。
//!
//! 这是本轮“接线”的验收测试：它把原本各自独立的四块真实组件串起来——
//! `TimerService`（乐观写入 + outbox）、`CommandService`（幂等 / revision / 定序）、
//! `InMemoryBackend`（事件与 revision 存储）、另一端的 `SqliteStore`（事件应用事务）。
//! 只用内存与内存库，不涉及网络、UI 或真实模型。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_client_core::{KIND_TIMER_CHANGED, TimerService};
use rein_domain::ids::{AccountId, DeviceId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{AckStatus, EventKind};
use rein_server_core::ServerError;
use rein_server_core::{CommandContext, CommandService, Submission};
use rein_server_sync::{InMemoryBackend, ReplayOutcome};
use rein_storage::repo::PendingOp;
use rein_storage_sqlite::SqliteStore;

const BASE: i64 = 1_796_340_000_000;

fn at(offset_ms: i64) -> Timestamp {
    Timestamp::from_millis(BASE + offset_ms)
}

/// 把 outbox 记录还原成线上命令帧。
///
/// 生产里这一步在连接层完成；测试里显式写出来，是为了证明「outbox 里存的东西足够
/// 重发」——尤其是 `expected_revision`，它决定服务端能否做乐观并发控制。
fn submission_from(op: &PendingOp) -> Submission {
    Submission {
        op_id: op.op_id,
        stream_id: op.stream_id.clone(),
        kind: op.kind.clone(),
        expected_revision: op.expected_revision,
        correlation_id: op.correlation_id.clone(),
        payload: op.payload.clone(),
    }
}

fn context(account: AccountId, device: DeviceId, now: Timestamp) -> CommandContext {
    CommandContext {
        account_id: account,
        device_id: device,
        received_at: now,
    }
}

fn migrated_store() -> SqliteStore {
    let store = SqliteStore::open_in_memory().expect("内存库");
    store.migrate().expect("迁移");
    store
}

#[test]
fn timer_command_reaches_second_device_with_authoritative_state() {
    let account = AccountId::new();
    let device_a = DeviceId::new();
    let device_b = DeviceId::new();
    let stream = StreamId::timer();

    let mut service = CommandService::new(InMemoryBackend::new());
    let mut timer_a = TimerService::new(migrated_store(), account, device_a);

    // 设备 A：本地乐观启动，产生 outbox 记录。
    let change = timer_a.start(at(0)).expect("启动");
    assert_eq!(change.op.kind, KIND_TIMER_CHANGED);
    assert_eq!(change.op.stream_id, stream);
    assert_eq!(
        change.op.expected_revision,
        Some(0),
        "首次命令的期望 revision 是 0（本地新建文档），服务端无记录时不构成冲突"
    );
    assert_eq!(change.doc.revision, 1);

    // 服务端：真正定序、写事件、推进 revision。
    let ack = service
        .submit(
            &context(account, device_a, at(10)),
            submission_from(&change.op),
        )
        .expect("提交");
    assert_eq!(ack.status, AckStatus::Accepted);
    assert_eq!(ack.seq, Some(1));
    assert!(
        ack.revision.is_none(),
        "首次写入时服务端还没有 revision 记录，ACK 不虚报（现有约定）"
    );
    let event = ack.event.clone().expect("ACK 必须内嵌权威事件");
    assert_eq!(
        event.kind,
        EventKind::parse(KIND_TIMER_CHANGED).expect("kind")
    );

    // 设备 A：应用 ACK 内嵌事件并清空 outbox。
    timer_a.acknowledge(&ack).expect("ACK");
    assert!(timer_a.pending().expect("pending").is_empty());
    let authoritative = timer_a.doc().expect("doc").expect("文档存在");
    assert_eq!(authoritative.revision, 1);

    // 设备 B：从服务端补发拿到同一事件，应用后与 A 完全一致。
    let mut timer_b = TimerService::new(migrated_store(), account, device_b);
    let outcome = service
        .ports()
        .replay(account, &stream, 0, 10)
        .expect("补发");
    let ReplayOutcome::Events { events, cursor, .. } = outcome else {
        panic!("首次补发应返回事件而不是快照要求");
    };
    assert_eq!(cursor, 1);
    assert_eq!(events.len(), 1);
    for event in &events {
        timer_b.apply_authoritative(event).expect("应用事件");
    }
    assert_eq!(
        timer_b.doc().expect("doc"),
        Some(authoritative.clone()),
        "两端的权威文档必须逐字段一致"
    );
}

#[test]
fn second_command_carries_previous_revision_and_conflicts_when_stale() {
    let account = AccountId::new();
    let device_a = DeviceId::new();
    let device_b = DeviceId::new();
    let stream = StreamId::timer();

    let mut service = CommandService::new(InMemoryBackend::new());
    let mut timer_a = TimerService::new(migrated_store(), account, device_a);

    // 第一条：start
    let start = timer_a.start(at(0)).expect("启动");
    let ack = service
        .submit(
            &context(account, device_a, at(1)),
            submission_from(&start.op),
        )
        .expect("提交 start");
    timer_a.acknowledge(&ack).expect("ACK start");

    // 第二条：pause，期望 revision 必须等于服务端当前值 1
    let pause = timer_a.pause(at(1_000)).expect("暂停");
    assert_eq!(pause.op.expected_revision, Some(1));
    let ack = service
        .submit(
            &context(account, device_a, at(1_001)),
            submission_from(&pause.op),
        )
        .expect("提交 pause");
    assert_eq!(ack.revision, Some(2));
    timer_a.acknowledge(&ack).expect("ACK pause");

    // 设备 B 只追到 seq=1，本地 revision 停在 1。
    let mut timer_b = TimerService::new(migrated_store(), account, device_b);
    let ReplayOutcome::Events { events, .. } = service
        .ports()
        .replay(account, &stream, 0, 1)
        .expect("补发")
    else {
        panic!("应返回事件");
    };
    for event in &events {
        timer_b.apply_authoritative(event).expect("应用事件");
    }
    let stale = timer_b.pause(at(2_000)).expect("本地暂停");
    assert_eq!(
        stale.op.expected_revision,
        Some(1),
        "B 看到的仍是 revision 1"
    );

    // 服务端已到 2：B 的旧期望必须被拒绝，而不是覆盖 A 的结果。
    let error = service
        .submit(
            &context(account, device_b, at(2_001)),
            submission_from(&stale.op),
        )
        .expect_err("过期 revision 必须冲突");
    assert!(
        matches!(error, ServerError::RevisionConflict { .. }),
        "期望 RevisionConflict，实际 {error:?}"
    );
}

#[test]
fn unprojectable_kind_is_rejected_before_sequencing() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let mut service = CommandService::new(InMemoryBackend::new());

    // `timer.changed` 是合法种类，但用在 `timer:` 流以外的地方会被策略拒绝；
    // `message.created` 客户端还无法投影，任何流都不允许。
    let submission = Submission {
        op_id: rein_domain::ids::OpId::new(),
        stream_id: StreamId::timer(),
        kind: "message.created".to_owned(),
        expected_revision: None,
        correlation_id: None,
        payload: serde_json::json!({ "text": "hi" }),
    };
    let error = service
        .submit(&context(account, device, at(0)), submission)
        .expect_err("不可投影种类必须被拒绝");
    assert!(matches!(error, ServerError::Policy(_)), "实际 {error:?}");

    // 拒绝必须发生在分配 seq 之前：流里不能出现任何事件。
    assert_eq!(service.ports().last_seq(account, &StreamId::timer()), 0);
}

//! 增量补发、保留窗口、快照与慢客户端背压的集成测试（规范 4.5）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{EventEnvelope, EventKind};
use rein_server_core::ports::{EventSink, ReplayWindow, Sequencer};
use rein_server_sync::{
    BoundedMailbox, DeliveryClass, EnqueueOutcome, InMemoryBackend, ReplayGapReason, ReplayOutcome,
    RetentionPolicy, StreamSnapshot,
};
use serde_json::json;

const BASE_TS: i64 = 1_796_340_000_000;

fn timestamp(offset: i64) -> Timestamp {
    Timestamp::from_millis(BASE_TS + offset)
}

fn seed_at(
    backend: &mut InMemoryBackend,
    account: AccountId,
    stream: &StreamId,
    offsets: &[i64],
) -> Vec<EventEnvelope> {
    let mut events = Vec::new();
    for offset in offsets {
        let seq = backend.next_seq(account, stream).expect("定序不应失败");
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            EventKind::parse("message.created").expect("种类合法"),
            timestamp(*offset),
            json!({ "seq": seq }),
        );
        backend.append(&event).expect("追加不应失败");
        events.push(event);
    }
    events
}

fn seed(
    backend: &mut InMemoryBackend,
    account: AccountId,
    stream: &StreamId,
    count: usize,
) -> Vec<EventEnvelope> {
    let offsets: Vec<i64> = (0..count)
        .map(|index| i64::try_from(index).unwrap_or(0))
        .collect();
    seed_at(backend, account, stream, &offsets)
}

fn seqs(outcome: &ReplayOutcome) -> Vec<u64> {
    match outcome {
        ReplayOutcome::Events { events, .. } => events.iter().map(|event| event.seq).collect(),
        other => panic!("预期增量补发，实际要求快照: {other:?}"),
    }
}

fn snapshot_reason(outcome: &ReplayOutcome) -> ReplayGapReason {
    match outcome {
        ReplayOutcome::SnapshotRequired { reason, .. } => *reason,
        other => panic!("预期要求快照，实际: {other:?}"),
    }
}

#[test]
fn replay_pages_from_head_and_reports_has_more() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_paging").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 5);

    let first = backend
        .replay(account, &stream, 0, 2)
        .expect("补发不应失败");
    match &first {
        ReplayOutcome::Events {
            cursor, has_more, ..
        } => {
            assert_eq!(*cursor, 2);
            assert!(has_more, "还有后续事件时必须报告 has_more");
        }
        other => panic!("预期增量，实际: {other:?}"),
    }
    assert_eq!(seqs(&first), vec![1, 2]);

    let second = backend
        .replay(account, &stream, 2, 2)
        .expect("补发不应失败");
    assert_eq!(seqs(&second), vec![3, 4]);
    assert!(matches!(
        second,
        ReplayOutcome::Events { has_more: true, .. }
    ));

    let third = backend
        .replay(account, &stream, 4, 10)
        .expect("补发不应失败");
    assert_eq!(seqs(&third), vec![5]);
    match third {
        ReplayOutcome::Events {
            cursor, has_more, ..
        } => {
            assert_eq!(cursor, 5, "cursor 是本次补发到的最后一条");
            assert!(!has_more, "已到流尾时 has_more 必须为 false");
        }
        other => panic!("预期增量，实际: {other:?}"),
    }
}

#[test]
fn replay_after_seq_is_exclusive_and_caught_up_is_empty() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_exclusive").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 3);

    let outcome = backend
        .replay(account, &stream, 1, 10)
        .expect("补发不应失败");
    assert_eq!(seqs(&outcome), vec![2, 3], "after_seq 自身不再补发");

    let caught_up = backend
        .replay(account, &stream, 3, 10)
        .expect("补发不应失败");
    match caught_up {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert!(events.is_empty(), "已追平时没有可补发的事件");
            assert_eq!(cursor, 3);
            assert!(!has_more);
        }
        other => panic!("预期空的增量，实际: {other:?}"),
    }
}

#[test]
fn replay_rejects_out_of_range_limit_without_panicking() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_limit").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 1);

    assert!(
        backend.replay(account, &stream, 0, 0).is_err(),
        "limit=0 越界"
    );
    assert!(
        backend.replay(account, &stream, 0, 1001).is_err(),
        "limit 超过 1000 越界"
    );
    assert!(
        backend.replay(account, &stream, 0, 1000).is_ok(),
        "上限本身合法"
    );
    assert!(backend.replay(account, &stream, 0, 1).is_ok());
}

#[test]
fn trimmed_prefix_requires_snapshot_instead_of_partial_history() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_trim").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 5);

    let removed = backend
        .trim_stream(
            account,
            &stream,
            RetentionPolicy::new(2, 24 * 60 * 60 * 1000),
            timestamp(10),
        )
        .expect("裁剪不应失败");
    assert_eq!(removed, 3, "只保留最近 2 条");
    assert_eq!(
        backend.retained_from(account, &stream).expect("读水位"),
        4,
        "保留起点推进到第 4 条"
    );

    let stale = backend
        .replay(account, &stream, 0, 10)
        .expect("补发不应失败");
    assert_eq!(
        snapshot_reason(&stale),
        ReplayGapReason::Trimmed,
        "起点被淘汰时必须要求快照，不能返回 4、5 两条残段"
    );
    assert!(matches!(
        stale,
        ReplayOutcome::SnapshotRequired { cursor: 5, .. }
    ));

    let inside = backend
        .replay(account, &stream, 3, 10)
        .expect("补发不应失败");
    assert_eq!(seqs(&inside), vec![4, 5], "窗口内的补发仍然完整");
}

/// 造一条“定序成功、追加失败”的中段空洞：分配 `1..=5`，只写入除 `missing` 之外的事件。
///
/// 真实环境里 `next_seq` 与 `append` 在同一事务内，但内存实现无法原子提交，崩溃/失败会
/// 留下“号已占用、事件没落盘”的缺口；生产库若发生过中间数据的清理也会有同样形状的历史。
fn seed_with_hole(
    backend: &mut InMemoryBackend,
    account: AccountId,
    stream: &StreamId,
    missing: u64,
) {
    let mut allocated = Vec::new();
    for _ in 0..5 {
        allocated.push(backend.next_seq(account, stream).expect("定序不应失败"));
    }
    for seq in allocated {
        if seq == missing {
            continue;
        }
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            EventKind::parse("message.created").expect("种类合法"),
            timestamp(i64::try_from(seq).unwrap_or(0)),
            json!({ "seq": seq }),
        );
        backend.append(&event).expect("追加不应失败");
    }
}

#[test]
fn mid_stream_hole_requires_snapshot_instead_of_partial_batch() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_hole").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    // 流里有 1、2、3、5，唯一缺口在中间（第 4 条）。
    seed_with_hole(&mut backend, account, &stream, 4);
    assert_eq!(backend.last_seq(account, &stream), 5, "高水位仍推进到 5");

    let outcome = backend
        .replay(account, &stream, 0, 10)
        .expect("补发不应失败");
    match outcome {
        ReplayOutcome::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 5, "快照要求携带服务端高水位");
            assert_eq!(
                reason,
                ReplayGapReason::Trimmed,
                "中段空洞与裁剪同属不可增量恢复"
            );
        }
        other => panic!("中段空洞必须要求快照，不能返回 [1,2,3,5] 并宣称补到 5: {other:?}"),
    }
}

#[test]
fn mid_stream_hole_is_detected_when_the_hole_is_the_first_missing_seq() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_hole_head").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed_with_hole(&mut backend, account, &stream, 4);

    // cursor=3 → 首条应为 4，而 4 正是缺口：即使“首条校验”也必须拒绝。
    let outcome = backend
        .replay(account, &stream, 3, 10)
        .expect("补发不应失败");
    match outcome {
        ReplayOutcome::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 5);
            assert_eq!(reason, ReplayGapReason::Trimmed);
        }
        other => panic!("起点即缺口时必须要求快照，实际: {other:?}"),
    }
}

#[test]
fn pages_fully_before_a_mid_stream_hole_stay_complete() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_hole_paging").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed_with_hole(&mut backend, account, &stream, 4);

    // 第一页完全落在连续前缀里：仍然是完整补发，只是 has_more 告诉调用方还有后续。
    let first = backend
        .replay(account, &stream, 0, 2)
        .expect("补发不应失败");
    assert_eq!(seqs(&first), vec![1, 2]);
    assert!(matches!(
        first,
        ReplayOutcome::Events { has_more: true, .. }
    ));

    let second = backend
        .replay(account, &stream, 2, 2)
        .expect("补发不应失败");
    assert_eq!(seqs(&second), vec![3], "页内没有跳号，仍然是完整的一页");

    // 第三页跨到缺口：整页放弃，而不是返回“3 之后直接 5”。
    let third = backend
        .replay(account, &stream, 3, 2)
        .expect("补发不应失败");
    assert_eq!(snapshot_reason(&third), ReplayGapReason::Trimmed);
}

#[test]
fn age_based_trim_also_requires_snapshot() {
    let account = AccountId::new();
    let stream = StreamId::parse("run:run_age").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    // 四条事件的时间分别是 +0、+1000、+2000、+3000 毫秒。
    seed_at(&mut backend, account, &stream, &[0, 1_000, 2_000, 3_000]);

    // now = +4000，保留 1500ms → 早于 +2500 的都被淘汰。
    let now = timestamp(4_000);
    let removed = backend
        .trim_stream(account, &stream, RetentionPolicy::new(100, 1_500), now)
        .expect("裁剪不应失败");
    assert_eq!(removed, 3, "只留下 +3000 那一条");

    let outcome = backend
        .replay(account, &stream, 0, 10)
        .expect("补发不应失败");
    assert_eq!(snapshot_reason(&outcome), ReplayGapReason::Trimmed);
    assert_eq!(
        seqs(
            &backend
                .replay(account, &stream, 3, 10)
                .expect("补发不应失败")
        ),
        vec![4]
    );
}

#[test]
fn backlog_larger_than_retention_capacity_requires_snapshot() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_window").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 5);

    // 只登记策略、不删除事件：窗口判断仍必须生效。
    backend
        .set_retention(
            account,
            &stream,
            RetentionPolicy::new(2, 24 * 60 * 60 * 1000),
        )
        .expect("设置策略");
    assert_eq!(backend.retained_from(account, &stream).expect("读水位"), 1);

    let outcome = backend
        .replay(account, &stream, 0, 5)
        .expect("补发不应失败");
    assert_eq!(
        snapshot_reason(&outcome),
        ReplayGapReason::WindowExceeded,
        "请求窗口超过保留容量时必须重快照"
    );

    let inside = backend
        .replay(account, &stream, 3, 5)
        .expect("补发不应失败");
    assert_eq!(seqs(&inside), vec![4, 5], "窗口以内的补发不受影响");
}

#[test]
fn unknown_stream_is_empty_from_head_but_needs_snapshot_when_cursor_is_ahead() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_missing").expect("流名合法");
    let backend = InMemoryBackend::new();

    let from_head = backend
        .replay(account, &stream, 0, 10)
        .expect("补发不应失败");
    match from_head {
        ReplayOutcome::Events {
            events,
            cursor,
            has_more,
        } => {
            assert!(events.is_empty(), "从未写入的流没有历史可补");
            assert_eq!(cursor, 0);
            assert!(!has_more);
        }
        other => panic!("预期空增量，实际: {other:?}"),
    }

    let ahead = backend
        .replay(account, &stream, 3, 10)
        .expect("补发不应失败");
    assert_eq!(snapshot_reason(&ahead), ReplayGapReason::UnknownStream);
}

#[test]
fn cursor_ahead_of_server_high_water_requires_snapshot() {
    let account = AccountId::new();
    let stream = StreamId::parse("conv:conv_ahead").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 3);

    let outcome = backend
        .replay(account, &stream, 9, 10)
        .expect("补发不应失败");
    match outcome {
        ReplayOutcome::SnapshotRequired { cursor, reason } => {
            assert_eq!(cursor, 3);
            assert_eq!(reason, ReplayGapReason::WindowExceeded);
        }
        other => panic!("cursor 超过高水位必须要求快照，实际: {other:?}"),
    }
}

#[test]
fn snapshot_seq_must_equal_stream_cursor() {
    let account = AccountId::new();
    let stream = StreamId::parse("timer:main").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    seed(&mut backend, account, &stream, 3);

    let stale = StreamSnapshot::new(
        account,
        stream.clone(),
        2,
        json!({"status": "idle"}),
        timestamp(5),
    );
    assert!(
        backend.record_snapshot(stale).is_err(),
        "快照高水位与流 cursor 不一致必须报错"
    );

    let snapshot = StreamSnapshot::new(
        account,
        stream.clone(),
        3,
        json!({"status": "running"}),
        timestamp(6),
    );
    backend
        .record_snapshot(snapshot.clone())
        .expect("高水位一致");
    let stored = backend
        .snapshot_for(account, &stream)
        .expect("读快照不应失败")
        .expect("刚写入的快照必须能读回");
    assert_eq!(stored.seq, 3);
    assert_eq!(stored.payload, snapshot.payload);

    // 快照不会自己变新：之后的新事件要靠 seq + 1 补发。
    seed(&mut backend, account, &stream, 1);
    let still_old = backend
        .snapshot_for(account, &stream)
        .expect("读快照不应失败")
        .expect("快照仍然存在");
    assert_eq!(still_old.seq, 3, "快照必须保留生成时的高水位");
    assert_eq!(
        seqs(
            &backend
                .replay(account, &stream, still_old.seq, 10)
                .expect("补发不应失败")
        ),
        vec![4]
    );
}

#[test]
fn empty_stream_snapshot_at_zero_is_allowed() {
    let account = AccountId::new();
    let stream = StreamId::parse("agenda:acc_empty").expect("流名合法");
    let mut backend = InMemoryBackend::new();
    let snapshot = StreamSnapshot::new(
        account,
        stream.clone(),
        0,
        json!({"items": []}),
        timestamp(1),
    );
    backend.record_snapshot(snapshot).expect("空流快照合法");
    assert_eq!(
        backend
            .snapshot_for(account, &stream)
            .expect("读快照不应失败")
            .map(|snapshot| snapshot.seq),
        Some(0)
    );
}

fn envelope(stream: &str, seq: u64, kind: &str, payload: serde_json::Value) -> EventEnvelope {
    EventEnvelope::new(
        AccountId::new(),
        StreamId::parse(stream).expect("流名合法"),
        seq,
        EventKind::parse(kind).expect("种类合法"),
        timestamp(i64::try_from(seq).unwrap_or(0)),
        payload,
    )
}

fn delta(seq: u64, text: &str) -> EventEnvelope {
    let mut event = envelope(
        "run:run_merge",
        seq,
        "run.delta",
        json!({ "text_append": text }),
    );
    event.correlation_id = Some("run_merge".to_owned());
    event
}

#[test]
fn critical_event_overflow_keeps_queue_unchanged() {
    let mut mailbox = BoundedMailbox::new(2).expect("容量合法");
    assert_eq!(
        mailbox.enqueue(&envelope("conv:a", 1, "timer.changed", json!({}))),
        EnqueueOutcome::Queued
    );
    assert_eq!(
        mailbox.enqueue(&envelope("conv:a", 2, "timer.changed", json!({}))),
        EnqueueOutcome::Queued
    );

    let outcome = mailbox.enqueue(&envelope("conv:a", 3, "message.created", json!({})));
    assert_eq!(outcome, EnqueueOutcome::Overflow);
    assert!(mailbox.overflowed(), "溢出标记必须置位");
    assert_eq!(mailbox.len(), 2, "关键事件放不下时不得挤掉已排队的事件");
    assert_eq!(mailbox.count(DeliveryClass::Normal), 2, "类别计数保持不变");
    assert!(
        !mailbox.needs_snapshot(),
        "溢出不是“丢事件”，而是要求断线重连"
    );

    let drained: Vec<u64> = mailbox.drain(10).iter().map(|event| event.seq).collect();
    assert_eq!(drained, vec![1, 2], "原有队列顺序不变");
    assert!(mailbox.is_empty());
}

#[test]
fn delta_merges_into_tail_and_requires_snapshot_because_seq_gap() {
    let mut mailbox = BoundedMailbox::new(2).expect("容量合法");
    assert_eq!(mailbox.enqueue(&delta(1, "a")), EnqueueOutcome::Queued);
    assert_eq!(mailbox.enqueue(&delta(2, "b")), EnqueueOutcome::Queued);
    assert!(
        !mailbox.needs_snapshot(),
        "正常入队不会产生空洞，不该要求快照"
    );

    let outcome = mailbox.enqueue(&delta(3, "c"));
    assert_eq!(outcome, EnqueueOutcome::Merged { dropped: 1 });
    assert_eq!(mailbox.len(), 2, "合并后仍是一条，队列长度不增长");
    assert_eq!(mailbox.merged_total(), 1);
    assert_eq!(mailbox.dropped_total(), 0, "合并不计入“丢弃条数”");
    assert!(
        mailbox.needs_snapshot(),
        "合并吃掉了 seq 2，客户端从 cursor=1 会看到 3 并判 Gap，必须重快照"
    );
    let stream = StreamId::parse("run:run_merge").expect("流名合法");
    assert!(
        mailbox.take_snapshot_requests().contains(&stream),
        "受影响的频道必须被记录，连接层才能改发 resync_required"
    );

    let drained = mailbox.drain(10);
    let seqs: Vec<u64> = drained.iter().map(|event| event.seq).collect();
    assert_eq!(
        seqs,
        vec![1, 3],
        "合并保留较新 seq：客户端可观察到的序列就是 1、3（跳过 2），这正是必须重快照的原因"
    );
    assert_eq!(
        drained[1].payload["text_append"].as_str(),
        Some("bc"),
        "相邻同 run 的 delta 文本被拼接（内容不丢，但序号连续性已破坏）"
    );
    assert_eq!(mailbox.count(DeliveryClass::Delta), 0, "出队后计数归零");
}

#[test]
fn hub_reports_resync_when_delta_is_merged() {
    let account = AccountId::new();
    let channel = "run:run_hub_merge";
    let stream = StreamId::parse(channel).expect("流名合法");
    let mut hub = rein_server_sync::Hub::with_mailbox_capacity(1).expect("容量合法");
    hub.register(account, channel, "s1");

    let mut first = delta(1, "a");
    first.account_id = account;
    first.stream_id = stream.clone();
    first.channel = stream.clone();
    let mut second = delta(2, "b");
    second.account_id = account;
    second.stream_id = stream.clone();
    second.channel = stream.clone();

    let queued = hub.publish_report(&first);
    assert_eq!(queued.queued, 1);
    assert!(!queued.needs_resync(), "普通入队不需要重同步");

    let merged = hub.publish_report(&second);
    assert_eq!(merged.merged, 1);
    assert_eq!(merged.dropped, 0);
    assert!(
        merged.needs_resync(),
        "合并会留下 seq 空洞，PublishReport 必须报告需要重同步"
    );
    assert!(hub.needs_snapshot("s1"), "会话级标记同样置位");
    assert!(hub.take_snapshot_requests("s1").contains(&stream));

    let drained: Vec<u64> = hub.drain("s1", 10).iter().map(|event| event.seq).collect();
    assert_eq!(
        drained,
        vec![2],
        "客户端从 cursor=0 收到 seq 2：seq > cursor + 1，按规则必须判 Gap"
    );
}

#[test]
fn normal_drop_marks_needs_snapshot_and_keeps_queue() {
    let mut mailbox = BoundedMailbox::new(1).expect("容量合法");
    let stream = StreamId::parse("conv:drop").expect("流名合法");
    assert_eq!(
        mailbox.enqueue(&envelope("conv:drop", 1, "timer.changed", json!({}))),
        EnqueueOutcome::Queued
    );

    let outcome = mailbox.enqueue(&envelope("conv:drop", 2, "agenda.item_upserted", json!({})));
    assert_eq!(
        outcome,
        EnqueueOutcome::Dropped {
            class: DeliveryClass::Normal
        }
    );
    assert!(mailbox.needs_snapshot(), "丢普通事件后必须重新快照");
    assert_eq!(mailbox.len(), 1, "已排队的事件不会被新事件挤掉");
    let requested = mailbox.take_snapshot_requests();
    assert!(requested.contains(&stream), "记录受影响频道");
    assert!(!mailbox.needs_snapshot(), "取走后标记清空");
}

#[test]
fn delta_without_text_cannot_merge_and_requires_snapshot() {
    let mut mailbox = BoundedMailbox::new(1).expect("容量合法");
    let mut first = envelope("run:run_raw", 1, "run.delta", json!({ "tool": "search" }));
    first.correlation_id = Some("run_raw".to_owned());
    let mut second = envelope("run:run_raw", 2, "run.delta", json!({ "tool": "fetch" }));
    second.correlation_id = Some("run_raw".to_owned());

    assert_eq!(mailbox.enqueue(&first), EnqueueOutcome::Queued);
    let outcome = mailbox.enqueue(&second);
    assert_eq!(
        outcome,
        EnqueueOutcome::Dropped {
            class: DeliveryClass::Delta
        },
        "无法无损合并的 delta 只能丢弃并要求快照"
    );
    assert!(mailbox.needs_snapshot());
}

#[test]
fn mailbox_drain_respects_limit_and_keeps_order() {
    let mut mailbox = BoundedMailbox::new(4).expect("容量合法");
    for seq in 1..=4 {
        assert_eq!(
            mailbox.enqueue(&envelope("conv:drain", seq, "timer.changed", json!({}))),
            EnqueueOutcome::Queued
        );
    }
    let first = mailbox.drain(3);
    assert_eq!(
        first.iter().map(|event| event.seq).collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    assert_eq!(mailbox.len(), 1);
    assert_eq!(mailbox.drain(0).len(), 0, "limit=0 不取任何事件");
    assert_eq!(mailbox.drain(10).len(), 1);
    assert!(mailbox.is_empty());
}

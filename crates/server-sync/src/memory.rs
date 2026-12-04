//! 内存实现：定序、幂等、事件、revision 与事务 outbox 的测试替身（规范 4.4）。
//!
//! 它不是生产存储：没有事务、没有崩溃恢复、没有并发控制。它的价值在于用同一组 port
//! 把写路径跑通，并**刻意维护与真实表相同的唯一约束**（`streams`、`events`、
//! `idempotent_ops`），让违反约束的调用立刻失败，而不是在 PostgreSQL 上才暴露。
//!
//! 与真实实现的差异：
//! - 五步写入无法原子提交，进程在中间崩溃会留下部分写入；
//! - 不做持久化与保留窗口淘汰；
//! - 序号只按进程内状态分配，重启后无法与客户端 cursor 对上。

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_server_core::ServerError;
use rein_server_core::ports::{
    EventSink, IdempotencyStore, OutboxQueue, RevisionStore, Sequencer, StoredOp,
};

use crate::outbox::OutboxEntry;

type StreamKey = (AccountId, String);
type EventKey = (AccountId, String, u64);
type OpKey = (AccountId, DeviceId, OpId);

/// 进程内后端：五 port 的一致性实现。
///
/// 表结构与规范 4.4 的“服务端最小数据表”一一对应：
/// `streams` / `events` / `revisions` / `outbox` / `idempotent_ops`。
#[derive(Debug, Default)]
pub struct InMemoryBackend {
    /// `streams.last_seq`，未出现过的流视为 0。
    streams: BTreeMap<StreamKey, u64>,
    /// `idempotent_ops`，唯一键 `(account_id, device_id, op_id)`。
    ops: BTreeMap<OpKey, StoredOp>,
    /// `events`，唯一键 `(account_id, stream_id, seq)`。
    events: BTreeMap<EventKey, EventEnvelope>,
    /// 文档类流的 revision，`EventSink::append` 时递增。
    revisions: BTreeMap<StreamKey, u64>,
    /// `sync_outbox`，按 `id` 自增入队。
    outbox: Vec<OutboxEntry>,
    /// 下一个 outbox 主键（从 1 开始，0 保留给“未分配”）。
    next_outbox_id: u64,
    /// 已发布条目 id 的审计轨迹，便于测试与观测发布器行为。
    published: Vec<u64>,
}

impl InMemoryBackend {
    /// 空后端。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 某流的全部事件，按 `seq` 升序（用于订阅补发与 cursor 恢复）。
    #[must_use]
    pub fn events_for(&self, account_id: AccountId, stream_id: &StreamId) -> Vec<EventEnvelope> {
        let stream = stream_id.as_str();
        self.events
            .range((account_id, stream.to_owned(), 0)..)
            .take_while(|((account, current, _), _)| {
                *account == account_id && current.as_str() == stream
            })
            .map(|(_, event)| event.clone())
            .collect()
    }

    /// 某流当前的最高序号；流不存在时为 0（对应客户端的“从头开始”cursor）。
    #[must_use]
    pub fn last_seq(&self, account_id: AccountId, stream_id: &StreamId) -> u64 {
        self.streams
            .get(&(account_id, stream_id.as_str().to_owned()))
            .copied()
            .unwrap_or(0)
    }

    /// 当前 doc revision；流未建立时为 `None`。
    #[must_use]
    pub fn current_revision(&self, account_id: AccountId, stream_id: &StreamId) -> Option<u64> {
        self.revisions
            .get(&(account_id, stream_id.as_str().to_owned()))
            .copied()
    }

    /// 已到投递时间且尚未发布的 outbox 条目，按入队顺序返回。
    #[must_use]
    pub fn due_outbox(&self, now: Timestamp) -> Vec<&OutboxEntry> {
        self.outbox
            .iter()
            .filter(|entry| entry.is_due(now))
            .collect()
    }

    /// 标记发布完成。
    ///
    /// 语义选择：**重复标记按幂等成功处理**。发布器至少一次投递，崩溃重启后可能再次
    /// 标记同一条目；把它当错误会迫使调用方吞掉错误码，反而掩盖真实故障。
    /// 不存在的 id 属于程序错误，返回 [`ServerError::Backend`]。
    ///
    /// # Errors
    ///
    /// `id` 不存在时返回 [`ServerError::Backend`]。
    pub fn mark_published(&mut self, id: u64, now: Timestamp) -> Result<(), ServerError> {
        let entry = self
            .outbox
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or_else(|| ServerError::Backend(format!("outbox 条目不存在: id={id}")))?;
        if entry.published_at.is_some() {
            return Ok(());
        }
        // `attempts` / `last_error` 由失败重试器维护，这里只记录成功时间。
        entry.published_at = Some(now);
        self.published.push(id);
        Ok(())
    }

    /// outbox 条目总数（含已发布）。
    #[must_use]
    pub fn outbox_len(&self) -> usize {
        self.outbox.len()
    }

    /// 已发布条目 id，按发布顺序。
    #[must_use]
    pub fn published_ids(&self) -> &[u64] {
        &self.published
    }

    fn stream_key(account_id: AccountId, stream_id: &StreamId) -> StreamKey {
        (account_id, stream_id.as_str().to_owned())
    }
}

impl Sequencer for InMemoryBackend {
    fn next_seq(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, ServerError> {
        let last_seq = self
            .streams
            .entry(Self::stream_key(account_id, stream_id))
            .or_insert(0);
        let next = last_seq
            .checked_add(1)
            .ok_or_else(|| ServerError::Backend("stream seq 溢出".to_owned()))?;
        *last_seq = next;
        Ok(next)
    }
}

impl IdempotencyStore for InMemoryBackend {
    fn lookup(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        op_id: OpId,
    ) -> Result<Option<StoredOp>, ServerError> {
        Ok(self.ops.get(&(account_id, device_id, op_id)).cloned())
    }

    fn record(&mut self, op: StoredOp) -> Result<(), ServerError> {
        let key = (op.account_id, op.device_id, op.op_id);
        // 模拟 `idempotent_ops` 的唯一约束 + request_hash 校验（规范 4.4）。
        // 整条记录（含首次事件与 revision）原样保存：重放只能读回首次结果，
        // 不得按当前流状态重新计算。
        if let Some(existing) = self.ops.get(&key) {
            if existing.request_hash != op.request_hash {
                return Err(ServerError::IdempotencyConflict { op_id: op.op_id });
            }
            return Ok(());
        }
        self.ops.insert(key, op);
        Ok(())
    }
}

impl EventSink for InMemoryBackend {
    fn append(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        let key = (
            event.account_id,
            event.stream_id.as_str().to_owned(),
            event.seq,
        );
        if self.events.contains_key(&key) {
            // `events` 对 (account_id, stream_id, seq) 唯一。
            return Err(ServerError::Backend(format!(
                "事件序号重复: account={} stream={} seq={}",
                event.account_id, event.stream_id, event.seq
            )));
        }
        self.events.insert(key, event.clone());
        // 文档类流：事件与 revision 同事务推进，避免快照与 cursor 撕裂。
        let revision = self
            .revisions
            .entry(Self::stream_key(event.account_id, &event.stream_id))
            .or_insert(0);
        *revision += 1;
        Ok(())
    }
}

impl OutboxQueue for InMemoryBackend {
    fn enqueue(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        self.next_outbox_id = self
            .next_outbox_id
            .checked_add(1)
            .ok_or_else(|| ServerError::Backend("outbox id 溢出".to_owned()))?;
        // 立即可投递；失败重试时由发布器推后 `available_at`。
        self.outbox
            .push(OutboxEntry::new(self.next_outbox_id, event.clone()));
        Ok(())
    }
}

impl RevisionStore for InMemoryBackend {
    fn revision(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, ServerError> {
        Ok(self.current_revision(account_id, stream_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_protocol::{EventEnvelope, EventKind};

    fn event(account: AccountId, stream: &StreamId, seq: u64) -> EventEnvelope {
        EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            EventKind::parse("message.created").unwrap(),
            Timestamp::from_millis(1_000 + i64::try_from(seq).unwrap()),
            serde_json::json!({"seq": seq}),
        )
    }

    fn stored(account: AccountId, device: DeviceId, op: OpId, hash: &str) -> StoredOp {
        let stream = StreamId::timer();
        StoredOp {
            account_id: account,
            device_id: device,
            op_id: op,
            request_hash: hash.to_owned(),
            stream_id: stream.clone(),
            seq: 1,
            server_ts: Timestamp::from_millis(1_001),
            event: event(account, &stream, 1),
            revision: Some(1),
            kind: "message.created".to_owned(),
            payload: serde_json::json!({"seq": 1}),
        }
    }

    #[test]
    fn append_rejects_duplicate_seq_and_advances_revision_once() {
        let account = AccountId::new();
        let stream = StreamId::timer();
        let mut backend = InMemoryBackend::new();

        backend.append(&event(account, &stream, 1)).unwrap();
        assert_eq!(backend.current_revision(account, &stream), Some(1));
        assert_eq!(backend.last_seq(account, &stream), 0, "append 不分配 seq");

        let error = backend.append(&event(account, &stream, 1)).unwrap_err();
        assert!(matches!(error, ServerError::Backend(_)));
        assert_eq!(backend.current_revision(account, &stream), Some(1));
    }

    #[test]
    fn events_for_returns_one_stream_in_seq_order() {
        let account = AccountId::new();
        let timer = StreamId::timer();
        let agenda = StreamId::agenda(account);
        let mut backend = InMemoryBackend::new();

        backend.append(&event(account, &timer, 2)).unwrap();
        backend.append(&event(account, &timer, 1)).unwrap();
        backend.append(&event(account, &agenda, 1)).unwrap();

        let events = backend.events_for(account, &timer);
        let seqs: Vec<u64> = events.iter().map(|event| event.seq).collect();
        assert_eq!(seqs, vec![1, 2], "BTreeMap 顺序即 seq 顺序");
        assert_eq!(backend.events_for(account, &agenda).len(), 1);
        assert!(
            backend.events_for(AccountId::new(), &timer).is_empty(),
            "账号隔离：其他账号看不到该流"
        );
    }

    #[test]
    fn record_enforces_request_hash_consistency() {
        let account = AccountId::new();
        let device = DeviceId::new();
        let op = OpId::new();
        let mut backend = InMemoryBackend::new();

        backend.record(stored(account, device, op, "aaa")).unwrap();
        backend.record(stored(account, device, op, "aaa")).unwrap();
        let error = backend
            .record(stored(account, device, op, "bbb"))
            .unwrap_err();
        match error {
            ServerError::IdempotencyConflict { op_id } => assert_eq!(op_id, op),
            other => panic!("应返回 IdempotencyConflict，实际: {other:?}"),
        }
        let found = backend.lookup(account, device, op).unwrap().unwrap();
        assert_eq!(found.request_hash, "aaa", "首次记录不得被覆盖");
        assert_eq!(
            found.event.seq, 1,
            "幂等记录必须保存首次权威事件，重放才有内容可回放"
        );
        assert_eq!(found.event.account_id, account);
        assert_eq!(
            found.revision,
            Some(1),
            "幂等记录必须保存首次写入后的 revision"
        );
    }

    #[test]
    fn mark_published_is_idempotent_and_rejects_unknown_id() {
        let mut backend = InMemoryBackend::new();
        assert!(matches!(
            backend.mark_published(99, Timestamp::from_millis(0)),
            Err(ServerError::Backend(_))
        ));

        let account = AccountId::new();
        backend
            .enqueue(&event(account, &StreamId::timer(), 1))
            .unwrap();
        let id = backend.outbox[0].id;
        backend
            .mark_published(id, Timestamp::from_millis(5))
            .unwrap();
        backend
            .mark_published(id, Timestamp::from_millis(6))
            .unwrap();
        assert_eq!(backend.published_ids(), &[id]);
        assert_eq!(
            backend.outbox[0].published_at,
            Some(Timestamp::from_millis(5))
        );
    }
}

//! 事务 outbox 条目（规范 4.4）。
//!
//! outbox 与业务写入同事务提交，发布器异步投递，保证进程崩溃后仍可补发；
//! 发布采用**至少一次**语义，重复由客户端按 `(stream_id, seq)` 去重处理。
//!
//! 对应表：`sync_outbox(id, account_id, stream_id, seq, published_at, attempts, available_at)`。

use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;

/// 一条待投递事件。
#[derive(Debug, Clone)]
pub struct OutboxEntry {
    /// 自增主键，同时作为发布器的领取顺序（越大越新）。
    pub id: u64,
    /// 要扇出的事件；`account_id` / `channel` / `seq` 都在其中。
    pub event: EventEnvelope,
    /// 已尝试投递次数，用于指数退避与死信判定。
    pub attempts: u32,
    /// 成功发布时间；`None` 表示待发布。
    pub published_at: Option<Timestamp>,
    /// 最早可投递时间：失败重试时由退避策略推后。
    pub available_at: Timestamp,
    /// 最近一次失败的**内部**原因，只进日志，不进客户端消息。
    pub last_error: Option<String>,
}

impl OutboxEntry {
    /// 新建待发布条目，立即可投递（`available_at` 取事件时间）。
    #[must_use]
    pub fn new(id: u64, event: EventEnvelope) -> Self {
        Self {
            id,
            available_at: event.server_ts,
            event,
            attempts: 0,
            published_at: None,
            last_error: None,
        }
    }

    /// 是否已发布。
    #[must_use]
    pub const fn is_published(&self) -> bool {
        self.published_at.is_some()
    }

    /// 在 `now` 时刻是否可以被发布器领取：未发布且已到可用时间。
    #[must_use]
    pub fn is_due(&self, now: Timestamp) -> bool {
        self.published_at.is_none() && self.available_at <= now
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_domain::ids::{AccountId, StreamId};
    use rein_protocol::{EventEnvelope, EventKind, PROTOCOL_VERSION};

    fn event(server_ts: i64) -> EventEnvelope {
        EventEnvelope::new(
            AccountId::new(),
            StreamId::timer(),
            1,
            EventKind::parse("timer.changed").unwrap(),
            Timestamp::from_millis(server_ts),
            serde_json::json!({"state": "focus"}),
        )
    }

    #[test]
    fn new_entry_is_due_at_its_server_ts() {
        let entry = OutboxEntry::new(7, event(1_000));
        assert_eq!(entry.id, 7);
        assert_eq!(entry.attempts, 0);
        assert!(!entry.is_published());
        assert!(entry.last_error.is_none());
        assert_eq!(entry.available_at, Timestamp::from_millis(1_000));
        assert!(!entry.is_due(Timestamp::from_millis(999)));
        assert!(entry.is_due(Timestamp::from_millis(1_000)));
        assert_eq!(entry.event.v, PROTOCOL_VERSION);
    }

    #[test]
    fn published_entry_is_never_due() {
        let mut entry = OutboxEntry::new(1, event(0));
        entry.published_at = Some(Timestamp::from_millis(5));
        assert!(entry.is_published());
        assert!(!entry.is_due(Timestamp::from_millis(10_000)));
    }
}

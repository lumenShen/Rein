//! 订阅扇出（规范 4.3 / 4.4）。
//!
//! 进程内会话注册表：`(account_id, channel) → {session_id}`。发布时只投递给
//! **同账号、同频道**的会话，账号之间的隔离在这里是硬约束——一次错误的扇出
//! 就是把 A 账号的数据推给 B 账号。
//!
//! 这里只关心“该投给谁”，不关心“投递是否成功、队列是否积压”：
//! 慢客户端的有界队列与 `resync_required` 属于连接层。

use std::collections::{BTreeMap, BTreeSet};

use rein_domain::ids::AccountId;
use rein_protocol::EventEnvelope;

/// 内存订阅表。
#[derive(Debug, Default)]
pub struct Hub {
    /// 频道 → 会话集合。`BTreeMap`/`BTreeSet` 保证遍历顺序稳定，便于测试与日志复现。
    subscribers: BTreeMap<(AccountId, String), BTreeSet<String>>,
}

impl Hub {
    /// 空订阅表。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 会话订阅某账号的某频道。重复订阅幂等。
    pub fn register(&mut self, account_id: AccountId, channel: &str, session_id: &str) {
        self.subscribers
            .entry((account_id, channel.to_owned()))
            .or_default()
            .insert(session_id.to_owned());
    }

    /// 取消该会话在**所有**账号、所有频道的订阅，返回被移除的订阅数。
    ///
    /// 连接关闭时必须调用：只按频道取消会漏掉断线会话，造成向死连接推送。
    pub fn unregister(&mut self, session_id: &str) -> usize {
        let mut removed = 0;
        self.subscribers.retain(|_, sessions| {
            if sessions.remove(session_id) {
                removed += 1;
            }
            !sessions.is_empty()
        });
        removed
    }

    /// 取消该会话在单个频道的订阅，返回是否确实移除了订阅。
    pub fn unregister_channel(
        &mut self,
        account_id: AccountId,
        channel: &str,
        session_id: &str,
    ) -> bool {
        let key = (account_id, channel.to_owned());
        let Some(sessions) = self.subscribers.get_mut(&key) else {
            return false;
        };
        let removed = sessions.remove(session_id);
        if sessions.is_empty() {
            self.subscribers.remove(&key);
        }
        removed
    }

    /// 把事件投递给该账号该频道的所有会话，返回投递会话数。
    ///
    /// 返回 0 不代表事件丢失：事件已提交并在 outbox 中，客户端可用 cursor 补发。
    pub fn publish(&self, event: &EventEnvelope) -> usize {
        self.subscribers
            .get(&(event.account_id, event.channel.as_str().to_owned()))
            .map_or(0, BTreeSet::len)
    }

    /// 某频道当前的订阅会话数。
    #[must_use]
    pub fn subscriber_count(&self, account_id: AccountId, channel: &str) -> usize {
        self.subscribers
            .get(&(account_id, channel.to_owned()))
            .map_or(0, BTreeSet::len)
    }

    /// 当前订阅键总数（账号 × 频道），用于观测泄漏的订阅。
    #[must_use]
    pub fn channel_count(&self) -> usize {
        self.subscribers.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_domain::ids::StreamId;
    use rein_domain::time::Timestamp;
    use rein_protocol::{EventEnvelope, EventKind};

    fn event(account: AccountId, stream: &str) -> EventEnvelope {
        EventEnvelope::new(
            account,
            StreamId::parse(stream).unwrap(),
            1,
            EventKind::parse("message.created").unwrap(),
            Timestamp::from_millis(1),
            serde_json::json!({}),
        )
    }

    #[test]
    fn unregister_removes_every_account_and_prunes_keys() {
        let alice = AccountId::new();
        let bob = AccountId::new();
        let mut hub = Hub::new();
        hub.register(alice, "conv:a", "s1");
        hub.register(bob, "conv:b", "s1");
        hub.register(alice, "conv:a", "s2");

        assert_eq!(hub.unregister("s1"), 2, "两个账号下的订阅都要移除");
        assert_eq!(hub.subscriber_count(alice, "conv:a"), 1);
        assert_eq!(hub.subscriber_count(bob, "conv:b"), 0);
        assert_eq!(hub.channel_count(), 1, "空频道应被回收");
        assert_eq!(hub.unregister("s1"), 0, "重复注销是幂等的");
    }

    #[test]
    fn unregister_channel_does_not_touch_other_channels() {
        let account = AccountId::new();
        let mut hub = Hub::new();
        hub.register(account, "conv:a", "s1");
        hub.register(account, "conv:b", "s1");

        assert!(hub.unregister_channel(account, "conv:a", "s1"));
        assert!(!hub.unregister_channel(account, "conv:a", "s1"));
        assert_eq!(hub.subscriber_count(account, "conv:a"), 0);
        assert_eq!(hub.subscriber_count(account, "conv:b"), 1);
    }

    #[test]
    fn publish_counts_only_same_account_and_channel() {
        let alice = AccountId::new();
        let bob = AccountId::new();
        let mut hub = Hub::new();
        hub.register(alice, "conv:a", "s1");
        hub.register(alice, "conv:a", "s2");
        hub.register(alice, "conv:a", "s1");
        hub.register(bob, "conv:a", "s3");
        hub.register(alice, "conv:c", "s4");

        assert_eq!(hub.publish(&event(alice, "conv:a")), 2, "重复订阅只算一次");
        assert_eq!(hub.publish(&event(bob, "conv:a")), 1, "账号隔离");
        assert_eq!(hub.publish(&event(alice, "conv:z")), 0);
    }
}

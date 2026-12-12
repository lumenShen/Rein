//! 订阅扇出（规范 4.3 / 4.4）。
//!
//! 进程内会话注册表：`(account_id, channel) → {session_id}`。发布时只投递给
//! **同账号、同频道**的会话，账号之间的隔离在这里是硬约束——一次错误的扇出
//! 就是把 A 账号的数据推给 B 账号。
//!
//! 每个会话另有一个 [`BoundedMailbox`]：投递不再是“数一下订阅者”，而是真的入队。
//! 入队结果按类别区分（见 [`EnqueueOutcome`]）：
//! - `Critical` 事件放不进去 → 会话标记溢出，连接层必须断开并让客户端重连补发；
//! - 普通事件放不进去 → 记下需要重新快照的频道；
//! - `run.delta` 放不进去 → 与同 run 的队尾 delta 合并，尽量不丢内容；但合并吞掉了中间
//!   `seq`，客户端按 `seq == cursor + 1` 会判 `Gap`，所以合并**同样**记下需要重新快照的
//!   频道（见 [`PublishReport::needs_resync`]），不能算作一次干净的扇出。
//!
//! 这里仍然不碰 I/O：谁在什么时间把队列发出去，由连接层决定。

use std::collections::{BTreeMap, BTreeSet};

use rein_domain::ids::{AccountId, StreamId};
use rein_protocol::EventEnvelope;

use crate::mailbox::{BoundedMailbox, EnqueueOutcome, MailboxError};

/// 每会话默认队列容量（事件条数）。
///
/// 128 条足够吸收一次网络抖动期间的突发；再多说明客户端确实跟不上，
/// 与其堆内存不如让它重连后按 cursor 补发。
pub const DEFAULT_MAILBOX_CAPACITY: usize = 128;

/// 一次发布的统计。
///
/// `queued` 表示事件已原样入队；`merged` 表示内容已并入队尾——但合并没有保住序号连续性
/// （被折叠的 `seq` 不会再出现），客户端会把它判成空洞，因此 `merged` 同样属于“需要重快照”。
/// `dropped` 与 `overflowed` 需要连接层动作：前者改发快照，后者断开连接。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct PublishReport {
    /// 成功入队的事件数（按会话计）。
    pub queued: usize,
    /// 被合并折叠掉的旧 delta 条数。
    pub merged: usize,
    /// 被丢弃的事件数（普通事件或无法无损合并的 delta）。
    pub dropped: usize,
    /// 因 `Critical` 事件无法入队而溢出的会话数（这些连接必须关闭）。
    pub overflowed: usize,
}

impl PublishReport {
    /// 是否有会话需要断开重连。
    #[must_use]
    pub const fn has_overflow(&self) -> bool {
        self.overflowed > 0
    }

    /// 是否需要改发快照。
    ///
    /// `merged > 0` 也要算：delta 合并用较新的 `seq` 覆盖了旧条目，客户端看不到被折叠的那条，
    /// `seq > cursor + 1` 必然判 `Gap`。把合并当作“已成功投递”会让网关漏发
    /// `resync_required`，客户端就永久停在空洞上。
    #[must_use]
    pub const fn needs_resync(&self) -> bool {
        self.dropped > 0 || self.merged > 0
    }
}

/// 一次发布的完整结果：分类统计 + 本次发布真正处理过的会话。
///
/// # 为什么要把会话列表和统计放在同一个返回值里
///
/// 连接层要“入队之后唤醒对应会话”。如果先单独取一次订阅者快照、再单独发布，
/// 两次加锁之间完成注册的会话会**被入队、却不在快照里**：事件躺在它的队列里，
/// 直到下一次写入（或客户端自己发帧）才会被看见，表现为“实时推送偶尔卡住”。
/// 把会话列表和入队放进同一次可变借用（本函数整体持有 `&mut Hub`）后，
/// “入队集合”与“待唤醒集合”天然一致，窗口不存在。
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PublishOutcome {
    /// 分类统计（入队 / 合并 / 丢弃 / 溢出）。
    pub report: PublishReport,
    /// 本次发布处理过的会话 ID，按稳定顺序；调用方必须为其中每个会话发送唤醒信号。
    ///
    /// 包含“合并、丢弃、溢出”的会话而不只是 `queued` 的会话：这些状态同样要求连接层
    /// 立刻动作（改发 `resync_required`，或发错误帧后断开），漏唤醒就会把缺口留在队列里。
    pub notified: Vec<String>,
}

/// 内存订阅表 + 每会话有界队列。
#[derive(Debug)]
pub struct Hub {
    /// 频道 → 会话集合。`BTreeMap`/`BTreeSet` 保证遍历顺序稳定，便于测试与日志复现。
    subscribers: BTreeMap<(AccountId, String), BTreeSet<String>>,
    /// 会话 → 有界队列。按需创建，注销订阅时回收。
    mailboxes: BTreeMap<String, BoundedMailbox>,
    /// 新建会话队列时使用的容量。
    mailbox_capacity: usize,
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    /// 空订阅表，使用默认队列容量。
    #[must_use]
    pub fn new() -> Self {
        Self {
            subscribers: BTreeMap::new(),
            mailboxes: BTreeMap::new(),
            mailbox_capacity: DEFAULT_MAILBOX_CAPACITY,
        }
    }

    /// 指定每会话队列容量。
    ///
    /// # Errors
    ///
    /// `capacity == 0` 时返回 [`MailboxError::ZeroCapacity`]。
    pub fn with_mailbox_capacity(capacity: usize) -> Result<Self, MailboxError> {
        BoundedMailbox::new(capacity)?;
        Ok(Self {
            mailbox_capacity: capacity,
            ..Self::new()
        })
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
    /// 同时回收该会话的队列，避免断线会话的积压一直占着内存。
    pub fn unregister(&mut self, session_id: &str) -> usize {
        let mut removed = 0;
        self.subscribers.retain(|_, sessions| {
            if sessions.remove(session_id) {
                removed += 1;
            }
            !sessions.is_empty()
        });
        self.mailboxes.remove(session_id);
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

    /// 单独回收某会话的队列（连接结束时调用；`unregister` 已经覆盖常规路径）。
    pub fn drop_mailbox(&mut self, session_id: &str) -> bool {
        self.mailboxes.remove(session_id).is_some()
    }

    /// 把事件投递给该账号该频道的所有会话，返回投递会话数。
    ///
    /// 返回 0 不代表事件丢失：事件已提交并在 outbox 中，客户端可用 cursor 补发。
    /// 需要队列统计与背压信息时用 [`Hub::publish_report`]。
    pub fn publish(&self, event: &EventEnvelope) -> usize {
        self.subscribers
            .get(&(event.account_id, event.channel.as_str().to_owned()))
            .map_or(0, BTreeSet::len)
    }

    /// 入队事件并返回分类统计（不排除任何会话）。
    ///
    /// 只需要统计时用它；需要“该唤醒哪些会话”时用 [`Hub::publish_report_excluding`]，
    /// 那个返回值里带着与入队同一次加锁得到的会话列表。
    pub fn publish_report(&mut self, event: &EventEnvelope) -> PublishReport {
        self.publish_report_excluding(event, None).report
    }

    /// 入队事件，返回分类统计与本次处理过的会话（可选排除一个会话）。
    ///
    /// 排除对象通常是命令的发送者：它已经从 ACK 里拿到权威事件，重复投递只会让它再走一次去重。
    ///
    /// 返回值里的 [`PublishOutcome::notified`] 与入队发生在**同一次加锁**内，调用方必须只用
    /// 它派生唤醒集合；任何“先查订阅者、再发布”的写法都会留下“入队了但没人唤醒”的窗口。
    pub fn publish_report_excluding(
        &mut self,
        event: &EventEnvelope,
        exclude: Option<&str>,
    ) -> PublishOutcome {
        let key = (event.account_id, event.channel.as_str().to_owned());
        let sessions: Vec<String> = self
            .subscribers
            .get(&key)
            .map(|sessions| sessions.iter().cloned().collect())
            .unwrap_or_default();
        let capacity = self.mailbox_capacity;
        let mut outcome = PublishOutcome::default();
        for session_id in sessions {
            if exclude == Some(session_id.as_str()) {
                continue;
            }
            let mailbox = self
                .mailboxes
                .entry(session_id.clone())
                .or_insert_with(|| mailbox_with_capacity(capacity));
            match mailbox.enqueue(event) {
                EnqueueOutcome::Queued => {
                    outcome.report.queued = outcome.report.queued.saturating_add(1);
                }
                EnqueueOutcome::Merged { dropped } => {
                    // 合并也会让客户端看到 seq 空洞（见 BoundedMailbox::enqueue），
                    // 因此除了计数之外，`needs_resync()` 必须一并报告。
                    outcome.report.merged = outcome.report.merged.saturating_add(dropped);
                }
                EnqueueOutcome::Dropped { .. } => {
                    outcome.report.dropped = outcome.report.dropped.saturating_add(1);
                }
                EnqueueOutcome::Overflow => {
                    outcome.report.overflowed = outcome.report.overflowed.saturating_add(1);
                }
            }
            // 四种结果都需要唤醒：入队要发数据，合并/丢弃要发重同步，溢出要发错误后断开。
            // 这里在**同一把锁内**记录，保证不会出现“队列里有东西但没人来取”。
            outcome.notified.push(session_id);
        }
        outcome
    }

    /// 取出该会话队列里的至多 `limit` 条事件。
    pub fn drain(&mut self, session_id: &str, limit: usize) -> Vec<EventEnvelope> {
        self.mailboxes
            .get_mut(session_id)
            .map_or_else(Vec::new, |mailbox| mailbox.drain(limit))
    }

    /// 该会话队列长度；会话未创建队列时为 0。
    #[must_use]
    pub fn mailbox_len(&self, session_id: &str) -> usize {
        self.mailboxes
            .get(session_id)
            .map_or(0, BoundedMailbox::len)
    }

    /// 该会话是否发生了丢事件、需要重新快照。
    #[must_use]
    pub fn needs_snapshot(&self, session_id: &str) -> bool {
        self.mailboxes
            .get(session_id)
            .is_some_and(BoundedMailbox::needs_snapshot)
    }

    /// 取出该会话“需要重新快照”的频道集合（取走即清空）。
    pub fn take_snapshot_requests(&mut self, session_id: &str) -> BTreeSet<StreamId> {
        self.mailboxes
            .get_mut(session_id)
            .map_or_else(BTreeSet::new, BoundedMailbox::take_snapshot_requests)
    }

    /// 读取并清除该会话的溢出标记。
    pub fn take_overflow(&mut self, session_id: &str) -> bool {
        self.mailboxes
            .get_mut(session_id)
            .is_some_and(BoundedMailbox::take_overflow)
    }

    /// 丢弃该会话已排队的事件（需要重新快照时使用）。
    ///
    /// 会清空**所有**频道，只在“整个会话的历史都不可信”时才用；单频道空洞用
    /// [`Hub::discard_channels`]。
    pub fn clear_mailbox(&mut self, session_id: &str) {
        if let Some(mailbox) = self.mailboxes.get_mut(session_id) {
            mailbox.clear();
        }
    }

    /// 只丢弃该会话在指定频道已排队的事件，返回被丢弃条数。
    ///
    /// 与 [`Hub::clear_mailbox`] 的区别：序号空洞只属于那个频道，清空整会话队列会让
    /// 其它频道已排队、序号连续的事件静默消失，而那些频道不会收到 `resync_required`。
    pub fn discard_channels(&mut self, session_id: &str, channels: &BTreeSet<StreamId>) -> usize {
        self.mailboxes
            .get_mut(session_id)
            .map_or(0, |mailbox| mailbox.discard_channels(channels))
    }

    /// 该账号该频道当前的订阅会话 ID，按稳定顺序返回。
    ///
    /// **只用于观测与诊断**。不要用“先调它拿快照、再调 `publish_*`”的方式派生唤醒集合：
    /// 两次加锁之间注册的会话会被入队却不在快照里，事件于是滞留在它的队列里，直到下一次
    /// 写入才被发现。唤醒集合请直接用 [`Hub::publish_report_excluding`] 返回的
    /// [`PublishOutcome::notified`]。
    #[must_use]
    pub fn subscriber_ids(&self, account_id: AccountId, channel: &str) -> Vec<String> {
        self.subscribers
            .get(&(account_id, channel.to_owned()))
            .map(|sessions| sessions.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// 当前持有的会话队列数，用于观测泄漏的队列。
    #[must_use]
    pub fn mailbox_count(&self) -> usize {
        self.mailboxes.len()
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

/// 用已验证的容量构造会话队列。
///
/// 容量在 [`Hub::new`] / [`Hub::with_mailbox_capacity`] 处校验过，因此这里直接构造，
/// 不再返回错误：背压路径上不该出现“建队列失败”这种可恢复错误。
fn mailbox_with_capacity(capacity: usize) -> BoundedMailbox {
    BoundedMailbox::clamped(capacity)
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

    #[test]
    fn publish_report_queues_per_session_and_isolates_accounts() {
        let alice = AccountId::new();
        let bob = AccountId::new();
        let mut hub = Hub::new();
        hub.register(alice, "conv:a", "s1");
        hub.register(alice, "conv:a", "s2");
        hub.register(bob, "conv:a", "s3");

        let report = hub.publish_report(&event(alice, "conv:a"));
        assert_eq!(report.queued, 2, "只投同账号同频道的两个会话");
        assert_eq!(report.overflowed, 0);
        assert_eq!(hub.mailbox_len("s1"), 1);
        assert_eq!(hub.mailbox_len("s2"), 1);
        assert_eq!(hub.mailbox_len("s3"), 0, "跨账号不扇出");
    }

    #[test]
    fn publish_report_excludes_sender() {
        let account = AccountId::new();
        let mut hub = Hub::new();
        hub.register(account, "conv:a", "sender");
        hub.register(account, "conv:a", "peer");

        let outcome = hub.publish_report_excluding(&event(account, "conv:a"), Some("sender"));
        assert_eq!(outcome.report.queued, 1);
        assert_eq!(
            outcome.notified,
            vec!["peer".to_owned()],
            "被排除的发送者既不入队也不在待唤醒列表里"
        );
        assert_eq!(
            hub.mailbox_len("sender"),
            0,
            "发送者靠 ACK 拿事件，不重复投递"
        );
        assert_eq!(hub.mailbox_len("peer"), 1);
    }

    /// 入队集合与待唤醒集合必须来自同一次查询：注册发生在发布之前/之后都不能出现
    /// “队列里有事件、但调用方不知道要唤醒它”的状态。
    #[test]
    fn publish_outcome_notifies_exactly_the_sessions_it_touched() {
        let account = AccountId::new();
        let channel = "conv:notify";
        let mut hub = Hub::new();

        // 注册发生在发布之前：本次发布必须把它同时记入 notified 与队列。
        hub.register(account, channel, "before");
        let outcome = hub.publish_report_excluding(&event(account, channel), None);
        assert_eq!(outcome.notified, vec!["before".to_owned()]);
        assert_eq!(hub.mailbox_len("before"), 1);

        // 注册发生在发布之后：新会话不参与本次发布，不得凭空出现在 notified 里
        // （否则连接层只能靠“多唤一次”掩盖问题，而唤醒本身不该有副作用）。
        hub.register(account, channel, "after");
        let touched: Vec<String> = outcome
            .notified
            .iter()
            .filter(|session_id| hub.mailbox_len(session_id) > 0)
            .cloned()
            .collect();
        assert_eq!(
            touched, outcome.notified,
            "notified 里的每个会话都必须真的被入队"
        );
        assert_eq!(hub.mailbox_len("after"), 0, "后注册的会话本轮不投递");

        // 再发布一次：现在两个会话都在订阅表里，必须同时被入队与唤醒。
        let outcome = hub.publish_report_excluding(&event(account, channel), None);
        assert_eq!(outcome.report.queued, 2);
        assert_eq!(
            outcome.notified,
            vec!["after".to_owned(), "before".to_owned()],
            "BTreeSet 顺序稳定，两个会话都被处理"
        );
        assert_eq!(hub.mailbox_len("after"), 1);
        assert_eq!(hub.mailbox_len("before"), 2);
    }

    /// 慢客户端的溢出/丢弃同样需要唤醒：这些状态要求连接层发 `resync_required`
    /// 或断开，漏唤醒会让缺口一直躺在队列里。
    #[test]
    fn publish_outcome_notifies_sessions_with_dropped_or_overflowed_events() {
        let account = AccountId::new();
        let channel = "conv:overflow";
        let mut hub = Hub::with_mailbox_capacity(1).expect("容量合法");
        hub.register(account, channel, "slow");

        let critical = EventEnvelope::new(
            account,
            StreamId::parse(channel).expect("流名合法"),
            1,
            EventKind::parse("message.created").expect("合法种类"),
            Timestamp::from_millis(1),
            serde_json::json!({}),
        );
        let normal = EventEnvelope::new(
            account,
            StreamId::parse(channel).expect("流名合法"),
            2,
            EventKind::parse("timer.changed").expect("合法种类"),
            Timestamp::from_millis(1),
            serde_json::json!({}),
        );

        // 队列容量 1：第一条占满，第二条普通事件被丢，第三条关键事件溢出。
        assert_eq!(hub.publish_report(&critical).queued, 1);
        let dropped = hub.publish_report_excluding(&normal, None);
        assert_eq!(dropped.report.dropped, 1);
        assert_eq!(dropped.notified, vec!["slow".to_owned()]);
        let overflowed = hub.publish_report_excluding(&critical, None);
        assert_eq!(overflowed.report.overflowed, 1);
        assert_eq!(
            overflowed.notified,
            vec!["slow".to_owned()],
            "溢出会话必须被唤醒去发错误帧并断开"
        );
    }
}

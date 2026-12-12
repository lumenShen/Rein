//! 每会话有界队列与慢客户端背压（规范 4.5）。
//!
//! 为什么必须分类而不是“满了就丢”：
//!
//! - **终态与消息创建不可静默丢弃**。`message.created`、`run.completed`、`run.interrupted`
//!   这类事件一旦丢失，客户端会永远停在一个不存在中间态（Run 永远 running、消息永远不出现），
//!   而且没有任何后续事件能自愈。因此瓶颈时宁可**断开连接**让客户端重连补发
//!   （[`EnqueueOutcome::Overflow`]），也不能悄悄吞掉。
//! - **慢客户端合并 delta，但合并必然留下 `seq` 空洞**。`run.delta` 是同一段文本的连续增量，
//!   拼接 `text_append` 后文本语义等价，所以队列满时优先与队尾同 run 的 delta 合并，
//!   而不是丢弃或要求整段重传。但**合并会吃掉中间序号**：队尾是 `seq = N-1`，合并后队列里
//!   只剩 `seq = N`（携带两段文本），客户端从 `cursor = N-2` 逐条应用时看到的下一条是 `N`，
//!   按“`seq > cursor + 1` 判 `Gap`”的规则必然拒绝写入（见 `docs/architecture.md` 第 5 节）。
//!   也就是说合并**不能**替代补发：它只保住文本与队列上界，序号连续性已经破坏了。
//!   因此合并同样要把该频道记进 [`BoundedMailbox::needs_snapshot`]，由连接层改发
//!   `resync_required`；客户端带着 cursor 重新订阅后，补发仍能从事件日志里取回被折叠的
//!   `N-1`，连续性由此恢复。把合并记成“成功且无需重同步”，等于让一次潜在空洞悄悄通过。
//! - **普通事件被丢弃后会留下空洞**。`seq` 连续是客户端应用事件的前提，丢一条就必须
//!   重新快照，因此丢弃时把该频道记进 [`BoundedMailbox::needs_snapshot`]，由连接层改发
//!   `resync_required`（或快照），而不是让客户端卡在空洞上。
//!
//! 队列本身不区分“发送优先级”：ACK、错误帧由网关直接写出，不经过队列，天然高于 delta。

use std::collections::{BTreeSet, VecDeque};

use rein_domain::ids::StreamId;
use rein_protocol::{EventEnvelope, EventKind};
use serde_json::Value;
use thiserror::Error;

/// `run.delta` 增量文本字段（见 `docs/protocol`：`run.delta(seq, text_append)`）。
///
/// 合并只拼接这个字段；其它字段一律以最新一条 delta 为准。
const DELTA_TEXT_FIELD: &str = "text_append";

/// 事件投递类别。
///
/// 顺序即优先级：`Critical` 最先保证、`Delta` 最先被牺牲。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum DeliveryClass {
    /// ACK、错误、权限撤销、消息创建与 Run 终态：**永不静默丢弃**。
    Critical,
    /// 普通事件：丢了就产生 `seq` 空洞，必须重新快照。
    Normal,
    /// `run.delta`：可合并、可被更新的 `run.snapshot` 替代。
    Delta,
}

impl DeliveryClass {
    /// 按事件种类分类。
    ///
    /// 不认识的 `kind` 归为 [`DeliveryClass::Normal`]：插件可以发布自定义事件，未知不等于
    /// 可丢弃；把它当普通事件处理，至少会触发“丢事件 → 要快照”的保护路径。
    #[must_use]
    pub fn of(kind: &EventKind) -> Self {
        let raw = kind.as_str();
        if raw == rein_protocol::event::RUN_DELTA {
            return Self::Delta;
        }
        // 终态与消息创建：`run.failed` / `run.cancelled` 目前还没有协议常量，
        // 但语义同样是不可逆终态，必须按 Critical 处理（宁可多保护，不可少保护）。
        let critical = raw == rein_protocol::event::MESSAGE_CREATED
            || raw == rein_protocol::event::RUN_COMPLETED
            || raw == rein_protocol::event::RUN_INTERRUPTED
            || raw == "run.failed"
            || raw == "run.cancelled";
        if critical {
            Self::Critical
        } else {
            Self::Normal
        }
    }

    /// 线上/日志用的稳定名字。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Critical => "critical",
            Self::Normal => "normal",
            Self::Delta => "delta",
        }
    }
}

/// 邮箱构造错误。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum MailboxError {
    /// 容量必须 >= 1：容量为 0 的队列会让每一条事件都“满”，等于直接丢连接。
    #[error("有界队列容量必须 >= 1")]
    ZeroCapacity,
}

/// 入队结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnqueueOutcome {
    /// 已入队。
    Queued,
    /// 与队尾同 run 的 delta 合并，`dropped` 条旧增量被折叠掉（内容语义已并入新事件）。
    ///
    /// 注意：合并**不**意味着“无需补发”。被折叠的 `seq` 不会再出现在队列里，客户端必然
    /// 判 `Gap`，所以 [`BoundedMailbox::needs_snapshot`] 同时被置位；调用方必须把 `Merged`
    /// 当成“需要重快照”的事件处理（[`crate::hub::PublishReport::needs_resync`] 已覆盖）。
    Merged {
        /// 被折叠的队列条目数。
        dropped: usize,
    },
    /// 被丢弃；调用方应据此把该会话标记为需要快照。
    Dropped {
        /// 被丢弃事件的类别。
        class: DeliveryClass,
    },
    /// `Critical` 事件无法入队：调用方**必须**断开该连接并让客户端重连补发，
    /// 已有队列保持不变（不能为了塞进新事件而丢旧的终态）。
    Overflow,
}

/// 每会话有界队列。
///
/// 不持有账号或会话 ID：归属由 [`crate::hub::Hub`] 的键表达，便于单独测试。
#[derive(Debug, Clone)]
pub struct BoundedMailbox {
    capacity: usize,
    queue: VecDeque<EventEnvelope>,
    critical: usize,
    normal: usize,
    delta: usize,
    /// 发生序号空洞（丢事件、或合并吞掉中间 `seq`）的频道：连接层据此改发 `resync_required`。
    snapshot_requests: BTreeSet<StreamId>,
    /// 是否有 `Critical` 事件被拒绝；一旦置位，连接层必须关闭连接。
    overflowed: bool,
    /// 累计被折叠的 delta 条数，用于观测慢客户端的合并频率。
    merged_total: usize,
    /// 累计被丢弃的事件条数（不含合并）。
    dropped_total: usize,
}

impl BoundedMailbox {
    /// 构造有界队列。
    ///
    /// # Errors
    ///
    /// `capacity == 0` 时返回 [`MailboxError::ZeroCapacity`]；不 panic，因为容量通常来自配置。
    pub fn new(capacity: usize) -> Result<Self, MailboxError> {
        if capacity == 0 {
            return Err(MailboxError::ZeroCapacity);
        }
        Ok(Self::clamped(capacity))
    }

    /// 内部构造：小于 1 的容量按 1 处理（公共入口与 [`crate::hub::Hub`] 已经校验过容量）。
    pub(crate) fn clamped(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            queue: VecDeque::new(),
            critical: 0,
            normal: 0,
            delta: 0,
            snapshot_requests: BTreeSet::new(),
            overflowed: false,
            merged_total: 0,
            dropped_total: 0,
        }
    }

    /// 队列容量（事件条数）。
    #[must_use]
    pub const fn capacity(&self) -> usize {
        self.capacity
    }

    /// 当前排队事件数。
    #[must_use]
    pub fn len(&self) -> usize {
        self.queue.len()
    }

    /// 队列是否为空。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }

    /// 是否已满。
    #[must_use]
    pub fn is_full(&self) -> bool {
        self.queue.len() >= self.capacity
    }

    /// 某类别当前排队事件数。
    #[must_use]
    pub const fn count(&self, class: DeliveryClass) -> usize {
        match class {
            DeliveryClass::Critical => self.critical,
            DeliveryClass::Normal => self.normal,
            DeliveryClass::Delta => self.delta,
        }
    }

    /// 是否已经发生过序号空洞（丢事件或 delta 合并，需要重新快照）。
    #[must_use]
    pub fn needs_snapshot(&self) -> bool {
        !self.snapshot_requests.is_empty()
    }

    /// 取出并清空“需要重新快照”的频道集合。
    pub fn take_snapshot_requests(&mut self) -> BTreeSet<StreamId> {
        std::mem::take(&mut self.snapshot_requests)
    }

    /// 是否有 `Critical` 事件被拒绝（连接必须关闭）。
    #[must_use]
    pub const fn overflowed(&self) -> bool {
        self.overflowed
    }

    /// 读取并清除溢出标记。
    pub fn take_overflow(&mut self) -> bool {
        std::mem::replace(&mut self.overflowed, false)
    }

    /// 累计被折叠的 delta 条数。
    #[must_use]
    pub const fn merged_total(&self) -> usize {
        self.merged_total
    }

    /// 累计被丢弃的事件条数（不含合并）。
    #[must_use]
    pub const fn dropped_total(&self) -> usize {
        self.dropped_total
    }

    /// 入队一条事件。
    ///
    /// 队列未满时直接入队；满时按类别处理：
    /// - `Critical` → [`EnqueueOutcome::Overflow`]，**队列不变**；
    /// - `Delta` → 与队尾同 `(stream_id, correlation_id)` 的 delta 合并（拼接 `text_append`，
    ///   保留最新 `seq` 与 `server_ts`），**同时标记需要快照**：合并吞掉了中间 `seq`，
    ///   客户端必然判 `Gap`；无法无损合并时丢弃并标记需要快照；
    /// - `Normal` → 丢弃并标记需要快照。
    pub fn enqueue(&mut self, event: &EventEnvelope) -> EnqueueOutcome {
        let class = DeliveryClass::of(&event.kind);
        if !self.is_full() {
            self.push(event.clone(), class);
            return EnqueueOutcome::Queued;
        }
        match class {
            DeliveryClass::Critical => {
                // 关键的事件一条都不能丢：宁可让这条连接重连，也不能把终态吞掉。
                self.overflowed = true;
                EnqueueOutcome::Overflow
            }
            DeliveryClass::Normal => {
                self.dropped_total = self.dropped_total.saturating_add(1);
                self.snapshot_requests.insert(event.stream_id.clone());
                EnqueueOutcome::Dropped { class }
            }
            DeliveryClass::Delta => {
                if let Some(merged) = self.try_merge_delta(event) {
                    self.merged_total = self.merged_total.saturating_add(1);
                    self.queue.pop_back();
                    self.delta = self.delta.saturating_sub(1);
                    self.push(merged, DeliveryClass::Delta);
                    // 合并保住的是文本，不是序号连续性：队尾的 `seq = N-1` 被折进 `seq = N`，
                    // 客户端从 `cursor = N-2` 应用时下一条就是 `N`，按 `seq > cursor + 1` 判
                    // `Gap` 且不写。实时推送这条路径已经无法自愈（`N-1` 不在队列里了），
                    // 只能让网关改发 `resync_required`，由客户端带着 cursor 重新订阅，
                    // 走补发/快照拿回 `N-1`。因此合并必须置位快照标记，否则
                    // `PublishReport.merged` 会把一次真实空洞记成“成功扇出”，网关不会
                    // 改发 `resync_required`，客户端只能永久卡在空洞上。
                    self.snapshot_requests.insert(event.stream_id.clone());
                    EnqueueOutcome::Merged { dropped: 1 }
                } else {
                    // 无法无损合并（缺 `text_append` 或队尾不是同 run 的 delta）：
                    // 中间文本只能靠 `run.snapshot` / 终态消息补齐，因此要求重新快照。
                    self.dropped_total = self.dropped_total.saturating_add(1);
                    self.snapshot_requests.insert(event.stream_id.clone());
                    EnqueueOutcome::Dropped { class }
                }
            }
        }
    }

    /// 取出前 `limit` 条事件，保持入队顺序（即 `seq` 顺序）。
    ///
    /// `limit == 0` 返回空；调用方应使用正数批量出队，把一轮发送控制在可控的帧数内。
    pub fn drain(&mut self, limit: usize) -> Vec<EventEnvelope> {
        let take = limit.min(self.queue.len());
        let mut drained = Vec::with_capacity(take);
        for _ in 0..take {
            let Some(event) = self.queue.pop_front() else {
                break;
            };
            self.decrement(DeliveryClass::of(&event.kind));
            drained.push(event);
        }
        drained
    }

    /// 丢弃全部排队事件（已经需要重新快照时，继续发送残缺历史只会误导客户端）。
    ///
    /// 不清除溢出标记与快照请求：它们描述的是“连接状态”，不是队列内容。
    ///
    /// 注意：这是**整会话**清空，只在“所有频道都已不可信”时才用。单频道出现空洞时
    /// 应改用 [`BoundedMailbox::discard_channels`]，否则会连带吞掉其它频道的正常事件。
    pub fn clear(&mut self) {
        self.queue.clear();
        self.critical = 0;
        self.normal = 0;
        self.delta = 0;
    }

    /// 只丢弃指定频道已排队的事件，返回被丢弃的事件条数。
    ///
    /// 为什么需要按频道粒度：一次序号空洞（丢事件、delta 合并）只影响**那个频道**，
    /// 连接层也只会为那个频道发 `resync_required`。若顺手清空整个会话队列，其它频道
    /// 已排队、且序号完全连续的事件就会静默消失，而那些频道既不会收到重同步，也不会
    /// 有后续事件来提示缺口——客户端只能等到该频道下一次跳号才发现，往往已经无法自愈。
    ///
    /// 计数会被重新统计：批次删除后若沿用旧的类别计数，观测值会与队列内容长期漂移。
    pub fn discard_channels(&mut self, channels: &BTreeSet<StreamId>) -> usize {
        if channels.is_empty() {
            return 0;
        }
        let before = self.queue.len();
        self.queue
            .retain(|event| !channels.contains(&event.stream_id));
        let removed = before.saturating_sub(self.queue.len());
        if removed > 0 {
            // 被丢掉的事件确实没有送达，累计值要如实增加（调用方已决定改发重同步）。
            self.dropped_total = self.dropped_total.saturating_add(removed);
            self.recount();
        }
        removed
    }

    /// 按当前队列内容重算各投递类别的条数。
    fn recount(&mut self) {
        let mut critical = 0usize;
        let mut normal = 0usize;
        let mut delta = 0usize;
        for event in &self.queue {
            match DeliveryClass::of(&event.kind) {
                DeliveryClass::Critical => critical = critical.saturating_add(1),
                DeliveryClass::Normal => normal = normal.saturating_add(1),
                DeliveryClass::Delta => delta = delta.saturating_add(1),
            }
        }
        self.critical = critical;
        self.normal = normal;
        self.delta = delta;
    }

    /// 尝试把 `incoming` 与队尾的同 run delta 合并。
    ///
    /// 合并策略（写死在这里，避免调用方各自解释）：
    /// - 只有**队尾**是 `Delta`、且 `stream_id` 与 `correlation_id` 都相同才合并（“相邻”的含义）；
    /// - 两条都带字符串 `text_append` 时拼接成一条，`seq` / `server_ts` 取**较新**的那条：
    ///   文本不丢、`seq` 仍然单调，但**连续性被破坏**（`N-1` 被吃掉了）；
    /// - 任一条件不满足就返回 `None`，由调用方按“无法无损合并”处理。
    ///
    /// 注意：本函数只负责“拼文本”，不负责记账。合并必然留下序号空洞，所以调用方
    /// （[`BoundedMailbox::enqueue`]）必须把该频道标记为需要快照；否则客户端会把
    /// 合并后的 `seq = N` 判成 `Gap` 并永久停在空洞上。
    fn try_merge_delta(&self, incoming: &EventEnvelope) -> Option<EventEnvelope> {
        let tail = self.queue.back()?;
        if DeliveryClass::of(&tail.kind) != DeliveryClass::Delta
            || tail.stream_id != incoming.stream_id
            || tail.correlation_id != incoming.correlation_id
        {
            return None;
        }
        let head_text = tail.payload.get(DELTA_TEXT_FIELD)?.as_str()?;
        let tail_text = incoming.payload.get(DELTA_TEXT_FIELD)?.as_str()?;
        let mut merged = incoming.clone();
        merged.payload[DELTA_TEXT_FIELD] = Value::String(format!("{head_text}{tail_text}"));
        Some(merged)
    }

    /// 入队并递增类别计数。
    fn push(&mut self, event: EventEnvelope, class: DeliveryClass) {
        self.queue.push_back(event);
        match class {
            DeliveryClass::Critical => self.critical = self.critical.saturating_add(1),
            DeliveryClass::Normal => self.normal = self.normal.saturating_add(1),
            DeliveryClass::Delta => self.delta = self.delta.saturating_add(1),
        }
    }

    /// 出队后递减类别计数。
    fn decrement(&mut self, class: DeliveryClass) {
        match class {
            DeliveryClass::Critical => self.critical = self.critical.saturating_sub(1),
            DeliveryClass::Normal => self.normal = self.normal.saturating_sub(1),
            DeliveryClass::Delta => self.delta = self.delta.saturating_sub(1),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_protocol::EventKind;

    #[test]
    fn zero_capacity_is_rejected() {
        assert!(matches!(
            BoundedMailbox::new(0),
            Err(MailboxError::ZeroCapacity)
        ));
        assert!(BoundedMailbox::new(1).is_ok());
    }

    #[test]
    fn class_of_run_delta_is_delta_and_terminals_are_critical() {
        let delta = EventKind::parse("run.delta").expect("合法种类");
        assert_eq!(DeliveryClass::of(&delta), DeliveryClass::Delta);
        for kind in [
            "message.created",
            "run.completed",
            "run.interrupted",
            "run.failed",
        ] {
            let parsed = EventKind::parse(kind).expect("合法种类");
            assert_eq!(
                DeliveryClass::of(&parsed),
                DeliveryClass::Critical,
                "{kind} 属于不可静默丢弃的终态或消息创建"
            );
        }
        let other = EventKind::parse("timer.changed").expect("合法种类");
        assert_eq!(DeliveryClass::of(&other), DeliveryClass::Normal);
    }

    /// 单频道空洞只能丢该频道的事件：整会话清空会把其它频道的正常事件一起吞掉，
    /// 而那些频道不会收到重同步，客户端永远不知道自己漏了数据。
    #[test]
    fn discard_channels_keeps_other_channels_and_recounts() {
        let account = rein_domain::ids::AccountId::new();
        let run = StreamId::parse("run:run_a").expect("流名合法");
        let agenda = StreamId::parse("agenda:conv_a").expect("流名合法");
        let at = rein_domain::time::Timestamp::from_millis(1);
        let event = |stream: &StreamId, kind: &str, seq: u64| {
            rein_protocol::EventEnvelope::new(
                account,
                stream.clone(),
                seq,
                EventKind::parse(kind).expect("合法种类"),
                at,
                serde_json::json!({}),
            )
        };

        let mut mailbox = BoundedMailbox::new(8).expect("容量合法");
        // 交错入队：agenda 的正常事件夹在 run.delta 之间。
        mailbox.enqueue(&event(&run, "run.delta", 1));
        mailbox.enqueue(&event(&agenda, "agenda.item_upserted", 1));
        mailbox.enqueue(&event(&run, "run.delta", 2));
        assert_eq!(mailbox.len(), 3);
        assert_eq!(mailbox.count(DeliveryClass::Delta), 2);
        assert_eq!(mailbox.count(DeliveryClass::Normal), 1);

        let mut stale = BTreeSet::new();
        stale.insert(run.clone());
        assert_eq!(mailbox.discard_channels(&stale), 2, "只丢 run 频道的两条");

        let remaining: Vec<StreamId> = mailbox
            .queue
            .iter()
            .map(|event| event.stream_id.clone())
            .collect();
        assert_eq!(remaining, vec![agenda], "其它频道的事件必须保留");
        assert_eq!(mailbox.len(), 1);
        assert_eq!(mailbox.count(DeliveryClass::Delta), 0, "类别计数必须重算");
        assert_eq!(mailbox.count(DeliveryClass::Normal), 1);
        assert_eq!(mailbox.dropped_total(), 2, "被丢弃的事件要如实累计");

        assert_eq!(
            mailbox.discard_channels(&BTreeSet::new()),
            0,
            "空集合不做任何事"
        );
    }
}

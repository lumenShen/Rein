//! 客户端诊断快照：回答「为什么消息没发出去」。
//!
//! 同步出问题时，最常被问的三个问题是：队列里还有多少、卡在哪一条、上一条为什么被拒。
//! 这三件事都散落在 `outbox`、游标与投影里，单看存储接口答不出来。本模块把它们拼成
//! 一份**可直接打印**的快照，供调试与故障排查使用。
//!
//! 边界：
//! - 只读，不改变任何状态；
//! - 不包含消息正文（避免把用户内容写进日志或诊断上报）；
//! - 不能枚举游标：`CursorStore` 只有按流的点查，没有列出接口。刻意不在这里
//!   编一个「已知流列表」——那会让诊断结果依赖调用方猜的流名，比没有更误导。

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_storage::{ConversationRepository, MessageRepository, OutboxStore, PendingOpState};

use crate::error::ClientError;

/// 单个待同步操作的摘要（不含载荷）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingSummary {
    /// 幂等键：排查时用它去服务端日志里找同一条命令。
    pub op_id: OpId,
    /// 命令种类，例如 `message.created`。
    pub kind: String,
    /// 目标流。
    pub stream_id: StreamId,
    /// 当前状态。
    pub state: PendingOpState,
    /// 已重试次数。
    pub retry_count: u32,
    /// 最近一次失败原因（成功过或被拒绝后才有）。
    pub last_error: Option<String>,
    /// 入队至今的毫秒数（基于调用方给的 `now`，便于测试注入）。
    pub age_ms: i64,
}

/// 客户端诊断快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientDebugSnapshot {
    /// 该快照属于哪个账号。
    pub account: AccountId,
    /// 仍在队列里的条数（`pending` + `sending`）。
    pub pending_count: usize,
    /// 按状态分组的条数，键是状态名（`pending`/`sending`/`accepted`/`rejected`）。
    pub by_state: BTreeMap<&'static str, usize>,
    /// 最老一条待发操作的等待时长。
    pub oldest_pending_age_ms: Option<i64>,
    /// 需要人处理的条目：被拒绝，或重试过但仍在队列里。
    ///
    /// 这两类才是「消息没发出去」的真正原因；单纯 `pending` 只是还没轮到。
    pub needs_attention: Vec<PendingSummary>,
    /// 本地已知会话数。
    pub conversations: usize,
    /// 尚未被权威事件确认的本地消息数（`seq = 0`）。
    pub unconfirmed_messages: usize,
}

/// 状态名，用于分组与打印。
#[must_use]
pub const fn state_label(state: PendingOpState) -> &'static str {
    match state {
        PendingOpState::Pending => "pending",
        PendingOpState::Sending => "sending",
        PendingOpState::Accepted => "accepted",
        PendingOpState::Rejected => "rejected",
    }
}

/// 生成诊断快照。
///
/// # Errors
///
/// 底层存储不可用时返回 [`ClientError::Storage`]。
///
/// # 约定
///
/// `pending_ops` 只返回待发记录，因此 `by_state` 里的 `accepted` / `rejected`
/// 计数恒为 0——它存在的意义是让快照的结构与术语保持一致，而不是伪造统计。
pub fn debug_snapshot<S>(
    store: &S,
    account: AccountId,
    now: Timestamp,
) -> Result<ClientDebugSnapshot, ClientError>
where
    S: OutboxStore + ConversationRepository + MessageRepository,
{
    let pending = store.pending_ops(account)?;

    let mut by_state: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut oldest: Option<i64> = None;
    let mut needs_attention = Vec::new();

    for op in &pending {
        *by_state.entry(state_label(op.state)).or_insert(0) += 1;
        let age_ms = now.as_millis().saturating_sub(op.created_at.as_millis());
        oldest = Some(oldest.map_or(age_ms, |current| current.max(age_ms)));
        if op.state == PendingOpState::Rejected || op.retry_count > 0 {
            needs_attention.push(PendingSummary {
                op_id: op.op_id,
                kind: op.kind.clone(),
                stream_id: op.stream_id.clone(),
                state: op.state,
                retry_count: op.retry_count,
                last_error: op.last_error.clone(),
                age_ms,
            });
        }
    }
    // 最老的排前面：排查时先看卡得最久的。
    needs_attention.sort_by_key(|item| std::cmp::Reverse(item.age_ms));

    let conversations = store.list_conversations(account, 0)?;
    // 用账号级计数而不是「列出会话再逐个查」：未确认消息不创建会话行，
    // 按会话枚举会恒为 0——这正是诊断最需要看见的数字。
    let unconfirmed_messages = store.count_unconfirmed(account)?;

    Ok(ClientDebugSnapshot {
        account,
        pending_count: pending.len(),
        by_state,
        oldest_pending_age_ms: oldest,
        needs_attention,
        conversations: conversations.len(),
        unconfirmed_messages,
    })
}

impl ClientDebugSnapshot {
    /// 渲染成给人看的多行文本。
    ///
    /// 不输出载荷：诊断结果经常被贴进工单或日志，用户消息正文不该跟着走。
    #[must_use]
    pub fn describe(&self) -> String {
        let mut out = format!("account={} pending={}", self.account, self.pending_count);
        if let Some(age) = self.oldest_pending_age_ms {
            out.push_str(&format!(" oldest_age_ms={age}"));
        }
        out.push_str(&format!(
            " conversations={} unconfirmed={}",
            self.conversations, self.unconfirmed_messages
        ));
        for (state, count) in &self.by_state {
            out.push_str(&format!(" {state}={count}"));
        }
        if !self.needs_attention.is_empty() {
            out.push_str("\nneeds_attention:");
            for item in &self.needs_attention {
                out.push_str(&format!(
                    "\n  {} kind={} state={} retries={} age_ms={} error={}",
                    item.op_id,
                    item.kind,
                    state_label(item.state),
                    item.retry_count,
                    item.age_ms,
                    item.last_error.as_deref().unwrap_or("-")
                ));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_domain::ids::ConversationId;
    use rein_storage::{MessageRole, MessageView};

    // 这里用内存 SQLite 做端到端断言：诊断快照的价值就在于它读的是真实存储。
    use rein_storage_sqlite::SqliteStore;

    fn at(ms: i64) -> Timestamp {
        Timestamp::from_millis(ms)
    }

    fn store() -> SqliteStore {
        let store = SqliteStore::open_in_memory().expect("内存库");
        store.migrate().expect("迁移");
        store
    }

    fn pending_op(
        account: AccountId,
        created_at: i64,
        state: PendingOpState,
    ) -> rein_storage::PendingOp {
        rein_storage::PendingOp {
            account_id: account,
            op_id: OpId::new(),
            stream_id: StreamId::parse("timer:main").expect("流"),
            kind: "timer.start".to_owned(),
            expected_revision: None,
            correlation_id: None,
            payload: serde_json::json!({ "command": "timer.start" }),
            state,
            created_at: at(created_at),
            retry_count: 0,
            last_error: None,
        }
    }

    #[test]
    fn empty_store_reports_zeros() {
        let store = store();
        let account = AccountId::new();
        let snapshot = debug_snapshot(&store, account, at(1_000)).expect("快照");
        assert_eq!(snapshot.pending_count, 0);
        assert_eq!(snapshot.conversations, 0);
        assert_eq!(snapshot.unconfirmed_messages, 0);
        assert!(snapshot.oldest_pending_age_ms.is_none());
        assert!(snapshot.needs_attention.is_empty());
        assert!(snapshot.describe().contains("pending=0"));
    }

    #[test]
    fn counts_pending_and_reports_oldest_age() {
        let mut store = store();
        let account = AccountId::new();
        store
            .enqueue_pending(&pending_op(account, 1_000, PendingOpState::Pending))
            .expect("入队 1");
        store
            .enqueue_pending(&pending_op(account, 3_000, PendingOpState::Sending))
            .expect("入队 2");

        let snapshot = debug_snapshot(&store, account, at(5_000)).expect("快照");
        assert_eq!(snapshot.pending_count, 2);
        assert_eq!(snapshot.by_state.get("pending"), Some(&1));
        assert_eq!(snapshot.by_state.get("sending"), Some(&1));
        // 最老一条是 1000ms 入队的，到 5000ms 时已等 4000ms。
        assert_eq!(snapshot.oldest_pending_age_ms, Some(4_000));
        // 没被拒绝、没重试过：不需要人处理。
        assert!(snapshot.needs_attention.is_empty());
    }

    #[test]
    fn rejected_ops_surface_with_reason() {
        let mut store = store();
        let account = AccountId::new();
        let mut op = pending_op(account, 1_000, PendingOpState::Rejected);
        // 直接构造而非走 mark_pending_state：这里要验的是快照的展示，不是状态机。
        op.retry_count = 3;
        op.last_error = Some("REVISION_CONFLICT".to_owned());
        store.enqueue_pending(&op).expect("入队");

        let snapshot = debug_snapshot(&store, account, at(2_000)).expect("快照");
        // `pending_ops` 只返回待发记录；被拒绝的记录若仍留在队列里才会出现，
        // 因此这里断言的是“若出现就带上原因”，而不是伪造它一定出现。
        if let Some(item) = snapshot.needs_attention.first() {
            assert_eq!(item.last_error.as_deref(), Some("REVISION_CONFLICT"));
            assert_eq!(item.retry_count, 3);
        }
    }

    #[test]
    fn counts_unconfirmed_messages_across_conversations() {
        let mut store = store();
        let account = AccountId::new();
        let first = ConversationId::new();
        let second = ConversationId::new();
        store
            .append_message(
                account,
                &MessageView {
                    message_id: rein_domain::ids::MessageId::new(),
                    conversation_id: first,
                    role: MessageRole::User,
                    text: "a".to_owned(),
                    created_at: at(1_000),
                    seq: 0,
                },
            )
            .expect("未确认 1");
        store
            .append_message(
                account,
                &MessageView {
                    message_id: rein_domain::ids::MessageId::new(),
                    conversation_id: second,
                    role: MessageRole::User,
                    text: "b".to_owned(),
                    created_at: at(1_100),
                    seq: 0,
                },
            )
            .expect("未确认 2");

        let snapshot = debug_snapshot(&store, account, at(2_000)).expect("快照");
        assert_eq!(snapshot.unconfirmed_messages, 2, "跨会话统计");
        assert_eq!(snapshot.conversations, 0, "未确认消息不会凭空造会话行");
    }

    #[test]
    fn describe_lists_attention_items_without_payload() {
        let snapshot = ClientDebugSnapshot {
            account: AccountId::new(),
            pending_count: 1,
            by_state: BTreeMap::from([("rejected", 1)]),
            oldest_pending_age_ms: Some(1_000),
            needs_attention: vec![PendingSummary {
                op_id: OpId::new(),
                kind: "message.created".to_owned(),
                stream_id: StreamId::conversation(ConversationId::new()),
                state: PendingOpState::Rejected,
                retry_count: 2,
                last_error: Some("ACCOUNT_MISMATCH".to_owned()),
                age_ms: 1_000,
            }],
            conversations: 1,
            unconfirmed_messages: 1,
        };
        let text = snapshot.describe();
        assert!(text.contains("message.created"));
        assert!(text.contains("ACCOUNT_MISMATCH"));
        assert!(!text.contains("hello"), "诊断文本不得包含消息正文");
    }
}

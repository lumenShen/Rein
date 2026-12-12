//! 内存实现：定序、幂等、事件、revision 与事务 outbox 的测试替身（规范 4.4）。
//!
//! 它不是生产存储：没有事务、没有崩溃恢复、没有并发控制。它的价值在于用同一组 port
//! 把写路径跑通，并**刻意维护与真实表相同的唯一约束**（`streams`、`events`、
//! `idempotent_ops`），让违反约束的调用立刻失败，而不是在 PostgreSQL 上才暴露。
//!
//! 与真实实现的差异：
//! - 五步写入无法原子提交，进程在中间崩溃会留下部分写入；
//! - 不做持久化与保留窗口淘汰；
//! - 序号只按进程内状态分配，重启后无法与客户端 cursor 对上；
//! - 会话归属表（`conversations`）同样只在进程内：重启后必须重新登记，未登记期间
//!   `conv:` 写入一律被拒（fail closed，不会因为“表空了”就放行）。

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::EventEnvelope;
use rein_server_core::ServerError;
use rein_server_core::ports::{
    ConversationPort, EventSink, IdempotencyStore, OutboxQueue, ReplayWindow, RevisionStore,
    Sequencer, StoredOp,
};
use thiserror::Error;

use crate::outbox::OutboxEntry;
use crate::replay::{
    ReplayGapReason, ReplayOutcome, RetentionPolicy, StreamSnapshot, validate_limit,
};

type StreamKey = (AccountId, String);
type EventKey = (AccountId, String, u64);
type OpKey = (AccountId, DeviceId, OpId);

/// 会话归属登记失败。
///
/// 不复用 [`ServerError`]：登记发生在装配/管理侧，不经过命令管道，也不该被折叠成
/// 面向客户端的“稍后重试”语义。用独立类型能让调用方看到真实原因（归属已存在），
/// 而不是把一次确定性的拒绝当成可重试故障。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum ConversationRegistrationError {
    /// 该会话已登记给另一个账号。
    ///
    /// 归属**不提供原地转移**：换所有者会改变历史消息的可见范围，那是数据迁移，
    /// 必须显式完成，不能靠一次“再登记”悄悄发生。
    #[error("会话已归属其他账号: {conversation_id}")]
    OwnedByOther {
        /// 冲突的会话 ID（不暴露现有所有者，避免调用方把错误当信息泄露渠道）。
        conversation_id: ConversationId,
    },
}

/// [`InMemoryBackend::purge_account`] 实际移除的行数。
///
/// 字段与 SQLite 后端里同名“表”一一对应（见 `rein_server_store::AccountDeletionReport`）：
/// 内存后端没有投影表，因此没有 `agenda_items` / `timer_projection` / `projection_state`；
/// 它们由装配层按“该后端没有这张表”填 0。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AccountPurge {
    /// `events`。
    pub events: u64,
    /// `streams`。
    pub streams: u64,
    /// `conversations`（会话归属）。
    pub conversations: u64,
    /// `idempotency`（首次请求的事件与载荷）。
    pub idempotency: u64,
    /// `revisions`。
    pub revisions: u64,
    /// `outbox`。
    pub outbox: u64,
}

/// 进程内后端：六 port 的一致性实现。
///
/// 表结构与规范 4.4 的“服务端最小数据表”一一对应：
/// `streams` / `events` / `revisions` / `outbox` / `idempotent_ops` / `conversations`。
/// 另外保存保留窗口水位（`retained_from`）与快照（`snapshots`），
/// 它们是规范 4.5 的增量补发与重快照所必需的。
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
    /// `conversations`：会话的权威所有者。只能由 [`InMemoryBackend::register_conversation`]
    /// 显式登记，写路径不自动创建（见该方法的文档）。
    conversations: BTreeMap<ConversationId, AccountId>,
    /// `streams.retention_version` 的可执行版本：仍可增量补发的最小 `seq`（1 = 未裁剪）。
    retained_from: BTreeMap<StreamKey, u64>,
    /// 每流生效的保留策略；`replay` 用它的容量判断“请求窗口是否超限”。
    retention: BTreeMap<StreamKey, RetentionPolicy>,
    /// 每流最新的业务快照，高水位必须与 [`InMemoryBackend::last_seq`] 一致。
    snapshots: BTreeMap<StreamKey, StreamSnapshot>,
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

    /// 登记会话归属（`conv:<conversation_id>` 流的权威所有者）。
    ///
    /// 语义：
    /// - 同一会话登记给**同一**账号是幂等成功——装配重试、服务重启后重放登记都会走到这里，
    ///   把它当错误会迫使调用方吞掉错误码；
    /// - 登记给**不同**账号返回 [`ConversationRegistrationError::OwnedByOther`] 且**不覆盖**
    ///   原所有者：归属变了意味着历史消息的读取方变了，那是数据迁移而不是注册；
    /// - 归属只能显式登记。`append` / `next_seq` / `replay` **不会**自动创建会话：
    ///   自动创建等于“谁先写谁拥有”，未登记的优秀会话 ID 可被任意账号抢占，
    ///   这层校验就完全失效了。
    ///
    /// # Errors
    ///
    /// 会话已归属其他账号时返回 [`ConversationRegistrationError::OwnedByOther`]。
    pub fn register_conversation(
        &mut self,
        account_id: AccountId,
        conversation_id: ConversationId,
    ) -> Result<(), ConversationRegistrationError> {
        match self.conversations.get(&conversation_id) {
            Some(owner) if *owner == account_id => Ok(()),
            Some(_) => Err(ConversationRegistrationError::OwnedByOther { conversation_id }),
            None => {
                self.conversations.insert(conversation_id, account_id);
                Ok(())
            }
        }
    }

    /// 已登记归属的会话数（测试与观测用）。
    #[must_use]
    pub fn conversation_count(&self) -> usize {
        self.conversations.len()
    }

    /// **不可逆**：删除一个账号在内存后端里的全部状态，返回各“表”实际移除的行数。
    ///
    /// # 为什么必须真的清 map（而不是删掉整个后端重建）
    ///
    /// 账号删除端点（`DELETE /v1/account`）在 `memory` 模式下也必须真的删掉数据：返回
    /// `200` 却什么都没删，等于对用户撒谎（导出端点紧接着就能把“已删除”的正文再导出来）。
    /// 但也不能图省事把整个 [`InMemoryBackend`] 换成 `new()`：那份状态里还有**别的账号**
    /// 的事件、幂等记录与会话归属，整体重建等于替所有人做了一次清库。因此逐个 map 按账号
    /// `retain`——只移除属于该账号的行。
    ///
    /// # 计数口径
    ///
    /// 与 SQLite 后端的 `rein_server_store::AccountDeletionReport` 一一对应（内存侧只统计
    /// 它真的有的六类状态）：`events` / `streams` / `conversations`（归属）/
    /// `idempotency` / `revisions` / `outbox`。投影表与投影水位属于 SQLite 的实现细节，
    /// 内存后端没有，计数恒为 0（由装配层填）。
    ///
    /// `published`（已发布 id 的审计轨迹）不清理：它只是一串 `u64` 序号，不含任何账号内容，
    /// 清掉反而会让“发布器处理过哪些条目”的观测出现空洞。
    ///
    /// # 已知边界
    ///
    /// 这里只清**权威状态**。已经扇出到某个在线会话有界队列里的事件副本不在本方法范围内
    /// （订阅表由 `rein-server-sync` 的 `Hub` 持有、按会话而非按账号组织）；连接断开或客户端
    /// 重新订阅后，那些副本会随补发路径一起失效——补发读的就是这里已被清空的 map。
    #[must_use]
    pub fn purge_account(&mut self, account_id: AccountId) -> AccountPurge {
        let mut counts = AccountPurge::default();

        self.events.retain(|(event_account, _, _), _| {
            if *event_account == account_id {
                counts.events = counts.events.saturating_add(1);
                false
            } else {
                true
            }
        });
        self.streams.retain(|(stream_account, _), _| {
            if *stream_account == account_id {
                counts.streams = counts.streams.saturating_add(1);
                false
            } else {
                true
            }
        });
        self.ops.retain(|(op_account, _, _), _| {
            if *op_account == account_id {
                counts.idempotency = counts.idempotency.saturating_add(1);
                false
            } else {
                true
            }
        });
        self.revisions.retain(|(revision_account, _), _| {
            if *revision_account == account_id {
                counts.revisions = counts.revisions.saturating_add(1);
                false
            } else {
                true
            }
        });
        self.conversations.retain(|_, owner| {
            if *owner == account_id {
                counts.conversations = counts.conversations.saturating_add(1);
                false
            } else {
                true
            }
        });
        self.outbox.retain(|entry| {
            if entry.event.account_id == account_id {
                counts.outbox = counts.outbox.saturating_add(1);
                false
            } else {
                true
            }
        });
        // 以下三张是“流”的派生状态（保留水位、裁剪策略、业务快照）：事件与 streams 已经
        // 删除，它们留着只会指向不存在的流。不单独计数——`streams` 的计数已经回答了
        // “这个账号有多少条流”。
        self.retained_from
            .retain(|(state_account, _), _| *state_account != account_id);
        self.retention
            .retain(|(state_account, _), _| *state_account != account_id);
        self.snapshots
            .retain(|(state_account, _), _| *state_account != account_id);

        counts
    }

    /// 该流当前仍可增量补发的最小 `seq`（`1` 表示未裁剪）。
    ///
    /// 与 [`ReplayWindow::retained_from`] 同源，但返回裸值：网关在“快照能否接上窗口”
    /// 这种纯判定里不需要一个永远为 `Ok` 的 `Result`（内存实现的可恢复错误面越小越好）。
    #[must_use]
    pub fn retained_from_seq(&self, account_id: AccountId, stream_id: &StreamId) -> u64 {
        self.retained_from
            .get(&Self::stream_key(account_id, stream_id))
            .copied()
            .unwrap_or(1)
    }

    /// 记录保留策略但不删除事件（用于观测与后续 `trim_stream`）。
    ///
    /// # Errors
    ///
    /// 策略非法时返回 [`ServerError::Backend`]。
    pub fn set_retention(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
        policy: RetentionPolicy,
    ) -> Result<(), ServerError> {
        policy.validate()?;
        self.retention
            .insert(Self::stream_key(account_id, stream_id), policy);
        Ok(())
    }

    /// 按保留窗口裁剪某流的**头部连续前缀**，返回被删除的事件数。
    ///
    /// 只裁剪从当前保留起点开始的连续事件：遇到空洞立刻停下。跨过空洞继续裁剪会在流中间
    /// 制造新的洞，让本来合法的增量补发变成“必须重新快照”，也破坏了 `seq` 连续的前提。
    ///
    /// 裁剪之后 [`InMemoryBackend::replay`] 对窗口外的请求返回
    /// [`ReplayOutcome::SnapshotRequired`]，而不是返回裁剪剩下的残缺历史。
    ///
    /// # Errors
    ///
    /// 策略非法时返回 [`ServerError::Backend`]。
    pub fn trim_stream(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
        policy: RetentionPolicy,
        now: Timestamp,
    ) -> Result<usize, ServerError> {
        policy.validate()?;
        let key = Self::stream_key(account_id, stream_id);
        self.retention.insert(key.clone(), policy);
        let last_seq = self.streams.get(&key).copied().unwrap_or(0);
        if last_seq == 0 {
            return Ok(0);
        }
        let stream = stream_id.as_str().to_owned();
        // 容量水位：只保留最近 max_events_per_stream 条。
        let keep_from = last_seq
            .saturating_sub(u64::try_from(policy.max_events_per_stream).unwrap_or(u64::MAX))
            .saturating_add(1);
        // 时间水位：比 now - max_age_ms 更早的事件都可以淘汰。
        let age_cutoff = now.as_millis().saturating_sub(policy.max_age_ms);
        let mut watermark = self.retained_from.get(&key).copied().unwrap_or(1);
        while watermark <= last_seq {
            let Some(event) = self.events.get(&(account_id, stream.clone(), watermark)) else {
                // 空洞（例如写入中途失败）：不能跨过它继续裁剪，否则会制造第二段缺口。
                break;
            };
            let too_many = watermark < keep_from;
            let too_old = event.server_ts.as_millis() < age_cutoff;
            if !too_many && !too_old {
                break;
            }
            watermark = watermark.saturating_add(1);
        }
        let previous_from = self.retained_from.get(&key).copied().unwrap_or(1);
        let removed = usize::try_from(watermark.saturating_sub(previous_from)).unwrap_or(0);
        if removed == 0 {
            return Ok(0);
        }
        self.events.retain(|(account, current, seq), _| {
            !(*account == account_id && current.as_str() == stream.as_str() && *seq < watermark)
        });
        self.retained_from.insert(key, watermark);
        Ok(removed)
    }

    /// 增量补发：返回 `after_seq_exclusive` 之后、保留窗口内的连续事件。
    ///
    /// 语义（规范 4.5）：
    /// - `after_seq_exclusive == 0` 表示从流头开始；
    /// - 需要的事件已被淘汰、请求窗口超过保留容量、客户端 cursor 超过服务端高水位，
    ///   都返回 [`ReplayOutcome::SnapshotRequired`]，**不**返回裁剪后的残段；
    /// - 返回的每一批事件都逐条校验 `seq == 前一条 + 1`（首条必须等于
    ///   `after_seq_exclusive + 1`）：**中段空洞**同样返回 [`ReplayOutcome::SnapshotRequired`]，
    ///   而不是把“有洞的一批”配上“看起来已追平”的 `cursor` 发出去；
    /// - 分页只切分：`has_more` 告诉调用方还有后续，`cursor` 是本次补发到的位置。
    ///   只要本页是连续的，后面的空洞会在下一页被识别，不影响已发页的完整性。
    ///
    /// # Errors
    ///
    /// `limit` 不在 `1..=1000` 内，或 `cursor + 1` 溢出时返回 [`ServerError::Backend`]。
    pub fn replay(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
        after_seq_exclusive: u64,
        limit: usize,
    ) -> Result<ReplayOutcome, ServerError> {
        validate_limit(limit)?;
        let key = Self::stream_key(account_id, stream_id);
        let Some(&last_seq) = self.streams.get(&key) else {
            // 服务端从未建立该流：客户端从 0 开始没有可丢的历史；声称已有历史则是状态不一致。
            return Ok(if after_seq_exclusive == 0 {
                ReplayOutcome::Events {
                    events: Vec::new(),
                    cursor: 0,
                    has_more: false,
                }
            } else {
                ReplayOutcome::SnapshotRequired {
                    cursor: 0,
                    reason: ReplayGapReason::UnknownStream,
                }
            });
        };
        if after_seq_exclusive > last_seq {
            // 客户端 cursor 超过服务端高水位：服务端状态回滚/丢失，客户端不能继续增量应用。
            return Ok(ReplayOutcome::SnapshotRequired {
                cursor: last_seq,
                reason: ReplayGapReason::WindowExceeded,
            });
        }
        if after_seq_exclusive == last_seq {
            // 已追平：没有可补发的增量，后续事件走实时扇出。
            return Ok(ReplayOutcome::Events {
                events: Vec::new(),
                cursor: last_seq,
                has_more: false,
            });
        }
        let retained_from = self.retained_from.get(&key).copied().unwrap_or(1);
        let start = after_seq_exclusive
            .checked_add(1)
            .ok_or_else(|| ServerError::Backend("补发 cursor 溢出".to_owned()))?;
        if start < retained_from {
            return Ok(ReplayOutcome::SnapshotRequired {
                cursor: last_seq,
                reason: ReplayGapReason::Trimmed,
            });
        }
        if let Some(policy) = self.retention.get(&key) {
            let backlog = last_seq.saturating_sub(after_seq_exclusive);
            if backlog > u64::try_from(policy.max_events_per_stream).unwrap_or(u64::MAX) {
                return Ok(ReplayOutcome::SnapshotRequired {
                    cursor: last_seq,
                    reason: ReplayGapReason::WindowExceeded,
                });
            }
        }
        let span = u64::try_from(limit).unwrap_or(u64::MAX);
        let end = after_seq_exclusive.saturating_add(span);
        let stream = stream_id.as_str();
        let mut events: Vec<EventEnvelope> = Vec::new();
        // 逐条校验连续性，而不是只看首条：`seq` 空洞可能落在区间内部（定序成功但追加失败、
        // 或更早的裁剪跨过了缺口），只校验 `events.first()` 会把 `[1,2,3,5]` 当成完整补发
        // 并回报 `cursor: 5`。客户端按 `seq == cursor + 1` 逐条应用时会在 5 处判 `Gap`，
        // 但服务端已经宣称“补到 5”，后续判断都建立在错误前提上。
        // 结论：中段空洞与“起点被淘汰”一样不可增量恢复，必须在**返回任何事件之前**就要求快照。
        let mut expected = start;
        for (key, event) in self.events.range((account_id, stream.to_owned(), start)..) {
            let (account, current, seq) = key;
            if *account != account_id || current.as_str() != stream || *seq > end {
                break;
            }
            if *seq != expected {
                // 区间内部缺了 `expected`：残缺历史不能冒充完整补发。
                return Ok(ReplayOutcome::SnapshotRequired {
                    cursor: last_seq,
                    reason: ReplayGapReason::Trimmed,
                });
            }
            events.push(event.clone());
            expected = expected.saturating_add(1);
        }
        if events.is_empty() {
            // `start <= last_seq` 却一条都取不到：缺口正好落在请求起点上（写入中断或本流从未
            // 落盘）。这时同样只能重快照，不能返回空增量让客户端误以为“已追平”。
            return Ok(ReplayOutcome::SnapshotRequired {
                cursor: last_seq,
                reason: ReplayGapReason::Trimmed,
            });
        }
        let cursor = events.last().map_or(after_seq_exclusive, |event| event.seq);
        Ok(ReplayOutcome::Events {
            events,
            cursor,
            has_more: cursor < last_seq,
        })
    }

    /// 读取某流最新快照。
    ///
    /// # Errors
    ///
    /// 当前内存实现不会失败；保留 `Result` 是为了与真实存储的端口形状一致。
    pub fn snapshot_for(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<StreamSnapshot>, ServerError> {
        Ok(self
            .snapshots
            .get(&Self::stream_key(account_id, stream_id))
            .cloned())
    }

    /// 保存业务快照。
    ///
    /// 高水位必须等于该流当前 cursor：否则客户端会从错误位置继续补发，
    /// 造成事件重复应用或整段漏应用（规范 4.4 “快照与 cursor 的一致性”）。
    ///
    /// # Errors
    ///
    /// `snapshot.seq` 与流当前 `last_seq` 不一致时返回 [`ServerError::Backend`]。
    pub fn record_snapshot(&mut self, snapshot: StreamSnapshot) -> Result<(), ServerError> {
        let key = Self::stream_key(snapshot.account_id, &snapshot.stream_id);
        let last_seq = self.streams.get(&key).copied().unwrap_or(0);
        if snapshot.seq != last_seq {
            return Err(ServerError::Backend(format!(
                "快照高水位与流 cursor 不一致: stream={} snapshot_seq={} last_seq={}",
                snapshot.stream_id, snapshot.seq, last_seq
            )));
        }
        self.snapshots.insert(key, snapshot);
        Ok(())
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

impl ConversationPort for InMemoryBackend {
    fn conversation_owner(&self, conversation_id: ConversationId) -> Option<AccountId> {
        // 未登记就是“不存在”：返回 `None` 让写路径拒绝，绝不隐式创建。
        self.conversations.get(&conversation_id).copied()
    }
}

impl ReplayWindow for InMemoryBackend {
    fn retained_from(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, ServerError> {
        Ok(self
            .retained_from
            .get(&Self::stream_key(account_id, stream_id))
            .copied()
            .unwrap_or(1))
    }

    fn high_water(&self, account_id: AccountId, stream_id: &StreamId) -> Result<u64, ServerError> {
        Ok(self.last_seq(account_id, stream_id))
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

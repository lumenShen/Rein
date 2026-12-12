//! `server-store` 的 `impl ServerStore` 片段：store_replay

use crate::consts::*;
use crate::error::*;
use crate::imports::*;
use crate::replay;
use crate::replay::*;
use crate::store::*;

impl ServerStore {
    /// 诊断：列出某流在 `1..=高水位` 之间**缺失**的序号。
    ///
    /// 空洞本身是合法的中间态（见模块文档的崩溃点一节），但它必须可见：
    ///
    /// - 崩溃留下的洞只影响补发（客户端会拿到 `SnapshotRequired`，可以靠快照恢复）；
    /// - 大量空洞或“高水位远高于最后一条事件”则说明写路径在反复失败，需要排查。
    ///
    /// 不跳过、不修复、不“补零”：诊断只陈述事实，让运维按现场判断。
    ///
    /// # Errors
    ///
    /// 存储故障或事件表里的 `seq` 非法时返回错误。
    pub fn gaps(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Vec<u64>, StoreError> {
        let conn = self.connection()?;
        let present = Self::read_event_seqs(&conn, account_id, stream_id)?;
        let last_seq = Self::stream_last_seq(&conn, account_id, stream_id)?.unwrap_or(0);
        // 取两者较大值：高水位可能已经前进而事件没写（崩溃），事件也可能存在而 `streams`
        // 行被外部删掉（运维误操作）。两种都应当被报告出来。
        let highest = present.last().copied().unwrap_or(0).max(last_seq);
        let mut missing = Vec::new();
        let mut expected: u64 = 1;
        for seq in present {
            if seq > expected {
                missing.extend(expected..seq);
            }
            expected = seq.saturating_add(1);
        }
        if highest >= expected {
            missing.extend(expected..=highest);
        }
        Ok(missing)
    }

    /// 增量补发：返回 `after_seq_exclusive` 之后、保留窗口内的**连续**事件。
    ///
    /// 语义与内存实现逐条一致（规范 4.5）：
    ///
    /// - `after_seq_exclusive == 0` 表示从流头开始；
    /// - 高水位来自 `streams.last_seq`：写路径保证“先分配 `seq`、再追加事件”，所以有事件
    ///   就一定有 `streams` 行；没有该行即“服务端从未建立此流”；
    /// - 流从未建立时：cursor 0 → 空增量（客户端没有可丢的历史）；cursor > 0 →
    ///   [`ReplayGapReason::UnknownStream`]（客户端声称已有历史而服务端没有，状态不一致）；
    /// - 客户端 cursor **超过**服务端高水位（服务端状态回滚/丢失）→
    ///   [`ReplayGapReason::WindowExceeded`]；
    /// - 逐条校验 `seq == 前一条 + 1`：**中段空洞**（定序成功但追加失败）与“起点被淘汰”
    ///   一样返回 [`ReplayGapReason::Trimmed`]，绝不把残缺历史配上“已追平”的 cursor 发出去；
    /// - 分页只切分：`has_more` 告诉调用方还有后续。
    ///
    /// # Errors
    ///
    /// `limit` 不在 `1..=1000`、`after_seq_exclusive + 1` 溢出、存储故障，
    /// 或读回的事件行无法解码（[`StoreError::Corrupt`]）时返回错误。
    pub fn replay(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
        after_seq_exclusive: u64,
        limit: usize,
    ) -> Result<ReplayOutcome, StoreError> {
        replay::validate_limit(limit)?;
        let conn = self.connection()?;
        let Some(last_seq) = Self::stream_last_seq(&conn, account_id, stream_id)? else {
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
            // 客户端 cursor 超过服务端高水位：服务端状态回滚/丢失，不能继续增量应用。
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
        let start = after_seq_exclusive
            .checked_add(1)
            .ok_or_else(|| StoreError::Backend("补发 cursor 溢出".to_owned()))?;
        // 当前 `RETAINED_FROM` 恒为 1，`start` 永远不小于它；保留这段判定是为了将来
        // 接入裁剪时不会漏掉“起点已被淘汰”这一支（漏掉就会发出残缺历史）。
        if start < RETAINED_FROM {
            return Ok(ReplayOutcome::SnapshotRequired {
                cursor: last_seq,
                reason: ReplayGapReason::Trimmed,
            });
        }
        let span = u64::try_from(limit)
            .map_err(|_| StoreError::Backend(format!("补发分页大小越界: {limit}")))?;
        let end = after_seq_exclusive.saturating_add(span);
        let raw_events =
            Self::read_event_range(&conn, account_id, stream_id, after_seq_exclusive, end)?;
        // 先放锁再解码：慢客户端补发 1000 条时的解码时间不该算进写锁的持有时间。
        drop(conn);
        let mut events = Vec::with_capacity(raw_events.len());
        for row in raw_events {
            events.push(row.decode()?);
        }
        let mut cursor = after_seq_exclusive;
        let mut expected = start;
        for event in &events {
            if event.seq != expected {
                // 区间内部缺了 `expected`：残缺历史不能冒充完整补发。
                return Ok(ReplayOutcome::SnapshotRequired {
                    cursor: last_seq,
                    reason: ReplayGapReason::Trimmed,
                });
            }
            cursor = event.seq;
            expected = expected.saturating_add(1);
        }
        if events.is_empty() {
            // `start <= last_seq` 却一条都取不到：缺口正好落在请求起点上。
            return Ok(ReplayOutcome::SnapshotRequired {
                cursor: last_seq,
                reason: ReplayGapReason::Trimmed,
            });
        }
        Ok(ReplayOutcome::Events {
            events,
            cursor,
            has_more: cursor < last_seq,
        })
    }
}

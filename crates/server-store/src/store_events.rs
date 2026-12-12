//! `server-store` 的 `impl ServerStore` 片段：store_events

use crate::account_delete::*;
use crate::error::*;
use crate::imports::*;
use crate::store::*;
use crate::{codec, projection, schema};

impl ServerStore {
    /// 该流当前的高水位；流从未建立时为 0。
    ///
    /// 与 [`ReplayWindow::high_water`] 同源，但直接返回裸值：诊断代码不需要一个
    /// 永远为 `Ok` 的 `Result`。
    ///
    /// # Errors
    ///
    /// 存储故障或 `streams.last_seq` 非法时返回错误。
    pub fn last_seq(&self, account_id: AccountId, stream_id: &StreamId) -> Result<u64, StoreError> {
        let conn = self.connection()?;
        Ok(Self::stream_last_seq(&conn, account_id, stream_id)?.unwrap_or(0))
    }

    /// 显式设定某流的 revision（装配、迁移与测试用）。
    ///
    /// 只允许**单调不减**：小于当前值直接拒绝（[`StoreError::RevisionRegression`]）。
    /// 等于当前值是幂等成功——重复调用同一装配步骤不应该失败。
    /// `0` 被拒绝：`0` 表示“未建立”，用“没有这一行”表达，写进库里会和真实 revision
    /// 混淆（乐观写入会认为客户端已经和版本 0 对齐）。
    ///
    /// # Errors
    ///
    /// `revision == 0`、回退、或存储故障时返回错误。
    pub fn set_revision(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
        revision: u64,
    ) -> Result<(), StoreError> {
        if revision == 0 {
            return Err(StoreError::Backend(
                "revision 必须 >= 1；未建立用缺少记录表示".to_owned(),
            ));
        }
        let revision_i64 = i64::try_from(revision).map_err(|_| {
            StoreError::Backend(format!("revision 超出 SQLite INTEGER 范围: {revision}"))
        })?;
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let current: Option<i64> = tx
            .query_row(
                schema::SELECT_REVISION,
                params![account_id.to_string(), stream_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        if let Some(raw) = current {
            let current = codec::revision_from_i64(raw)?;
            if revision < current {
                return Err(StoreError::RevisionRegression {
                    stream_id: stream_id.clone(),
                    current,
                    attempted: revision,
                });
            }
        }
        tx.execute(
            schema::UPSERT_REVISION,
            params![
                account_id.to_string(),
                stream_id.as_str(),
                revision_i64,
                Timestamp::system_now().as_millis()
            ],
        )
        .map_err(|error| map_sqlite_error(&error))?;
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(())
    }

    /// 某流已落库的事件条数（观测与测试用）。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn event_count(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, StoreError> {
        let conn = self.connection()?;
        let count: i64 = conn
            .query_row(
                schema::COUNT_EVENTS,
                params![account_id.to_string(), stream_id.as_str()],
                |row| row.get(0),
            )
            .map_err(|error| map_sqlite_error(&error))?;
        count_to_u64(count, "events")
    }

    /// 序号分配：读-改-写必须在一个写事务里，否则并发调用会拿到同一个序号。
    pub(crate) fn allocate_seq(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<u64, StoreError> {
        let mut conn = self.connection()?;
        // `BEGIN IMMEDIATE` 立刻拿写锁：默认的 DEFERRED 事务要到第一次写才升级锁，
        // 两个连接可能都读到同一个 `last_seq` 再各自 +1，后写者覆盖前者，产生重复序号。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let current: Option<i64> = tx
            .query_row(
                schema::SELECT_LAST_SEQ,
                params![account_id.to_string(), stream_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        let current = match current {
            Some(raw) => codec::seq_from_i64(raw, "streams.last_seq")?,
            None => 0,
        };
        let next = current
            .checked_add(1)
            .ok_or_else(|| StoreError::Backend("stream seq 溢出".to_owned()))?;
        let next_i64 = i64::try_from(next).map_err(|_| {
            StoreError::Backend(format!("stream seq 超出 SQLite INTEGER 范围: {next}"))
        })?;
        tx.execute(
            schema::UPSERT_LAST_SEQ,
            params![
                account_id.to_string(),
                stream_id.as_str(),
                next_i64,
                Timestamp::system_now().as_millis()
            ],
        )
        .map_err(|error| map_sqlite_error(&error))?;
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(next)
    }

    /// 事件落库；`(account, stream, seq)` 重复直接报冲突，绝不静默覆盖。
    pub(crate) fn append_event(&self, event: &EventEnvelope) -> Result<(), StoreError> {
        // `seq > 0` 是协议层的硬约束（0 表示“尚未分配”）。在这里再校验一次：
        // 存储层是最后一道关口，放进去的 0 会成为其它客户端永远解不开的洞。
        event
            .validate()
            .map_err(|error| StoreError::Backend(format!("事件未通过结构校验: {error}")))?;
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let seq_i64 = i64::try_from(event.seq).map_err(|_| {
            StoreError::Backend(format!("事件 seq 超出 SQLite INTEGER 范围: {}", event.seq))
        })?;
        let existing: Option<i64> = tx
            .query_row(
                schema::SELECT_EVENT_EXISTS,
                params![
                    event.account_id.to_string(),
                    event.stream_id.as_str(),
                    seq_i64
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        if existing.is_some() {
            return Err(StoreError::Conflict(format!(
                "事件序号重复: account={} stream={} seq={}",
                event.account_id, event.stream_id, event.seq
            )));
        }
        let event_id = codec::event_identity(event.account_id, &event.stream_id, event.seq);
        let actor_device = event
            .actor_device_id
            .map(|device| device.to_string())
            .unwrap_or_default();
        let op_id = event.op_id.map(|op_id| op_id.to_string());
        let payload = serde_json::to_string(&event.payload)
            .map_err(|error| StoreError::Backend(format!("事件载荷无法序列化: {error}")))?;
        let v = i64::from(event.v);
        tx.execute(
            schema::INSERT_EVENT,
            params![
                event.account_id.to_string(),
                event.stream_id.as_str(),
                seq_i64,
                event_id,
                event.kind.as_str(),
                actor_device,
                event.server_ts.as_millis(),
                event.correlation_id.as_deref(),
                payload,
                v,
                event.channel.as_str(),
                op_id,
                event.causation_id.as_deref(),
            ],
        )
        .map_err(|error| map_sqlite_error(&error))?;
        // revision 与事件同事务推进：见 `schema::BUMP_REVISION` 的注释。
        tx.execute(
            schema::BUMP_REVISION,
            params![
                event.account_id.to_string(),
                event.stream_id.as_str(),
                Timestamp::system_now().as_millis()
            ],
        )
        .map_err(|error| map_sqlite_error(&error))?;
        // 投影与事件同事务更新：读路径据此不必重放整条流（原因见 `crate::projection`
        // 的模块文档）。载荷层面的问题在这里被吞成 `warn!`，不会回滚这次写入。
        projection::apply_event(&tx, event, &payload)?;
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(())
    }

    /// `streams.last_seq`；流不存在时 `None`（与“0”区分：`None` 才能回答
    /// “服务端从未建立该流”，补发语义依赖这个区别）。
    pub(crate) fn stream_last_seq(
        conn: &Connection,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, StoreError> {
        let raw: Option<i64> = conn
            .query_row(
                schema::SELECT_LAST_SEQ,
                params![account_id.to_string(), stream_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        let Some(raw) = raw else {
            return Ok(None);
        };
        Ok(Some(codec::seq_from_i64(raw, "streams.last_seq")?))
    }

    pub(crate) fn read_event_seqs(
        conn: &Connection,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Vec<u64>, StoreError> {
        let mut stmt = conn
            .prepare(schema::SELECT_EVENT_SEQS)
            .map_err(|error| map_sqlite_error(&error))?;
        let rows = stmt
            .query_map(params![account_id.to_string(), stream_id.as_str()], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|error| map_sqlite_error(&error))?;
        let mut seqs = Vec::new();
        for row in rows {
            let raw = row.map_err(|error| map_sqlite_error(&error))?;
            seqs.push(codec::seq_from_i64(raw, "events.seq")?);
        }
        Ok(seqs)
    }

    pub(crate) fn read_event_range(
        conn: &Connection,
        account_id: AccountId,
        stream_id: &StreamId,
        after_seq_exclusive: u64,
        end_seq_inclusive: u64,
    ) -> Result<Vec<codec::EventRow>, StoreError> {
        // SQLite INTEGER 是有符号 64 位：越界值只可能出现在调用方传入的荒谬 cursor 上，
        // 夹紧到 i64::MAX 不会漏事件（高水位本身不超过 i64::MAX）。
        let after_i64 = i64::try_from(after_seq_exclusive).unwrap_or(i64::MAX);
        let end_i64 = i64::try_from(end_seq_inclusive).unwrap_or(i64::MAX);
        let mut stmt = conn
            .prepare(schema::SELECT_EVENT_RANGE)
            .map_err(|error| map_sqlite_error(&error))?;
        let rows = stmt
            .query_map(
                params![
                    account_id.to_string(),
                    stream_id.as_str(),
                    after_i64,
                    end_i64
                ],
                codec::EventRow::read,
            )
            .map_err(|error| map_sqlite_error(&error))?;
        // 只收集原始行，**不在这里解码**：解码要做 UUID 解析、时间戳转换与 JSON 反序列化，
        // 一次 1000 条的补发在锁内做这些会让所有写入一起等。行本身是紧凑的字符串元组，
        // 复制出去比在锁里解码便宜得多。
        let mut collected = Vec::new();
        for row in rows {
            collected.push(row.map_err(|error| map_sqlite_error(&error))?);
        }
        Ok(collected)
    }

    pub(crate) fn read_event_at(
        conn: &Connection,
        account_id: &str,
        stream_id: &str,
        seq: i64,
    ) -> Result<Option<EventEnvelope>, StoreError> {
        let row = conn
            .query_row(
                schema::SELECT_EVENT_BY_KEY,
                params![account_id, stream_id, seq],
                codec::EventRow::read,
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        match row {
            Some(row) => Ok(Some(row.decode()?)),
            None => Ok(None),
        }
    }
}

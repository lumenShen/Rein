//! `server-store` 的 `impl ServerStore` 片段：store_outbox

use crate::account_delete::*;
use crate::error::*;
use crate::imports::*;
use crate::schema;
use crate::store::*;

impl ServerStore {
    /// 取出（并删除）最多 `limit` 条待投递事件，按入队顺序返回。
    ///
    /// 这是本 crate 提供的 outbox 消费端：发布器在同一个事务里“读出 + 删除”，
    /// 保证同一条事件不会被两个发布者同时拿到。读事件失败（例如对应事件行缺失）会整体
    /// 回滚，**不会**吞掉条目——静默丢一条扇出事件等于让在线客户端永久少一条消息。
    ///
    /// outbox 可以合法为空（包括重启后）：客户端靠 replay 补，见模块文档。
    ///
    /// # Errors
    ///
    /// 存储故障，或 outbox 条目找不到对应事件（[`StoreError::Corrupt`]）时返回错误。
    pub fn drain_outbox(&self, limit: usize) -> Result<Vec<EventEnvelope>, StoreError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let keys: Vec<(String, String, i64)> = {
            let mut stmt = tx
                .prepare(schema::SELECT_OUTBOX_KEYS)
                .map_err(|error| map_sqlite_error(&error))?;
            let rows = stmt
                .query_map(params![limit_i64], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(|error| map_sqlite_error(&error))?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|error| map_sqlite_error(&error))?
        };
        let mut events = Vec::with_capacity(keys.len());
        for (account, stream, seq) in &keys {
            let event = Self::read_event_at(&tx, account, stream, *seq)?.ok_or_else(|| {
                StoreError::Corrupt(format!("outbox 条目没有对应事件: {account}/{stream}/{seq}"))
            })?;
            tx.execute(schema::DELETE_OUTBOX_ROW, params![account, stream, seq])
                .map_err(|error| map_sqlite_error(&error))?;
            events.push(event);
        }
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(events)
    }

    /// 尚未投递的 outbox 条目数。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn outbox_len(&self) -> Result<u64, StoreError> {
        let conn = self.connection()?;
        let count: i64 = conn
            .query_row(schema::COUNT_OUTBOX, [], |row| row.get(0))
            .map_err(|error| map_sqlite_error(&error))?;
        count_to_u64(count, "outbox")
    }
}

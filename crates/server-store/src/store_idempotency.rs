//! `server-store` 的 `impl ServerStore` 片段：store_idempotency

use crate::error::*;
use crate::imports::*;
use crate::store::*;
use crate::{codec, schema};

impl ServerStore {
    /// 幂等记录写入；同 `op_id` 同 hash 幂等成功，同 `op_id` 异 hash 报协议冲突。
    pub(crate) fn remember_op(&self, op: &StoredOp) -> Result<(), StoreError> {
        // 一致性自检：`StoredOp.event` 是“首次处理产生的权威事件”，记录里的
        // `stream_id` / `seq` 必须与它一致，否则重复提交会拿回一条对不上号的事件。
        if op.event.account_id != op.account_id
            || op.event.stream_id != op.stream_id
            || op.event.seq != op.seq
        {
            return Err(StoreError::Backend(format!(
                "幂等记录的首次事件与记录本身不一致: op_id={} stream={} seq={} event_stream={} event_seq={}",
                op.op_id, op.stream_id, op.seq, op.event.stream_id, op.event.seq
            )));
        }
        if op.seq == 0 {
            return Err(StoreError::Backend(
                "幂等记录的 seq 必须 > 0（服务端序号从 1 开始）".to_owned(),
            ));
        }
        let seq_i64 = i64::try_from(op.seq).map_err(|_| {
            StoreError::Backend(format!("幂等记录 seq 超出 SQLite INTEGER 范围: {}", op.seq))
        })?;
        let revision_i64 = match op.revision {
            Some(revision) => Some(i64::try_from(revision).map_err(|_| {
                StoreError::Backend(format!(
                    "幂等记录 revision 超出 SQLite INTEGER 范围: {revision}"
                ))
            })?),
            None => None,
        };
        // 首次权威事件按 JSON 原样保存：重复提交必须读回**首次**事件与 revision，
        // 不得按当前流状态重新计算（规范 4.4）。
        let event_json = serde_json::to_string(&op.event)
            .map_err(|error| StoreError::Backend(format!("幂等记录事件无法序列化: {error}")))?;
        let command_payload = serde_json::to_string(&op.payload)
            .map_err(|error| StoreError::Backend(format!("幂等记录载荷无法序列化: {error}")))?;

        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let existing: Option<String> = tx
            .query_row(
                schema::SELECT_REQUEST_HASH,
                params![
                    op.account_id.to_string(),
                    op.device_id.to_string(),
                    op.op_id.to_string()
                ],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        if let Some(request_hash) = existing {
            if request_hash == op.request_hash {
                // 重复写入同一结果：幂等成功（ACK 丢失后的重放会走到这里）。
                return Ok(());
            }
            return Err(StoreError::IdempotencyConflict { op_id: op.op_id });
        }
        tx.execute(
            schema::INSERT_STORED_OP,
            params![
                op.account_id.to_string(),
                op.op_id.to_string(),
                op.request_hash.as_str(),
                op.stream_id.as_str(),
                seq_i64,
                // `created_at` 取首次处理的 `server_ts` 而不是存储层时钟：它描述的是这次
                // 操作在服务端的接收时间，重复提交必须读回同一个值（ACK 里的 `server_ts`
                // 就是它），用两个时钟会让两列在同一条记录上互相矛盾。
                op.server_ts.as_millis(),
                op.device_id.to_string(),
                op.server_ts.as_millis(),
                revision_i64,
                op.kind.as_str(),
                command_payload,
                event_json,
            ],
        )
        .map_err(|error| map_sqlite_error(&error))?;
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(())
    }

    pub(crate) fn fetch_stored_op(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        op_id: OpId,
    ) -> Result<Option<StoredOp>, StoreError> {
        let conn = self.connection()?;
        let row = conn
            .query_row(
                schema::SELECT_STORED_OP,
                params![
                    account_id.to_string(),
                    device_id.to_string(),
                    op_id.to_string()
                ],
                codec::StoredOpRow::read,
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        let Some(row) = row else {
            return Ok(None);
        };
        Ok(Some(row.decode()?))
    }
}

//! `server-store` 子模块：ports_read

use crate::consts::*;
use crate::imports::*;
use crate::store::*;

impl OutboxQueue for ServerStore {
    fn enqueue(&mut self, event: &EventEnvelope) -> Result<(), ServerError> {
        let seq_i64 = i64::try_from(event.seq)
            .map_err(|_| ServerError::Backend("outbox seq 溢出".to_owned()))?;
        let event_id = codec::event_identity(event.account_id, &event.stream_id, event.seq);
        let conn = self.connection().map_err(ServerError::from)?;
        conn.execute(
            schema::INSERT_OUTBOX,
            params![
                event.account_id.to_string(),
                event.stream_id.as_str(),
                seq_i64,
                event_id,
                Timestamp::system_now().as_millis()
            ],
        )
        .map_err(|error| ServerError::from(map_sqlite_error(&error)))?;
        Ok(())
    }
}

impl RevisionStore for ServerStore {
    fn revision(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, ServerError> {
        let conn = self.connection().map_err(ServerError::from)?;
        let raw: Option<i64> = conn
            .query_row(
                schema::SELECT_REVISION,
                params![account_id.to_string(), stream_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))
            .map_err(ServerError::from)?;
        match raw {
            Some(raw) => codec::revision_from_i64(raw)
                .map(Some)
                .map_err(ServerError::from),
            None => Ok(None),
        }
    }
}

impl ConversationPort for ServerStore {
    fn conversation_owner(&self, conversation_id: ConversationId) -> Option<AccountId> {
        // 查询失败一律返回 `None`（fail closed）：调用方会把 `None` 当成“会话不存在/
        // 不属于你”而拒绝写入，绝不会因为数据库暂时读不到就放行别人的会话。
        // 代价是故障期间所有 `conv:` 写入都被拒——这正是想要的失败方向。
        // 需要区分“真不存在”与“存储故障”的调用方应使用 `register_conversation`
        // 或运维侧诊断，而不是把 `None` 当成可重试信号。
        self.owner_of(conversation_id).ok().flatten()
    }
}

impl ReplayWindow for ServerStore {
    fn retained_from(
        &self,
        _account_id: AccountId,
        _stream_id: &StreamId,
    ) -> Result<u64, ServerError> {
        // 保留窗口裁剪未实现：从未淘汰任何事件，完整历史始终可增量补发。
        Ok(RETAINED_FROM)
    }

    fn high_water(&self, account_id: AccountId, stream_id: &StreamId) -> Result<u64, ServerError> {
        let conn = self.connection().map_err(ServerError::from)?;
        let last =
            Self::stream_last_seq(&conn, account_id, stream_id).map_err(ServerError::from)?;
        Ok(last.unwrap_or(0))
    }
}

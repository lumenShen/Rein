//! `storage-sqlite` 子模块：sync_repo

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::message_repo::*;
#[allow(unused_imports)]
use crate::projection::*;
#[allow(unused_imports)]
use crate::run_repo::*;
#[allow(unused_imports)]
use crate::sql::*;
#[allow(unused_imports)]
use crate::store::*;
#[allow(unused_imports)]
use crate::timer_repo::*;

impl CursorStore for SqliteStore {
    fn cursor(
        &self,
        account_id: AccountId,
        stream_id: &StreamId,
    ) -> Result<Option<u64>, StorageError> {
        let conn = self.connection()?;
        read_cursor(&conn, account_id, stream_id)
    }

    fn set_cursor(
        &mut self,
        account_id: AccountId,
        stream_id: &StreamId,
        cursor: u64,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        let last_seq = i64::try_from(cursor)
            .map_err(|_| StorageError::Serialization("cursor 超出 i64 范围".to_owned()))?;
        conn.execute(
            UPSERT_CURSOR,
            params![
                account_id.to_string(),
                stream_id.to_string(),
                last_seq,
                Timestamp::system_now().as_millis(),
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;
        Ok(())
    }
}

impl OutboxStore for SqliteStore {
    fn enqueue_pending(&mut self, op: &PendingOp) -> Result<(), StorageError> {
        let conn = self.connection()?;
        insert_pending_row(&conn, op, true)
    }

    fn pending_ops(&self, account_id: AccountId) -> Result<Vec<PendingOp>, StorageError> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_PENDING_OPS)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(params![account_id.to_string()], PendingRow::read)
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let row = row.map_err(|err| map_sqlite_error(&err))?;
            row.into_pending_op()
        })
        .collect()
    }

    fn pending_op(
        &self,
        account_id: AccountId,
        op_id: OpId,
    ) -> Result<Option<PendingOp>, StorageError> {
        let conn = self.connection()?;
        let row: Option<PendingRow> = conn
            .query_row(
                SELECT_PENDING_OP,
                params![account_id.to_string(), op_id.to_string()],
                PendingRow::read,
            )
            .optional()
            .map_err(|err| map_sqlite_error(&err))?;
        row.map(PendingRow::into_pending_op).transpose()
    }

    fn update_pending_state(
        &mut self,
        account_id: AccountId,
        op_id: OpId,
        state: PendingOpState,
        last_error: Option<&str>,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "UPDATE pending_ops SET state = ?3, last_error = ?4
             WHERE account_id = ?1 AND op_id = ?2",
            params![
                account_id.to_string(),
                op_id.to_string(),
                pending_state_text(state),
                last_error,
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;
        // 记录不存在视为幂等成功：ACK 可能被重复投递，或该 op 已从 outbox 清理；
        // 此时返回 NotFound 只会让上层重传流程误判为失败。
        Ok(())
    }
}

impl AppliedOpStore for SqliteStore {
    fn is_applied(&self, account_id: AccountId, op_id: OpId) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM applied_ops WHERE account_id = ?1 AND op_id = ?2)",
            params![account_id.to_string(), op_id.to_string()],
            |row| row.get(0),
        )
        .map_err(|err| map_sqlite_error(&err))
    }
}

impl EventStore for SqliteStore {
    fn apply_event(&mut self, envelope: &EventEnvelope) -> Result<ApplyOutcome, StorageError> {
        let account_id = envelope.account_id;
        let stream_id = &envelope.stream_id;
        let seq: u64 = envelope.seq;
        let applied_at = envelope.server_ts.as_millis();
        let kind = envelope.kind.as_str();

        // 结构校验：seq 从 1 开始，0 表示“尚未分配”，绝不能落库（规范 4.2）。
        if seq == 0 {
            return Err(StorageError::Unsupported(
                "事件 seq 必须从 1 开始".to_owned(),
            ));
        }
        // 白名单：只处理已实现投影的事件种类。未知或尚未实现的事件无法安全忽略，
        // 必须显式失败并保持 cursor 不动（规范 4.2），绝不静默推进 cursor 让投影
        // 永久缺失；后续实现新投影时再把对应 kind 加入这里。
        let implemented = matches!(
            kind,
            rein_protocol::event::AGENDA_ITEM_UPSERTED
                | rein_protocol::event::AGENDA_ITEM_DELETED
                | rein_protocol::event::MESSAGE_CREATED
                | rein_protocol::event::MESSAGE_COMMITTED
                | rein_protocol::event::TIMER_CHANGED
                | rein_protocol::event::RUN_STARTED
                | rein_protocol::event::RUN_DELTA
                | rein_protocol::event::RUN_SNAPSHOT
                | rein_protocol::event::RUN_COMPLETED
                | rein_protocol::event::RUN_INTERRUPTED
        );
        if !implemented {
            return Err(StorageError::Unsupported(format!(
                "事件种类未实现，禁止推进 cursor: {kind}"
            )));
        }

        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：先取写锁再读 cursor，避免与其它进程写者交错产生“读了旧 cursor
        // 再写新事件”的竞态。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;

        let cursor = read_cursor(&tx, account_id, stream_id)?.unwrap_or(0);
        if seq <= cursor {
            // 事务内没有任何写入；直接返回，drop 时回滚空事务。
            return Ok(ApplyOutcome::Duplicate { cursor });
        }
        if seq > cursor.saturating_add(1) {
            // 序号空洞：暂停该流，调用方请求补发或快照；不得先应用后继事件。
            return Ok(ApplyOutcome::Gap { cursor, got: seq });
        }

        match kind {
            rein_protocol::event::AGENDA_ITEM_UPSERTED => {
                apply_agenda_upsert(&tx, account_id, &envelope.payload)?;
            }
            rein_protocol::event::AGENDA_ITEM_DELETED => {
                apply_agenda_delete(&tx, account_id, &envelope.payload)?;
            }
            rein_protocol::event::MESSAGE_CREATED => {
                // 消息行与会话行必须在同一事务里写：只写消息会让 B 的会话列表里
                // 看不到这个会话（详见 `apply_message_created` 的文档）。
                apply_message_created(&tx, account_id, stream_id, seq, &envelope.payload)?;
            }
            rein_protocol::event::MESSAGE_COMMITTED => {
                // 只更新结构化内容，不新建消息行：行必须已由 `message.created` 写入，
                // 凭空插入会造出一条没有 seq 的消息，打乱分页与未确认语义。
                apply_message_committed(&tx, account_id, stream_id, &envelope.payload)?;
            }
            rein_protocol::event::TIMER_CHANGED => {
                apply_timer_changed(&tx, account_id, stream_id, &envelope.payload)?;
            }
            rein_protocol::event::RUN_STARTED
            | rein_protocol::event::RUN_DELTA
            | rein_protocol::event::RUN_SNAPSHOT
            | rein_protocol::event::RUN_COMPLETED
            | rein_protocol::event::RUN_INTERRUPTED => {
                apply_run_event(
                    &tx,
                    account_id,
                    stream_id,
                    kind,
                    seq,
                    applied_at,
                    &envelope.payload,
                )?;
            }
            // 白名单已在上方校验；保留显式分支是为了新增 kind 时编译器能提醒同步两处。
            _ => {
                return Err(StorageError::Unsupported(format!(
                    "事件种类未实现，禁止推进 cursor: {kind}"
                )));
            }
        }

        // `op_id` 是 Option：服务端扇出的部分事件没有客户端操作 ID，但列非空，
        // 因此用 `seq:<stream>:<seq>` 生成稳定占位文本；该占位只用于本表，
        // 不会出现在协议或日志里冒充真实 op_id。
        let applied_op_id = envelope.op_id.map_or_else(
            || format!("seq:{stream_id}:{seq}"),
            |op_id| op_id.to_string(),
        );
        // `actor_device_id` 同样是 Option（服务端生成的事件可为空）；列非空，
        // 空来源统一存空字符串，仅用于排查，不参与事件级去重。
        let actor_device_id = envelope
            .actor_device_id
            .map_or_else(String::new, |device_id| device_id.to_string());
        let seq_column = i64::try_from(seq)
            .map_err(|_| StorageError::Serialization("事件 seq 超出 i64 范围".to_owned()))?;
        // 事件级记录按 `(account_id, stream_id, seq)` 去重：cursor 被快照调低后重放旧
        // 事件只忽略已有记录，不让主键冲突把整个事务回滚卡住。
        tx.execute(
            INSERT_APPLIED_EVENT,
            params![
                account_id.to_string(),
                stream_id.to_string(),
                seq_column,
                actor_device_id,
                applied_op_id,
                applied_at,
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;

        tx.execute(
            UPSERT_CURSOR,
            params![
                account_id.to_string(),
                stream_id.to_string(),
                seq_column,
                applied_at
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;

        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(ApplyOutcome::Applied { cursor: seq })
    }
}

/// 一条 outbox 记录的原始文本列，先取出再由 [`PendingRow::into_pending_op`] 解析，
/// 以便把 ID 解析失败映射成 `Corrupt` 而不是伪装成 SQLite 错误。
pub(crate) struct PendingRow {
    account_id: String,
    op_id: String,
    stream_id: String,
    kind: String,
    expected_revision: Option<i64>,
    correlation_id: Option<String>,
    payload: String,
    state: String,
    created_at: i64,
    retry_count: i64,
    last_error: Option<String>,
}

impl PendingRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            account_id: row.get(0)?,
            op_id: row.get(1)?,
            stream_id: row.get(2)?,
            kind: row.get(3)?,
            expected_revision: row.get(4)?,
            correlation_id: row.get(5)?,
            payload: row.get(6)?,
            state: row.get(7)?,
            created_at: row.get(8)?,
            retry_count: row.get(9)?,
            last_error: row.get(10)?,
        })
    }

    fn into_pending_op(self) -> Result<PendingOp, StorageError> {
        let payload = serde_json::from_str(&self.payload).map_err(|err| {
            StorageError::Corrupt(format!("pending_ops.payload 不是合法 JSON：{err}"))
        })?;
        let retry_count = u32::try_from(self.retry_count).map_err(|_| {
            StorageError::Corrupt(format!(
                "pending_ops.retry_count 非法：{}",
                self.retry_count
            ))
        })?;
        Ok(PendingOp {
            account_id: parse_account_id(&self.account_id)?,
            op_id: parse_op_id(&self.op_id)?,
            stream_id: parse_stream_id(&self.stream_id)?,
            kind: self.kind,
            expected_revision: match self.expected_revision {
                None => None,
                Some(raw) => Some(u64::try_from(raw).map_err(|_| {
                    StorageError::Corrupt(format!("pending_ops.expected_revision 非法：{raw}"))
                })?),
            },
            correlation_id: self.correlation_id,
            payload,
            state: parse_pending_state(&self.state)?,
            created_at: Timestamp::from_millis(self.created_at),
            retry_count,
            last_error: self.last_error,
        })
    }
}

/// 写入一条 outbox 记录。
///
/// `ignore_existing` 为 `true` 时同一 `op_id` 重复入队保持幂等（保留首次入队的请求体）；
/// 为 `false` 时主键冲突返回 [`StorageError::Conflict`]，供“乐观投影 + 入队”原子事务使用，
/// 避免用新请求体覆盖已入队记录。
pub(crate) fn insert_pending_row(
    conn: &Connection,
    op: &PendingOp,
    ignore_existing: bool,
) -> Result<(), StorageError> {
    let payload = serde_json::to_string(&op.payload)
        .map_err(|err| StorageError::Serialization(err.to_string()))?;
    let sql = if ignore_existing {
        INSERT_PENDING_IGNORE_SQL
    } else {
        INSERT_PENDING_SQL
    };
    conn.execute(
        sql,
        params![
            op.account_id.to_string(),
            op.op_id.to_string(),
            op.stream_id.to_string(),
            op.kind,
            op.expected_revision.and_then(|v| i64::try_from(v).ok()),
            op.correlation_id,
            payload,
            pending_state_text(op.state),
            op.created_at.as_millis(),
            i64::from(op.retry_count),
            op.last_error,
        ],
    )
    .map_err(|err| {
        if !ignore_existing && is_unique_violation(&err) {
            StorageError::Conflict(format!("写操作已在 outbox 中：{}", op.op_id))
        } else {
            map_sqlite_error(&err)
        }
    })?;
    Ok(())
}

/// 该 `op_id` 是否已经在 outbox 里（无论状态）。
///
/// 只在“本次不写 outbox”的分支上使用：那条路径没有 INSERT 可以让唯一索引承担判重，
/// 若不再查一次，同一个 `op_id` 就能对应两个请求体而不被发现。写 outbox 的分支**不**
/// 预查：`insert_pending_row(.., false)` 已经把唯一冲突映射成 `Conflict`，预查只会把
/// 同一次判重做两遍。
pub(crate) fn pending_op_exists(
    conn: &Connection,
    account_id: AccountId,
    op_id: OpId,
) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pending_ops WHERE account_id = ?1 AND op_id = ?2)",
        params![account_id.to_string(), op_id.to_string()],
        |row| row.get(0),
    )
    .map_err(|err| map_sqlite_error(&err))
}

pub(crate) fn read_cursor(
    conn: &Connection,
    account_id: AccountId,
    stream_id: &StreamId,
) -> Result<Option<u64>, StorageError> {
    let raw: Option<i64> = conn
        .query_row(
            SELECT_CURSOR,
            params![account_id.to_string(), stream_id.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    raw.map(|value| {
        u64::try_from(value)
            .map_err(|_| StorageError::Corrupt(format!("stream_cursors.last_seq 非法：{value}")))
    })
    .transpose()
}

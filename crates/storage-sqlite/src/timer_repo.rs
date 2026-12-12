//! `storage-sqlite` 子模块：timer_repo

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::sql::*;
#[allow(unused_imports)]
use crate::store::*;
#[allow(unused_imports)]
use crate::sync_repo::*;

impl TimerRepository for SqliteStore {
    fn upsert_timer_doc(&mut self, owner: AccountId, doc: &TimerDoc) -> Result<(), StorageError> {
        let conn = self.connection()?;
        upsert_timer_doc_row(&conn, owner, doc, true)
    }

    fn get_timer_doc(
        &self,
        owner: AccountId,
        doc_id: &str,
    ) -> Result<Option<TimerDoc>, StorageError> {
        let conn = self.connection()?;
        read_timer_doc(&conn, owner, doc_id)
    }

    fn update_timer_doc_with_pending(
        &mut self,
        owner: AccountId,
        doc: &TimerDoc,
        op: &PendingOp,
    ) -> Result<(), StorageError> {
        if op.account_id != owner {
            return Err(StorageError::Conflict(format!(
                "番茄钟写操作账号 {} 与本地账号 {} 不一致",
                op.account_id, owner
            )));
        }
        if op.stream_id != StreamId::timer() {
            return Err(StorageError::Conflict(format!(
                "番茄钟写操作必须落在 {} 上，实际为 {}",
                StreamId::timer(),
                op.stream_id
            )));
        }
        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：文档与 outbox 必须一起提交或一起回滚。放在同一事务里也
        // 让“读当前 revision → 比较 → 覆盖”之间不会被另一个写者插入。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        upsert_timer_doc_row(&tx, owner, doc, true)?;
        // ignore_existing=false：同一 op_id 二次入队必须 Conflict，且事务回滚把上面
        // 刚写的文档一起撤销，绝不出现“文档前进 revision 但 outbox 没记下这次操作”。
        insert_pending_row(&tx, op, false)?;
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(())
    }

    fn delete_timer_doc(&mut self, owner: AccountId, doc_id: &str) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn
            .execute(DELETE_TIMER_DOC, params![owner.to_string(), doc_id])
            .map_err(|err| map_sqlite_error(&err))?;
        Ok(affected > 0)
    }
}

/// 读取番茄钟文档快照。
///
/// `revision` 列与 JSON 里的 `revision` 必须一致，否则说明两次写入没有在同一条语句里
/// 完成（例如手工改库或旧版本 bug），此时按 [`StorageError::Corrupt`] 报错而不是挑一个
/// 值继续跑：番茄钟的“本地版本”直接决定下一条命令能否被服务端接受。
pub(crate) fn read_timer_doc(
    conn: &Connection,
    owner: AccountId,
    doc_id: &str,
) -> Result<Option<TimerDoc>, StorageError> {
    let row: Option<(i64, String)> = conn
        .query_row(
            SELECT_TIMER_DOC,
            params![owner.to_string(), doc_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    let Some((revision, doc)) = row else {
        return Ok(None);
    };
    let doc: TimerDoc = serde_json::from_str(&doc).map_err(|err| {
        StorageError::Corrupt(format!("timer_docs.doc 不是合法番茄钟快照：{err}"))
    })?;
    let column_revision = u64::try_from(revision)
        .map_err(|_| StorageError::Corrupt(format!("timer_docs.revision 非法：{revision}")))?;
    if doc.revision != column_revision {
        return Err(StorageError::Corrupt(format!(
            "timer_docs 快照 revision {} 与列值 {column_revision} 不一致",
            doc.revision
        )));
    }
    Ok(Some(doc))
}

/// 写入番茄钟文档快照。
///
/// `reject_regression` 为 `true`（乐观写路径）时要求 `revision` 只进不退：新快照比库内
/// 旧快照更旧就返回 [`StorageError::Conflict`]，避免“先到的旧命令覆盖后到的新状态”
/// 把本地番茄钟拉回过去；为 `false`（权威事件投影）时无条件覆盖，因为事件按 seq 严格
/// 有序，服务端状态重建（快照恢复）时本地必须以权威为准，此时 revision 回退是正确行为。
pub(crate) fn upsert_timer_doc_row(
    conn: &Connection,
    owner: AccountId,
    doc: &TimerDoc,
    reject_regression: bool,
) -> Result<(), StorageError> {
    let revision = i64::try_from(doc.revision)
        .map_err(|_| StorageError::Serialization("番茄钟 revision 超出 i64 范围".to_owned()))?;
    if reject_regression {
        let stored: Option<i64> = conn
            .query_row(
                SELECT_TIMER_REVISION,
                params![owner.to_string(), doc.doc_id.as_str()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_error(&err))?;
        if let Some(stored) = stored {
            let stored = u64::try_from(stored).map_err(|_| {
                StorageError::Corrupt(format!("timer_docs.revision 非法：{stored}"))
            })?;
            if doc.revision < stored {
                return Err(StorageError::Conflict(format!(
                    "番茄钟快照 revision {} 低于本地已有 revision {stored}，拒绝回退",
                    doc.revision
                )));
            }
        }
    }
    let doc_json =
        serde_json::to_string(doc).map_err(|err| StorageError::Serialization(err.to_string()))?;
    conn.execute(
        UPSERT_TIMER_DOC,
        params![owner.to_string(), doc.doc_id.as_str(), revision, doc_json],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 投影 `timer.changed`：把事件载荷里的快照覆盖写到 `timer_docs`。
///
/// 载荷两种形状都接受：
/// - 裸 [`TimerDoc`] 快照（本端写路径与多数服务端实现的形状）；
/// - `{ "doc": <TimerDoc>, ... }` 包装（便于同帧携带 `command` 等元信息）。
///
/// 解析失败返回 [`StorageError::Unsupported`] 而不是 `Serialization`：这是“本端无法
/// 理解的事件”，按规范 4.2 必须显式失败并保持 cursor 不动，避免半懂半猜地写入。
///
/// 载荷的 `doc_id` 与事件 `stream_id` 必须一致且是 `timer:main`：不匹配说明这份快照
/// 属于别的文档或写错了流，落库会污染本账号唯一的番茄钟文档，因此同样拒绝。
pub(crate) fn apply_timer_changed(
    tx: &Transaction<'_>,
    account_id: AccountId,
    stream_id: &StreamId,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let doc = parse_timer_payload(payload)?;
    if doc.doc_id != *stream_id {
        return Err(StorageError::Unsupported(format!(
            "timer.changed 载荷 doc_id {} 与事件流 {} 不一致",
            doc.doc_id, stream_id
        )));
    }
    if doc.doc_id != StreamId::timer() {
        return Err(StorageError::Unsupported(format!(
            "timer.changed 只允许落在 {} 上，实际为 {}",
            StreamId::timer(),
            doc.doc_id
        )));
    }
    // 权威优先：事件按 seq 严格有序，重复由 cursor 挡住，因此这里不做 revision 回退保护。
    upsert_timer_doc_row(tx, account_id, &doc, false)
}

/// 解析 `timer.changed` 载荷，先按裸快照再按 `{ "doc": ... }` 包装尝试。
pub(crate) fn parse_timer_payload(payload: &serde_json::Value) -> Result<TimerDoc, StorageError> {
    if let Ok(doc) = serde_json::from_value::<TimerDoc>(payload.clone()) {
        return Ok(doc);
    }
    if let Some(inner) = payload.get("doc") {
        if let Ok(doc) = serde_json::from_value::<TimerDoc>(inner.clone()) {
            return Ok(doc);
        }
    }
    Err(StorageError::Unsupported(
        "timer.changed 载荷无法解析为番茄钟快照".to_owned(),
    ))
}

// ---------- AI Run：投影读写与 run.* 事件应用 ----------

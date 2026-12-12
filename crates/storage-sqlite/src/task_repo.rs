//! `storage-sqlite` 子模块：task_repo

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::projection::*;
#[allow(unused_imports)]
use crate::sql::*;
#[allow(unused_imports)]
use crate::store::*;
#[allow(unused_imports)]
use crate::sync_repo::*;

impl TaskRepository for SqliteStore {
    fn upsert_task(&mut self, task: &Task) -> Result<(), StorageError> {
        let conn = self.connection()?;
        write_task_row(&conn, task)
    }

    fn get_task(&self, account_id: AccountId, id: EntityId) -> Result<Option<Task>, StorageError> {
        let conn = self.connection()?;
        let doc: Option<String> = conn
            .query_row(
                SELECT_TASK_DOC,
                params![account_id.to_string(), id.to_string()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_error(&err))?;
        doc.as_deref().map(parse_task_doc).transpose()
    }

    fn list_tasks(&self, account_id: AccountId, limit: usize) -> Result<Vec<Task>, StorageError> {
        // 读路径宽松：0 用默认页大小——任务列表是首页必备内容，“调用方忘了传 limit”
        // 不应该让界面空白。超上限截断而不是报错。
        let limit = page_limit(limit, TASK_PAGE_DEFAULT_LIMIT, TASK_PAGE_MAX_LIMIT)?;
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_TASKS)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(params![account_id.to_string(), limit], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|err| map_sqlite_error(&err))?;
        // 排序与截断已由 SQL 完成（见 `SELECT_TASKS`）：这里只反序列化返回的行。
        rows.map(|row| {
            let doc = row.map_err(|err| map_sqlite_error(&err))?;
            parse_task_doc(&doc)
        })
        .collect()
    }

    fn delete_task(&mut self, account_id: AccountId, id: EntityId) -> Result<bool, StorageError> {
        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：任务行与它的投影必须一起消失，否则时间轴上会留下孤儿条目。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        let projection_key = read_task_projection_key(&tx, account_id, id)?;
        let affected = tx
            .execute(
                DELETE_TASK_SQL,
                params![account_id.to_string(), id.to_string()],
            )
            .map_err(|err| map_sqlite_error(&err))?;
        if affected == 0 {
            // 没命中任务：不碰投影，也不提交空事务（drop 即回滚）。
            return Ok(false);
        }
        // 任务投影的 `AgendaItem::id` 就是任务 id，因此按 id 即可删掉当前投影；
        // 再按上次投影键删一次，覆盖“改期过、旧 occurrence 历史行属于同一 id”的情况。
        tx.execute(
            DELETE_AGENDA_BY_ID,
            params![account_id.to_string(), id.to_string()],
        )
        .map_err(|err| map_sqlite_error(&err))?;
        if let Some(key) = projection_key {
            delete_agenda_by_projection_key(&tx, account_id, &key)?;
        }
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(true)
    }

    fn upsert_task_with_projection(&mut self, task: &Task) -> Result<ProjectionSync, StorageError> {
        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：读旧投影键、删旧行、写新行、更新记账必须在同一事务里，
        // 否则并发写者可能让“读到的旧键”和“将要删除的行”不是同一代数据。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        let (sync, _projection) = sync_task_projection(&tx, task)?;
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(sync)
    }

    fn create_task_with_pending(
        &mut self,
        task: &Task,
        op: &PendingOp,
    ) -> Result<ProjectionSync, StorageError> {
        if task.account_id != op.account_id {
            return Err(StorageError::Conflict(format!(
                "任务账号 {} 与写操作账号 {} 不一致",
                task.account_id, op.account_id
            )));
        }
        if op.kind != KIND_AGENDA_ITEM_UPSERTED {
            // 种类写错会让 ACK 与事件投影对不上：服务端按 `agenda.item_upserted` 扇出，
            // 客户端却按另一个种类去找本地状态。这里直接拒绝，不悄悄改写调用方的意图。
            return Err(StorageError::Conflict(format!(
                "任务投影写操作必须以 {KIND_AGENDA_ITEM_UPSERTED} 入队，实际为 {}",
                op.kind
            )));
        }
        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：任务行、投影与 outbox 必须一起提交或一起回滚。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        // 先去重再看投影：重复 op 必须在任何写入之前失败。这里不再先 `SELECT EXISTS`
        // 再 INSERT——`insert_pending_row(.., false)` 已经把唯一冲突映射成 `Conflict`，
        // 前置查询只是把同一次判重做了两遍（多一次索引查找，也把判重与写入拆成两步）。
        // 失败时 `tx` 未提交即被丢弃，任务与投影一起回滚，因此“重复 op 不留任何痕迹”
        // 的保证不依赖那一次预查询。
        let (sync, projection) = sync_task_projection(&tx, task)?;
        let sync = match projection {
            Some(item) => {
                // 入队载荷由实现生成：重发时服务端拿到的必须就是本地展示的那条投影，
                // 不能依赖调用方自己拼（`kind` 与 `payload` 一起固定，重试才幂等）。
                let payload = serde_json::to_value(&item)
                    .map_err(|err| StorageError::Serialization(err.to_string()))?;
                let queued = PendingOp {
                    account_id: op.account_id,
                    op_id: op.op_id,
                    stream_id: op.stream_id.clone(),
                    kind: KIND_AGENDA_ITEM_UPSERTED.to_owned(),
                    expected_revision: op.expected_revision,
                    correlation_id: op.correlation_id.clone(),
                    payload,
                    state: op.state,
                    created_at: op.created_at,
                    retry_count: op.retry_count,
                    last_error: op.last_error.clone(),
                };
                insert_pending_row(&tx, &queued, false)?;
                sync
            }
            None => {
                // 取消或无截止时间：本地没有投影可同步，这次 op 视为已被本地消化，
                // 不入队。入队一条“删除”命令只会让服务端收到它没有实现过的种类，
                // 或者在服务端产生一条实际不存在的 upsert。
                //
                // 这条分支没有 INSERT 可以让唯一索引承担判重，因此仍要显式查一次：
                // 同一 `op_id` 不得对应两个请求体（trait 文档的硬性要求）。
                if pending_op_exists(&tx, op.account_id, op.op_id)? {
                    return Err(StorageError::Conflict(format!(
                        "写操作已在 outbox 中：{}",
                        op.op_id
                    )));
                }
                ProjectionSync::Removed
            }
        };
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(sync)
    }
}

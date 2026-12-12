//! `storage-sqlite` 子模块：projection

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::sql::*;

pub(crate) fn upsert_agenda_row(conn: &Connection, item: &AgendaItem) -> Result<(), StorageError> {
    let doc =
        serde_json::to_string(item).map_err(|err| StorageError::Serialization(err.to_string()))?;
    let projection_key = item.projection_key().to_string();
    let revision = i64::try_from(item.revision)
        .map_err(|_| StorageError::Serialization("agenda revision 超出 i64 范围".to_owned()))?;
    let result = conn.execute(
        UPSERT_AGENDA_SQL,
        params![
            item.account_id.to_string(),
            item.id.to_string(),
            item.source_plugin.to_string(),
            item.source_entity_id,
            projection_key,
            item.start_at_utc.as_millis(),
            item.end_at_utc.as_millis(),
            agenda_status_text(item.status),
            revision,
            doc,
        ],
    );
    match result {
        Ok(_) => Ok(()),
        // 主键 (account_id, id) 的冲突由 ON CONFLICT 分支吸收；走到这里的唯一冲突只可能是
        // (account_id, projection_key) 被另一条 id 占用——同一投影不允许两个实体。
        Err(err) if is_unique_violation(&err) => Err(StorageError::Conflict(format!(
            "投影唯一键已被其它日程条目占用：{}",
            item.projection_key()
        ))),
        Err(err) => Err(map_sqlite_error(&err)),
    }
}

// ---------- 任务：读写与投影同步 ----------

/// 读取某条任务上次写入的投影键；任务不存在或从未投影时返回 `None`。
pub(crate) fn read_task_projection_key(
    conn: &Connection,
    account_id: AccountId,
    id: EntityId,
) -> Result<Option<String>, StorageError> {
    conn.query_row(
        SELECT_TASK_PROJECTION_KEY,
        params![account_id.to_string(), id.to_string()],
        |row| row.get(0),
    )
    .optional()
    .map_err(|err| map_sqlite_error(&err))
    .map(Option::flatten)
}

pub(crate) fn serialize_task_doc(task: &Task) -> Result<String, StorageError> {
    serde_json::to_string(task).map_err(|err| StorageError::Serialization(err.to_string()))
}

/// 把 `tasks.doc` 里的 `created_at` 回填到 v8 新增的排序列。
///
/// # 为什么回填失败不让迁移失败
///
/// 迁移是单向门：v8 一旦失败，老库就再也打不开——用户连“看到已有任务”都做不到，
/// 而坏掉的只是某一行 JSON 的排序键。因此这里逐行尽力回填：解析不出 `created_at` 的
/// 行保持 `NULL`（表示“未知”），只按行数 `warn!`。这样的行在读取时本来就会因为
/// `tasks.doc` 无法反序列化而报 `Corrupt`，不会因为“没排上序”被静默丢弃或改内容；
/// 反过来，让一条坏行挡住整个升级，等于用最坏的一行惩罚其余全部数据。
///
/// 只处理 `created_at IS NULL` 的行：正常只执行一次，但重跑迁移脚本、或将来把 v8
/// 合并进基线时，回填本身也应当是幂等的。
pub(crate) fn backfill_task_created_at(conn: &Connection) -> Result<(), StorageError> {
    let pending = {
        let mut statement = conn
            .prepare(SELECT_TASKS_PENDING_BACKFILL)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(|err| map_sqlite_error(&err))?;
        rows.collect::<Result<Vec<(String, String, String)>, rusqlite::Error>>()
            .map_err(|err| map_sqlite_error(&err))?
    };

    let mut unreadable = 0_usize;
    for (account_id, id, doc) in pending {
        // 只取 `created_at` 而不是反序列化成整条 `Task`：回填只需要一个排序列，
        // 不该因为文档里某个无关字段后来改名/新增就把整行判成坏数据。
        match task_doc_created_at(&doc) {
            Some(created_at) => {
                conn.execute(UPDATE_TASK_CREATED_AT, params![created_at, account_id, id])
                    .map_err(|err| map_sqlite_error(&err))?;
            }
            None => unreadable = unreadable.saturating_add(1),
        }
    }
    if unreadable > 0 {
        tracing::warn!(
            rows = unreadable,
            "tasks.doc 无法解析 created_at：这些行保持 NULL（排序位置未知），迁移照常推进"
        );
    }
    Ok(())
}

/// 从任务文档 JSON 里取 `created_at`（UTC 毫秒）；形状不对返回 `None`。
pub(crate) fn task_doc_created_at(doc: &str) -> Option<i64> {
    serde_json::from_str::<serde_json::Value>(doc)
        .ok()?
        .get("created_at")?
        .as_i64()
}

pub(crate) fn task_revision_column(task: &Task) -> Result<i64, StorageError> {
    i64::try_from(task.revision)
        .map_err(|_| StorageError::Serialization("task revision 超出 i64 范围".to_owned()))
}

/// 写入任务行，保留库内已有的投影记账。
pub(crate) fn write_task_row(conn: &Connection, task: &Task) -> Result<(), StorageError> {
    let doc = serialize_task_doc(task)?;
    let revision = task_revision_column(task)?;
    conn.execute(
        UPSERT_TASK_SQL,
        params![
            task.account_id.to_string(),
            task.id.to_string(),
            task.status.as_str(),
            task.due_at.map(Timestamp::as_millis),
            revision,
            // `created_at` 与文档里的值必须一起落库：它是 `list_tasks` 的排序键，
            // 只在迁移时回填一次会让“升级之后新建的任务”全部排在最前。
            task.created_at.as_millis(),
            task.updated_at.as_millis(),
            doc,
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 写入任务行，并把 `last_projection_key` 显式设为 `projection_key`（`None` 表示清空）。
pub(crate) fn write_task_row_with_projection_key(
    conn: &Connection,
    task: &Task,
    projection_key: Option<&str>,
) -> Result<(), StorageError> {
    let doc = serialize_task_doc(task)?;
    let revision = task_revision_column(task)?;
    conn.execute(
        UPSERT_TASK_WITH_PROJECTION_SQL,
        params![
            task.account_id.to_string(),
            task.id.to_string(),
            task.status.as_str(),
            task.due_at.map(Timestamp::as_millis),
            revision,
            projection_key,
            task.created_at.as_millis(),
            task.updated_at.as_millis(),
            doc,
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 把任务投影到 `agenda_items`，返回投影结果与新投影（后者供 outbox 复用）。
///
/// 调用方必须已经开启事务：这里会“先删旧行再写新行”，中途失败若不能整体回滚，
/// 任务就会从时间轴上凭空消失一段时间。
///
/// 三种情况分开处理，是因为它们的“干净状态”不同：
/// - 新投影为 `None`：没有任何行是合法状态，旧行全删；
/// - 新旧键相同：同一条记录，内容变了才覆盖写；
/// - 新旧键不同：说明改期，旧键对应的行**不属于新键**，必须显式删除。
pub(crate) fn sync_task_projection(
    conn: &Connection,
    task: &Task,
) -> Result<(ProjectionSync, Option<AgendaItem>), StorageError> {
    let stored_key = read_task_projection_key(conn, task.account_id, task.id)?;
    let projection = task
        .to_agenda_projection()
        .map_err(|err| map_task_error(&err))?;
    let new_key = projection
        .as_ref()
        .map(|item| item.projection_key().to_string());

    let sync = match (&projection, &stored_key) {
        (None, None) => {
            // 从未记过投影键：可能压根没投影过，也可能是旧版本/别的路径留下的孤儿。
            // 按来源键兜底清理，对“本来就没有投影”是空操作。
            let removed = delete_agenda_for_owner(conn, task)? > 0;
            if removed {
                ProjectionSync::Removed
            } else {
                ProjectionSync::Unchanged {
                    reason: "任务不可投影，且本地没有历史投影",
                }
            }
        }
        (None, Some(old_key)) => {
            // 取消或无截止时间：任务不再占时间轴，旧行按旧键删除并清空记账。
            delete_agenda_by_projection_key(conn, task.account_id, old_key)?;
            ProjectionSync::Removed
        }
        (Some(item), Some(old_key)) if new_key.as_deref() == Some(old_key.as_str()) => {
            // 键相同仍可能内容变化（标题、优先级、revision）。直接比较落库文档：
            // 完全一致才算 Unchanged，否则覆盖写一次让展示与任务对齐。
            if agenda_row_matches(conn, item)? {
                ProjectionSync::Unchanged {
                    reason: "投影键与内容均未变化",
                }
            } else {
                upsert_agenda_row(conn, item)?;
                ProjectionSync::Projected
            }
        }
        (Some(item), Some(old_key)) => {
            // 改期：必须**先**按旧键删旧行。若反过来先写新行，`ON CONFLICT (account_id, id)`
            // 只会把当前记录改成新键，任何按“同源 + 旧 occurrence”存在的历史行都不会被
            // 命中；在事务里先删后写则保证失败时整体回滚，旧投影不会丢。
            delete_agenda_by_projection_key(conn, task.account_id, old_key)?;
            upsert_agenda_row(conn, item)?;
            ProjectionSync::Projected
        }
        (Some(item), None) => {
            delete_agenda_for_owner(conn, task)?;
            upsert_agenda_row(conn, item)?;
            ProjectionSync::Projected
        }
    };

    write_task_row_with_projection_key(conn, task, new_key.as_deref())?;
    Ok((sync, projection))
}

pub(crate) fn delete_agenda_by_projection_key(
    conn: &Connection,
    account_id: AccountId,
    projection_key: &str,
) -> Result<usize, StorageError> {
    conn.execute(
        DELETE_AGENDA_BY_PROJECTION_KEY,
        params![account_id.to_string(), projection_key],
    )
    .map_err(|err| map_sqlite_error(&err))
}

/// 按不随改期变化的来源键清理同源投影，返回删除行数。
pub(crate) fn delete_agenda_for_owner(
    conn: &Connection,
    task: &Task,
) -> Result<usize, StorageError> {
    let (plugin, entity) = task
        .projection_owner_key()
        .map_err(|err| map_task_error(&err))?;
    conn.execute(
        DELETE_AGENDA_BY_OWNER,
        params![task.account_id.to_string(), plugin.to_string(), entity],
    )
    .map_err(|err| map_sqlite_error(&err))
}

/// 已落库的投影文档是否与给定条目完全一致；行不存在返回 `false`。
pub(crate) fn agenda_row_matches(
    conn: &Connection,
    item: &AgendaItem,
) -> Result<bool, StorageError> {
    let doc: Option<String> = conn
        .query_row(
            SELECT_AGENDA_DOC,
            params![item.account_id.to_string(), item.id.to_string()],
            |row| row.get(0),
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    match doc {
        None => Ok(false),
        Some(doc) => Ok(parse_agenda_doc(&doc)? == *item),
    }
}

pub(crate) fn apply_agenda_upsert(
    tx: &Transaction<'_>,
    account_id: AccountId,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let item: AgendaItem = serde_json::from_value(payload.clone()).map_err(|err| {
        StorageError::Serialization(format!("agenda.item_upserted 载荷无法解析：{err}"))
    })?;
    if item.account_id != account_id {
        return Err(StorageError::Conflict(format!(
            "事件账号 {account_id} 与日程条目账号 {} 不一致",
            item.account_id
        )));
    }
    upsert_agenda_row(tx, &item)
}

pub(crate) fn apply_agenda_delete(
    tx: &Transaction<'_>,
    account_id: AccountId,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let raw_id = payload
        .get("id")
        .and_then(|value| value.as_str())
        .ok_or_else(|| {
            StorageError::Serialization("agenda.item_deleted 缺少字符串 id".to_owned())
        })?;
    let id = parse_entity_id(raw_id)?;
    // 删除幂等：本地没有该投影时静默成功（可能从未投影或已被另一事件删除）。
    tx.execute(
        "DELETE FROM agenda_items WHERE account_id = ?1 AND id = ?2",
        params![account_id.to_string(), id.to_string()],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

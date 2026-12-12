//! `storage-sqlite` 子模块：agenda_repo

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

impl AgendaRepository for SqliteStore {
    fn upsert_agenda_item(&mut self, item: &AgendaItem) -> Result<(), StorageError> {
        let conn = self.connection()?;
        upsert_agenda_row(&conn, item)
    }

    fn get_agenda_item(
        &self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<Option<AgendaItem>, StorageError> {
        let conn = self.connection()?;
        let doc: Option<String> = conn
            .query_row(
                SELECT_AGENDA_DOC,
                params![account_id.to_string(), id.to_string()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|err| map_sqlite_error(&err))?;
        doc.as_deref().map(parse_agenda_doc).transpose()
    }

    fn list_agenda_between(
        &self,
        account_id: AccountId,
        from: Timestamp,
        to: Timestamp,
    ) -> Result<Vec<AgendaItem>, StorageError> {
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_AGENDA_RANGE)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(
                params![account_id.to_string(), to.as_millis(), from.as_millis()],
                |row| row.get::<_, String>(0),
            )
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let doc = row.map_err(|err| map_sqlite_error(&err))?;
            parse_agenda_doc(&doc)
        })
        .collect()
    }

    fn delete_agenda_item(
        &mut self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn
            .execute(
                DELETE_AGENDA_BY_ID,
                params![account_id.to_string(), id.to_string()],
            )
            .map_err(|err| map_sqlite_error(&err))?;
        Ok(affected > 0)
    }

    fn create_agenda_item_with_pending(
        &mut self,
        item: &AgendaItem,
        op: &PendingOp,
    ) -> Result<(), StorageError> {
        if item.account_id != op.account_id {
            return Err(StorageError::Conflict(format!(
                "日程条目账号 {} 与写操作账号 {} 不一致",
                item.account_id, op.account_id
            )));
        }
        let mut conn = self.connection()?;
        // BEGIN IMMEDIATE：投影写入与 outbox 入队必须一起提交或一起回滚，
        // 任何一步失败都不会留下“幽灵条目”或永远发不出去的操作。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        upsert_agenda_row(&tx, item)?;
        insert_pending_row(&tx, op, false)?;
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(())
    }
}

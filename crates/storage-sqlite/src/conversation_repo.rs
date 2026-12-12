//! `storage-sqlite` 子模块：conversation_repo

#[allow(unused_imports)]
use crate::convert::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::run_repo::*;
#[allow(unused_imports)]
use crate::sql::*;
#[allow(unused_imports)]
use crate::store::*;

impl ConversationRepository for SqliteStore {
    fn upsert_conversation(
        &mut self,
        account_id: AccountId,
        view: &ConversationView,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        write_conversation_row(&conn, account_id, view)
    }

    fn get_conversation(
        &self,
        account_id: AccountId,
        id: ConversationId,
    ) -> Result<Option<ConversationView>, StorageError> {
        let conn = self.connection()?;
        read_conversation(&conn, account_id, id)
    }

    fn list_conversations(
        &self,
        account_id: AccountId,
        limit: usize,
    ) -> Result<Vec<ConversationView>, StorageError> {
        // 读路径宽松：0 用默认页大小，超上限截断（见 trait 文档）。
        let limit = page_limit(
            limit,
            CONVERSATION_PAGE_DEFAULT_LIMIT,
            CONVERSATION_PAGE_MAX_LIMIT,
        )?;
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_CONVERSATIONS)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(
                params![account_id.to_string(), limit],
                ConversationRow::read,
            )
            .map_err(|err| map_sqlite_error(&err))?;
        let mut views = rows
            .map(|row| {
                let row = row.map_err(|err| map_sqlite_error(&err))?;
                row.into_view()
            })
            .collect::<Result<Vec<ConversationView>, StorageError>>()?;
        // SQL 按 `updated_at` 倒序取“最近 `limit` 条”（截断时丢掉的必须是老会话，
        // 见 `SELECT_CONVERSATIONS`），对外契约仍是升序，因此翻回来。
        views.reverse();
        Ok(views)
    }
}

/// `conversations` 表的一行原始列。
///
/// 与 [`RunRow`] 同理：文本列先取出再解析 ID，解析失败按 `Corrupt` 报错，避免把
/// “本地数据坏了”伪装成后端故障。
pub(crate) struct ConversationRow {
    conversation_id: String,
    title: Option<String>,
    created_at: i64,
    updated_at: i64,
}

impl ConversationRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            conversation_id: row.get(0)?,
            title: row.get(1)?,
            created_at: row.get(2)?,
            updated_at: row.get(3)?,
        })
    }

    fn into_view(self) -> Result<ConversationView, StorageError> {
        Ok(ConversationView {
            conversation_id: ConversationId::parse(&self.conversation_id).map_err(|err| {
                StorageError::Corrupt(format!("conversations.conversation_id 非法：{err}"))
            })?,
            title: self.title,
            created_at: Timestamp::from_millis(self.created_at),
            updated_at: Timestamp::from_millis(self.updated_at),
        })
    }
}

pub(crate) fn read_conversation(
    conn: &Connection,
    account_id: AccountId,
    id: ConversationId,
) -> Result<Option<ConversationView>, StorageError> {
    let row: Option<ConversationRow> = conn
        .query_row(
            SELECT_CONVERSATION,
            params![account_id.to_string(), id.to_string()],
            ConversationRow::read,
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    row.map(ConversationRow::into_view).transpose()
}

pub(crate) fn write_conversation_row(
    conn: &Connection,
    account_id: AccountId,
    view: &ConversationView,
) -> Result<(), StorageError> {
    validate_conversation_title(view.title.as_deref())?;
    conn.execute(
        UPSERT_CONVERSATION,
        params![
            account_id.to_string(),
            view.conversation_id.to_string(),
            view.title,
            view.created_at.as_millis(),
            view.updated_at.as_millis(),
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 校验标题长度。
///
/// 用 `chars().count()` 而不是 `len()`：标题是给人看的文本，120 个汉字与 120 个字母
/// 占的列宽相近，但字节数差三倍。超长按 [`StorageError::Corrupt`] 拒绝而不是截断——
/// 静默截断会让用户以为改标题没保存，而重试同样会失败，属于必须由调用方修正的输入。
pub(crate) fn validate_conversation_title(title: Option<&str>) -> Result<(), StorageError> {
    let Some(title) = title else {
        return Ok(());
    };
    let len = title.chars().count();
    if len > CONVERSATION_TITLE_MAX_LEN {
        return Err(StorageError::Corrupt(format!(
            "会话标题超过 {CONVERSATION_TITLE_MAX_LEN} 个字符（实际 {len} 个）"
        )));
    }
    Ok(())
}

//! `storage-sqlite` 子模块：convert

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::sql::*;

/// 默认页大小：列表类查询在没有显式 `limit` 时的上限。
///
/// 取 200 的理由：一次列表刷新把人眼可见的一屏装完即可，超过这个量说明调用方
/// 应该分页而不是继续放大单次查询——放大只会把「加载全部」换个名字。
pub(crate) const TASK_PAGE_DEFAULT_LIMIT: usize = 200;

/// 单次任务列表查询的硬上限，防止调用方传一个巨大的 `limit` 把全表拉进内存。
pub(crate) const TASK_PAGE_MAX_LIMIT: usize = 1_000;

/// 默认页大小（会话列表）。
pub(crate) const CONVERSATION_PAGE_DEFAULT_LIMIT: usize = 200;

/// 单次会话列表查询的硬上限。
pub(crate) const CONVERSATION_PAGE_MAX_LIMIT: usize = 1_000;

/// 把调用方给的 `limit` 规整成可执行的页大小。
///
/// 读路径宽松：`0` 用默认值、超过上限截断，都不报错（只有写路径才需要严格校验参数）。
/// 唯一可能失败的是 `usize` 超出 SQLite 的 `i64` 绑定范围——那说明调用方传了
/// `usize::MAX` 之类的值，按序列化错误上报即可，没必要为它改变读路径的宽松语义。
pub(crate) fn page_limit(limit: usize, default: usize, max: usize) -> Result<i64, StorageError> {
    let effective = if limit == 0 { default } else { limit.min(max) };
    i64::try_from(effective)
        .map_err(|_| StorageError::Serialization("分页大小超出 i64 范围".to_owned()))
}

pub(crate) fn parse_task_doc(doc: &str) -> Result<Task, StorageError> {
    serde_json::from_str(doc)
        .map_err(|err| StorageError::Corrupt(format!("tasks.doc 不是合法任务：{err}")))
}

/// 领域校验失败（标题为空、区间非法、时间下溢等）说明调用方送来了一份无法投影/落库的
/// 任务。存储层没有独立的“输入非法”分区，按“实体无法变成可存储形状”归到
/// [`StorageError::Serialization`]：重试无用，必须由调用方修正输入。
pub(crate) fn map_task_error(err: &DomainError) -> StorageError {
    StorageError::Serialization(format!("任务无法投影为日程：{err}"))
}

/// 解析事件载荷里的日程实体 ID。
///
/// `AgendaItem` 的 serde 形状把 `EntityId` 序列化成裸 UUID（domain 是 `#[serde(transparent)]`
/// 包装），而日志与协议示例使用带 `ent_` 前缀的文本。两种表示都接受，避免删除事件因
/// 表示差异永久卡住 cursor；两种都解析失败才视为载荷错误。
pub(crate) fn parse_entity_id(raw: &str) -> Result<EntityId, StorageError> {
    EntityId::parse(raw)
        .or_else(|_| EntityId::parse(&format!("{}{raw}", EntityId::PREFIX)))
        .map_err(|err| StorageError::Serialization(format!("日程 id 非法：{err}")))
}

/// 解析载荷里的 Run ID。
///
/// `RunId` 的 serde 形状是裸 UUID（domain 用 `#[serde(transparent)]`），协议示例与日志
/// 则使用带 `run_` 前缀的文本。两种表示都接受：只认一种会让“换了个生产者”变成
/// 整条流永久卡死（Unsupported 不推进 cursor）。与 `parse_entity_id` 同一取舍。
pub(crate) fn parse_run_id(raw: &str) -> Result<RunId, StorageError> {
    RunId::parse(raw)
        .or_else(|_| RunId::parse(&format!("{}{raw}", RunId::PREFIX)))
        .map_err(|err| StorageError::Serialization(format!("run 事件载荷 run_id 非法：{err}")))
}

pub(crate) fn parse_conversation_id(raw: &str) -> Result<ConversationId, StorageError> {
    ConversationId::parse(raw)
        .or_else(|_| ConversationId::parse(&format!("{}{raw}", ConversationId::PREFIX)))
        .map_err(|err| {
            StorageError::Serialization(format!("run 事件载荷 conversation_id 非法：{err}"))
        })
}

// ---------- 会话与消息：投影读写与 message.created ----------

/// 解析 `message.created` 载荷里的会话 ID。
///
/// 与 [`parse_run_id`] 同一取舍：带 `conv_` 前缀与裸 UUID 两种表示都接受，只认一种会让
/// “换了个生产者”变成整条流永久卡死（Unsupported 不推进 cursor）。
pub(crate) fn parse_message_conversation_id(raw: &str) -> Result<ConversationId, StorageError> {
    ConversationId::parse(raw)
        .or_else(|_| ConversationId::parse(&format!("{}{raw}", ConversationId::PREFIX)))
        .map_err(|err| {
            StorageError::Unsupported(format!("message.created 载荷 conversation_id 非法：{err}"))
        })
}

/// 解析 `message.created` 载荷里的消息 ID，带前缀与裸 UUID 都接受。
pub(crate) fn parse_message_id(raw: &str) -> Result<MessageId, StorageError> {
    MessageId::parse(raw)
        .or_else(|_| MessageId::parse(&format!("{}{raw}", MessageId::PREFIX)))
        .map_err(|err| {
            StorageError::Unsupported(format!("message.created 载荷 message_id 非法：{err}"))
        })
}

pub(crate) fn parse_agenda_doc(doc: &str) -> Result<AgendaItem, StorageError> {
    serde_json::from_str(doc)
        .map_err(|err| StorageError::Corrupt(format!("agenda_items.doc 不是合法投影：{err}")))
}

pub(crate) fn pending_state_text(state: PendingOpState) -> &'static str {
    match state {
        PendingOpState::Pending => "pending",
        PendingOpState::Sending => "sending",
        PendingOpState::Accepted => "accepted",
        PendingOpState::Rejected => "rejected",
    }
}

pub(crate) fn parse_pending_state(raw: &str) -> Result<PendingOpState, StorageError> {
    match raw {
        "pending" => Ok(PendingOpState::Pending),
        "sending" => Ok(PendingOpState::Sending),
        "accepted" => Ok(PendingOpState::Accepted),
        "rejected" => Ok(PendingOpState::Rejected),
        other => Err(StorageError::Corrupt(format!(
            "pending_ops.state 非法：{other}"
        ))),
    }
}

pub(crate) fn agenda_status_text(status: AgendaStatus) -> &'static str {
    match status {
        AgendaStatus::Proposed => "proposed",
        AgendaStatus::Confirmed => "confirmed",
        AgendaStatus::InProgress => "in_progress",
        AgendaStatus::Completed => "completed",
        AgendaStatus::Cancelled => "cancelled",
    }
}

pub(crate) fn parse_account_id(raw: &str) -> Result<AccountId, StorageError> {
    AccountId::parse(raw).map_err(|err| StorageError::Corrupt(format!("account_id 非法：{err}")))
}

pub(crate) fn parse_op_id(raw: &str) -> Result<OpId, StorageError> {
    OpId::parse(raw).map_err(|err| StorageError::Corrupt(format!("op_id 非法：{err}")))
}

pub(crate) fn parse_stream_id(raw: &str) -> Result<StreamId, StorageError> {
    StreamId::parse(raw).map_err(|err| StorageError::Corrupt(format!("stream_id 非法：{err}")))
}

pub(crate) fn user_version(conn: &Connection) -> Result<u32, StorageError> {
    let raw: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|err| map_sqlite_error(&err))?;
    u32::try_from(raw)
        .map_err(|_| StorageError::Corrupt(format!("PRAGMA user_version 非法：{raw}")))
}

pub(crate) fn is_unique_violation(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(code, _)
            if code.code == rusqlite::ErrorCode::ConstraintViolation
                && matches!(
                    code.extended_code,
                    SQLITE_CONSTRAINT_PRIMARYKEY | SQLITE_CONSTRAINT_UNIQUE
                )
    )
}

pub(crate) fn map_sqlite_error(err: &rusqlite::Error) -> StorageError {
    match err {
        rusqlite::Error::SqliteFailure(code, _) => match code.code {
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                StorageError::Unavailable(format!("SQLite 繁忙：{err}"))
            }
            rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase => {
                StorageError::Corrupt(format!("SQLite 数据文件损坏：{err}"))
            }
            _ => StorageError::Backend(format!("SQLite 错误：{err}")),
        },
        _ => StorageError::Backend(format!("SQLite 错误：{err}")),
    }
}

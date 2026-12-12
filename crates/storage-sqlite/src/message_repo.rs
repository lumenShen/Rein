//! `storage-sqlite` 子模块：message_repo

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

impl MessageRepository for SqliteStore {
    fn append_message(
        &mut self,
        account_id: AccountId,
        view: &MessageView,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        write_message_row(&conn, account_id, view)
    }

    fn append_message_with_pending(
        &mut self,
        account_id: AccountId,
        view: &MessageView,
        op: &PendingOp,
    ) -> Result<(), StorageError> {
        // 先在所有写入之前把请求形状固定下来：非法组合不得留下半条消息。
        if op.account_id != account_id {
            return Err(StorageError::Conflict(
                "outbox 记录的账号与消息账号不一致".to_owned(),
            ));
        }
        if op.stream_id != StreamId::conversation(view.conversation_id) {
            return Err(StorageError::Conflict(
                "outbox 记录的目标流不是该会话的消息流".to_owned(),
            ));
        }
        if op.kind != "message.created" {
            return Err(StorageError::Conflict(format!(
                "outbox 记录的事件种类必须是 message.created，实际是 {}",
                op.kind
            )));
        }
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|err| map_sqlite_error(&err))?;
        // 会话行必须与消息同事务出现，否则「新建会话 -> 发第一条消息」期间
        // list_conversations 里看不到这个会话，直到服务端事件回环才补上——
        // 用户会看到自己刚建的会话从侧边栏消失。
        // 用 TOUCH 变体：只推进 updated_at，不覆盖已有标题与 created_at。
        let touched_at = view.created_at.as_millis();
        tx.execute(
            UPSERT_CONVERSATION_TOUCH,
            params![
                account_id.to_string(),
                view.conversation_id.to_string(),
                touched_at
            ],
        )
        .map_err(|err| map_sqlite_error(&err))?;
        write_message_row(&tx, account_id, view)?;
        insert_pending_row(&tx, op, true)?;
        tx.commit().map_err(|err| map_sqlite_error(&err))
    }

    fn get_message(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        id: MessageId,
    ) -> Result<Option<MessageView>, StorageError> {
        let conn = self.connection()?;
        read_message(&conn, account_id, conversation_id, id)
    }

    fn list_messages(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        after_seq_exclusive: u64,
        limit: usize,
    ) -> Result<Vec<MessageView>, StorageError> {
        // 读路径宽松：0 直接返回空，超出上限截断（见 trait 文档里的取舍说明）。
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit = i64::try_from(limit.min(MESSAGE_PAGE_MAX_LIMIT))
            .map_err(|_| StorageError::Serialization("分页上限超出 i64 范围".to_owned()))?;
        // `after_seq_exclusive` 超过 i64 时不可能有更大的 `seq`，用 `i64::MAX` 表示“全部
        // 都比它小”：这比报错更符合读路径语义（用户看到的是空页，而不是会话打不开）。
        let after_seq = i64::try_from(after_seq_exclusive).map_or(i64::MAX, |value| value);
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_MESSAGES_AFTER)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(
                params![
                    account_id.to_string(),
                    conversation_id.to_string(),
                    after_seq,
                    limit
                ],
                MessageRow::read,
            )
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let row = row.map_err(|err| map_sqlite_error(&err))?;
            row.into_view()
        })
        .collect()
    }

    fn count_unconfirmed(&self, account_id: AccountId) -> Result<usize, StorageError> {
        let conn = self.connection()?;
        // 只按 `account_id` 过滤：现有索引 `(account_id, conversation_id, seq)` 的前缀
        // 足以把它收缩到该账号的消息行。未确认消息通常只有个位数，
        // 为它单独建索引会让每次写入多维护一棵 B 树，不划算。
        let count: i64 = conn
            .query_row(
                SELECT_UNCONFIRMED_COUNT,
                params![account_id.to_string()],
                |row| row.get(0),
            )
            .map_err(|err| map_sqlite_error(&err))?;
        usize::try_from(count).map_err(|_| StorageError::Corrupt("未确认消息计数为负".to_owned()))
    }

    fn list_unconfirmed(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        limit: usize,
    ) -> Result<Vec<MessageView>, StorageError> {
        // 与 `list_messages` 同一套读路径宽松规则：0 表示“只探测有没有”，返回空。
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit = i64::try_from(limit.min(MESSAGE_PAGE_MAX_LIMIT))
            .map_err(|_| StorageError::Serialization("分页上限超出 i64 范围".to_owned()))?;
        let conn = self.connection()?;
        let mut statement = conn
            .prepare(SELECT_UNCONFIRMED_MESSAGES)
            .map_err(|err| map_sqlite_error(&err))?;
        let rows = statement
            .query_map(
                params![account_id.to_string(), conversation_id.to_string(), limit],
                MessageRow::read,
            )
            .map_err(|err| map_sqlite_error(&err))?;
        rows.map(|row| {
            let row = row.map_err(|err| map_sqlite_error(&err))?;
            row.into_view()
        })
        .collect()
    }
}

/// `messages` 表的一行原始列。
pub(crate) struct MessageRow {
    message_id: String,
    conversation_id: String,
    role: String,
    text: String,
    created_at: i64,
    seq: i64,
}

impl MessageRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            message_id: row.get(0)?,
            conversation_id: row.get(1)?,
            role: row.get(2)?,
            text: row.get(3)?,
            created_at: row.get(4)?,
            seq: row.get(5)?,
        })
    }

    fn into_view(self) -> Result<MessageView, StorageError> {
        Ok(MessageView {
            message_id: MessageId::parse(&self.message_id)
                .map_err(|err| StorageError::Corrupt(format!("messages.message_id 非法：{err}")))?,
            conversation_id: ConversationId::parse(&self.conversation_id).map_err(|err| {
                StorageError::Corrupt(format!("messages.conversation_id 非法：{err}"))
            })?,
            // 未知角色在读取时就报 Corrupt，而不是在渲染时当成 user：错角色会污染
            // AI 上下文，宁可让这一页读不出来也不能悄悄换位。
            role: MessageRole::parse(&self.role)?,
            text: self.text,
            created_at: Timestamp::from_millis(self.created_at),
            seq: u64::try_from(self.seq)
                .map_err(|_| StorageError::Corrupt(format!("messages.seq 非法：{}", self.seq)))?,
        })
    }
}

pub(crate) fn read_message(
    conn: &Connection,
    account_id: AccountId,
    conversation_id: ConversationId,
    id: MessageId,
) -> Result<Option<MessageView>, StorageError> {
    let row: Option<MessageRow> = conn
        .query_row(
            SELECT_MESSAGE,
            params![
                account_id.to_string(),
                conversation_id.to_string(),
                id.to_string()
            ],
            MessageRow::read,
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;
    row.map(MessageRow::into_view).transpose()
}

/// 消息行覆盖写。
///
/// 调用方必须已经开启事务（事件投影路径）：消息行、会话行、`applied_ops` 与 cursor 要
/// 一起提交，否则会出现“消息写了但 cursor 没走”的撕裂状态。
pub(crate) fn write_message_row(
    conn: &Connection,
    account_id: AccountId,
    view: &MessageView,
) -> Result<(), StorageError> {
    let seq = i64::try_from(view.seq)
        .map_err(|_| StorageError::Serialization("messages.seq 超出 i64 范围".to_owned()))?;
    conn.execute(
        UPSERT_MESSAGE,
        params![
            account_id.to_string(),
            view.conversation_id.to_string(),
            view.message_id.to_string(),
            view.role.as_str(),
            view.text,
            view.created_at.as_millis(),
            seq,
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;
    Ok(())
}

/// 投影 `message.created`：写入消息行，并保证会话行存在。
///
/// # 为什么会话行必须和消息行同事务写
///
/// 会话列表的数据源就是 `conversations`。只写消息不写会话时，B 打开会话列表看不到
/// 这个会话，消息成了“有内容却打不开”的孤儿；而且“这条 `conv:` 流属于哪个账号”也就
/// 只剩流名可以猜，本地再也无法判断这些消息是否该归本账号。反过来，若允许“先写消息、
/// 稍后补会话”，中间任何一次崩溃都会留下上述撕裂状态，因此两者必须在同一个事务里
/// 提交——本函数由 `apply_event` 在同一 `Transaction` 内调用，天然满足。
///
/// # 载荷校验
///
/// 缺少字段、类型不符或 `role` 取值未知，一律返回 [`StorageError::Unsupported`]：
/// 这是“本端无法理解的事件”，按规范 4.2 必须显式失败、事务回滚、cursor 不动，绝不
/// 半懂半猜地写入。`conversation_id` 与流后缀不一致时同理：把一条属于 B 会话的消息写进
/// A 的会话，两个会话的历史都会被污染，且无法事后区分。
///
/// 载荷显式声明的 `account_id` 与事件账号不一致时返回 [`StorageError::Conflict`]：
/// 这不是“不认识的事件”，而是“投错了账号”，属于契约冲突。
pub(crate) fn apply_message_created(
    tx: &Transaction<'_>,
    account_id: AccountId,
    stream_id: &StreamId,
    seq: u64,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let conversation_id =
        parse_message_conversation_id(message_payload_str(payload, "conversation_id")?)?;
    let expected_stream = StreamId::conversation(conversation_id);
    if *stream_id != expected_stream {
        return Err(StorageError::Unsupported(format!(
            "message.created 事件流 {stream_id} 与载荷 conversation_id {conversation_id} 不一致（应为 {expected_stream}）"
        )));
    }

    let raw_role = message_payload_str(payload, "role")?;
    let role = MessageRole::parse(raw_role).map_err(|err| {
        // `MessageRole::parse` 用 Corrupt 表达“库里出现了非法角色”，但这里是线上载荷，
        // 属于“本端不认识的事件”，按规范 4.2 必须映射成 Unsupported（不推进 cursor）。
        StorageError::Unsupported(format!("message.created 载荷 role 无法识别：{err}"))
    })?;

    let message_id = parse_message_id(message_payload_str(payload, "message_id")?)?;
    // 允许空文本：占位消息、被清空的消息都可能没有正文，缺字段才是错误。
    let text = message_payload_str(payload, "text")?;
    let created_at = payload
        .get("created_at")
        .and_then(serde_json::Value::as_i64)
        .ok_or_else(|| {
            StorageError::Unsupported(
                "message.created 载荷缺少整数 created_at（UTC 毫秒）".to_owned(),
            )
        })?;

    // 防串号：载荷显式声明账号时必须与事件账号一致。消息是“写进别人会话”的最短路径，
    // 这一层校验不能省（服务端的归属校验是权威，本地这层是纵深防御）。
    if let Some(raw) = payload
        .get("account_id")
        .and_then(serde_json::Value::as_str)
    {
        let declared = AccountId::parse(raw).map_err(|err| {
            StorageError::Unsupported(format!("message.created 载荷 account_id 非法：{err}"))
        })?;
        if declared != account_id {
            return Err(StorageError::Conflict(format!(
                "事件账号 {account_id} 与消息载荷账号 {declared} 不一致"
            )));
        }
    }

    tx.execute(
        UPSERT_CONVERSATION_TOUCH,
        params![
            account_id.to_string(),
            conversation_id.to_string(),
            created_at
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;

    write_message_row(
        tx,
        account_id,
        &MessageView {
            message_id,
            conversation_id,
            role,
            text: text.to_owned(),
            created_at: Timestamp::from_millis(created_at),
            // `seq` 直接取事件序号：同一会话的消息由同一条流定序，这条值就是分页锚点，
            // 重放同一事件时按它覆盖写，结果与首次应用完全一致。
            seq,
        },
    )
}

/// 读取 `message.created` 载荷里的字符串字段。
///
/// 缺失或类型不符返回 [`StorageError::Unsupported`]：这是“本端无法理解的事件”，
/// 与 `run` 路径用 `Serialization` 的差别是刻意保留的——`run.*` 的既有行为已被测试
/// 固定，消息投影按本轮规格统一用 `Unsupported`。
pub(crate) fn message_payload_str<'a>(
    payload: &'a serde_json::Value,
    field: &str,
) -> Result<&'a str, StorageError> {
    payload
        .get(field)
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| StorageError::Unsupported(format!("message.created 载荷缺少字符串 {field}")))
}

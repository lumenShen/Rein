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

    fn get_message_content(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        message_id: MessageId,
    ) -> Result<Option<MessageContent>, StorageError> {
        let conn = self.connection()?;
        read_message_content(&conn, account_id, conversation_id, message_id)
    }

    fn put_message_content(
        &mut self,
        account_id: AccountId,
        conversation_id: ConversationId,
        message_id: MessageId,
        content: &MessageContent,
    ) -> Result<bool, StorageError> {
        // 内容与检索投影必须在**同一事务**里写：先写 parts 后写 search_text 的间隙
        // 崩溃，会留下"消息在、搜不到"的状态，而且没有任何地方能发现它。
        let mut conn = self.connection()?;
        let tx = conn
            .transaction()
            .map_err(|err| map_sqlite_error(&err))?;
        let updated = write_message_content(&tx, account_id, conversation_id, message_id, content)?;
        tx.commit().map_err(|err| map_sqlite_error(&err))?;
        Ok(updated)
    }

    fn search_messages(
        &self,
        account_id: AccountId,
        query: &str,
        conversation_id: Option<ConversationId>,
        limit: usize,
    ) -> Result<Vec<MessageSearchHit>, StorageError> {
        let conn = self.connection()?;
        search_message_rows(&conn, account_id, query, conversation_id, limit)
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

/// 读取一条消息的结构化内容。
///
/// # 老消息的兼容
///
/// v9 之前写入的行 `parts` 为 `NULL`。这里用 `text` 合成单段 `Text`，而不是返回空 `parts`：
/// 空 `parts` 会让前端把一条正常的历史消息渲染成空白气泡，用户会以为聊天记录丢了。
pub(crate) fn read_message_content(
    conn: &Connection,
    account_id: AccountId,
    conversation_id: ConversationId,
    id: MessageId,
) -> Result<Option<MessageContent>, StorageError> {
    let row: Option<(Option<String>, String, Option<String>, String)> = conn
        .query_row(
            SELECT_MESSAGE_CONTENT,
            params![
                account_id.to_string(),
                conversation_id.to_string(),
                id.to_string()
            ],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                ))
            },
        )
        .optional()
        .map_err(|err| map_sqlite_error(&err))?;

    let Some((parts_json, state, run_id, text)) = row else {
        return Ok(None);
    };

    let state = MessageState::parse(&state)
        // 库里出现未知状态说明本地库被写坏或版本不匹配：报 Corrupt 让上层暴露出来，
        // 而不是猜一个默认值把一条坏消息渲染成"正常但永远转圈"。
        .map_err(|err| StorageError::Corrupt(format!("messages.state 非法：{err}")))?;
    let run_id = match run_id {
        Some(raw) => Some(RunId::parse(&raw).map_err(|err| {
            StorageError::Corrupt(format!("messages.run_id 非法：{err}"))
        })?),
        None => None,
    };

    let parts = match parts_json {
        Some(json) => serde_json::from_str::<Vec<MessagePart>>(&json).map_err(|err| {
            // 坏 JSON 必须报错：静默返回空内容会让消息"变空白"，比读不出来更难查。
            StorageError::Corrupt(format!("messages.parts 不是合法的 parts 数组：{err}"))
        })?,
        None => vec![MessagePart::Text {
            text: text.clone(),
            format: TextFormat::Plain,
        }],
    };

    Ok(Some(MessageContent {
        parts,
        state,
        run_id,
    }))
}

/// 写入结构化内容，并同步刷新可检索投影。
///
/// # 为什么 `search_text` 在这里算而不是交给触发器
///
/// 触发器只能拼 SQL 能表达的东西；"步骤/卡片/附件各自怎么投影"是业务规则
/// （`rein_domain::message::search_projection`），放在 Rust 侧才能被单测钉住。
/// 索引本身仍由 v10 的触发器维护，保证"写入即索引"。
pub(crate) fn write_message_content(
    conn: &Connection,
    account_id: AccountId,
    conversation_id: ConversationId,
    id: MessageId,
    content: &MessageContent,
) -> Result<bool, StorageError> {
    let parts_json = serde_json::to_string(&content.parts)
        .map_err(|err| StorageError::Serialization(format!("parts 序列化失败：{err}")))?;
    let search_text = search_projection(&content.parts);
    let run_id = content.run_id.map(|id| id.to_string());

    conn.execute(
        UPDATE_MESSAGE_CONTENT,
        params![
            account_id.to_string(),
            conversation_id.to_string(),
            id.to_string(),
            parts_json,
            content.state.as_str(),
            run_id,
            search_text,
        ],
    )
    .map_err(|err| map_sqlite_error(&err))?;

    Ok(conn.changes() > 0)
}


/// 全文搜索。
///
/// # 为什么有两条路径
///
/// v10 的索引用 FTS5 `trigram` 分词器，它**只匹配 ≥3 个字符**的查询：两字中文
/// （「课表」「日程」）在 trigram 下标里根本不存在，`MATCH` 永远返回 0 条。
/// 这不是"要不要优化"，而是"能不能用"——中文查询大量是两个字，所以两字必须走
/// `LIKE`：慢，但结果是对的。
///
/// 两条路径的共同点：账号过滤写在 SQL 里（不靠调用方），搜索的是 `search_text`
/// （正文 + 步骤 + 卡片 + 附件），审批内容不在里面。
pub(crate) fn search_message_rows(
    conn: &Connection,
    account_id: AccountId,
    query: &str,
    conversation_id: Option<ConversationId>,
    limit: usize,
) -> Result<Vec<MessageSearchHit>, StorageError> {
    let trimmed = query.trim();
    if trimmed.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let limit = i64::try_from(limit.min(MESSAGE_PAGE_MAX_LIMIT))
        .map_err(|_| StorageError::Serialization("搜索条数超出 i64 范围".to_owned()))?;

    if trimmed.chars().count() < 3 {
        return search_like(conn, account_id, trimmed, conversation_id, limit);
    }
    search_fts(conn, account_id, trimmed, conversation_id, limit)
}

/// FTS5 路径（≥3 字符）。
fn search_fts(
    conn: &Connection,
    account_id: AccountId,
    query: &str,
    conversation_id: Option<ConversationId>,
    limit: i64,
) -> Result<Vec<MessageSearchHit>, StorageError> {
    // 用户输入里的双引号会破坏 MATCH 语法；整体包成短语并把内部引号成对转义，
    // 让"输入什么就搜什么"成立，而不是要求用户先学会 FTS5 语法。
    let quoted = query.replace('"', "\"\"");
    let pattern = format!("\"{quoted}\"");

    let mut sql = String::from(
        "SELECT m.message_id, m.conversation_id, snippet(messages_fts, 0, '[', ']', '…', 12) \
         FROM messages_fts \
         JOIN messages m ON m.rowid = messages_fts.rowid \
         WHERE messages_fts MATCH ?1 AND m.account_id = ?2 \
           AND (?3 IS NULL OR m.conversation_id = ?3)          ORDER BY m.created_at DESC, m.seq DESC LIMIT ?4",
    );

    // 会话过滤用 `?3 IS NULL OR ...` 而不是拼接 SQL：占位符个数固定，
    // 两条分支就不会再出现"绑了 3 个参数却写了 4 个 ?"这种只在某一支触发的问题。
    let scope = conversation_id.map(|conversation| conversation.to_string());
    let mut statement = conn.prepare(&sql).map_err(|err| map_sqlite_error(&err))?;
    let rows = statement
        .query_map(
            params![pattern, account_id.to_string(), scope, limit],
            SearchRow::read,
        )
        .map_err(|err| map_sqlite_error(&err))?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(|err| map_sqlite_error(&err))?;

    rows.into_iter().map(SearchRow::into_hit).collect()
}

/// 子串路径（<3 字符）。
fn search_like(
    conn: &Connection,
    account_id: AccountId,
    query: &str,
    conversation_id: Option<ConversationId>,
    limit: i64,
) -> Result<Vec<MessageSearchHit>, StorageError> {
    // LIKE 的元字符必须转义：否则用户搜「100%」会命中全部消息。
    let escaped = query
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");;
    let pattern = format!("%{escaped}%");

    let mut sql = String::from(
        "SELECT message_id, conversation_id, substr(search_text, 1, 120) \
         FROM messages \
         WHERE account_id = ?1 AND search_text LIKE ?2 ESCAPE '\\' \
           AND (?3 IS NULL OR conversation_id = ?3)
         ORDER BY created_at DESC, seq DESC LIMIT ?4",
    );

    // 会话过滤用 `?3 IS NULL OR ...`：占位符个数固定，就不会再出现"绑 3 个参数却写 4 个 ?"。
    let scope = conversation_id.map(|conversation| conversation.to_string());
    let mut statement = conn.prepare(&sql).map_err(|err| map_sqlite_error(&err))?;
    let rows = statement
        .query_map(
            params![account_id.to_string(), pattern, scope, limit],
            SearchRow::read,
        )
        .map_err(|err| map_sqlite_error(&err))?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(|err| map_sqlite_error(&err))?;

    rows.into_iter().map(SearchRow::into_hit).collect()
}

/// 搜索结果的一行原始列。
struct SearchRow {
    message_id: String,
    conversation_id: String,
    snippet: String,
}

impl SearchRow {
    fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            message_id: row.get(0)?,
            conversation_id: row.get(1)?,
            snippet: row.get(2)?,
        })
    }

    fn into_hit(self) -> Result<MessageSearchHit, StorageError> {
        Ok(MessageSearchHit {
            message_id: MessageId::parse(&self.message_id).map_err(|err| {
                StorageError::Corrupt(format!("messages.message_id 非法：{err}"))
            })?,
            conversation_id: ConversationId::parse(&self.conversation_id).map_err(|err| {
                StorageError::Corrupt(format!("messages.conversation_id 非法：{err}"))
            })?,
            snippet: self.snippet,
        })
    }
}

/// 投影 `message.committed`：补齐消息的结构化内容（`parts`/`state`/`run_id`）与检索投影。
///
/// # 为什么不新建消息行
///
/// `message.committed` 发生在一轮生成结束时，而这一轮的消息行必须已经由
/// `message.created` 写过（它带着 `seq`）。这里若"找不到就补插一行"，会造出一条
/// 没有 `seq` 的消息：分页按 `seq` 走，它会永远排在最后，未确认消息的统计也会被污染。
/// 因此找不到行时返回 [`StorageError::Unsupported`]——这是"本地状态与事件流不一致"，
/// 必须显式失败、保持 cursor 不动，而不是猜着补。
///
/// # 载荷校验
///
/// 与 `message.created` 同规则：`conversation_id` 必须与流后缀一致，`parts` 必须是非空数组，
/// 否则整条事件视为"本端不认识"，事务回滚、cursor 不推进。
pub(crate) fn apply_message_committed(
    tx: &Transaction<'_>,
    account_id: AccountId,
    stream_id: &StreamId,
    payload: &serde_json::Value,
) -> Result<(), StorageError> {
    let conversation_id =
        parse_message_conversation_id(message_payload_str(payload, "conversation_id")?)?;
    let expected_stream = StreamId::conversation(conversation_id);
    if *stream_id != expected_stream {
        return Err(StorageError::Unsupported(format!(
            "message.committed 事件流 {stream_id} 与载荷 conversation_id {conversation_id} 不一致（应为 {expected_stream}）"
        )));
    }

    let message_id = MessageId::parse(message_payload_str(payload, "message_id")?)
        .map_err(|err| StorageError::Unsupported(format!("message.committed 的 message_id 非法：{err}")))?;

    let raw_state = message_payload_str(payload, "state")?;
    let state = MessageState::parse(raw_state).map_err(|err| {
        StorageError::Unsupported(format!("message.committed 的 state 非法：{err}"))
    })?;

    let run_id = match payload.get("run_id") {
        Some(serde_json::Value::String(raw)) if !raw.trim().is_empty() => Some(
            RunId::parse(raw)
                .map_err(|err| StorageError::Unsupported(format!("message.committed 的 run_id 非法：{err}")))?,
        ),
        _ => None,
    };

    let parts_value = payload
        .get("parts")
        .ok_or_else(|| StorageError::Unsupported("message.committed 缺少 parts".to_owned()))?;
    let parts: Vec<MessagePart> = serde_json::from_value(parts_value.clone()).map_err(|err| {
        StorageError::Unsupported(format!("message.committed 的 parts 不是合法的 parts 数组：{err}"))
    })?;
    if parts.is_empty() {
        return Err(StorageError::Unsupported(
            "message.committed 的 parts 不能为空".to_owned(),
        ));
    }

    let content = MessageContent {
        parts,
        state,
        run_id,
    };
    let updated = write_message_content(tx, account_id, conversation_id, message_id, &content)?;
    if !updated {
        return Err(StorageError::Unsupported(format!(
            "message.committed 找不到消息 {message_id}（{conversation_id}），说明 message.created 尚未落库"
        )));
    }
    Ok(())
}

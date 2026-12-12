//! `server-store` 的 `impl ServerStore` 片段：store_conversations

use crate::account_delete::*;
use crate::error::*;
use crate::imports::*;
use crate::rows::*;
use crate::store::*;
use crate::{codec, schema};

impl ServerStore {
    /// 登记会话归属（`conv:<conversation_id>` 流的权威所有者）。
    ///
    /// 语义与 `rein_server_sync` 的 `register_conversation` 一致：
    ///
    /// - 同一会话登记给**同一**账号是幂等成功——装配重试、服务重启后重放登记都会走到这里，
    ///   把它当错误会迫使调用方吞掉错误码；
    /// - 登记给**不同**账号返回 [`RegistrationError::OwnedByOther`] 且**不覆盖**原所有者：
    ///   归属变了意味着历史消息的读取方变了，那是数据迁移而不是注册；
    /// - 归属只能显式登记。`append` / `next_seq` / `replay` **不会**自动创建会话：
    ///   自动创建等于“谁先写谁拥有”，未登记的会话 ID 可被任意账号抢占，
    ///   这层校验就完全失效了。
    ///
    /// 读-判-写放在一个 `BEGIN IMMEDIATE` 事务里：两个进程同时登记同一个会话 ID 时，
    /// 后到者一定看到先到者写入的归属并报 `OwnedByOther`，不会两边都以为自己是所有者。
    ///
    /// # Errors
    ///
    /// 会话已归属其他账号时返回 [`RegistrationError::OwnedByOther`]；
    /// 存储故障时返回 [`RegistrationError::Store`]。
    pub fn register_conversation(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
    ) -> Result<(), RegistrationError> {
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let existing: Option<String> = tx
            .query_row(
                schema::SELECT_CONVERSATION_OWNER,
                params![conversation_id.to_string()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        if let Some(raw) = existing {
            let owner = codec::parse_account(&raw, "conversations.account_id")?;
            if owner == account_id {
                // 幂等成功；没有写入，事务随 drop 回滚（无副作用）。
                return Ok(());
            }
            return Err(RegistrationError::OwnedByOther { conversation_id });
        }
        tx.execute(
            schema::INSERT_CONVERSATION,
            params![
                conversation_id.to_string(),
                account_id.to_string(),
                Timestamp::system_now().as_millis()
            ],
        )
        .map_err(|error| map_sqlite_error(&error))?;
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(())
    }

    /// 已登记归属的会话数（观测与测试用）。
    ///
    /// 注意：这是 **v1 归属表** `conversations` 的行数，不是会话列表索引
    /// （`conversation_index`）的行数；两者由不同路径写入，数量可以不同
    /// （例如 v1 时代登记、之后从未发过消息的会话）。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn conversation_count(&self) -> Result<u64, StoreError> {
        let conn = self.connection()?;
        let count: i64 = conn
            .query_row(schema::COUNT_CONVERSATIONS, [], |row| row.get(0))
            .map_err(|error| map_sqlite_error(&error))?;
        count_to_u64(count, "conversations")
    }

    /// 写入会话列表索引（建会话或“消息已接受”）。
    ///
    /// 两种调用语义（由 `touch_only` 区分）：
    ///
    /// - `touch_only = false`（建会话）：插入或更新。`title` 为 `Some` 时写入，为 `None`
    ///   时**保留**已有标题——幂等重放与“先建后改名”都走这条，不能拿 `NULL` 把标题擦掉；
    /// - `touch_only = true`（发消息）：只推进 `updated_at`，**绝不**碰标题与 `created_at`。
    ///   索引行不存在时插入一行（`title = NULL`）：v1 时代登记过的会话没有索引行，
    ///   发消息是它们进入列表的唯一时机。
    ///
    /// `updated_at` 取**服务端写入顺序时间**：`max(at, 该账号当前最大 updated_at + 1)`。
    /// 没有这一步时，同一毫秒内“建会话 + 发消息”会让两个会话并列，侧栏顺序退化成按 ID
    /// 排序，用户看到“刚发过消息的会话没排到最前”。它只在同一毫秒内连续写入或时钟回拨时
    /// 生效，正常情况下 `at` 就是当前时刻。
    ///
    /// 这是**派生视图**写入：失败不应该被调用方当成“消息写入失败”（事件已经落库），
    /// 但必须如实返回错误，由调用方决定记录日志并继续。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn upsert_conversation(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
        title: Option<&str>,
        at: Timestamp,
        touch_only: bool,
    ) -> Result<(), StoreError> {
        // 读“账号当前最大值”与写入必须在同一个写事务里：两个并发写入若各自读到同一个
        // 旧最大值，就会拿到相同的 `updated_at`，排序又退化成按 ID。
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let floor: Option<i64> = tx
            .query_row(
                schema::SELECT_CONVERSATION_MAX_UPDATED,
                params![account_id.to_string()],
                |row| row.get(0),
            )
            .map_err(|error| map_sqlite_error(&error))?;
        let next = at.as_millis().max(floor.unwrap_or(0).saturating_add(1));
        if touch_only {
            tx.execute(
                schema::TOUCH_CONVERSATION_INDEX,
                params![account_id.to_string(), conversation_id.to_string(), next],
            )
            .map_err(|error| map_sqlite_error(&error))?;
        } else {
            tx.execute(
                schema::UPSERT_CONVERSATION_INDEX,
                params![
                    account_id.to_string(),
                    conversation_id.to_string(),
                    title,
                    at.as_millis(),
                    next
                ],
            )
            .map_err(|error| map_sqlite_error(&error))?;
        }
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(())
    }

    /// 该账号的会话列表，按 `updated_at` 倒序（最近活动在前）。
    ///
    /// `limit`：`0` 取 [`MAX_CONVERSATION_LIMIT`]，超限夹到上限（见
    /// [`clamp_conversation_limit`]）；默认值由**路由层**决定
    /// （[`DEFAULT_CONVERSATION_LIMIT`]）——存储层不区分“没给 limit”与“给了 0”，
    /// 那属于请求解析规则，不属于存储语义。
    ///
    /// # 为什么返回索引行而不是读 `conv:` 流
    ///
    /// 列表接口必须能在“一条消息都没有”时工作，而且不能为了列出 200 个会话去打开 200 条
    /// 流。索引行本身就是列表所需的最小事实；标题只有建会话时才写，读事件永远得不到它。
    ///
    /// # Errors
    ///
    /// 存储故障，或索引里的 `conversation_id` / 时间戳无法解码（[`StoreError::Corrupt`]）时
    /// 返回错误。
    pub fn list_conversations(
        &self,
        account_id: AccountId,
        limit: usize,
    ) -> Result<Vec<ConversationRow>, StoreError> {
        let limit = clamp_conversation_limit(limit);
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let conn = self.connection()?;
        let mut stmt = conn
            .prepare(schema::SELECT_CONVERSATIONS)
            .map_err(|error| map_sqlite_error(&error))?;
        let rows = stmt
            .query_map(params![account_id.to_string(), limit_i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(|error| map_sqlite_error(&error))?;
        let mut collected = Vec::new();
        for row in rows {
            collected.push(row.map_err(|error| map_sqlite_error(&error))?);
        }
        drop(stmt);
        drop(conn);

        let mut conversations = Vec::with_capacity(collected.len());
        for (raw_id, title, created_at, updated_at) in collected {
            let conversation_id = ConversationId::parse(&raw_id).map_err(|error| {
                StoreError::Corrupt(format!(
                    "conversation_index.conversation_id 无法解析为会话: {error}"
                ))
            })?;
            conversations.push(ConversationRow {
                conversation_id,
                title,
                created_at: Timestamp::from_millis(created_at),
                updated_at: Timestamp::from_millis(updated_at),
            });
        }
        Ok(conversations)
    }

    /// 会话流里最后一条 `message.created` 的正文（侧栏预览的原料）。
    ///
    /// 返回**完整正文**而不是截断后的预览：截断规则属于展示层，必须由装配层统一实现，
    /// 否则 SQLite 与内存两种后端会给出长度不同的“预览”，同一份数据在两种部署下显示
    /// 出两个样子。
    ///
    /// `payload` 解不开或没有 `text` 时返回 `None`：预览是装饰性内容，一条坏载荷不应该
    /// 让整个会话侧栏 500。权威读路径（`GET .../messages`）仍然会对坏载荷报错——那里
    /// 静默跳过会伪造“历史完整”。
    ///
    /// # Errors
    ///
    /// 存储故障时返回错误。
    pub fn last_message_text(
        &self,
        account_id: AccountId,
        conversation_id: ConversationId,
    ) -> Result<Option<String>, StoreError> {
        let conn = self.connection()?;
        let stream = StreamId::conversation(conversation_id);
        let payload: Option<String> = conn
            .query_row(
                schema::SELECT_LAST_MESSAGE_PAYLOAD,
                params![account_id.to_string(), stream.as_str(), MESSAGE_CREATED],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        let Some(raw) = payload else {
            return Ok(None);
        };
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
            return Ok(None);
        };
        let Some(text) = value.get("text").and_then(serde_json::Value::as_str) else {
            return Ok(None);
        };
        if text.trim().is_empty() {
            return Ok(None);
        }
        Ok(Some(text.to_owned()))
    }

    pub(crate) fn owner_of(
        &self,
        conversation_id: ConversationId,
    ) -> Result<Option<AccountId>, StoreError> {
        let conn = self.connection()?;
        let raw: Option<String> = conn
            .query_row(
                schema::SELECT_CONVERSATION_OWNER,
                params![conversation_id.to_string()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| map_sqlite_error(&error))?;
        match raw {
            Some(raw) => Ok(Some(codec::parse_account(
                &raw,
                "conversations.account_id",
            )?)),
            None => Ok(None),
        }
    }
}

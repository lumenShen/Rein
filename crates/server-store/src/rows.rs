//! `server-store` 子模块：rows

use crate::imports::*;

/// 会话列表的一行。
///
/// 只描述**索引表**里的事实：会话 ID、用户给的标题、创建/最近活动时间。
/// 消息预览不在这里（它是从 `conv:` 流读出的派生内容，见
/// [`ServerStore::last_message_text`]），避免把“索引行”和“读事件”耦合成一次查询。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationRow {
    /// 会话 ID。
    pub conversation_id: ConversationId,
    /// 用户给的标题；从未命名时为 `None`（不是空字符串）。
    pub title: Option<String>,
    /// 会话索引首次写入的时间。
    pub created_at: Timestamp,
    /// 最近一次活动（建会话或消息被接受）的时间。
    pub updated_at: Timestamp,
}

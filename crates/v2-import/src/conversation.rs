//! `ai_chats` + `ai_chat_messages` → [`PlannedConversation`] / [`PlannedMessage`]。
//!
//! 映射规则来自 `docs/v2-migration-analysis.md` §2.2：
//!
//! - 会话 ID 由 `v2:chat:<id>` 稳定派生（重复导入落在同一个会话上）；
//! - 消息按 `seq` **升序**读取：v3 的消息是事件流，顺序错了会话看起来会像乱序；
//! - `role` / `text` 原样保留；
//! - `image_base64` 解码成文件写到 attachments 目录（内容不丢，但 v3 消息里不内联显示）；
//! - `payload` 丢弃并计数（工具调用的中间结构，v3 没有对应概念）。
//!
//! 消息的 `kind`（`text` / `analysis` / `tools` / `food-parse`…）描述的是 v2 的渲染形态，
//! v3 没有对应字段，因此不参与映射——但**不因此丢行**：一条 `kind='tools'` 的空消息
//! 仍然保留为空正文，否则会话里会出现“用户问了、AI 没答”的缺口。

use rein_domain::time::Timestamp;
use rusqlite::Connection;

use crate::plan::{PlannedConversation, PlannedMessage};
use crate::rows;
use crate::timeconv;
use crate::{ImportError, ImportOptions, ImportReport, ids};

const TABLE_CHATS: &str = "ai_chats";
const TABLE_MESSAGES: &str = "ai_chat_messages";

/// 会话标题上限（字符数），与 `rein_storage::repo::CONVERSATION_TITLE_MAX_LEN` 一致。
///
/// 本 crate 不依赖存储层（迁移工具只产出计划），所以这里写常量；超限的标题在 v3 落库时
/// 会被拒绝，迁移工具必须提前截断，否则一个用户在 v2 里改过的长标题会让整个会话写不进去。
const TITLE_MAX_CHARS: usize = 120;

/// 读出全部会话与消息。
pub(crate) fn plan(
    conn: &Connection,
    options: &ImportOptions,
    report: &mut ImportReport,
) -> Result<Vec<PlannedConversation>, ImportError> {
    // 第一列取 `rowid`：`ai_chats.id` 是 TEXT，而错误定位符是 i64。v2 的 `ai_chats` 是普通
    // 行表（`id TEXT PRIMARY KEY` 不是 WITHOUT ROWID），rowid 一定存在。
    let chats = rows::fetch(
        conn,
        TABLE_CHATS,
        "SELECT rowid, id, title, created_at, updated_at FROM ai_chats \
         ORDER BY created_at, id",
        [],
    )?;

    let mut conversations = Vec::with_capacity(chats.len());
    for chat in &chats {
        let Some(chat_id) = chat.text(1, "id")? else {
            return Err(ImportError::decode(
                TABLE_CHATS,
                chat.row,
                "会话 id 为 NULL",
            ));
        };
        let title = chat.text(2, "title")?.unwrap_or_default();
        let created_text = chat.text(3, "created_at")?;
        let updated_text = chat.text(4, "updated_at")?;

        let pending = read_messages(conn, &chat_id, options, report)?;

        // 会话时间：优先 `created_at`；坏数据退到第一条可解析的消息时间；再不行才用纪元。
        // 时间只是元数据，宁可给一个占位也不丢整段对话。
        let created_at = created_text
            .as_deref()
            .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes))
            .or_else(|| pending.iter().find_map(|message| message.created_at))
            .unwrap_or(Timestamp::UNIX_EPOCH);
        let updated_at = updated_text
            .as_deref()
            .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes))
            .unwrap_or(created_at);

        let mut messages = Vec::with_capacity(pending.len());
        for message in pending {
            // 单条消息时间解不出来时用会话时间兜底：一条消息的时间错了，不该让整段对话
            // 缺一句话，也不该让它排到 1970 年去。
            let message_created_at = message.created_at.unwrap_or(created_at);
            messages.push(PlannedMessage {
                message_id: ids::message_id(
                    &format!("v2:msg:{}", message.source_message_id),
                    message_created_at,
                )?,
                source_message_id: message.source_message_id,
                seq: message.seq,
                role: message.role,
                text: message.text,
                image_base64: message.image_base64,
                image_mime: message.image_mime,
                created_at: message_created_at,
            });
        }

        conversations.push(PlannedConversation {
            conversation_id: ids::conversation_id(&format!("v2:chat:{chat_id}"), created_at)?,
            source_chat_id: chat_id,
            title: truncate_chars(&title, TITLE_MAX_CHARS),
            created_at,
            updated_at,
            messages,
        });
    }
    Ok(conversations)
}

/// 一行消息的原始字段；时间留给调用方做会话级兜底。
struct PendingMessage {
    source_message_id: String,
    seq: u64,
    role: String,
    text: String,
    /// 内嵌图片的 base64。写路径会把它解码成文件，而不是丢弃。
    image_base64: Option<String>,
    /// 图片 MIME，决定文件扩展名。
    image_mime: Option<String>,
    created_at: Option<Timestamp>,
}

fn read_messages(
    conn: &Connection,
    chat_id: &str,
    options: &ImportOptions,
    report: &mut ImportReport,
) -> Result<Vec<PendingMessage>, ImportError> {
    // 第一列是 `seq`：它既是最好的排序键，也是消息行出错时最有用的定位符。
    let rows = rows::fetch(
        conn,
        TABLE_MESSAGES,
        "SELECT seq, id, role, text, image_base64, mime, payload, created_at \
         FROM ai_chat_messages WHERE chat_id = ?1 ORDER BY seq ASC, id ASC",
        [chat_id],
    )?;

    let mut messages = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(seq) = row.integer(0, "seq")? else {
            // `seq` 是 NOT NULL，缺了就无法排序；跳过而不是猜。
            report.skipped_rows += 1;
            continue;
        };
        let Ok(seq) = u64::try_from(seq) else {
            // 负数 seq 在 v3 的 u64 里没有位置；跳过并计数。
            report.skipped_rows += 1;
            continue;
        };
        let Some(source_message_id) = row.text(1, "id")? else {
            return Err(ImportError::decode(
                TABLE_MESSAGES,
                row.row,
                "消息 id 为 NULL",
            ));
        };
        let role = row.text(2, "role")?.unwrap_or_default();
        let text = row.text(3, "text")?.unwrap_or_default();
        let image_base64 = row.text(4, "image_base64")?;
        let mime = row.text(5, "mime")?;
        let payload = row.text(6, "payload")?;
        let created_text = row.text(7, "created_at")?;

        // `payload`（工具调用的中间结构）在 v3 里仍然没有落点，按消息条数计数。
        //
        // 图片**不再计入**：它会被写路径解码成文件，内容不丢。计数字段的语义因此
        // 从「丢失的消息」变成「丢了结构化载荷的消息」——字段名保持不变以免
        // 破坏已有的报告解析，但 `--help` 与文档都说明了这个差别。
        if payload.as_deref().is_some_and(|value| !value.is_empty()) {
            report.dropped_attachments += 1;
        }

        messages.push(PendingMessage {
            source_message_id,
            seq,
            role,
            text,
            image_base64: image_base64.filter(|value| !value.trim().is_empty()),
            image_mime: mime.filter(|value| !value.trim().is_empty()),
            created_at: created_text
                .as_deref()
                .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes)),
        });
    }
    Ok(messages)
}

/// 按字符截断（不是字节），避免把多字节字符劈开。
fn truncate_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_owned();
    }
    text.chars().take(max_chars).collect()
}

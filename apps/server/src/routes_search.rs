//! `GET /v1/messages/search`：在会话消息里做全文搜索。
//!
//! # 为什么搜索在服务端
//!
//! NSH 壳只走 HTTP/WS，没有本地库；`storage-sqlite` 里的 `messages` + FTS5 是给
//! Rust 客户端用的。所以对当前这个应用而言，**能搜到的内容 = 服务端能重放的内容**。
//!
//! # 现在搜的是什么：可重放的窗口
//!
//! 实现方式是遍历该账号的会话流、在补发窗口内过滤 `message.committed` 的 `parts`。
//! 这带来一个必须说清楚的边界：
//!
//! - **只能搜到补发窗口内的消息**（默认每流 1000 条 / 24 小时，见
//!   `server-sync::replay::RetentionPolicy`）；
//! - 窗口外的旧消息搜不到，除非将来加一张服务端 `messages` 投影表（带 FTS5）。
//!
//! 之所以先这么实现：它不需要新表、不需要改动写入路径，**结果与客户端能看到的历史
//! 完全一致**——不会出现"搜到了但点进去看不到"。等保留策略变成产品约束时，再上投影表。
//!
//! # 与索引规则的一致性
//!
//! 用 `rein_domain::message::search_projection` 生成可检索文本，与客户端投影、与
//! `storage-sqlite` 的 FTS 列**同一套规则**：正文 + 步骤 + 卡片 + 附件，审批不进。
//! 三处各写一套的话，同一个查询在三个端会给出三种答案。
//!
//! # 安全
//!
//! - 账号隔离在**取数**处完成（只遍历本账号的会话）；
//! - `conversation_id` 存在性判断与其它端点共用 `conversation_belongs_to`
//!   （不存在与不属于你返回同一个错误）；
//! - 查询串有长度上限，避免拿超长输入去打一次全量扫描。

use std::sync::Arc;

use axum::Json;
use axum::extract::{RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{ConversationId, StreamId};
use rein_domain::message::{MessagePart, search_projection};
use serde_json::{Value, json};

use crate::routes_conv::{AccountAuth, invalid_request as bad_request};
use crate::routes_messages::conversation_belongs_to;
use crate::{AppState, ReplayResult};

/// 查询串的字符上限。够长到覆盖一句自然语言，短到不会把扫描变成拒绝服务。
pub(crate) const MAX_QUERY_CHARS: usize = 120;

/// 一次搜索最多遍历多少个会话。
///
/// 遍历是 `O(会话数 × 窗口)`，必须封顶：没有上限的话，一个有一千个会话的账号
/// 每次搜索都会把所有流读一遍。超出部分不搜，并在响应里如实标注 `truncated`。
pub(crate) const MAX_CONVERSATIONS_SCANNED: usize = 200;

/// `GET /v1/messages/search?q=<关键词>&conversation_id=<可选>&limit=<可选>`
///
/// # 响应
///
/// ```json
/// {
///   "hits": [
///     { "message_id": "msg_…", "conversation_id": "conv_…", "role": "assistant",
///       "snippet": "…命中[课表]的这一段…" }
///   ],
///   "scanned_conversations": 3,
///   "truncated": false
/// }
/// ```
///
/// `truncated` 为真表示"会话太多，只搜了前 `MAX_CONVERSATIONS_SCANNED` 个"——
/// 这与"搜索无结果"是两件事，界面必须分开表达，否则用户会以为消息没了。
pub(crate) async fn search_messages(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    RawQuery(query): RawQuery,
) -> Response {
    let query = query.unwrap_or_default();
    let Some(raw_query) = query_str(&query, "q") else {
        return bad_request("缺少查询参数 q");
    };
    let needle = raw_query.trim();
    if needle.is_empty() {
        return bad_request("查询内容 q 不能为空");
    }
    if needle.chars().count() > MAX_QUERY_CHARS {
        return bad_request("查询内容过长（最多 120 个字符）");
    }
    let limit = read_limit(&query);
    let needle_lower = needle.to_lowercase();

    // 会话范围：指定了就只搜它（同时做归属校验），否则按更新时间取最近的一批。
    let conversations: Vec<ConversationId> = match query_str(&query, "conversation_id") {
        Some(raw) => {
            let Ok(conversation_id) = ConversationId::parse(&raw) else {
                return bad_request("conversation_id 不是合法的会话 ID（形如 conv_<uuid>）");
            };
            if !conversation_belongs_to(&state, account_id, conversation_id) {
                return account_mismatch();
            }
            vec![conversation_id]
        }
        None => {
            let listed = state.with_ports(|backend| {
                backend.list_conversations(account_id, MAX_CONVERSATIONS_SCANNED)
            });
            match listed {
                Ok(rows) => rows
                    .into_iter()
                    .map(|summary| summary.conversation_id)
                    .collect(),
                Err(error) => {
                    tracing::error!(account = %account_id, error = %error, "搜索前读取会话列表失败");
                    return internal_error("读取会话失败，请稍后重试");
                }
            }
        }
    };
    let scanned = conversations.len();
    let truncated = scanned >= MAX_CONVERSATIONS_SCANNED;

    let mut hits: Vec<Value> = Vec::new();
    let mut visited_events = 0_usize;

    'outer: for conversation_id in conversations {
        let stream = StreamId::conversation(conversation_id);
        // 取**最新**的消息优先命中：按 seq 倒序扫描，界面第一条就是最相关的那条。
        let mut after_seq = 0_u64;
        let mut events = Vec::new();
        loop {
            let outcome = state.with_ports(|ports| {
                ports.replay_page(account_id, &stream, after_seq, SEARCH_REPLAY_PAGE)
            });
            match outcome {
                Ok(ReplayResult::Events(page)) => {
                    if page.events.is_empty() {
                        break;
                    }
                    if let Some(last) = page.events.last() {
                        after_seq = last.seq;
                    }
                    let has_more = page.has_more;
                    events.extend(page.events);
                    if !has_more {
                        break;
                    }
                }
                Ok(ReplayResult::SnapshotRequired { .. }) => break,
                Err(error) => {
                    // 单个会话读失败不拖垮整次搜索：跳过它并记日志。
                    tracing::warn!(
                        account = %account_id,
                        conversation_id = %conversation_id,
                        error = %error,
                        "搜索时读取会话事件失败，跳过该会话"
                    );
                    continue 'outer;
                }
            }
        }
        visited_events += events.len();

        for event in events.iter().rev() {
            if event.kind.as_str() != rein_protocol::event::MESSAGE_COMMITTED {
                continue;
            }
            if hits.len() >= limit {
                break 'outer;
            }
            let Some(searchable) = searchable_text(&event.payload) else {
                continue;
            };
            let Some(offset) = lower_offset(&searchable, &needle_lower) else {
                continue;
            };
            let Some(message_id) = event.payload["message_id"].as_str() else {
                continue;
            };
            hits.push(json!({
                "message_id": message_id,
                "conversation_id": conversation_id.to_string(),
                "role": event.payload["role"],
                "snippet": snippet(&searchable, offset, needle.chars().count()),
            }));
        }
    }

    tracing::debug!(
        account = %account_id,
        needle = %needle,
        scanned,
        visited_events,
        hits = hits.len(),
        truncated,
        "消息搜索完成"
    );

    (
        StatusCode::OK,
        Json(json!({
            "hits": hits,
            "scanned_conversations": scanned,
            "truncated": truncated,
        })),
    )
        .into_response()
}

/// 每个会话每次补发的页大小。太小会多打几轮，太大一次性搬太多进内存。
const SEARCH_REPLAY_PAGE: usize = 200;

/// 从 `message.committed` 的载荷里取出可检索文本。
///
/// 用领域层的 `search_projection`，与客户端投影、FTS 列同一条规则。
fn searchable_text(payload: &Value) -> Option<String> {
    let parts: Vec<MessagePart> = serde_json::from_value(payload.get("parts")?.clone()).ok()?;
    if parts.is_empty() {
        return None;
    }
    let text = search_projection(&parts);
    if text.trim().is_empty() {
        None
    } else {
        Some(text)
    }
}

/// 大小写不敏感的**字节**偏移（只用于截取片段，不用于判断相等）。
///
/// 中英文混排时按字符数与字节偏移换算很容易错位，所以这里返回字节位置，
/// 再由 [`snippet`] 按字符边界回溯。
fn lower_offset(haystack: &str, needle_lower: &str) -> Option<usize> {
    let lower = haystack.to_lowercase();
    lower.find(needle_lower)
}

/// 取命中前后各 24 个字符，并把命中词用 `[]` 标出来。
fn snippet(text: &str, byte_offset: usize, needle_chars: usize) -> String {
    const CONTEXT_CHARS: usize = 24;
    // 字节偏移 → 字符偏移：命中前有多少个字符就是起点。
    let start_chars = text[..byte_offset.min(text.len())].chars().count();
    let total_chars = text.chars().count();
    let from = start_chars.saturating_sub(CONTEXT_CHARS);
    let to = (start_chars + needle_chars + CONTEXT_CHARS).min(total_chars);

    let mut out = String::new();
    if from > 0 {
        out.push('…');
    }
    for (index, ch) in text.chars().enumerate() {
        if index < from || index >= to {
            continue;
        }
        if index == start_chars {
            out.push('[');
        }
        out.push(ch);
        if index + 1 == start_chars + needle_chars {
            out.push(']');
        }
    }
    if to < total_chars {
        out.push('…');
    }
    out
}

/// 读 `limit`（宽松：非法或缺省都用默认值，与其它读端点一致）。
fn read_limit(query: &str) -> usize {
    const DEFAULT: usize = 20;
    const MAX: usize = 50;
    for pair in query.split('&') {
        let (key, value) = match pair.split_once('=') {
            Some((key, value)) => (key, value),
            None => continue,
        };
        if key != "limit" {
            continue;
        }
        return value
            .parse::<usize>()
            .map(|parsed| parsed.clamp(1, MAX))
            .unwrap_or(DEFAULT);
    }
    DEFAULT
}

/// 取一个字符串查询参数，并按 `application/x-www-form-urlencoded` 解码。
///
/// **必须解码**：浏览器与 `URLSearchParams` 会把中文编码成 `%E8%AF%BE…`，不解码的话
/// 用户搜「课表」会被当成搜那串百分号本身，永远 0 条。
///
/// `+` 按表单语义解码成空格；要搜字面量 `+` 的客户端必须送 `%2B`。
fn query_str(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((name, value)) = pair.split_once('=') {
            if name == key {
                return Some(percent_decode(value));
            }
        }
    }
    None
}

/// 最小百分号解码：只处理 `%XX` 与 `+`，其余原样保留。
///
/// 不引第三方 crate：这里只服务查询串，`+` 与 `%XX` 覆盖了实际会出现的全部编码，
/// 非法序列（如孤立的 `%`）原样保留而不是报错——搜索词应该是"照我说的搜"，
/// 不是"先学会转义"。
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let high = (bytes[index + 1] as char).to_digit(16);
                let low = (bytes[index + 2] as char).to_digit(16);
                match (high, low) {
                    (Some(high), Some(low)) => {
                        out.push((high * 16 + low) as u8);
                        index += 3;
                    }
                    _ => {
                        out.push(bytes[index]);
                        index += 1;
                    }
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 403：会话不存在与不属于当前账号使用**同一份**响应体（与写路径一致，不回显 ID）。
fn account_mismatch() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": rein_protocol::ErrorCode::AccountMismatch.as_str(),
            "message": "会话不属于当前账号，或会话不存在",
        })),
    )
        .into_response()
}

/// 500：只回一句人话，细节进日志（搜索失败不该把内部结构暴露给界面）。
fn internal_error(message: &str) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": rein_protocol::ErrorCode::InternalRetryable.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

//! 会话列表端点（`GET /v1/conversations`）。
//!
//! # 为什么需要一个“会话索引”，而不是读事件表
//!
//! 服务端没有枚举流的接口（见 `rein-server-store` 的模块文档）。`events` 只按
//! `(account_id, stream_id, seq)` 建索引，想列出某账号的会话就只剩
//! `SELECT DISTINCT stream_id WHERE account_id = ?` 这种全表扫描；而且**空会话**
//! （刚建好、还没发消息）在事件表里根本没有行——侧栏却必须显示它。v2 迁移因此建了
//! `conversation_index` 表，由建会话与“消息已接受”两个时点写入，本端点只读它。
//!
//! # `last_message_preview` 的约定
//!
//! **已实现**：每个会话从 `conv:<id>` 流取最后一条 `message.created` 的 `text`，
//! 截断到 [`crate::backend::CONVERSATION_PREVIEW_CHARS`] 个字符（被截断时补 `…`），
//! 由装配层的 [`crate::backend::message_preview`] 统一处理，两种后端逐字符一致。
//! 没有消息、或正文只有空白时**不返回这个字段**（而不是返回空字符串）：空字符串会让
//! 前端渲染出一个“看起来有预览”的空气泡，与“这条会话还没有消息”无法区分。
//!
//! 代价是每行一次按主键的倒序查找（最多 `limit` 次，≤ 500）。这是有意的取舍：把最后
//! 一条消息的正文冗余进索引表意味着“写消息”要同时维护两份内容，一旦不同步就会出现
//! 预览与历史对不上；而侧栏一次只看一页，索引查找完全可以接受。
//!
//! 预览是装饰性内容：单条 `message.created` 的载荷解不开时退化为“没有预览”，不让整个
//! 侧栏 500；权威读路径（`GET .../messages`）仍然会对坏载荷报错。
//!
//! # `has_more` 是近似值
//!
//! `has_more == (返回条数 == limit)`：没有再查一次 `COUNT(*)`。恰好有 `limit` 条时它会
//! 说“可能还有”，调用方翻一页拿到空列表即可结束——这是个只影响一次额外请求的乐观值，
//! 比为了精确而多扫一遍索引划算（与消息/日程端点的 `has_more` 同风格）。
//!
//! # 为什么空账号返回 200 + `[]`
//!
//! “没有任何会话”是账号的正常状态，不是错误。404 会让壳把“新用户”显示成“服务异常”，
//! 与本文件同一套账号来源的 `GET /v1/agenda`（空流返回空快照）保持一致。

use std::str::FromStr;
use std::sync::Arc;

use axum::Json;
use axum::extract::{RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_protocol::ErrorCode;
use rein_server_store::{DEFAULT_CONVERSATION_LIMIT, MAX_CONVERSATION_LIMIT};
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::backend::ConversationSummary;
use crate::routes_conv::AccountAuth;

/// `GET /v1/conversations?limit=<usize>`：当前账号的会话列表，按最近活动倒序。
///
/// - `limit`：默认 [`DEFAULT_CONVERSATION_LIMIT`]、上限 [`MAX_CONVERSATION_LIMIT`]、
///   `0` 取上限（与消息/日程端点的读路径约定一致）；
/// - 账号只来自 [`AccountAuth`]（票据或开发头），请求里不接受账号参数——否则任何能连到
///   端口的人都能列出别人的会话；
/// - 账号之间互相隔离：查询条件始终带 `account_id`，别人的会话连“存在”都不可见。
pub(crate) async fn list_conversations(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    RawQuery(query): RawQuery,
) -> Response {
    let query = query.unwrap_or_default();
    let limit = read_limit(&query);

    let conversations = state.with_ports(|backend| backend.list_conversations(account_id, limit));
    match conversations {
        Ok(conversations) => {
            // 与返回条数比较即可（见模块文档）：不额外 COUNT，少一次全索引扫描。
            let has_more = conversations.len() == limit;
            let items: Vec<Value> = conversations.iter().map(summary_view).collect();
            tracing::debug!(
                account = %account_id,
                returned = conversations.len(),
                limit,
                has_more,
                "会话列表已返回"
            );
            (
                StatusCode::OK,
                Json(json!({
                    "conversations": items,
                    "has_more": has_more,
                })),
            )
                .into_response()
        }
        Err(error) => {
            // 索引读不出来就如实 500：返回空列表会让壳把“存储故障”显示成“你没有会话”，
            // 用户会以为数据丢了。
            tracing::error!(
                account = %account_id,
                error = %error,
                "读取会话列表失败"
            );
            internal_error("读取会话列表失败，请稍后重试")
        }
    }
}

/// 一行会话的线上形状。
///
/// `title` 恒出现（未命名为 `null`），`last_message_preview` 只在有预览时出现：
/// 前者是壳用来渲染标题占位符的稳定字段，后者缺省即“没有预览”，不需要额外哨兵值。
fn summary_view(summary: &ConversationSummary) -> Value {
    let mut view = Map::new();
    view.insert(
        "conversation_id".to_owned(),
        Value::String(summary.conversation_id.to_string()),
    );
    view.insert(
        "title".to_owned(),
        match &summary.title {
            Some(title) => Value::String(title.clone()),
            None => Value::Null,
        },
    );
    view.insert(
        "created_at".to_owned(),
        Value::from(summary.created_at.as_millis()),
    );
    view.insert(
        "updated_at".to_owned(),
        Value::from(summary.updated_at.as_millis()),
    );
    if let Some(preview) = &summary.last_message_preview {
        view.insert(
            "last_message_preview".to_owned(),
            Value::String(preview.clone()),
        );
    }
    Value::Object(view)
}

/// 读路径的 `limit`：缺省/非法用默认页大小，`0` 与超限收敛到 [`MAX_CONVERSATION_LIMIT`]。
///
/// 与 `routes_messages` / `routes_agenda` 的同名函数同规则；`?limit=abc` 不会让请求失败，
/// 否则排障时反而看不到列表。
fn read_limit(query: &str) -> usize {
    match query_number::<usize>(query, "limit") {
        None => DEFAULT_CONVERSATION_LIMIT,
        Some(0) => MAX_CONVERSATION_LIMIT,
        Some(limit) => limit.min(MAX_CONVERSATION_LIMIT),
    }
}

/// 从查询串里取一个可解析的数字参数；缺省或解析失败都返回 `None`。
///
/// 与 `routes_messages` / `routes_run` 的同名辅助一致：`apps/server` 没有直接依赖
/// `serde`，这里也只需要一个无符号整数；不做百分号解码——数字参数不需要编码。
fn query_number<T: FromStr>(query: &str, key: &str) -> Option<T> {
    for pair in query.split('&') {
        let Some((name, value)) = pair.split_once('=') else {
            continue;
        };
        if name == key {
            return value.parse::<T>().ok();
        }
    }
    None
}

/// 500：服务端内部故障（细节只进日志）。
fn internal_error(message: &str) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": ErrorCode::InternalRetryable.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

//! 会话登记端点（`POST /v1/conversations`）与 HTTP 端点的账号来源。
//!
//! # 为什么 HTTP 端点也要账号
//!
//! 会话归属是写路径的**唯一**授权依据：`CommandService` 在处理 `conv:<id>` 流时查
//! [`rein_server_core::ConversationPort::conversation_owner`]，未登记或不属于当前账号一律
//! 拒绝（`ACCOUNT_MISMATCH`）。登记端点因此是“把一个会话判给某个账号”的权威动作。
//! 如果它不收账号（或接受请求体里的账号），任何能连到端口的人都能把任意 `conv_<uuid>`
//! 判给自己，然后读走该会话的全部历史——这等于把归属表从授权依据降级成装饰。
//! 所以这里与 WebSocket 握手使用**同一套**身份来源：
//!
//! - `ticket` 模式：`?ticket=` 验签，账号取 [`rein_identity::VerifiedSession::account_id`]；
//! - `insecure-dev` 模式：请求头 [`ACCOUNT_HEADER`] 自报账号，**每次请求都会打 `warn`**。
//!
//! `REIN_ENV=production` 时**只接受票据**：即使 `REIN_AUTH_MODE` 被绕过成 `insecure-dev`
//! （启动门槛本应已拒绝），这里也不会读 [`ACCOUNT_HEADER`]，而是返回 500 并把原因写进日志。
//! 原因是这些端点属于写入口：发布形态里“账号可自报”等于把会话归属表交给任何能连到端口的人。
//!
//! # 为什么登记会话还要写一份列表索引
//!
//! 侧栏的 `GET /v1/conversations`（见 [`crate::routes_conversations_list`]）无法从事件表
//! 反推：服务端没有枚举流的接口，空会话也不在事件表里。因此建会话时必须同时写
//! `conversation_index`（标题、创建时间、最近活动时间），否则“刚建好还没说话”的会话
//! 永远不会出现在侧栏。归属表与索引表是两件事：前者是授权事实，后者是派生视图。
//!
//! # 为什么 `insecure-dev` 每次都要告警
//!
//! 这些端点是写入口：未认证意味着任何能连到端口的人都能替任意账号建会话、跑 Run。
//! 只靠启动时一条警告不够——真正出事时日志里必须有“这次请求是未认证的”这条事实，
//! 否则事后无法判断某条会话到底是谁建的。

use std::sync::Arc;

use axum::Json;
use axum::extract::{FromRequestParts, State};
use axum::http::StatusCode;
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{AccountId, ConversationId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::ErrorCode;
use serde_json::{Value, json};

use crate::auth::{AuthMode, TICKET_QUERY_PARAM};
use crate::{AppState, query_param, server_misconfigured, unauthorized};

/// `insecure-dev` 模式下自报账号的请求头名（小写，HTTP 头名大小写不敏感）。
///
/// 刻意不用 `Authorization`：它会让“这是真实认证”的错觉扩散；一个自造头名能让人在
/// 抓包与代码里立刻看出这是开发期的账号占位，而不是凭证。
pub const ACCOUNT_HEADER: &str = "x-rein-account";

/// 已确定的请求账号。
///
/// 这是**唯一**允许 HTTP 端点读取账号的入口：handler 不得再从请求体或 query 里取账号。
/// 双来源会让“谁是账号”出现两种答案，而其中一种必然是攻击者可写的。
#[derive(Debug, Clone, Copy)]
pub struct AccountAuth {
    /// 本次请求归属的账号（ticket 模式下来自已验签票据）。
    pub account_id: AccountId,
}

impl FromRequestParts<Arc<AppState>> for AccountAuth {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> Result<Self, Self::Rejection> {
        // production 下只接受票据：即使 `REIN_AUTH_MODE` 被绕过改成 `insecure-dev`
        // （理论上不会——启动门槛会拒绝），这里也绝不再读 `x-rein-account`。
        // 发布形态不能依赖“启动检查一定生效”这一假设：配置被绕过时，HTTP 端点会成为
        // “任何能连到端口的人都能替任意账号建会话/跑 Run”的写入口，而它看起来一切正常。
        if state.auth.is_misconfigured_for_release() {
            tracing::error!(
                path = %parts.uri.path(),
                env = state.auth.env.as_str(),
                auth_mode = state.auth.mode.as_str(),
                "生产模式下认证模式不是 ticket：拒绝 HTTP 请求"
            );
            return Err(server_misconfigured());
        }
        match state.auth.mode {
            AuthMode::Ticket => {
                let Some(ticket) = query_param(parts.uri.query(), TICKET_QUERY_PARAM) else {
                    tracing::warn!(
                        audit = true,
                        reason = "ticket_missing",
                        path = %parts.uri.path(),
                        "HTTP 端点在 ticket 模式下缺少 ?ticket=，拒绝请求"
                    );
                    return Err(unauthorized("缺少连接票据：请求必须携带 ?ticket="));
                };
                // 与握手使用同一个校验入口（签名 → 过期 → 设备 → 账号绑定），
                // 两条路径共用一套判定，避免“WS 严、HTTP 松”这种最难发现的不一致。
                match state.auth.verify_ticket(ticket, Timestamp::system_now()) {
                    Ok(verified) => Ok(Self {
                        account_id: verified.account_id,
                    }),
                    Err(error) => {
                        // 详细原因只进日志：票据校验失败的原因可能包含设备/账号标识。
                        // `audit = true` 与 WS 握手保持一致：两个入口的拒绝都要能被同一条
                        // 审计管道收集，否则「HTTP 被拒」会从安全视图里消失。
                        tracing::warn!(
                            audit = true,
                            reason = "ticket_invalid",
                            path = %parts.uri.path(),
                            error = %error,
                            "HTTP 端点票据校验失败，拒绝请求"
                        );
                        Err(unauthorized("连接票据无效或已过期，请重新取得票据"))
                    }
                }
            }
            AuthMode::InsecureDev => {
                // 每次请求都告警：这是未认证的写入口，日志必须留下“谁在冒充账号”的证据。
                tracing::warn!(
                    path = %parts.uri.path(),
                    auth_mode = state.auth.mode.as_str(),
                    "未认证模式下的 HTTP 写端点：账号来自请求头 X-Rein-Account，任何能连到端口的人都能冒充任意账号，禁止用于生产环境"
                );
                let Some(raw) = parts
                    .headers
                    .get(ACCOUNT_HEADER)
                    .and_then(|value| value.to_str().ok())
                else {
                    return Err(invalid_request(&format!(
                        "insecure-dev 模式必须通过请求头 {ACCOUNT_HEADER} 提供账号"
                    )));
                };
                let account_id = AccountId::parse(raw).map_err(|error| {
                    tracing::warn!(
                        path = %parts.uri.path(),
                        error = %error,
                        "请求头里的账号不是合法 AccountId"
                    );
                    invalid_request(&format!(
                        "请求头 {ACCOUNT_HEADER} 不是合法的账号 ID（形如 acc_<uuid>）"
                    ))
                })?;
                Ok(Self { account_id })
            }
        }
    }
}

/// 请求形状非法的 400 响应。
///
/// 复用已登记的错误码而不是新造一个：老客户端只认识规范 6.2 与扩展表里的码，
/// 新码到达客户端只会被当成“内部错误”，反而丢失“请修正请求”这个唯一动作。
/// `VALIDATION_FAILED` 目前**不存在**于 [`ErrorCode`]，因此选择 `PROTOCOL_INVALID_FRAME`。
///
/// `pub(crate)`：设备端点（[`crate::devices`]）也用它表达“请求形状不对”，三个写入口
/// 必须给出同一个错误码，否则客户端要为同一类问题写两套分支。
pub(crate) fn invalid_request(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": ErrorCode::ProtocolInvalidFrame.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

/// `POST /v1/conversations`：为当前账号新建一个会话、登记归属并写入会话列表索引。
///
/// 请求体 `{ "title": "..." }` 整体可省略。这里手工从 [`Value`] 取字段而不是用
/// `serde::Deserialize` 派生：`apps/server` 没有直接依赖 `serde`（分层允许表只放行
/// `serde_json`），而为两个字段新增依赖不值得。
///
/// 不做去重：同一账号连续调用产生新会话（会话是用户可见的独立对象，按“相同标题”
/// 合并会把两次不同的对话并成一条历史）。
///
/// 登记必须发生在客户端第一次写 `conv:<id>` **之前**：写路径对未登记会话 fail closed，
/// 所以“先写后登记”永远不可能成功，只会得到 `ACCOUNT_MISMATCH`。
///
/// 索引写入与登记在**同一次** [`AppState::with_backend_mut`] 借用里完成：中间的写入
/// 顺序是“先授权、后展示”，任何一步失败都不返回 201（绝不假装会话已经建好）。
pub(crate) async fn create_conversation(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    body: Option<Json<Value>>,
) -> Response {
    // 空标题按“未命名”处理：侧栏用 `null` 渲染占位符，而空字符串会画出一行空白，
    // 两者在 UI 上不是同一件事。
    let title = body
        .and_then(|Json(value)| {
            value
                .get("title")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .filter(|title| !title.trim().is_empty());
    let conversation_id = ConversationId::new();
    let stream_id = StreamId::conversation(conversation_id);
    let now = Timestamp::system_now();

    // 归属写入必须与写路径看到的是**同一个**后端实例：`with_backend_mut` 在持锁期间
    // 换出后端的句柄，登记、索引写入与随后的 `CommandService::submit` 不会看到两份状态。
    let stored = state.with_backend_mut(|backend| {
        match backend.register_conversation(account_id, conversation_id) {
            Ok(()) => backend.upsert_conversation(
                account_id,
                conversation_id,
                title.as_deref(),
                now,
                // `touch_only = false`：建会话要写入标题与创建时间；重复 POST 同一 ID
                // （重试、装配重放）只会推进 `updated_at` 并保留已有标题。
                false,
            ),
            Err(error) => Err(error),
        }
    });
    if let Err(error) = stored {
        // 新生成的 UUIDv7 与会话表冲突在内存后端里几乎不可能发生；发生了说明后端状态
        // 被污染（或将来换了持久实现却没处理唯一约束）。绝不返回 201 假装成功。
        tracing::error!(
            account_id = %account_id,
            conversation_id = %conversation_id,
            error = %error,
            "会话登记或列表索引写入失败"
        );
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": ErrorCode::InternalRetryable.as_str(),
                "message": "会话登记失败，请稍后重试",
            })),
        )
            .into_response();
    }

    tracing::info!(
        account_id = %account_id,
        conversation_id = %conversation_id,
        stream = %stream_id,
        title = title.as_deref().unwrap_or(""),
        "会话已登记"
    );
    (
        StatusCode::CREATED,
        Json(json!({ "conversation_id": conversation_id.to_string() })),
    )
        .into_response()
}

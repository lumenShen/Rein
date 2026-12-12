//! `rein-server` 服务端子模块：handshake

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::socket::*;
#[allow(unused_imports)]
use crate::state::*;

/// 握手认证：在 [`WebSocketUpgrade`] 之前完成票据校验。
///
/// 为什么做成 extractor 而不是写在 handler 里：axum 按参数顺序执行 extractor，
/// `WebSocketUpgrade` 会先检查升级头，缺少 `Connection: upgrade` 的请求会拿到 400/426。
/// 把认证放在它前面，才能保证“未认证 → 401 且根本不进入升级流程”这一契约，
/// 而不是让认证失败和“不是合法 WS 请求”混在同一个状态码里。
///
/// `insecure-dev` 模式下本 extractor 不做任何检查并返回 `None`：这是明确的开发快捷方式，
/// 不是“认证失败时的容错”。
#[derive(Debug)]
pub(crate) struct HandshakeAuth(pub(crate) Option<VerifiedSession>);

impl FromRequestParts<Arc<AppState>> for HandshakeAuth {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<AppState>,
    ) -> Result<Self, Self::Rejection> {
        let auth = &state.auth;
        // 生产下只接受票据：启动门槛本应已拒绝这个组合，这里再挡一次是为了让“发布形态”
        // 不依赖“启动检查一定生效”这个假设——否则 WS 会成为 HTTP 端点之外的第二条后门
        // （`AccountAuth` 收紧了，握手却仍然接受自报账号）。
        if auth.is_misconfigured_for_release() {
            tracing::error!(
                env = auth.env.as_str(),
                auth_mode = auth.mode.as_str(),
                "生产模式下认证模式不是 ticket：拒绝 WebSocket 升级"
            );
            return Err(server_misconfigured());
        }
        if auth.mode != AuthMode::Ticket {
            return Ok(Self(None));
        }
        let Some(ticket) = query_param(parts.uri.query(), auth::TICKET_QUERY_PARAM) else {
            let error = AuthError::MissingTicket;
            tracing::warn!(
                audit = true,
                reason = "ticket_missing",
                auth_mode = auth.mode.as_str(),
                error = %error,
                "握手缺少连接票据，拒绝升级（审计）"
            );
            return Err(unauthorized(&error.to_string()));
        };
        match auth.verify_ticket(ticket, Timestamp::system_now()) {
            Ok(verified) => {
                tracing::debug!(
                    account_id = %verified.account_id,
                    device_id = %verified.device_id,
                    ticket_id = %verified.ticket_id,
                    "连接票据校验通过"
                );
                Ok(Self(Some(verified)))
            }
            Err(error) => {
                // 详细原因只进日志：错误消息里可能包含设备/账号标识，不回显给未认证连接。
                //
                // 审计字段里**没有** account / device：验签失败的票据正是“无法确定是谁”
                // 的那张，把票据里的自报值当账号记进审计流，等于让攻击者往审计里写内容。
                // 因此这里只记失败原因与模式，`ticket_id` 之类的内部标识一并省略。
                tracing::warn!(
                    audit = true,
                    reason = "ticket_invalid",
                    auth_mode = auth.mode.as_str(),
                    error = %error,
                    "连接票据校验失败，拒绝 WebSocket 升级（审计）"
                );
                Err(unauthorized("连接票据无效或已过期，请重新取得票据"))
            }
        }
    }
}

/// 从 query 串里取一个参数的原始值。
///
/// 不做百分号解码：票据是十六进制串，正常客户端不会也不需要编码它；带 `%` 的值会被
/// 十六进制校验拒绝，从而把“客户端自己编码了”这个 bug 暴露出来，而不是悄悄解开。
pub(crate) fn query_param<'a>(query: Option<&'a str>, name: &str) -> Option<&'a str> {
    let query = query?;
    for pair in query.split('&') {
        let (key, value) = match pair.split_once('=') {
            Some((key, value)) => (key, value),
            None => (pair, ""),
        };
        if key == name {
            return Some(value);
        }
    }
    None
}

/// 统一的 401 响应：不建立 WebSocket，也不透露内部原因。
pub(crate) fn unauthorized(message: &str) -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(json!({
            "error": "UNAUTHORIZED",
            "message": message,
        })),
    )
        .into_response()
}

/// 统一的 500 响应：“服务端配置自相矛盾”。
///
/// 专用变体而不是复用 401：客户端没有做错任何事，让它以为“票据有问题”会引发无意义的重试
/// 与重新取票；500 才会把部署方引到日志里的那条 `error`。消息里不含任何内部细节（模式名、
/// 环境名都不回给客户端），避免把“这台机器正处于不可能的状态”变成探测信号。
pub(crate) fn server_misconfigured() -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": ErrorCode::InternalRetryable.as_str(),
            "message": "服务端认证配置不一致，已拒绝该请求；请联系部署方检查启动日志",
        })),
    )
        .into_response()
}

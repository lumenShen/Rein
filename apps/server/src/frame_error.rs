//! `rein-server` 服务端子模块：frame_error

#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::session::*;

/// 策略拒绝原因 → 指标标签值 / 审计 `reason` 字段。
///
/// 显式枚举而不是 `violation.to_string()`：标签值是**对外可观测契约**（告警规则会写死
/// 这些字符串），而且中文错误消息不适合当标签值。新增变体时编译器会提醒回来登记。
pub(crate) const fn policy_rejection_reason(violation: PolicyViolation) -> &'static str {
    match violation {
        PolicyViolation::UnsupportedKind => "unsupported_kind",
        PolicyViolation::StreamKindMismatch => "stream_kind_mismatch",
        PolicyViolation::InvalidPayload => "invalid_payload",
    }
}

/// 会话建立失败 → 协议错误帧。
///
/// 票据类失败对客户端是“重新取票后重连”，用 `AUTH_EXPIRED` 并标记可重试；
/// 配置类失败（模式/密钥）不在协议层暴露细节，避免把服务端配置状态泄漏给未认证连接。
pub(crate) fn session_auth_error(error: &AuthError) -> ProtocolServerError {
    let (code, message, retryable) = match error {
        AuthError::MissingTicket
        | AuthError::MalformedTicket(_)
        | AuthError::Ticket(_)
        | AuthError::SessionNotAuthenticated => (
            ErrorCode::AuthExpired,
            "连接票据无效或已过期，请重新取得票据后重连",
            true,
        ),
        _ => (
            ErrorCode::InternalRetryable,
            "服务端认证配置错误，请联系管理员",
            false,
        ),
    };
    ProtocolServerError {
        code,
        message: message.to_owned(),
        retryable,
        request_id: None,
        retry_after_ms: None,
    }
}

/// 服务端内部错误 → 协议错误帧。
///
/// `request_id` 用会话 ID：客户端报障时能与服务端日志对齐（规范 6.2 / 6.3），
/// 同时不泄漏账号、op_id 等业务信息。
pub(crate) fn protocol_error_frame(error: &CoreServerError, session: &Session) -> ServerFrame {
    ServerFrame::Error(error.to_protocol(Some(session.session_id.clone())))
}

/// 客户端帧解析失败 → `PROTOCOL_INVALID_FRAME`。
///
/// 只带解析器的位置信息，不回显原始载荷：载荷里可能有用户数据，日志与错误消息都不应落库。
pub(crate) fn malformed_frame(error: &serde_json::Error) -> ProtocolServerError {
    ProtocolServerError::from(ProtocolError::MalformedPayload(format!(
        "客户端帧解析失败: {error}"
    )))
}

/// 逐条发送；返回 `false` 表示连接已不可用，调用方应退出。
pub(crate) async fn send_frames(socket: &mut WebSocket, frames: &[ServerFrame]) -> bool {
    for frame in frames {
        let text = match serde_json::to_string(frame) {
            Ok(text) => text,
            Err(error) => {
                // `ServerFrame` 只含 Value/String，正常不会失败；失败说明内存或类型出了问题。
                tracing::error!(error = %error, "服务端帧序列化失败，关闭连接");
                return false;
            }
        };
        if let Err(error) = socket.send(Message::Text(text.into())).await {
            tracing::warn!(error = %error, "WebSocket 发送失败，关闭连接");
            return false;
        }
    }
    true
}

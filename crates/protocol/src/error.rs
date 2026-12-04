//! 统一错误模型（规范 6.2）。
//!
//! 错误只暴露稳定错误码与安全消息：不包含 SQL、内部堆栈、其他账号资源是否存在等信息。
//! UI 依据 `code` 决定动作（重连、重新登录、重新快照、请求审批、展示冲突），
//! 不能把所有失败都折叠成“网络错误”。
//!
//! 新增错误码必须先登记到 `docs/protocol`，并给出客户端可执行的动作；
//! 否则老客户端只能把它当内部错误处理。

use std::fmt;

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// 统一错误码。线上表示固定为 `SCREAMING_SNAKE_CASE`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    /// access token 过期，需静默刷新或重新登录。
    AuthExpired,
    /// 设备已被撤销，必须停止重连并提示用户。
    DeviceRevoked,
    /// 会话账号与请求声明的账号不一致（防串号）。
    AccountMismatch,
    /// 无权限访问该资源或执行该命令。
    PermissionDenied,
    /// 账号或设备未开启对应功能开关。
    FeatureDisabled,
    /// 插件版本与宿主/协议不兼容。
    PluginIncompatible,
    /// 能力在流式执行中被撤销，必须停止后续数据与工具调用。
    CapabilityRevoked,
    /// 触发限流，可按 `retry_after_ms` 重试。
    RateLimited,
    /// 幂等命中：该 `op_id` 已处理过（通常随 `AckStatus::Duplicate` 出现）。
    DuplicateOp,
    /// `expected_revision` 与当前文档版本不一致。
    RevisionConflict,
    /// 检测到序号空洞且无法用增量补齐。
    SequenceGap,
    /// 本地状态不可信，需要重新订阅/重新快照。
    ResyncRequired,
    /// 快照已过期，需要重新获取。
    SnapshotExpired,
    /// 目标 Run 已不在可操作状态。
    RunNotActive,
    /// Run 被中断（Worker 崩溃、用户取消、权限撤销）。
    RunInterrupted,
    /// 目标设备离线，任务不能静默转移到未批准的设备。
    DeviceOffline,
    /// 需要用户审批后才能执行。
    ApprovalRequired,
    /// 审批令牌已过期，需要重新请求。
    ApprovalExpired,
    /// 审批令牌与操作参数不匹配或被策略拒绝。
    ActionDenied,
    /// 载荷超过大小上限。
    PayloadTooLarge,
    /// 服务端临时故障，可安全重试。
    InternalRetryable,

    // ---- 扩展码（规范 6.2 未列出）----
    /// 扩展码：客户端协议版本不受支持，必须升级。
    /// 需登记到 `docs/protocol` 并说明最低支持版本。
    ProtocolUpgradeRequired,
    /// 扩展码：帧结构非法或 `type` 未知，客户端应按协议缺陷上报。
    /// 需登记到 `docs/protocol`。
    ProtocolInvalidFrame,
}

impl ErrorCode {
    /// 线上表示。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AuthExpired => "AUTH_EXPIRED",
            Self::DeviceRevoked => "DEVICE_REVOKED",
            Self::AccountMismatch => "ACCOUNT_MISMATCH",
            Self::PermissionDenied => "PERMISSION_DENIED",
            Self::FeatureDisabled => "FEATURE_DISABLED",
            Self::PluginIncompatible => "PLUGIN_INCOMPATIBLE",
            Self::CapabilityRevoked => "CAPABILITY_REVOKED",
            Self::RateLimited => "RATE_LIMITED",
            Self::DuplicateOp => "DUPLICATE_OP",
            Self::RevisionConflict => "REVISION_CONFLICT",
            Self::SequenceGap => "SEQUENCE_GAP",
            Self::ResyncRequired => "RESYNC_REQUIRED",
            Self::SnapshotExpired => "SNAPSHOT_EXPIRED",
            Self::RunNotActive => "RUN_NOT_ACTIVE",
            Self::RunInterrupted => "RUN_INTERRUPTED",
            Self::DeviceOffline => "DEVICE_OFFLINE",
            Self::ApprovalRequired => "APPROVAL_REQUIRED",
            Self::ApprovalExpired => "APPROVAL_EXPIRED",
            Self::ActionDenied => "ACTION_DENIED",
            Self::PayloadTooLarge => "PAYLOAD_TOO_LARGE",
            Self::InternalRetryable => "INTERNAL_RETRYABLE",
            Self::ProtocolUpgradeRequired => "PROTOCOL_UPGRADE_REQUIRED",
            Self::ProtocolInvalidFrame => "PROTOCOL_INVALID_FRAME",
        }
    }

    /// 默认是否可安全重试。
    ///
    /// 只有限流、临时内部故障与设备暂离线可重试；业务冲突、权限与协议错误重试同一请求
    /// 不会变好，重试只会放大问题。
    #[must_use]
    pub const fn is_retryable_default(self) -> bool {
        matches!(
            self,
            Self::RateLimited | Self::InternalRetryable | Self::DeviceOffline
        )
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 面向客户端的结构化错误。
///
/// `message` 必须是可安全展示的短句（不含 SQL、堆栈、内部路径）；
/// `retryable` 是服务端对该次失败的最终判断，允许覆盖 [`ErrorCode::is_retryable_default`]。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerError {
    pub code: ErrorCode,
    pub message: String,
    pub retryable: bool,
    /// 触发本次失败的请求标识，便于用户反馈时定位。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    /// 建议的重试等待时间（毫秒）；仅 `retryable == true` 时有意义。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u64>,
}

impl ServerError {
    /// 用错误码的默认重试策略构造安全错误。
    #[must_use]
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retryable: code.is_retryable_default(),
            request_id: None,
            retry_after_ms: None,
        }
    }

    /// 附带 request_id，便于日志与用户反馈对齐。
    #[must_use]
    pub fn with_request_id(mut self, request_id: impl Into<String>) -> Self {
        self.request_id = Some(request_id.into());
        self
    }

    /// 附带建议重试等待时间。
    #[must_use]
    pub fn with_retry_after_ms(mut self, retry_after_ms: u64) -> Self {
        self.retry_after_ms = Some(retry_after_ms);
        self
    }
}

impl fmt::Display for ServerError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

/// 解析帧时的协议错误。与 [`ServerError`] 分离，避免在核心逻辑里到处携带展示文案。
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum ProtocolError {
    #[error("不支持的协议版本: got={got} supported={supported}")]
    UnsupportedVersion { got: u16, supported: u16 },

    #[error("载荷格式非法: {0}")]
    MalformedPayload(String),

    #[error("未知帧类型: {0}")]
    UnknownFrame(String),

    #[error("不支持的频道或事件类型: {0}")]
    UnsupportedKind(String),
}

impl From<ProtocolError> for ServerError {
    fn from(error: ProtocolError) -> Self {
        let code = match &error {
            ProtocolError::UnsupportedVersion { .. } => ErrorCode::ProtocolUpgradeRequired,
            ProtocolError::MalformedPayload(_) | ProtocolError::UnknownFrame(_) => {
                ErrorCode::ProtocolInvalidFrame
            }
            ProtocolError::UnsupportedKind(_) => ErrorCode::PluginIncompatible,
        };
        Self::new(code, error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_codes_use_screaming_snake_case() {
        assert_eq!(ErrorCode::AuthExpired.as_str(), "AUTH_EXPIRED");
        assert_eq!(ErrorCode::InternalRetryable.as_str(), "INTERNAL_RETRYABLE");
        assert_eq!(
            ErrorCode::ProtocolUpgradeRequired.as_str(),
            "PROTOCOL_UPGRADE_REQUIRED"
        );
        assert_eq!(
            serde_json::to_string(&ErrorCode::RevisionConflict).unwrap(),
            "\"REVISION_CONFLICT\""
        );
        assert_eq!(
            serde_json::from_str::<ErrorCode>("\"RUN_NOT_ACTIVE\"").unwrap(),
            ErrorCode::RunNotActive
        );
    }

    #[test]
    fn retryable_defaults_are_narrow() {
        assert!(ErrorCode::RateLimited.is_retryable_default());
        assert!(ErrorCode::InternalRetryable.is_retryable_default());
        assert!(ErrorCode::DeviceOffline.is_retryable_default());
        assert!(!ErrorCode::RevisionConflict.is_retryable_default());
        assert!(!ErrorCode::PermissionDenied.is_retryable_default());
        assert!(ServerError::new(ErrorCode::RateLimited, "稍后重试").retryable);
        assert!(!ServerError::new(ErrorCode::ActionDenied, "策略拒绝").retryable);
    }

    #[test]
    fn protocol_errors_map_to_stable_codes() {
        let cases = [
            (
                ProtocolError::UnsupportedVersion {
                    got: 99,
                    supported: 1,
                },
                ErrorCode::ProtocolUpgradeRequired,
            ),
            (
                ProtocolError::MalformedPayload("bad json".to_owned()),
                ErrorCode::ProtocolInvalidFrame,
            ),
            (
                ProtocolError::UnknownFrame("wat".to_owned()),
                ErrorCode::ProtocolInvalidFrame,
            ),
            (
                ProtocolError::UnsupportedKind("plugin.x".to_owned()),
                ErrorCode::PluginIncompatible,
            ),
        ];
        for (error, expected) in cases {
            let server_error = ServerError::from(error);
            assert_eq!(server_error.code, expected);
            assert!(!server_error.retryable);
        }
    }
}

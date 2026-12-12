//! 服务端错误模型（规范 6.2）。
//!
//! 内部错误只在服务端使用；跨越进程边界前必须折叠为 [`rein_protocol::ServerError`]：
//! 只暴露稳定错误码与安全消息，不携带 SQL、内部堆栈或其他账号资源是否存在的信息。
//!
//! 折叠规则集中在本模块，避免每个调用点各自拼错误码，出现同一故障多种表现。

use rein_domain::DomainError;
use rein_domain::ids::OpId;
use rein_protocol::{ErrorCode, ProtocolError, ServerError as ProtocolServerError};
use thiserror::Error;

use crate::policy::PolicyViolation;

/// 服务端内部错误。
///
/// 不实现 `Serialize`：对外只允许 [`ServerError::to_protocol`] 的结果，
/// 防止内部细节（表名、SQL、路径）随 `Debug`/`Display` 泄漏给客户端。
#[derive(Debug, Error)]
pub enum ServerError {
    /// 存储、网络或下游服务故障。细节只进服务端日志，不进对外消息。
    #[error("后端故障: {0}")]
    Backend(String),

    /// 同一 `op_id` 携带了不同的请求体：属于协议错误，不能返回旧结果冒充成功（规范 4.4）。
    #[error("同一 op_id 的请求体不一致: {op_id}")]
    IdempotencyConflict { op_id: OpId },

    /// 协议层校验失败（帧结构、事件种类、版本）。
    #[error(transparent)]
    Protocol(#[from] ProtocolError),

    /// 命令未通过 [`crate::policy::CommandPolicy`] 的白名单或形状校验。
    ///
    /// 与 [`ServerError::Protocol`] 分开保存：策略拒绝是“本端没有该投影”的能力边界，
    /// 折叠时借用既有错误码（`PLUGIN_INCOMPATIBLE` / `PROTOCOL_INVALID_FRAME`），
    /// 既不允许新增错误码，也不能把内部允许表原样暴露给客户端。
    #[error("命令未通过策略校验: {0}")]
    Policy(#[from] PolicyViolation),

    /// 领域规则校验失败（命令体不满足业务约束）。
    #[error(transparent)]
    Domain(#[from] DomainError),

    /// 未认证，或认证信息不足以执行该操作。
    #[error("未授权: {0}")]
    Unauthorized(&'static str),

    /// 请求的资源不属于已认证会话的账号（防串号，规范 4.3）。
    ///
    /// 覆盖两类情形：账号声明与请求不符（`agenda:` 流后缀不等于会话账号），以及
    /// 会话归属校验失败（`conv:` 流未登记给当前账号）。**会话不存在也复用本错误**：
    /// “不存在”与“不属于你”对调用方必须不可区分，否则错误码差异就成了会话枚举器。
    #[error("会话账号与请求账号不一致")]
    AccountMismatch,

    /// `expected_revision` 与当前 revision 不一致（文档类流的乐观并发控制）。
    #[error("revision 冲突: expected={expected} actual={actual}")]
    RevisionConflict { expected: u64, actual: u64 },

    /// 事务 outbox 入队失败。
    #[error("outbox 故障: {0}")]
    Outbox(String),
}

impl ServerError {
    /// 折叠为对外错误。
    ///
    /// `request_id` 会透传，便于用户反馈时与服务端日志对齐（规范 6.2 / 6.3）。
    /// `retryable` 一律取 [`ErrorCode::is_retryable_default`]：业务冲突、权限与协议
    /// 错误用同一请求重试不会变好，只能放大问题。
    #[must_use]
    pub fn to_protocol(&self, request_id: Option<String>) -> ProtocolServerError {
        let (code, message) = match self {
            Self::Backend(detail) => {
                tracing::error!(error = %self, detail = %detail, "后端故障，对外折叠为 INTERNAL_RETRYABLE");
                (
                    ErrorCode::InternalRetryable,
                    "服务端暂时不可用，请稍后重试".to_owned(),
                )
            }
            Self::IdempotencyConflict { op_id } => (
                ErrorCode::DuplicateOp,
                format!("同一 op_id 的请求体与首次提交不一致: {op_id}"),
            ),
            Self::Protocol(error) => {
                let mapped = ProtocolServerError::from(error.clone());
                (mapped.code, mapped.message)
            }
            // 策略拒绝复用既有错误码，不新增码：
            // - 种类/频道不受支持与 `ProtocolError::UnsupportedKind` 同义 → PLUGIN_INCOMPATIBLE；
            // - 载荷形状非法与 `ProtocolError::MalformedPayload` 同义 → PROTOCOL_INVALID_FRAME。
            // 两者都不可重试：同一请求重发只会再被拒一次。
            Self::Policy(violation) => match violation {
                PolicyViolation::UnsupportedKind | PolicyViolation::StreamKindMismatch => (
                    ErrorCode::PluginIncompatible,
                    format!("该事件种类不被服务端接受: {violation}"),
                ),
                PolicyViolation::InvalidPayload => (
                    ErrorCode::ProtocolInvalidFrame,
                    format!("命令载荷非法: {violation}"),
                ),
            },
            // 规范 6.2 的错误码里没有“领域校验失败”。
            // TODO(协议扩展): 待 `ErrorCode` 增加 `DOMAIN_VALIDATION_FAILED` 后改为该码，
            // 客户端届时按“修正请求”而不是“重试”处理。当前借用 INTERNAL_RETRYABLE，
            // 并在消息里说明是领域校验失败，避免客户端误当成网络抖动反复重试。
            Self::Domain(error) => {
                tracing::debug!(error = %error, "领域校验失败，待协议扩展错误码");
                (
                    ErrorCode::InternalRetryable,
                    "命令未通过领域校验（待协议扩展错误码 DOMAIN_VALIDATION_FAILED）".to_owned(),
                )
            }
            Self::Unauthorized(reason) => {
                tracing::debug!(reason = %reason, "拒绝未授权请求");
                (ErrorCode::PermissionDenied, "无权执行该操作".to_owned())
            }
            Self::AccountMismatch => (
                ErrorCode::AccountMismatch,
                "会话账号与请求账号不一致".to_owned(),
            ),
            Self::RevisionConflict { expected, actual } => (
                ErrorCode::RevisionConflict,
                format!("revision 冲突：期望 {expected}，当前 {actual}"),
            ),
            Self::Outbox(detail) => {
                tracing::error!(error = %self, detail = %detail, "outbox 故障，对外折叠为 INTERNAL_RETRYABLE");
                (
                    ErrorCode::InternalRetryable,
                    "事件投递暂不可用，请稍后重试".to_owned(),
                )
            }
        };

        let error = ProtocolServerError::new(code, message);
        match request_id {
            Some(request_id) => error.with_request_id(request_id),
            None => error,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rein_protocol::ErrorCode;

    fn op() -> OpId {
        OpId::new()
    }

    #[test]
    fn idempotency_conflict_maps_to_duplicate_op() {
        let error = ServerError::IdempotencyConflict { op_id: op() };
        let mapped = error.to_protocol(Some("req_1".to_owned()));
        assert_eq!(mapped.code, ErrorCode::DuplicateOp);
        assert!(!mapped.retryable);
        assert_eq!(mapped.request_id.as_deref(), Some("req_1"));
    }

    #[test]
    fn revision_conflict_is_not_retryable_and_keeps_numbers() {
        let mapped = ServerError::RevisionConflict {
            expected: 3,
            actual: 5,
        }
        .to_protocol(None);
        assert_eq!(mapped.code, ErrorCode::RevisionConflict);
        assert!(!mapped.retryable);
        assert!(mapped.message.contains('3') && mapped.message.contains('5'));
        assert!(mapped.request_id.is_none());
    }

    #[test]
    fn auth_failures_map_to_permission_and_account_codes() {
        assert_eq!(
            ServerError::Unauthorized("missing session")
                .to_protocol(None)
                .code,
            ErrorCode::PermissionDenied
        );
        assert_eq!(
            ServerError::AccountMismatch.to_protocol(None).code,
            ErrorCode::AccountMismatch
        );
    }

    #[test]
    fn protocol_errors_keep_their_mapping() {
        let mapped = ServerError::Protocol(ProtocolError::MalformedPayload("x".to_owned()))
            .to_protocol(None);
        assert_eq!(mapped.code, ErrorCode::ProtocolInvalidFrame);
        assert!(!mapped.retryable);
    }

    #[test]
    fn unsupported_version_keeps_protocol_upgrade_required() {
        // 版本不匹配必须告诉客户端“升级”，不能折叠成通用的 PROTOCOL_INVALID_FRAME，
        // 否则客户端会按协议缺陷上报而不是升级客户端。
        let mapped = ServerError::Protocol(ProtocolError::UnsupportedVersion {
            got: 99,
            supported: 1,
        })
        .to_protocol(None);
        assert_eq!(mapped.code, ErrorCode::ProtocolUpgradeRequired);
        assert_eq!(mapped.code.as_str(), "PROTOCOL_UPGRADE_REQUIRED");
        assert!(!mapped.retryable);
    }

    #[test]
    fn domain_validation_is_retryable_but_labelled() {
        // 规范 6.2 缺少领域校验码：临时借用 INTERNAL_RETRYABLE，消息必须说明原因。
        let mapped = ServerError::Domain(DomainError::EmptyTitle).to_protocol(None);
        assert_eq!(mapped.code, ErrorCode::InternalRetryable);
        assert!(mapped.retryable);
        assert!(mapped.message.contains("领域校验"));
    }

    #[test]
    fn backend_and_outbox_map_to_retryable_internal() {
        for error in [
            ServerError::Backend("pg: connection reset".to_owned()),
            ServerError::Outbox("queue full".to_owned()),
        ] {
            let mapped = error.to_protocol(None);
            assert_eq!(mapped.code, ErrorCode::InternalRetryable);
            assert!(mapped.retryable);
            // 内部细节不得出现在对外消息里。
            assert!(!mapped.message.contains("pg:"));
            assert!(!mapped.message.contains("queue"));
        }
    }
}

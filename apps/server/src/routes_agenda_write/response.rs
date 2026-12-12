//! 日程写端点的子模块：response

#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::submit::*;
#[allow(unused_imports)]
use super::*;

/// `POST` 的 ACK / 失败 → HTTP 响应。
pub(crate) fn upsert_outcome_response(
    state: &AppState,
    account_id: AccountId,
    outcome: BlockingOutcome,
) -> Response {
    match outcome {
        BlockingOutcome::Ack(ack) => {
            match ack.status {
                AckStatus::Accepted => {
                    state.metrics().record_command(CommandOutcome::Accepted);
                    state.metrics().record_event_appended();
                    // 已在线并订阅 `agenda:<acc>` 的 WS 会话只能靠扇出看到这次写入。
                    // `Duplicate` 不扇出：首次提交时已经投递过。
                    if let Some(event) = ack.event.as_ref() {
                        state.fanout_event(account_id, event);
                    }
                }
                AckStatus::Duplicate => {
                    state.metrics().record_command(CommandOutcome::Duplicate);
                }
                AckStatus::Rejected => {
                    state.metrics().record_command(CommandOutcome::Rejected);
                }
            }
            if ack.status == AckStatus::Rejected {
                return rejected_ack_response(&ack);
            }
            created_response(&ack)
        }
        failure => write_failure_response(state, account_id, failure),
    }
}

/// `DELETE` 的 ACK / 幂等空结果 / 失败 → HTTP 响应。
pub(crate) fn delete_outcome_response(
    state: &AppState,
    account_id: AccountId,
    outcome: BlockingOutcome,
) -> Response {
    match outcome {
        BlockingOutcome::Ack(ack) => {
            match ack.status {
                AckStatus::Accepted => {
                    state.metrics().record_command(CommandOutcome::Accepted);
                    state.metrics().record_event_appended();
                    if let Some(event) = ack.event.as_ref() {
                        state.fanout_event(account_id, event);
                    }
                }
                AckStatus::Duplicate => {
                    state.metrics().record_command(CommandOutcome::Duplicate);
                }
                AckStatus::Rejected => {
                    state.metrics().record_command(CommandOutcome::Rejected);
                }
            }
            if ack.status == AckStatus::Rejected {
                return rejected_ack_response(&ack);
            }
            deleted_response(&ack)
        }
        // 条目本来就不存在：幂等成功，不写事件、不分配 seq。
        BlockingOutcome::Missing => StatusCode::NO_CONTENT.into_response(),
        failure => write_failure_response(state, account_id, failure),
    }
}

/// 除 ACK 之外的失败结果 → 500 / 提交错误映射（细节只进日志）。
pub(crate) fn write_failure_response(
    state: &AppState,
    account_id: AccountId,
    outcome: BlockingOutcome,
) -> Response {
    match outcome {
        BlockingOutcome::Missing => {
            // 只有 DELETE 会产生 Missing，走到这里说明调用点接错了。
            tracing::error!(
                account = %account_id,
                "写入端点收到了只属于删除的「条目不存在」结果"
            );
            internal_error("日程写入失败，请稍后重试")
        }
        BlockingOutcome::Invalid(reason) => {
            state.metrics().record_command(CommandOutcome::Rejected);
            bad_request(&reason)
        }
        BlockingOutcome::Unavailable(detail) => {
            tracing::error!(
                account = %account_id,
                detail = %detail,
                "读不到日程投影，无法计算 revision"
            );
            internal_error("服务端读不到该账号的日程历史，无法计算 revision，请稍后重试")
        }
        BlockingOutcome::Encode(detail) => {
            tracing::error!(
                account = %account_id,
                detail = %detail,
                "已校验的日程条目无法序列化"
            );
            internal_error("日程条目无法编码，请稍后重试")
        }
        BlockingOutcome::Rejected(error) => {
            state.metrics().record_command(CommandOutcome::Rejected);
            // 审计：只记「谁、为什么、对哪个流」，不记载荷（载荷是用户数据）。
            tracing::warn!(
                audit = true,
                account = %account_id,
                reason = "submit_rejected",
                error = %error,
                "HTTP 日程写入被拒绝（审计）"
            );
            submit_failure_response(&error)
        }
        BlockingOutcome::Ack(_) => {
            tracing::error!(account = %account_id, "写入结果被当成失败处理");
            internal_error("日程写入失败，请稍后重试")
        }
    }
}

/// `Accepted` / `Duplicate` 的统一 201 响应。
///
/// `item_id` / `revision` 取自信任源 `ack.event`（`Duplicate` 时是**首次**的权威事件），
/// 而不是本次请求临时生成的值：这样重试返回的 `item_id` / `revision` 与 `GET` 看到的历史
/// 完全一致，也不会出现「重试时算了个新 revision」这种撕裂。
pub(crate) fn created_response(ack: &Ack) -> Response {
    let Some(seq) = ack.seq else {
        tracing::error!("日程 ACK 缺少 seq");
        return internal_error("服务端返回的日程回执缺少 seq");
    };
    let Some(event) = ack.event.as_ref() else {
        tracing::error!("日程 ACK 缺少权威事件");
        return internal_error("服务端返回的日程回执缺少权威事件");
    };
    let Some(item_id) = event
        .payload
        .get("id")
        .and_then(Value::as_str)
        .and_then(parse_entity_id)
    else {
        tracing::error!(seq, "日程 ACK 的权威事件缺少可回显的 id");
        return internal_error("服务端返回的日程回执不完整");
    };
    let Some(revision) = event.payload.get("revision").and_then(Value::as_u64) else {
        tracing::error!(seq, "日程 ACK 的权威事件缺少 revision");
        return internal_error("服务端返回的日程回执不完整");
    };
    (
        StatusCode::CREATED,
        Json(json!({
            // 规范化为带前缀的文本：`GET` 的 `item_id` 也是这个形状，调用方不必猜。
            "item_id": item_id.to_string(),
            "revision": revision,
            "seq": seq,
        })),
    )
        .into_response()
}

/// 删除成功（或幂等重放）的 200 响应。
pub(crate) fn deleted_response(ack: &Ack) -> Response {
    let Some(seq) = ack.seq else {
        tracing::error!("日程删除 ACK 缺少 seq");
        return internal_error("服务端返回的日程回执缺少 seq");
    };
    let Some(event) = ack.event.as_ref() else {
        tracing::error!("日程删除 ACK 缺少权威事件");
        return internal_error("服务端返回的日程回执缺少权威事件");
    };
    let Some(item_id) = event
        .payload
        .get("id")
        .and_then(Value::as_str)
        .and_then(parse_entity_id)
    else {
        tracing::error!(seq, "日程删除 ACK 的权威事件缺少可回显的 id");
        return internal_error("服务端返回的日程回执不完整");
    };
    (
        StatusCode::OK,
        Json(json!({ "item_id": item_id.to_string(), "seq": seq })),
    )
        .into_response()
}

/// 把领域 `validate()` 的错误归类成可执行的中文 400 原因。
///
/// 不透传 `DomainError::Display`：它面向日志（带内部 kind 与原始值），不是面向调用方的
/// 「改哪一个字段」。
/// 请求形状 / 语义非法的 400 响应（与 `routes_run`、`routes_conv` 同一个错误码）。
pub(crate) fn bad_request(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": ErrorCode::ProtocolInvalidFrame.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

/// `submit` 的错误 → HTTP 响应。
///
/// 折叠规则与 WS 路径共用 `ServerError::to_protocol`，只在这里决定状态码。
pub(crate) fn submit_failure_response(error: &CoreServerError) -> Response {
    let protocol = error.to_protocol(None);
    rejection_response(protocol.code, &protocol.message, protocol.retry_after_ms)
}

/// 统一的「写入被拒绝」响应。
///
/// 状态码映射（与消息端点一致）：
/// - `ACCOUNT_MISMATCH` → 403（越权/串号）；
/// - `RATE_LIMITED` → 429，并带回 `retry_after_ms`；
/// - `DUPLICATE_OP` → 409（同一个幂等键配了不同的请求体）；
/// - `INTERNAL_RETRYABLE` → 500：服务端故障不是「改请求就能修好」的 422；
/// - 其余（策略/协议/领域校验失败）→ 422：请求本身需要修正。
pub(crate) fn rejection_response(
    code: ErrorCode,
    message: &str,
    retry_after_ms: Option<u64>,
) -> Response {
    let status = match code {
        ErrorCode::AccountMismatch => StatusCode::FORBIDDEN,
        ErrorCode::RateLimited => StatusCode::TOO_MANY_REQUESTS,
        ErrorCode::DuplicateOp => StatusCode::CONFLICT,
        ErrorCode::InternalRetryable => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::UNPROCESSABLE_ENTITY,
    };
    let body = match retry_after_ms {
        Some(retry_after_ms) => json!({
            "error": code.as_str(),
            "message": message,
            "retry_after_ms": retry_after_ms,
        }),
        None => json!({
            "error": code.as_str(),
            "message": message,
        }),
    };
    (status, Json(body)).into_response()
}

/// `Rejected` ACK → HTTP 响应（`submit` 目前只返回 `Err`，这里仍然兜住所有分支）。
pub(crate) fn rejected_ack_response(ack: &Ack) -> Response {
    match ack.error.as_ref() {
        Some(error) => rejection_response(error.code, &error.message, error.retry_after_ms),
        None => internal_error("服务端拒绝了日程写入，但没有给出原因"),
    }
}

/// 500：服务端内部故障（细节只进日志）。
pub(crate) fn internal_error(message: &str) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({
            "error": ErrorCode::InternalRetryable.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

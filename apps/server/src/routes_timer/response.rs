//! 番茄钟端点的子模块：response

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::fold::*;
#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::submit::*;
#[allow(unused_imports)]
use super::*;

/// 阻塞线程的结果 → HTTP 响应。
pub(crate) fn timer_outcome_response(
    state: &AppState,
    account_id: AccountId,
    outcome: TimerOutcome,
) -> Response {
    match outcome {
        TimerOutcome::Ack(timer_ack) => {
            let TimerAck { ack, focus_event } = *timer_ack;
            match ack.status {
                AckStatus::Accepted => {
                    state.metrics().record_command(CommandOutcome::Accepted);
                    state.metrics().record_event_appended();
                    // 已在线并订阅了 `timer:main` 的 WS 会话只能靠扇出看到这次变更：
                    // 落库只服务后来的补发与 `GET`。`Duplicate` 不扇出——首次提交时
                    // 已经投递过，再投一次只会触发客户端去重。
                    if let Some(event) = ack.event.as_ref() {
                        state.fanout_event(account_id, event);
                    }
                    // 专注记录是另一个流的独立事件，同样要扇出：订阅了 `agenda:<账号>`
                    // 的会话（日程页）必须立刻看到这条新条目，而不是等到下次轮询。
                    if let Some(event) = focus_event.as_ref() {
                        state.metrics().record_event_appended();
                        state.fanout_event(account_id, event);
                    }
                }
                AckStatus::Duplicate => {
                    state.metrics().record_command(CommandOutcome::Duplicate);
                }
                AckStatus::Rejected => {
                    state.metrics().record_command(CommandOutcome::Rejected);
                    // `submit` 目前只以 `Err` 表达拒绝，这里仍然兜住所有分支。
                    return match ack.error.as_ref() {
                        Some(error) => {
                            rejection_response(error.code, &error.message, error.retry_after_ms)
                        }
                        None => internal_error("服务端拒绝了番茄钟写入，但没有给出原因"),
                    };
                }
            }
            applied_response(&ack)
        }
        TimerOutcome::Domain(error) => domain_failure_response(account_id, &error),
        TimerOutcome::FoldFailed(failure) => fold_failure_response(account_id, failure),
        TimerOutcome::Encode(detail) => {
            tracing::error!(
                account = %account_id,
                detail = %detail,
                "已校验的番茄钟快照无法序列化"
            );
            internal_error("番茄钟状态无法编码，请稍后重试")
        }
        TimerOutcome::Rejected(error) => {
            state.metrics().record_command(CommandOutcome::Rejected);
            // 审计：只记「谁、为什么、对哪个流」，不记载荷（载荷是用户数据）。
            tracing::warn!(
                audit = true,
                account = %account_id,
                reason = "submit_rejected",
                error = %error,
                "HTTP 番茄钟写入被拒绝（审计）"
            );
            submit_failure_response(&error)
        }
    }
}

/// `Accepted` 与 `Duplicate` 的统一 200 响应。
///
/// 字段取自信任源 `ack.event`（`Duplicate` 时是**首次**的权威事件），而不是本次请求
/// 临时算出的值：这样重试返回的 `revision` / `status` 与 `GET` 看到的历史完全一致。
/// `remaining_ms` 则按**当前**服务端时刻重算——倒计时本来就随时间变化，重放一次旧值
/// 反而会让壳以为时间停住了。
pub(crate) fn applied_response(ack: &Ack) -> Response {
    let Some(seq) = ack.seq else {
        tracing::error!("番茄钟 ACK 缺少 seq");
        return internal_error("服务端返回的番茄钟回执缺少 seq");
    };
    let Some(event) = ack.event.as_ref() else {
        tracing::error!("番茄钟 ACK 缺少权威事件");
        return internal_error("服务端返回的番茄钟回执缺少权威事件");
    };
    // 载荷是本端点自己写出的 `TimerDoc` 快照；解不出来说明写入路径与读路径分叉了，
    // 只能 500，不能凭字段猜一份状态回给客户端。
    let Ok(doc) = serde_json::from_value::<TimerDoc>(event.payload.clone()) else {
        tracing::error!(seq, "番茄钟 ACK 的权威事件载荷无法解码");
        return internal_error("服务端返回的番茄钟回执不完整");
    };
    let now = Timestamp::system_now();
    (
        StatusCode::OK,
        Json(json!({
            "revision": doc.revision,
            "status": doc.status.as_str(),
            "mode": doc.mode.as_str(),
            "ends_at_server_ms": doc.ends_at_server_ms.map(Timestamp::as_millis),
            "remaining_ms": doc.remaining_ms(now),
            // 正计时没有「剩余」，读数在这里；别的模式为 null。
            "elapsed_ms": doc.elapsed_ms(now),
            // 正在执行的计划（颗列表 + 当前第几颗）；没有计划为 null。
            "plan": doc.plan.as_ref(),
            "seq": seq,
        })),
    )
        .into_response()
}

/// 领域错误 → HTTP 响应。
///
/// - `InvalidTimerTransition` → 409 `TIMER_INVALID_TRANSITION`：请求本身没错，是**当前状态**
///   不接受这条命令（idle 下 `pause`、paused 下再 `pause`）。客户端应先查状态再重发，
///   盲目重试同一请求永远不会成功；
/// - `InvalidTimerConfig` → 400：请求体要改（正常路径上 `parse_command` 已经拦下，
///   这里兜住 `apply` 内部的二次校验）；
/// - 其余（时间戳溢出等）→ 500：不是「改请求就能修好」的问题。
pub(crate) fn domain_failure_response(account_id: AccountId, error: &DomainError) -> Response {
    match error {
        DomainError::InvalidTimerTransition { from, command } => {
            tracing::debug!(
                account = %account_id,
                from = %from,
                command = %command,
                "番茄钟命令在当前状态下不合法（不写事件）"
            );
            (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": TIMER_INVALID_TRANSITION,
                    "message": format!(
                        "当前状态是 {from}，不能执行 {command}；请先查询 GET /v1/timer 再决定下一条命令"
                    ),
                })),
            )
                .into_response()
        }
        DomainError::InvalidTimerConfig(reason) => {
            invalid_request(&format!("config 非法：{reason}"))
        }
        other => {
            tracing::error!(
                account = %account_id,
                error = %other,
                "番茄钟命令未通过领域校验"
            );
            internal_error("番茄钟命令未通过领域校验，请稍后重试")
        }
    }
}

/// `submit` 的错误 → HTTP 响应。
///
/// 折叠规则与 WS 路径共用 `ServerError::to_protocol`，只在这里决定状态码。
pub(crate) fn submit_failure_response(error: &CoreServerError) -> Response {
    let protocol = error.to_protocol(None);
    rejection_response(protocol.code, &protocol.message, protocol.retry_after_ms)
}

/// 统一的「写入被拒绝」响应（状态码映射与消息、日程写端点一致）。
///
/// - `ACCOUNT_MISMATCH` → 403（越权/串号）；
/// - `RATE_LIMITED` → 429，并带回 `retry_after_ms`；
/// - `DUPLICATE_OP` → 409（同一个幂等键配了别的请求）;
/// - `INTERNAL_RETRYABLE` → 500：服务端故障不是「改请求就能修好」的 422；
/// - 其余（策略/协议）→ 422：请求本身需要修正。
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

//! 番茄钟端点的子模块：handler

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::fold::*;
#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::response::*;
#[allow(unused_imports)]
use super::submit::*;
#[allow(unused_imports)]
use super::*;

/// `GET /v1/timer`：返回该账号番茄钟的当前状态（服务端折叠 + 服务端时钟）。
///
/// 流固定为 [`StreamId::timer`]（`timer:main`），账号来自 [`AccountAuth`]，调用方无法请求
/// 别人的流。
///
/// 响应字段：
/// | 字段 | 含义 |
/// | --- | --- |
/// | `revision` | 文档版本；空流为 0 |
/// | `status` | `idle` / `running` / `paused` |
/// | `mode` | `focus` / `short_break` / `long_break` / `count_up`（正计时） |
/// | `config` | 阶段时长与长休周期 |
/// | `cycle_index` | 已完成的专注次数 |
/// | `started_at_server_ms` / `ends_at_server_ms` | 服务端锚点，空闲时为 `null` |
/// | `remaining_ms` | 服务端算出的剩余毫秒；空闲为 `null`，暂停为冻结值，正计时恒为 `null` |
/// | `elapsed_ms` | **正计时**已累计毫秒；其它模式为 `null` |
/// | `plan` | 正在执行的计划 `{ rounds, index }`；没有计划为 `null` |
/// | `server_now_ms` | 服务端当前时刻（客户端据此做平滑倒计时） |
/// | `updated_by` | 最后一条命令的设备（HTTP 请求是派生的合成设备） |
/// | `cursor` | 本次快照覆盖到的流高水位 |
/// | `corrupt_events` | 折叠时跳过的坏载荷数（投影路径恒为 0，见模块文档） |
/// | `source` | 内部诊断字段：`projection` / `fold`（不属于协议契约） |
///
/// 409 `RESYNC_REQUIRED` 表示历史已不可增量读取（裁剪/空洞）：宁可要求重新同步，
/// 也不返回一份看起来完整、实际缺事件的残段。
pub(crate) async fn get_timer(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    // 优先用投影：追平流高水位时它就是同一份历史的折叠结果，查询是 O(1)。
    // 服务端时刻在读到状态之后取：它要回答「这份状态在**返回时**还剩多久」。
    let now = Timestamp::system_now();
    match state.with_ports(|ports| ports.timer_projection(account_id)) {
        Ok(ProjectionView::Ready(view)) => match decode_projected_timer(view) {
            Ok((doc, cursor)) => {
                // 空流 = 空闲：一个还没用过番茄钟的账号，idle 就是正确状态。
                let doc = doc.unwrap_or_else(|| TimerDoc::new(http_device(account_id)));
                (
                    StatusCode::OK,
                    Json(timer_view(&doc, now, cursor, 0, "projection")),
                )
                    .into_response()
            }
            // 投影行解不开：派生视图坏了不该 500，回退折叠由权威事件决定状态。
            Err(reason) => {
                tracing::warn!(
                    account = %account_id,
                    reason = %reason,
                    "番茄钟投影不可用，回退到折叠"
                );
                fold_timer_response(&state, account_id)
            }
        },
        // 内存后端没有投影表 / 投影落后于流高水位（告警已在 backend 里记过）。
        Ok(ProjectionView::Unsupported | ProjectionView::Stale) => {
            fold_timer_response(&state, account_id)
        }
        // 投影行本身解不开（ID / seq 坏了）：回退折叠，而不是把派生视图的损坏升级成 500。
        Err(BackendError::Store(StoreError::Corrupt(detail))) => {
            tracing::warn!(
                account = %account_id,
                detail = %detail,
                "番茄钟投影损坏，回退到折叠"
            );
            fold_timer_response(&state, account_id)
        }
        Err(error) => {
            tracing::error!(
                account = %account_id,
                error = %error,
                "读取番茄钟投影失败"
            );
            internal_error("读取番茄钟失败，请稍后重试")
        }
    }
}

/// `POST /v1/timer`：把一条语义命令应用到当前番茄钟状态上。
///
/// 请求体 `{ "command": "start" | "pause" | "resume" | "reset" | "skip" | "complete" |
/// "update_config" | "start_count_up" | "start_plan", "config": { ... }, "rounds": [...] }`：
/// `config` 只在 `update_config` 时接受，`rounds` 只在 `start_plan` 时接受。
/// `complete` 与 `skip` 同义（结束当前阶段、进入下一阶段），见模块文档。
///
/// 成功（含幂等重放）返回
/// `200 { revision, status, mode, ends_at_server_ms, remaining_ms, elapsed_ms, plan, seq }`；
/// 非法迁移 409 `TIMER_INVALID_TRANSITION`；非法配置 400；限流 429 + `retry_after_ms`；
/// 三种失败都**不写事件**。
///
/// 结束一个专注段时，本端点还会向 `agenda:<账号>` 追加一条 `rein.focus` 日程记录；
/// 它不影响本响应，读它请用 `GET /v1/agenda`。
pub(crate) async fn change_timer(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    // `Option<Json<_>>`：缺少请求体、JSON 非法或 `content-type` 不对都落成 `None`，
    // 由这里给出与其他 HTTP 端点一致的 JSON 400，而不是 axum 的纯文本拒绝页。
    let Some(Json(body)) = body else {
        return invalid_request(&format!(
            "请求体必须是 JSON 对象：{{ \"command\": \"{}\" }}",
            COMMAND_NAMES.join("\" | \"")
        ));
    };
    let parsed = match parse_command(&body) {
        Ok(parsed) => parsed,
        Err(reason) => {
            // 校验失败**不写事件**：这正是「非法命令不落库」的落点。日志只记原因。
            tracing::debug!(
                account = %account_id,
                reason = %reason,
                "番茄钟写入的请求体未通过校验（不写事件）"
            );
            return invalid_request(&reason);
        }
    };
    let op_id = match op_id_from_headers(&headers) {
        Ok(op_id) => op_id,
        Err(response) => return response,
    };

    let now = Timestamp::system_now();
    // 限流必须在 `submit` 之前（见模块文档），也必须在拿下写锁之前：
    // 被限流的请求不该和真正的写入争同一把锁。
    if let Err(retry_after_ms) = state.write_limiter().try_acquire(account_id, now) {
        state.metrics().record_command(CommandOutcome::RateLimited);
        let limit = state.write_limiter().config();
        tracing::warn!(
            audit = true,
            account = %account_id,
            reason = "rate_limited",
            retry_after_ms,
            per_second = limit.per_second_rate(),
            burst = limit.burst_capacity(),
            "HTTP 番茄钟写入被限流（审计）"
        );
        return rejection_response(
            ErrorCode::RateLimited,
            "番茄钟写入过于频繁，请按 retry_after_ms 退避后重试",
            Some(retry_after_ms),
        );
    }

    let draft = TimerDraft {
        account_id,
        // HTTP 请求没有设备身份，按账号派生一个稳定的合成设备（见 [`http_device`]）。
        device_id: http_device(account_id),
        op_id,
        command: parsed.command,
        name: parsed.name,
    };
    // 同步 SQLite 写会阻塞线程；直接 `.await` 会让若干并发写占满 tokio worker，
    // 表现为「无关连接突然卡住」（与消息端点、日程写端点同一理由）。
    // 锁在闭包内获取、闭包内释放，不跨 await。
    let state_for_submit = Arc::clone(&state);
    let outcome =
        match tokio::task::spawn_blocking(move || submit_timer(&state_for_submit, draft)).await {
            Ok(outcome) => outcome,
            Err(error) => {
                // blocking 任务 panic 会返回 `JoinError`；不能 unwrap，否则客户端只看到
                // 连接被关闭而没有任何错误码。
                tracing::error!(
                    account = %account_id,
                    error = %error,
                    "HTTP 番茄钟写入的提交线程 panic"
                );
                return internal_error("番茄钟写入失败，请稍后重试");
            }
        };
    timer_outcome_response(&state, account_id, outcome)
}

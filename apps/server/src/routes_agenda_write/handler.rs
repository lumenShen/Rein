//! 日程写端点的子模块：handler

#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::response::*;
#[allow(unused_imports)]
use super::submit::*;
#[allow(unused_imports)]
use super::*;

/// `POST /v1/agenda`：新建或整份更新一条日程。
///
/// 请求体字段见 [`parse_upsert`]；`item_id` 省略或为 `null` 时由服务端生成。
/// `idempotency-key` 请求头可选：同一个键重发返回首次的 `seq` / `revision` / `item_id`，
/// 且不产生第二条事件。
///
/// 响应：`201 { "item_id": "ent_...", "revision": <u64>, "seq": <u64> }`。
/// 校验失败：400（不写事件）；限流：429 + `retry_after_ms`；幂等键复用但请求体不同：409。
pub(crate) async fn create_agenda_item(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    // `Option<Json<_>>`：缺少请求体、JSON 非法或 `content-type` 不对都落成 `None`，
    // 由这里给出与其他 HTTP 端点一致的 JSON 400，而不是 axum 的纯文本拒绝页。
    let Some(Json(body)) = body else {
        return invalid_request(
            "请求体必须是 JSON 对象：{ \"title\": \"...\", \"start_at_utc\": <UTC 毫秒>, \"end_at_utc\": <UTC 毫秒> }",
        );
    };
    let parsed = match parse_upsert(&body, account_id) {
        Ok(parsed) => parsed,
        Err(reason) => {
            // 校验失败**不写事件**：这正是「写时挡住坏载荷」的落点。日志里只记原因，
            // 不记载荷（标题与时间是用户数据）。
            tracing::debug!(
                account = %account_id,
                reason = %reason,
                "日程写入的请求体未通过校验（不写事件）"
            );
            return invalid_request(&reason);
        }
    };
    let op_id = match op_id_from_headers(&headers) {
        Ok(op_id) => op_id,
        Err(response) => return response,
    };

    let now = Timestamp::system_now();
    // 限流必须在 `submit` 之前（见模块文档），也必须在拿下 `CommandService` 的锁之前：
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
            "HTTP 日程写入被限流（审计）"
        );
        return rejection_response(
            ErrorCode::RateLimited,
            "日程写入过于频繁，请按 retry_after_ms 退避后重试",
            Some(retry_after_ms),
        );
    }

    let draft = UpsertDraft {
        context: CommandContext {
            account_id,
            device_id: http_device(account_id),
            // 事件 `server_ts` 用服务端时刻：客户端时间只用于展示，排序只认 `seq`。
            received_at: now,
        },
        stream_id: StreamId::agenda(account_id),
        op_id,
        item: parsed.item,
        item_id_supplied: parsed.item_id_supplied,
        source_entity_id_supplied: parsed.source_entity_id_supplied,
        provided: parsed.provided,
    };
    let state_for_submit = Arc::clone(&state);
    let outcome =
        match tokio::task::spawn_blocking(move || submit_upsert(&state_for_submit, draft)).await {
            Ok(outcome) => outcome,
            Err(error) => {
                // blocking 任务 panic 会返回 `JoinError`；不能 unwrap，否则客户端只看到
                // 连接被关闭而没有任何错误码。
                tracing::error!(
                    account = %account_id,
                    error = %error,
                    "HTTP 日程写入的提交线程 panic"
                );
                return internal_error("日程提交失败，请稍后重试");
            }
        };
    upsert_outcome_response(&state, account_id, outcome)
}

/// `DELETE /v1/agenda/{item_id}`：硬删除一条日程。
///
/// `item_id` 接受 `ent_<uuid>` 与裸 UUID 两种写法（与读侧 `parse_entity_id` 同规则，
/// 也与 `AgendaFold` 处理删除事件时一致）：一个表示差异不该让重试永远失败。
///
/// 响应：写入了删除事件 → `200 { "item_id": "ent_...", "seq": <u64> }`；
/// 条目本来就不存在 → `204`（幂等，不写事件）；限流 → 429。
pub(crate) async fn delete_agenda_item(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(raw_item_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Some(item_id) = parse_entity_id(&raw_item_id) else {
        return invalid_request("item_id 必须是 ent_<uuid> 或裸 UUID");
    };
    let op_id = match op_id_from_headers(&headers) {
        Ok(op_id) => op_id,
        Err(response) => return response,
    };

    let now = Timestamp::system_now();
    // 删除也要过限流，且同样在扫描投影与 `submit` 之前：投影扫描是 O(事件数)，
    // 允许无配额的重复删除请求等于给出一个便宜的放大入口。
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
            "HTTP 日程删除被限流（审计）"
        );
        return rejection_response(
            ErrorCode::RateLimited,
            "日程写入过于频繁，请按 retry_after_ms 退避后重试",
            Some(retry_after_ms),
        );
    }

    let draft = DeleteDraft {
        context: CommandContext {
            account_id,
            device_id: http_device(account_id),
            received_at: now,
        },
        stream_id: StreamId::agenda(account_id),
        op_id,
        item_id,
    };
    let state_for_submit = Arc::clone(&state);
    let outcome =
        match tokio::task::spawn_blocking(move || submit_delete(&state_for_submit, draft)).await {
            Ok(outcome) => outcome,
            Err(error) => {
                tracing::error!(
                    account = %account_id,
                    item_id = %item_id,
                    error = %error,
                    "HTTP 日程删除的提交线程 panic"
                );
                return internal_error("日程删除失败，请稍后重试");
            }
        };
    delete_outcome_response(&state, account_id, outcome)
}

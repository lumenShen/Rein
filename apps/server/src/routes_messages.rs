//! 消息的 HTTP 读写端点（`POST/GET /v1/conversations/{conversation_id}/messages`）。
//!
//! # 为什么需要这两个端点
//!
//! 网关此前只通过 WebSocket 的 `ClientFrame::Command` 接收写入，而 NSH 运行时只提供
//! HTTP `fetch`、没有 WebSocket：没有这两个端点，这类客户端能打包却永远连不上服务器。
//! 它们是**同一套**写/读路径的另一个入口，不是第二份消息存储：
//!
//! - 写：`CommandService::submit`——策略白名单、幂等、`conv:` 归属与 `seq` 定序都只有它
//!   一处实现；
//! - 读：`Backend::replay_page`——与订阅补发、`GET /v1/runs/{run_id}` 共用同一套分页语义。
//!
//! # 为什么 HTTP 写也必须走 `submit`
//!
//! 绕过它直接 `append` 事件会立刻产生三份互相矛盾的真相：HTTP 写入不经过策略校验，
//! 同一个幂等键重试会写出第二条事件，且 HTTP 与 WS 写入交错时 `seq` 可能出现空洞
//! （客户端 cursor 永久卡死）。策略、定序与幂等只能有**一个**实现；HTTP 只是新的入口，
//! 因此这里照抄 `handle_client_frame` 的 `Command` 分支：先在 async 上下文外做限流判定，
//! 再把 `submit` 放进 `spawn_blocking`（同步 SQLite 写会阻塞 tokio worker）。
//!
//! # 为什么未登记与“不属于你”返回同一个 403
//!
//! 会话归属是写路径的授权依据。若“不存在”返回 404、“不属于你”返回 403，任何人就能用
//! 错误码差异枚举哪些 `conv_<uuid>` 真实存在，再针对性尝试越权读写。两种情形因此使用
//! 同一条响应体（连 `conversation_id` 都不回显），让它们不可区分。
//!
//! # 为什么轮询超过高水位不返回 409
//!
//! `GET` 是 HTTP 客户端唯一的接收通道，客户端会带着本地 cursor 反复轮询。如果它在两次
//! 轮询之间错过了保留窗口（或服务端换了实例），`after_seq > 高水位` 只说明“这次没有新
//! 数据”，不说明本地状态不可信——把它当成 `RESYNC_REQUIRED` 会让正常轮询变成错误。
//! 因此这里返回 200 + 空列表 + `cursor = 高水位`，客户端据此对齐一次即可继续轮询。
//! 真正不可增量读取的情形（历史被裁剪、中段空洞）仍由 `replay_page` 的
//! `SnapshotRequired` 判定，按 409 `RESYNC_REQUIRED` 如实上报，绝不返回残缺历史。
//!
//! # 为什么发消息要推进会话列表的 `updated_at`
//!
//! 侧栏（`GET /v1/conversations`）按“最近活动”排序，而“有活动”的唯一权威信号是
//! **消息被接受**。因此只在 `AckStatus::Accepted` 之后推进 `conversation_index.updated_at`
//! （`touch_only = true`：只动时间，不改标题）：
//!
//! - `Duplicate` **不推进**：幂等重放只是把首次 ACK 再回一次，并没有新事实发生；
//!   如果重放也推进，客户端每次重试都会把该会话顶到列表最前，侧栏顺序会被重试风暴
//!   而不是用户行为驱动；
//! - `Rejected` 不推进：请求没有被接受，事件根本没有落库；
//! - 索引写入失败**不影响返回值**：消息已经落库（`Accepted` 是权威事实），索引是派生
//!   视图。把已提交的消息说成 500 会让客户端重试，而重试只会得到 `Duplicate`（按上面的
//!   规则不再推进），这条消息就永远无法把会话顶到最前。失败只记日志，列表排序暂时落后，
//!   但绝不丢消息。

use std::str::FromStr;
use std::sync::{Arc, PoisonError};

use axum::Json;
use axum::extract::{Path, RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use rein_domain::ids::{AccountId, ConversationId, DeviceId, MessageId, OpId, StreamId};
use rein_domain::time::Timestamp;
use std::collections::BTreeMap;

use rein_protocol::event::{MESSAGE_COMMITTED, MESSAGE_CREATED};
use rein_protocol::{Ack, AckStatus, ErrorCode, EventEnvelope};
use rein_server_core::{
    CommandContext, IdempotencyStore, ServerError as CoreServerError, StoredOp, Submission,
};
use serde_json::{Value, json};

use crate::metrics::CommandOutcome;
use crate::routes_conv::{AccountAuth, invalid_request};
use crate::{AppState, REPLAY_PAGE_LIMIT, ReplayGap, ReplayPage, ReplayResult};

/// `idempotency-key` 请求头名（HTTP 头名大小写不敏感）。
///
/// 复用 WS 命令的 `op_id` 语义：同一个键就是同一个操作，重发必须拿回首次的 `seq`
/// 且不产生第二条事件。客户端如果自行生成，必须是 `op_<uuid>` 形状。
pub const IDEMPOTENCY_KEY_HEADER: &str = "idempotency-key";

/// 单条消息正文的字符数上限，与客户端 `rein_client_core::MAX_MESSAGE_CHARS` 一致。
///
/// 用字符数而不是字节数：中文与 emoji 的“观感长度”相近但字节数差好几倍，按字节拒绝
/// 会让中文用户莫名撞上限。两端必须使用同一个数值——服务端更宽会让“本机能发、别的端
/// 无法显示/被拒”，更窄则会让客户端先通过、服务端再拒绝。
pub const MAX_MESSAGE_CHARS: usize = 8_000;

/// `GET` 单页最多返回的事件数。
///
/// 比 [`REPLAY_PAGE_LIMIT`] 宽（读路径一次拉完历史更方便），但必须有硬上限：没有上限的
/// `limit` 会把一次 HTTP 请求变成 OOM。
const MAX_MESSAGE_READ_LIMIT: usize = 500;

/// `POST /v1/conversations/{conversation_id}/messages`：以当前账号发一条用户消息。
///
/// 请求体 `{ "text": "...", "role": "user" }`（`role` 可省略，只接受 `user`）。
/// `idempotency-key` 请求头可选，存在时必须能解析为 [`OpId`]。
///
/// 顺序不可交换：**解析输入 → 归属校验 → 限流 → submit**。
/// - 归属校验必须早于限流与写入：越权请求不得消耗账号的写配额，更不得留下事件；
/// - 限流必须早于 `submit`：`submit` 的第一步就是分配 `seq`，之后拒绝只会留下序号空洞
///   （见 [`AppState::write_limiter`] 的文档）。
pub(crate) async fn create_message(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(raw_conversation_id): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    let Ok(conversation_id) = ConversationId::parse(&raw_conversation_id) else {
        return invalid_request("conversation_id 不是合法的会话 ID（形如 conv_<uuid>）");
    };

    // `Option<Json<_>>`：缺少请求体、JSON 非法或 `content-type` 不对都落成 `None`，
    // 由这里给出与其他 HTTP 端点一致的 JSON 400，而不是 axum 的纯文本拒绝页。
    let Some(Json(body)) = body else {
        return invalid_request(
            "请求体必须是 JSON 对象：{ \"text\": \"...\", \"role\": \"user\" }",
        );
    };
    let Some(text) = body.get("text").and_then(Value::as_str) else {
        return invalid_request("缺少字符串字段 text");
    };
    // `role` 只接受 `user`：assistant 消息必须由服务端生成（模型输出经 Run 路径），
    // 若允许客户端经由本端点写入，任何客户端都能伪造 AI 的回答并污染会话历史。
    let role = body.get("role").and_then(Value::as_str).unwrap_or("user");
    if role != "user" {
        return invalid_request("HTTP 端点只接受 role=user（assistant 消息只能由服务端生成）");
    }
    // 与客户端一致：`trim` 后为空视为空消息，但正文按原样保存，不改写用户输入。
    if text.trim().is_empty() {
        return invalid_request("text 不能为空");
    }
    if text.chars().count() > MAX_MESSAGE_CHARS {
        return invalid_request(&format!("text 超过 {MAX_MESSAGE_CHARS} 字符上限"));
    }

    // 归属校验：与 `CommandService` 写 `conv:` 流时的判定完全相同。
    if !conversation_belongs_to(&state, account_id, conversation_id) {
        tracing::warn!(
            audit = true,
            account = %account_id,
            conversation_id = %conversation_id,
            reason = "account_mismatch",
            stream = %StreamId::conversation(conversation_id),
            "HTTP 消息写入的会话不属于当前账号（或从未登记），拒绝（审计）"
        );
        return account_mismatch();
    }

    // `idempotency-key` 存在但无法解析时返回 400，而不是悄悄生成一个新 op：
    // 静默忽略客户端给的幂等键会让它在重试时写出重复消息，而错误还在“成功”里。
    let op_id = match headers.get(IDEMPOTENCY_KEY_HEADER) {
        None => OpId::new(),
        Some(value) => {
            let Ok(raw) = value.to_str() else {
                return invalid_request("请求头 idempotency-key 不是合法的 UTF-8 文本");
            };
            match OpId::parse(raw) {
                Ok(op_id) => op_id,
                Err(_) => {
                    return invalid_request(
                        "请求头 idempotency-key 不是合法的 op_id（形如 op_<uuid>）",
                    );
                }
            }
        }
    };

    let now = Timestamp::system_now();
    // 限流判定必须在 `submit` 之前完成（见本模块文档与 `AppState::write_limiter`）。
    if let Err(retry_after_ms) = state.write_limiter().try_acquire(account_id, now) {
        state.metrics().record_command(CommandOutcome::RateLimited);
        let limit = state.write_limiter().config();
        tracing::warn!(
            audit = true,
            account = %account_id,
            conversation_id = %conversation_id,
            reason = "rate_limited",
            retry_after_ms,
            per_second = limit.per_second_rate(),
            burst = limit.burst_capacity(),
            "HTTP 消息写入被限流（审计）"
        );
        return rejection_response(
            ErrorCode::RateLimited,
            "消息写入过于频繁，请按 retry_after_ms 退避后重试",
            Some(retry_after_ms),
        );
    }

    // HTTP 请求没有设备身份，而 `idempotent_ops` 的唯一键是
    // `(account_id, device_id, op_id)`。每次请求生成新设备会让同一个幂等键永远查不到
    // 自己的首次记录；因此按账号派生一个稳定的“HTTP 设备”作为幂等作用域。
    let device_id = http_device(account_id);
    let stream_id = StreamId::conversation(conversation_id);
    let message_id = MessageId::new();
    let submission = Submission {
        op_id,
        stream_id: stream_id.clone(),
        kind: MESSAGE_CREATED.to_owned(),
        // 消息是追加式事实，没有“基于哪个版本的文档”语义。
        expected_revision: None,
        correlation_id: None,
        // 载荷形状必须与客户端 `ConversationService::send_message` 写出的完全一致：
        // 所有消费者（本地投影、SQLite 投影）都按这五个字段解析。
        payload: json!({
            "message_id": message_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "role": "user",
            "text": text,
            "created_at": now.as_millis(),
        }),
    };
    let context = CommandContext {
        account_id,
        device_id,
        // 事件 `server_ts` 与载荷 `created_at` 使用同一个服务端时刻：客户端时间只用于展示，
        // 事件排序只认 `seq`。
        received_at: now,
    };
    // 闭包需要 `'static`：正文与提交内容一起搬进去，不借用请求。
    let submitted_text = text.to_owned();

    // 同步 SQLite 写会阻塞线程；直接 `.await` 会让若干并发写占满 tokio worker，
    // 表现为“无关连接突然卡住”（与 `handle_client_frame` 的 `Command` 分支同一理由）。
    // 锁在闭包内获取、闭包内释放，不跨 await。
    let state_for_submit = Arc::clone(&state);
    let result = match tokio::task::spawn_blocking(move || {
        let mut service = state_for_submit
            .command
            .lock()
            .unwrap_or_else(PoisonError::into_inner);

        // 幂等重试要拿回**首次**的 seq，且不能再写一条事件。`submit` 用
        // `stream|kind|revision|payload` 的哈希判定“同一请求”，而载荷里含
        // `message_id` / `created_at`——重试时重新生成这两个字段会得到不同哈希，
        // 被当成“同 op 不同请求体”（DUPLICATE_OP）。因此先查一次首次记录：
        // 若本次请求与首次语义相同（同会话、同角色、同正文），就原样复用首次载荷，
        // 让 `submit` 走 `AckStatus::Duplicate` 分支。若正文不同，保留新载荷，
        // 由 `submit` 如实返回幂等冲突——绝不把一条不同的消息伪装成“已写入”。
        let existing = service.ports().lookup(account_id, device_id, op_id)?;
        let mut submission = submission;
        if let Some(stored) = existing
            && same_message_request(&stored, conversation_id, &submitted_text)
        {
            submission.payload = stored.payload;
        }
        service.submit(&context, submission)
    })
    .await
    {
        Ok(result) => result,
        Err(error) => {
            // blocking 任务 panic 会返回 `JoinError`；不能 unwrap，否则一个坏请求会让
            // 客户端只看到连接被关闭而没有任何错误码。
            tracing::error!(
                account = %account_id,
                conversation_id = %conversation_id,
                error = %error,
                "HTTP 消息提交线程在写入时 panic"
            );
            return internal_error("消息提交失败，请稍后重试");
        }
    };

    match result {
        Ok(ack) => match ack.status {
            AckStatus::Accepted => {
                state.metrics().record_command(CommandOutcome::Accepted);
                state.metrics().record_event_appended();
                // 已在线并订阅了 `conv:<id>` 的 WS 会话只能靠扇出看到这条消息；
                // 落库只服务后来的补发与 `GET`。`Duplicate` 不扇出：首次提交时已经投递过。
                if let Some(event) = ack.event.as_ref() {
                    state.fanout_event(account_id, event);
                }
                // 侧栏排序只认“消息真的被接受”（理由见模块文档）：`Duplicate` 与
                // `Rejected` 都不推进 `updated_at`，否则重放/重试会伪造一次“新活动”。
                let touched = state.with_backend_mut(|backend| {
                    backend.upsert_conversation(
                        account_id,
                        conversation_id,
                        None,
                        Timestamp::system_now(),
                        true,
                    )
                });
                if let Err(error) = touched {
                    // 索引是派生视图，消息才是权威事实：不把已落库的消息回滚成 500。
                    // 重试只会得到 `Duplicate`（不再推进索引），那条消息就再也顶不动列表。
                    tracing::error!(
                        account = %account_id,
                        conversation_id = %conversation_id,
                        error = %error,
                        "消息已落库，但会话列表索引的 updated_at 未能推进（侧栏排序会暂时落后）"
                    );
                }
                created_response(&ack, conversation_id)
            }
            AckStatus::Duplicate => {
                state.metrics().record_command(CommandOutcome::Duplicate);
                created_response(&ack, conversation_id)
            }
            AckStatus::Rejected => {
                state.metrics().record_command(CommandOutcome::Rejected);
                match ack.error.as_ref() {
                    Some(error) => {
                        rejection_response(error.code, &error.message, error.retry_after_ms)
                    }
                    None => internal_error("服务端拒绝了消息写入，但没有给出原因"),
                }
            }
        },
        Err(error) => {
            state.metrics().record_command(CommandOutcome::Rejected);
            tracing::warn!(
                audit = true,
                account = %account_id,
                conversation_id = %conversation_id,
                reason = "submit_rejected",
                error = %error,
                "HTTP 消息写入被拒绝（审计）"
            );
            submit_failure_response(&error)
        }
    }
}

/// `GET /v1/conversations/{conversation_id}/messages?after_seq=<u64>&limit=<usize>`：
/// 分页读取会话消息。
///
/// 只返回 `message.created` 解码后的消息；其它 kind（例如人工排查时写进 `conv:` 流的
/// 事件）被跳过，但 `cursor` 仍按事件页推进。否则客户端会在同一个位置无限取到同一页。
///
/// 读路径的查询参数是宽松的（与 `GET /v1/runs` 一致）：`after_seq` 缺省/非法视为 0，
/// `limit` 缺省为 [`REPLAY_PAGE_LIMIT`]、`0` 与超过 500 都收敛到 500。写路径相反——
/// 那里的宽松会被写进永久日志。
pub(crate) async fn list_messages(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(raw_conversation_id): Path<String>,
    RawQuery(query): RawQuery,
) -> Response {
    let Ok(conversation_id) = ConversationId::parse(&raw_conversation_id) else {
        return invalid_request("conversation_id 不是合法的会话 ID（形如 conv_<uuid>）");
    };
    // 与写路径、`GET /v1/runs` 使用同一条判定：不存在与不属于你不可区分。
    if !conversation_belongs_to(&state, account_id, conversation_id) {
        return account_mismatch();
    }

    let query = query.unwrap_or_default();
    let after_seq = query_number::<u64>(&query, "after_seq").unwrap_or(0);
    let limit = read_limit(&query);
    let stream = StreamId::conversation(conversation_id);

    // 高水位与补发必须在**同一次**借用里读：分两次加锁会读到“别的写入已经追加过”的
    // 高水位，`cursor` 与事件页就可能对不上。
    let (outcome, last_seq) = state.with_ports(|ports| {
        (
            ports.replay_page(account_id, &stream, after_seq, limit),
            ports.last_seq(account_id, &stream),
        )
    });
    let last_seq = match last_seq {
        Ok(last_seq) => last_seq,
        Err(error) => {
            tracing::error!(
                account = %account_id,
                conversation_id = %conversation_id,
                error = %error,
                "读取会话消息高水位失败"
            );
            return internal_error("读取消息失败，请稍后重试");
        }
    };

    // 轮询超过高水位是正常情形（见模块文档）：直接对齐到高水位，不要求重新同步。
    // 必须在看 `replay_page` 的结果之前短路：内存/SQLite 后端对
    // `after_seq > last_seq` 一律返回 `SnapshotRequired(WindowExceeded)`，那是给
    // “订阅 cursor 超前”用的信号，不能拿来惩罚一次正常的轮询。
    if after_seq > last_seq {
        return (
            StatusCode::OK,
            Json(json!({
                "messages": [],
                "cursor": last_seq,
                "has_more": false,
            })),
        )
            .into_response();
    }

    match outcome {
        Ok(ReplayResult::Events(ReplayPage {
            events,
            cursor,
            has_more,
        })) => {
            // 先把本页里的 `message.committed` 收进索引：结构化内容（parts/state/run_id）
            // 只在它里面，而 `message.created` 只有正文。
            //
            // 已知边界：created 与 committed 被分到**不同页**时，这一页的 created 拿不到
            // parts，客户端会先用正文渲染，下一次翻页/重放补齐。两条事件由服务端连续写入，
            // 只有页边界正好落在中间时才会发生。
            let mut committed_parts: BTreeMap<String, Value> = BTreeMap::new();
            for event in &events {
                if event.kind.as_str() != MESSAGE_COMMITTED {
                    continue;
                }
                if let Some(message_id) = event.payload.get("message_id").and_then(Value::as_str) {
                    committed_parts.insert(message_id.to_owned(), event.payload.clone());
                }
            }

            let mut messages = Vec::with_capacity(events.len());
            for event in &events {
                // 非消息事件跳过，但 `cursor` 已经由本页最后一条事件决定：
                // 若在这里把 cursor 停在最后一条“消息”上，下一页还会重新拿到这些
                // 非消息事件，轮询永远不前进。
                if event.kind.as_str() != MESSAGE_CREATED {
                    continue;
                }
                match decode_message(event) {
                    Ok(mut message) => {
                        // 有 committed 就把结构补上：正文、状态、Run 归属一次给全。
                        if let Some(extra) = message
                            .get("message_id")
                            .and_then(Value::as_str)
                            .and_then(|id| committed_parts.get(id))
                        {
                            if let Some(parts) = extra.get("parts") {
                                message["parts"] = parts.clone();
                            }
                            if let Some(state) = extra.get("state") {
                                message["state"] = state.clone();
                            }
                            if let Some(run_id) = extra.get("run_id") {
                                message["run_id"] = run_id.clone();
                            }
                        }
                        messages.push(message);
                    }
                    Err(reason) => {
                        // 事件已落库却解不出消息，说明数据损坏。宁可 500 也不能静默跳过：
                        // 跳过会让客户端以为“历史完整”，而缺失的那条永远不会再出现。
                        tracing::error!(
                            account = %account_id,
                            conversation_id = %conversation_id,
                            seq = event.seq,
                            reason = %reason,
                            "message.created 事件载荷无法解码"
                        );
                        return internal_error("服务端消息载荷损坏，无法返回完整历史");
                    }
                }
            }
            (
                StatusCode::OK,
                Json(json!({
                    "messages": messages,
                    "cursor": cursor,
                    // 超过单页上限时如实告知，而不是让调用方以为这就是全部历史。
                    "has_more": has_more,
                })),
            )
                .into_response()
        }
        Ok(ReplayResult::SnapshotRequired { cursor, reason }) => {
            // 增量不可用（窗口不足 / 中段空洞）：绝不能返回裁剪后的残段冒充完整历史。
            // 与 `GET /v1/runs` 使用同一个错误码与 `reason` 取值，客户端只写一套分支。
            tracing::warn!(
                account = %account_id,
                conversation_id = %conversation_id,
                cursor,
                reason = %reason,
                "会话消息无法增量读取，要求重新同步"
            );
            (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": ErrorCode::ResyncRequired.as_str(),
                    "message": "该会话的消息已超出可增量读取的窗口，不能返回残缺历史",
                    "reason": gap_reason(reason),
                    "conversation_id": conversation_id.to_string(),
                    "cursor": cursor,
                })),
            )
                .into_response()
        }
        Err(error) => {
            tracing::error!(
                account = %account_id,
                conversation_id = %conversation_id,
                error = %error,
                "读取会话消息失败"
            );
            internal_error("读取消息失败，请稍后重试")
        }
    }
}

/// 会话是否登记给该账号（fail closed：读不到归属 = 不属于你）。
pub(crate) fn conversation_belongs_to(
    state: &AppState,
    account: AccountId,
    conversation: ConversationId,
) -> bool {
    state.with_ports(|ports| ports.conversation_owner(conversation)) == Some(account)
}

/// 为 HTTP 调用派生一个稳定的设备标识（幂等作用域）。
///
/// `AccountId` 与 `DeviceId` 共用 UUIDv7 文本形状，只是前缀不同。复用账号 UUID 作为
/// 设备 UUID 能保证：同一账号的所有 HTTP 请求共享同一个幂等作用域，不同账号之间仍然
/// 隔离；且不引入任何新依赖。它不是一台真实设备，只用于 `idempotent_ops` 的命名空间
/// 与事件里的 `actor_device_id`（HTTP 客户端没有设备身份，DApp 也不能自报一个）。
///
/// 两个失败分支理论上不可达（`AccountId::to_string()` 永远产出 `acc_<uuid>`）；
/// 真的走到时只记 `error` 并退回随机设备，不 panic——服务端不能因为一个标识派生失败
/// 而丢掉整条写路径。
fn http_device(account: AccountId) -> DeviceId {
    let account_text = account.to_string();
    let Some(uuid) = account_text.strip_prefix("acc_") else {
        tracing::error!(
            account = %account,
            "账号文本缺少 acc_ 前缀，无法派生 HTTP 设备标识"
        );
        return DeviceId::new();
    };
    match DeviceId::parse(&format!("dev_{uuid}")) {
        Ok(device) => device,
        Err(error) => {
            tracing::error!(
                account = %account,
                error = %error,
                "派生 HTTP 设备标识失败"
            );
            DeviceId::new()
        }
    }
}

/// 幂等记录是否与本次 HTTP 请求语义相同。
///
/// 只比较“用户意图”字段（会话、角色、正文），不比较 `message_id` / `created_at`：
/// 后者是服务端为首次请求生成的，重试时本来就不会相同。比较通过后由调用方复用首次
/// 载荷，让 `submit` 的请求哈希命中，走 `Duplicate` 分支。
///
/// 正文不同时返回 `false`：同一个幂等键配上另一条正文是协议错误，必须让 `submit`
/// 返回 `DUPLICATE_OP`，而不是把旧消息再回一次 201。
fn same_message_request(stored: &StoredOp, conversation_id: ConversationId, text: &str) -> bool {
    stored.kind == MESSAGE_CREATED
        && stored.stream_id == StreamId::conversation(conversation_id)
        && stored.payload.get("role").and_then(Value::as_str) == Some("user")
        && stored.payload.get("text").and_then(Value::as_str) == Some(text)
}

/// 把一条 `message.created` 事件解码成 `GET` 响应里的消息对象。
///
/// 缺字段或类型不符时返回原因（调用方转 500）：这不是“本端不认识的事件”，而是落库数据
/// 已损坏。静默跳过会让客户端拿到一份看起来完整、实际缺条目的历史。
fn decode_message(event: &EventEnvelope) -> Result<Value, String> {
    let payload = &event.payload;
    let message_id = payload
        .get("message_id")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少字符串 message_id".to_owned())?;
    let role = payload
        .get("role")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少字符串 role".to_owned())?;
    let text = payload
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| "缺少字符串 text".to_owned())?;
    let created_at = payload
        .get("created_at")
        .and_then(Value::as_i64)
        .ok_or_else(|| "缺少整数 created_at（UTC 毫秒）".to_owned())?;
    Ok(json!({
        "message_id": message_id,
        "role": role,
        "text": text,
        "seq": event.seq,
        "created_at": created_at,
    }))
}

/// `Accepted` / `Duplicate` 的统一 201 响应。
///
/// 字段取自信任源 `ack.event`（`Duplicate` 时是**首次**的权威事件），而不是本次请求
/// 临时生成的值：这样重试返回的 `message_id` 与 `created_at` 与 `GET` 看到的历史完全一致。
fn created_response(ack: &Ack, conversation_id: ConversationId) -> Response {
    let Some(seq) = ack.seq else {
        tracing::error!("消息 ACK 缺少 seq");
        return internal_error("服务端返回的消息回执缺少 seq");
    };
    let Some(event) = ack.event.as_ref() else {
        tracing::error!("消息 ACK 缺少权威事件");
        return internal_error("服务端返回的消息回执缺少权威事件");
    };
    let message_id = event.payload.get("message_id").and_then(Value::as_str);
    let created_at = event.payload.get("created_at").and_then(Value::as_i64);
    let (Some(message_id), Some(created_at)) = (message_id, created_at) else {
        tracing::error!(seq, "消息 ACK 的权威事件缺少可回显字段");
        return internal_error("服务端返回的消息回执不完整");
    };
    (
        StatusCode::CREATED,
        Json(json!({
            "message_id": message_id,
            "conversation_id": conversation_id.to_string(),
            "seq": seq,
            "created_at": created_at,
        })),
    )
        .into_response()
}

/// `submit` 的错误 → HTTP 响应。
///
/// 折叠规则与 WS 路径共用 `ServerError::to_protocol`，只在这里决定状态码。
fn submit_failure_response(error: &CoreServerError) -> Response {
    let protocol = error.to_protocol(None);
    rejection_response(protocol.code, &protocol.message, protocol.retry_after_ms)
}

/// 统一的“写入被拒绝”响应。
///
/// 状态码映射：
/// - `ACCOUNT_MISMATCH` → 403（越权/串号）；
/// - `RATE_LIMITED` → 429，并带回 `retry_after_ms`（客户端据此后退，而不是立刻重试）；
/// - `DUPLICATE_OP` → 409（同一个幂等键配了不同的请求体）；
/// - `INTERNAL_RETRYABLE` → 500：服务端故障不是“改请求就能修好”的 422；
/// - 其余（策略/协议/领域校验失败）→ 422：请求本身需要修正。
fn rejection_response(code: ErrorCode, message: &str, retry_after_ms: Option<u64>) -> Response {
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

/// 403：会话不存在与不属于当前账号使用**同一份**响应体（连 ID 都不回显）。
fn account_mismatch() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": ErrorCode::AccountMismatch.as_str(),
            "message": "会话不属于当前账号，或会话不存在",
        })),
    )
        .into_response()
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

/// 读路径的 `limit`：缺省/非法用默认页大小，`0` 与超限收敛到 [`MAX_MESSAGE_READ_LIMIT`]。
fn read_limit(query: &str) -> usize {
    match query_number::<usize>(query, "limit") {
        None => REPLAY_PAGE_LIMIT,
        Some(0) => MAX_MESSAGE_READ_LIMIT,
        Some(limit) => limit.min(MAX_MESSAGE_READ_LIMIT),
    }
}

/// 从查询串里取一个可解析的数字参数；缺省或解析失败都返回 `None`。
///
/// 与 `routes_run` 中的同名辅助一致：`apps/server` 没有直接依赖 `serde`，而这里只需要
/// 两个无符号整数；也不做百分号解码——数字参数不需要编码，接受 `%31` 只会多出一条
/// 没人测试的路径。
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

/// 补发失败原因的线上名，与 [`ReplayGap`] 的 `Display` 一致。
///
/// 显式枚举而不是 `to_string()`：这些字符串是对外诊断契约，新增变体时编译器会提醒
/// 回来决定线上名（与 `GET /v1/runs` 保持一致）。
const fn gap_reason(reason: ReplayGap) -> &'static str {
    match reason {
        ReplayGap::WindowExceeded => "window_exceeded",
        ReplayGap::Trimmed => "trimmed",
        ReplayGap::UnknownStream => "unknown_stream",
    }
}

//! Run 端点（`POST /v1/runs`、`GET /v1/runs/{run_id}`）。
//!
//! # 这不是 AI，是 dev 回显
//!
//! [`RunPublisher`] 本身是真的：它按 `run:<id>` 流定序、落库、进 outbox，产生的是
//! **权威事件**。但“模型输出”这一段在网关里仍然是**确定性回显**：后台任务用
//! [`rein_agent_core::EchoModel`] 驱动 [`rein_agent_core::RunWorker`]，把 prompt 按字符
//! 切块原样发回，再以 Worker 的累积结果收尾。没有任何真实模型调用、工具执行或计费语义。
//! 因此 `/v1/protocol` 的 `features.ai_runs` 仍然是 `not_implemented`——把它改成
//! `available` 就是在对外宣称一个不存在的模型能力。
//!
//! # 为什么 `run.started` 同步、其余事件异步
//!
//! 旧实现把整段回显在 HTTP 请求里同步写完再返回 202。那样做能让“202 之后立刻订阅一定能
//! 补到完整序列”恒成立，代价却是**服务端生成依赖客户端在线**：A 发起 Run 后退出或断网，
//! 事件就永远不会继续产生——M2 明确要求“A 发起后退出，服务端照常生成”。
//!
//! 反对意见“202 返回时事件还没落库，已在线订阅者什么都收不到”是对的，但解法不是
//! “全部同步”，而是把不变式收窄到真正必要的那一条：
//!
//! > **202 返回前 `run.started` 必须已经落库**——即 `run:<id>` 流已存在且 `last_seq >= 1`。
//!
//! 有了它，任何在 202 之后到来的订阅或 `GET` 都至少能看到“这次 Run 正在运行”，
//! 而不是把一个尚不存在的流误判成“Run 不存在”（404）。此后的 `run.delta` /
//! `run.completed` 由后台任务边生成边发布，客户端靠**实时扇出 + cursor 补发**两种渠道
//! 之一拿到，绝不会因为“202 时还没写完”而丢掉起点。
//!
//! # 三个必须同时满足的约束
//!
//! 1. 写 `run.started` 必须发生在 `tokio::spawn` **返回给调用方之前**：
//!    顺序若反过来，就出现了“202 已返回、流却还不存在”的窗口，订阅者会拿到 404。
//! 2. 每条 delta 写完后必须调用 [`AppState::fanout_event`]：写库只让**后来**的订阅者
//!    能看到，已经在线并订阅了 `run:<id>` 的会话只能靠扇出收到实时增量。漏掉这一步，
//!    实时通道就是哑的，客户端必须轮询——那正是这次要修掉的第三个问题。
//! 3. 后台任务的任何错误都只记日志、尝试发出 `run.interrupted`，**不得 panic**：
//!    一个后台任务的 panic 会带走整个进程（`tokio::spawn` 的 JoinHandle 没人 await）。
//!
//! # 为什么 Run 不经过 `CommandService`，却仍与它共用后端
//!
//! 见 `crates/server-core/src/run.rs` 的模块文档：`run.*` 事件没有客户端 `op_id`、
//! 是追加式流，套上幂等与 revision 校验会把第二条 delta 当成重放丢掉。
//! 但它必须写进**同一个**后端实例，否则 `GET`/订阅补发看不到后台任务刚写的事件。
//! 因此这里通过 [`AppState::with_backend_mut`] 借用后端，而不是另开一个存储。
//!
//! # 为什么不用 `CommandService::into_ports`
//!
//! `into_ports` 会把后端从互斥量里的 `CommandService` **搬走**：调用点与放回点之间一旦
//! panic（或提前 `return`），锁里留下的是一个没有端口的服务，全仓的
//! `PoisonError::into_inner` 会让进程带着空后端继续服务——`seq` 从 1 重来、补发全部变成
//! “未知流”。`with_backend_mut` 已经把“搬出 → 执行 → 放回”包在 `catch_unwind` 里，
//! 是唯一允许的搬出方式；本模块在其内部再用 [`std::mem::take`] 换出一个占位后端交给
//! [`RunPublisher`]（它按值持有端口），并用同样的 `catch_unwind` 保证 panic 时把真实
//! 后端放回（见 [`with_publisher`]）。

use std::collections::BTreeSet;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_agent_core::echo::EchoModel;
use rein_agent_core::{AgentLoop, LoopProgress, ModelRequest, RunRecord, RunWorker, WorkerSignal};
use rein_domain::ids::{AccountId, ConversationId, DeviceId, MessageId, RunId, StreamId};
use rein_domain::time::Timestamp;
use rein_model_openai::{OpenAiConfig, OpenAiModel};
use rein_protocol::event::{MESSAGE_CREATED, RUN_COMPLETED, RUN_INTERRUPTED, RUN_STARTED};
use rein_protocol::{ErrorCode, EventEnvelope};
use rein_server_core::{RunPublisher, ServerError as CoreServerError};
use serde_json::{Value, json};

use crate::metrics::RunMetric;
use crate::routes_conv::AccountAuth;
use crate::{AppState, Backend, REPLAY_PAGE_LIMIT, ReplayGap, ReplayPage, ReplayResult};

/// dev 回显分块大小（字符数）。
///
/// 按**字符**而不是字节切：字节切分会把 UTF-8 撕成非法序列，JSON 与后续投影都会拒绝。
/// 8 个字符足以让客户端看到“多帧增量”的行为（合并、排序、终态收尾），又不至于把
/// 一次回显拆成上百条事件。
const ECHO_CHUNK_CHARS: usize = 8;

/// 后台任务每步之间的间隔。
///
/// 不是为了限速，而是为了让“Run 正在运行”这段时间**可被观察到**：模型与存储都在进程内，
/// 一次 Run 会在毫秒级跑完，在线订阅者与 `GET` 轮询都来不及看到任何中间状态。
/// 20ms 的窗口让实时 delta 真正可能出现在连接上（也是测试断言实时性的依据）。
const STEP_INTERVAL: Duration = Duration::from_millis(20);

/// `GET /v1/runs/{run_id}` 允许的最大单页事件数。
///
/// 比 [`REPLAY_PAGE_LIMIT`] 宽（读路径要一次性拉完历史更方便），但仍有硬上限：
/// 没有上限的分页参数会把一次 HTTP 请求变成 OOM。
const MAX_READ_LIMIT: usize = 500;

/// 一条 Run 状态迁移的写操作。
///
/// 存在意义是把“哪一种 `RunPublisher` 方法 + 什么参数”折叠成一个可传递的值，
/// 让后台任务与 [`AppState::publish_run_event`] 之间只有一处需要加锁。
#[derive(Debug)]
pub(crate) enum RunStep {
    /// 写 `run.started`。
    Started,
    /// 写一条 `run.delta`（追加文本）。
    Delta(String),
    /// 写 `run.completed`，`Some` 表示同时下发权威全文。
    Completed(Option<String>),
    /// 写 `run.interrupted`（保留已生成文本）。
    Interrupted(String),
}

/// `POST /v1/runs`：领取一次 Run 并立刻返回 `202`，生成在后台继续。
///
/// 请求体 `{ "conversation_id": "conv_...", "prompt": "..." }`，字段手工从 [`Value`] 取
/// （`apps/server` 没有直接依赖 `serde`，见 `routes_conv::create_conversation`）。
///
/// 顺序不可交换：**归属校验 → 生成 run_id → 同步写 `run.started` → spawn → 返回 202**。
///
/// - 归属校验必须最先：先发布再校验会让越权请求在别人的会话里留下事件，而这些事件会
///   通过扇出与补发投递给受害账号；
/// - `run.started` 的写入必须早于 202（见模块文档的不变式）：反过来的话，202 已返回、
///   流却还不存在，订阅者会拿到“Run 不存在”；
/// - `spawn` 必须在 `run.started` 之后：后台任务假设起点已经落库，
///   否则它产生的 delta 会出现在一个“没有开头”的流里（`status` 推导会判成 unknown）。
pub(crate) async fn create_run(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    headers: axum::http::HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    // 哪台设备发起了这次 Run。
    //
    // 为什么需要它：工具调用可能需要审批，而审批令牌**绑定设备**（换台机器上的旧令牌
    // 不能用）。没有这个头就只能填占位值，审批的审计意义会打折扣。
    // 不合法/缺失都当成"没带"：这里不是身份验证点（身份在 `AccountAuth`），
    // 只是一个归属声明，拒绝请求反而会挡住正常客户端。
    let device_id = headers
        .get("x-rein-device")
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| DeviceId::parse(raw.trim()).ok());
    let Some(conversation_id) = body.get("conversation_id").and_then(Value::as_str) else {
        return bad_request("缺少字符串字段 conversation_id");
    };
    let Some(prompt) = body
        .get("prompt")
        .and_then(Value::as_str)
        .map(str::to_owned)
    else {
        return bad_request("缺少字符串字段 prompt");
    };

    let Ok(conversation_id) = ConversationId::parse(conversation_id) else {
        return bad_request("conversation_id 不是合法的会话 ID（形如 conv_<uuid>）");
    };
    if prompt.is_empty() {
        // 空 prompt 不产生任何 delta，只能发 started+completed：那既不是一次有意义的
        // 回显，也会让客户端看到“什么都没发生”的终态。直接拒绝，让调用方修正。
        return bad_request("prompt 不能为空");
    }

    // 归属校验：与 `CommandService` 写 `conv:` 流时的判定完全相同——不存在与不属于你
    // 返回**同一个**错误，避免用错误码差异枚举“哪些 conv_<uuid> 真实存在”。
    let owner = state.with_ports(|ports| ports.conversation_owner(conversation_id));
    match owner {
        Some(owner) if owner == account_id => {}
        _ => {
            tracing::warn!(
                audit = true,
                account = %account_id,
                conversation_id = %conversation_id,
                reason = "account_mismatch",
                stream = %StreamId::conversation(conversation_id),
                // HTTP 端点没有“连接”，因此没有 device 字段：Run 由账号级请求发起，
                // 伪造一个空设备值只会让审计流里出现无法归因的字段。
                "Run 请求的会话不属于当前账号（或从未登记），拒绝（审计）"
            );
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": ErrorCode::AccountMismatch.as_str(),
                    "message": "会话不属于当前账号，或会话不存在",
                })),
            )
                .into_response();
        }
    }

    let run_id = RunId::new();

    let started_seq = match prepare_run(&state, account_id, conversation_id, run_id, &prompt, true)
    {
        Ok(seq) => seq,
        Err(error) => {
            tracing::error!(
                account_id = %account_id,
                conversation_id = %conversation_id,
                run_id = %run_id,
                error = error.message,
                "写入用户消息或 run.started 失败，拒绝领取该 Run"
            );
            return (
                error.status,
                Json(json!({
                    "error": error.code,
                    "message": error.message,
                    "run_id": run_id.to_string(),
                })),
            )
                .into_response();
        }
    };

    tracing::info!(
        account_id = %account_id,
        conversation_id = %conversation_id,
        run_id = %run_id,
        started_seq,
        "Run 已领取（dev 回显），生成转入后台任务"
    );
    spawn_run(
        &state,
        account_id,
        conversation_id,
        run_id,
        prompt,
        device_id,
    );

    (
        StatusCode::ACCEPTED,
        Json(json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "status": "running",
        })),
    )
        .into_response()
}

/// Run 启动失败（写用户消息或 `run.started` 失败）。
#[derive(Debug, Clone, Copy)]
pub(crate) struct RunStartError {
    pub(crate) status: StatusCode,
    pub(crate) code: &'static str,
    pub(crate) message: &'static str,
}

/// 启动前的同步部分：可选写入用户消息 + 写 `run.started`。
///
/// 目标循环的续跑轮次不写用户消息（那不是用户刚说的话），走同一个函数并传
/// `record_user_message = false`。
pub(crate) fn prepare_run(
    state: &AppState,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    prompt: &str,
    record_user_message: bool,
) -> Result<u64, RunStartError> {
    if record_user_message {
        if let Err(error) = commit_user_message(state, account, conversation, prompt) {
            tracing::error!(
                account_id = %account,
                conversation_id = %conversation,
                error = %error,
                "写入用户消息失败，拒绝领取该 Run"
            );
            return Err(RunStartError {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                code: ErrorCode::InternalRetryable.as_str(),
                message: "消息无法写入会话，请重新发送",
            });
        }
    }
    // 不变式：这一步必须发生在 spawn / 返回 202 之前。失败时不能 spawn——
    // 一个没有 `run.started` 的 Run 对客户端而言根本不存在。
    match publish_and_fanout(state, account, run_id, conversation, RunStep::Started) {
        Ok(seq) => Ok(seq),
        Err(error) => {
            tracing::error!(
                account_id = %account,
                conversation_id = %conversation,
                run_id = %run_id,
                error = %error,
                "写入 run.started 失败，拒绝领取该 Run"
            );
            Err(RunStartError {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                code: ErrorCode::InternalRetryable.as_str(),
                message: "Run 无法开始（事件写入失败），请重新发起",
            })
        }
    }
}

/// 启动后台生成任务。
///
/// 必须晚于 [`prepare_run`]：后台任务假设 `run.started` 已经落库。
pub(crate) fn spawn_run(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    prompt: String,
    device_id: Option<DeviceId>,
) {
    // 后台任务的错误只记日志：`JoinHandle` 没人 await，panic 会带走整个进程。
    tokio::spawn(drive_run(
        Arc::clone(state),
        account,
        conversation,
        run_id,
        prompt,
        device_id,
    ));
}

/// `POST /v1/runs/{run_id}/cancel`：请求取消一条仍在生成的 Run。
///
/// # 为什么幂等，且对"不存在的 Run"也回 202
///
/// 取消是**尽力而为的控制面动作**。若对未知 Run 返回 404，这个端点就成了 Run 枚举器——
/// 攻击者能用错误码差异判断某个 `run_<uuid>` 存不存在，这与 [`get_run`]"不存在与不属于你
/// 返回同一个错误"的策略直接冲突。因此这里对三种情况（在跑 / 已终态 / 不存在）
/// **返回同一个 202**，区别只在日志里。
///
/// # 为什么本端点不写事件
///
/// 终态只能有一个，且由后台任务写入（它手里有已生成的文本）。这里同时写
/// `run.interrupted` 会与后台任务竞争，产生两条终态。本端点只置一个内存标记，
/// `drive_run` 每轮消费它，命中就以 `run.interrupted("用户取消")` 收尾。
///
/// 只给**确实在运行**的 Run 置标记：已终态或不存在的 Run 置标记没人消费，
/// 集合会随进程运行慢慢变大（每次取消请求都插一条）。
pub(crate) async fn cancel_run(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(raw_run_id): Path<String>,
) -> Response {
    let Ok(run_id) = RunId::parse(&raw_run_id) else {
        return bad_request("路径里的 run_id 不是合法的 Run ID（形如 run_<uuid>）");
    };

    let stream = StreamId::run(run_id);
    let last_seq = state
        .with_ports(|ports| ports.last_seq(account_id, &stream))
        .unwrap_or(0);
    let status = derive_run_status(&state, account_id, &stream, last_seq);

    if status == "running" {
        state.request_cancel(run_id);
        tracing::info!(
            audit = true,
            account = %account_id,
            run_id = %run_id,
            "收到 Run 取消请求（审计）；终态由后台任务写入"
        );
    } else {
        // 已结束 / 不存在 / 不属于当前账号：仍然 202，只记一条 debug。
        tracing::debug!(
            account = %account_id,
            run_id = %run_id,
            status,
            "取消请求没有对应的运行中 Run，按已完成处理"
        );
    }

    (
        StatusCode::ACCEPTED,
        Json(json!({
            "run_id": run_id.to_string(),
            "status": "cancelling",
        })),
    )
        .into_response()
}

/// `POST /v1/runs/{run_id}/steer`：运行中插话。
///
/// 插话不会打断正在进行的模型调用或工具执行；它在下一个步边界进入对话
/// （与 EffiBuddy 的 steer 语义一致）。如果 Run 已经结束，返回 409
/// `run_not_running`，客户端据此改为发一条普通新消息，而不是把这句话丢掉。
pub(crate) async fn steer_run(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(raw_run_id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Ok(run_id) = RunId::parse(&raw_run_id) else {
        return bad_request("路径里的 run_id 不是合法的 Run ID（形如 run_<uuid>）");
    };
    let text = body
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    if text.is_empty() {
        return bad_request("插话内容不能为空");
    }

    let stream = StreamId::run(run_id);
    let last_seq = state
        .with_ports(|ports| ports.last_seq(account_id, &stream))
        .unwrap_or(0);
    let status = derive_run_status(&state, account_id, &stream, last_seq);
    if status != "running" {
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "run_not_running",
                "run_id": run_id.to_string(),
                "status": status,
                "message": "这次回答已经结束，请作为新消息发送",
            })),
        )
            .into_response();
    }
    // 插话也是用户说过的话：立刻写进会话流，不能在回答结束后丢失。
    // 会话 id 从本次 Run 的 run.started 载荷里取，不另存一份可能漂移的映射。
    let conversation = state
        .with_ports(|ports| ports.replay_page(account_id, &stream, 0, 1))
        .ok()
        .and_then(|outcome| match outcome {
            ReplayResult::Events(page) => page.events.into_iter().next(),
            ReplayResult::SnapshotRequired { .. } => None,
        })
        .and_then(|event| {
            event
                .payload
                .get("conversation_id")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .and_then(|raw| ConversationId::parse(&raw).ok());
    let Some(conversation) = conversation else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": ErrorCode::InternalRetryable.as_str(),
                "message": "找不到这次 Run 对应的会话，插话未保存",
            })),
        )
            .into_response();
    };
    if let Err(error) = commit_user_message(&state, account_id, conversation, text) {
        tracing::error!(
            account = %account_id,
            run_id = %run_id,
            error = %error,
            "写入插话消息失败，拒绝排队"
        );
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": ErrorCode::InternalRetryable.as_str(),
                "message": "插话无法写入会话，请重试",
            })),
        )
            .into_response();
    }
    let queued = state.request_steer(run_id, text);
    tracing::info!(
        audit = true,
        account = %account_id,
        run_id = %run_id,
        queued,
        "收到运行中插话（审计）；将在下一个步边界注入"
    );
    (
        StatusCode::ACCEPTED,
        Json(json!({
            "run_id": run_id.to_string(),
            "queued": queued,
            "status": "steered",
        })),
    )
        .into_response()
}

/// `GET /v1/runs/{run_id}?after_seq=<u64>&limit=<usize>`：分页读取已发布的事件序列。
///
/// 读取按账号过滤：别人的 `run_<uuid>` 对本账号就是“不存在的流”，因此错误码不能
/// 区分“从未创建”与“不属于你”，否则这个端点会变成 Run 枚举器。
///
/// # 分页参数是宽松的（读路径）
///
/// - `after_seq`：缺省 / 非法 → `0`（从头读）。返回的事件 `seq` 严格大于它；
/// - `limit`：缺省 / 非法 → [`REPLAY_PAGE_LIMIT`]；`0` 或超过 [`MAX_READ_LIMIT`]
///   统一收敛到 [`MAX_READ_LIMIT`]。
///
/// 为什么不像写路径那样对坏参数返回 400：这是**只读**端点，排障时手敲
/// `?limit=abc` 属于常见操作，让整个响应失败只会妨碍诊断；而收敛后的上限仍然保证
/// 不会因为一个参数把内存打爆。写路径相反——那里的宽松会写进永久日志。
///
/// 响应体 `{ run_id, events, cursor, has_more, status }`，`status` 由事件推导
/// （见 [`derive_run_status`]）。
pub(crate) async fn get_run(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(raw_run_id): Path<String>,
    RawQuery(query): RawQuery,
) -> Response {
    let Ok(run_id) = RunId::parse(&raw_run_id) else {
        return bad_request("路径里的 run_id 不是合法的 Run ID（形如 run_<uuid>）");
    };
    let query = query.unwrap_or_default();
    let after_seq = query_number::<u64>(&query, "after_seq").unwrap_or(0);
    let limit = read_limit(&query);

    let stream = StreamId::run(run_id);
    // 高水位与补发必须在**同一次**借用里读：分两次加锁会读到“别的写入已经追加过”的
    // 高水位，`status` 与事件页就会对不上（例如说 completed 却没有 completed 事件）。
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
                account_id = %account_id,
                run_id = %run_id,
                error = %error,
                "读取 Run 高水位失败"
            );
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "error": ErrorCode::InternalRetryable.as_str(),
                    "message": "读取 Run 事件失败，请稍后重试",
                    "run_id": run_id.to_string(),
                })),
            )
                .into_response();
        }
    };

    // 高水位为 0 = 服务端从未建立该流。注意 `replay(0)` 对未知流返回的是“空增量”
    // （客户端从 0 开始本来就没有可丢的历史），不能据此返回 200 空事件——那会让
    // “Run 不存在”和“Run 存在但没事件”看起来一样，排障时直接走错方向。
    if last_seq == 0 {
        tracing::info!(
            account_id = %account_id,
            run_id = %run_id,
            "查询不存在（或不属于当前账号）的 Run"
        );
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": ErrorCode::RunNotActive.as_str(),
                "message": "服务端没有该 Run 的任何事件：可能从未创建，或不属于当前账号",
                "reason": "unknown_stream",
                "run_id": run_id.to_string(),
                "cursor": 0,
            })),
        )
            .into_response();
    }

    let status = derive_run_status(&state, account_id, &stream, last_seq);

    match outcome {
        Ok(ReplayResult::Events(ReplayPage {
            events,
            cursor,
            has_more,
        })) => (
            StatusCode::OK,
            Json(json!({
                "run_id": run_id.to_string(),
                "events": events,
                "cursor": cursor,
                // 超过单页上限时如实告知，而不是让调用方以为这就是全部历史。
                "has_more": has_more,
                // 由**整条流**推导，而不是只看本页：调用方用 `limit=2` 轮询时，
                // 本页可能全是 delta，但 Run 其实已经 completed。
                "status": status,
            })),
        )
            .into_response(),
        Ok(ReplayResult::SnapshotRequired { cursor, reason }) => {
            // 增量不可用（窗口不足 / 中段空洞）：绝不能返回裁剪后的残段冒充完整历史。
            // 这里没有 `run:*` 的业务快照，客户端只能按既有事件重建或重新发起 Run，
            // 因此用 409 + `RESYNC_REQUIRED` 让上层按“重新同步”处理。
            tracing::warn!(
                account_id = %account_id,
                run_id = %run_id,
                cursor,
                reason = %reason,
                "Run 事件无法增量读取，要求重新同步"
            );
            (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": ErrorCode::ResyncRequired.as_str(),
                    "message": "该 Run 的事件已超出可增量读取的窗口，不能返回残缺历史",
                    "reason": gap_reason(reason),
                    "run_id": run_id.to_string(),
                    "cursor": cursor,
                })),
            )
                .into_response()
        }
        Err(error) => {
            tracing::error!(
                account_id = %account_id,
                run_id = %run_id,
                error = %error,
                "读取 Run 事件失败"
            );
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "error": ErrorCode::InternalRetryable.as_str(),
                    "message": "读取 Run 事件失败，请稍后重试",
                    "run_id": run_id.to_string(),
                })),
            )
                .into_response()
        }
    }
}

/// 后台任务：用 [`RunWorker`] 驱动一次 Run，逐个信号发布并实时扇出。
///
/// 为什么必须走 `RunWorker` 而不是手写“切块 + 发布”：状态机（`queued → running →
/// 终态`）、delta 序号与“中断不得伪装成完成”的规则都实现在那里。绕过它等于让那些
/// 规则只在测试里被验证，线上路径从不经过——规则再正确也不会生效。
///
/// 所有错误路径都收敛为 `run.interrupted` + 日志：
/// - 模型调用失败 → `interrupted("模型调用失败")`；
/// - 事件写入失败 → 已无法再保证流可继续，记日志后退出（再写终态大概率同样失败）；
/// - 步数超上限 → `interrupted("模型调用超过步数上限")`。
///
/// 本函数不返回错误：它运行在一个没人 await 的后台任务里，返回错误也会被丢弃，
/// 唯一有意义的出口是“把终态写进流里”。
async fn drive_run(
    state: Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    prompt: String,
    // 本次请求来自哪台设备（`x-rein-device`）。审批令牌绑定它；
    // 缺省时工具轮会用占位值并打一条 warn。
    device_id: Option<DeviceId>,
) {
    let started_at = Timestamp::system_now();
    let record = RunRecord::new(run_id, conversation, started_at);
    // 循环会自己维护消息历史；原始 prompt 仍交给 Worker（它是"用户说了什么"的权威记录）。
    let prompt_for_model = prompt.clone();
    let request = ModelRequest {
        run_id,
        prompt,
        // 记忆注入尚未接入；留空而不是塞占位文本，避免把“未实现”伪装成已检索的上下文。
        context: Vec::new(),
        system: None,
    };
    let mut worker = match RunWorker::start(record, request, started_at) {
        Ok(worker) => worker,
        Err(error) => {
            // 极不可能（record 刚构造、状态必为 queued）；真发生时也不能让流停在
            // 只有 started 的状态，否则客户端永远看到 running。
            tracing::error!(run_id = %run_id, error = %error, "RunWorker 启动失败");
            interrupt(&state, account, conversation, run_id, "Worker 启动失败");
            return;
        }
    };
    // 模型来源：配置了 `REIN_AI_BASE_URL` 就用真模型，否则退回回显。
    //
    // 回显不是"降级"，而是**没有模型时的唯一正确行为**：它把 prompt 原样吐回来，
    // 让整条链路（事件、消息、索引、渲染）可以在没有密钥、没有网络的情况下被验证。
    // `+ Send`：这个 Box 要跨 `.await` 活在 `tokio::spawn` 出来的任务里。
    let mut model: Box<dyn rein_agent_core::ModelClient + Send> = match build_model() {
        Ok(model) => model,
        Err(reason) => {
            // 配置写了一半（有地址没钥匙）时必须显式失败：静默回显会让用户以为
            // "模型答得真快"，实际只是把他自己的话念了一遍。
            tracing::error!(run_id = %run_id, reason = %reason, "模型配置非法");
            interrupt(&state, account, conversation, run_id, "模型配置非法");
            return;
        }
    };

    let mut steps = 0_u32;
    // 工具轮拿到的最终回复。`Some` 之后就不再问模型，直接灌给 Worker。
    let mut precomputed: Option<rein_agent_core::ModelResponse> = None;
    let mut tool_steps: Vec<StepRecord> = Vec::new();
    while !worker.is_terminal() {
        // 取消是控制面动作：每轮先消费一次标记，命中就保留已生成文本、写
        // `run.interrupted("用户取消")` 收尾。放在模型调用**之前**检查，
        // 避免"已经取消了还要再烧一次模型"。
        if state.take_cancel(run_id) {
            tracing::info!(run_id = %run_id, "收到取消请求，Run 收尾为 interrupted");
            interrupt(&state, account, conversation, run_id, "用户取消");
            return;
        }
        steps += 1;

        // 每次模型调用前让出一次时间片（见 `STEP_INTERVAL` 的说明）：
        // 订阅者需要一段“运行中”的窗口，否则实时推送在观测上等同于不存在。
        tokio::time::sleep(STEP_INTERVAL).await;

        if precomputed.is_none() {
            // 工具轮：模型可以先要求调用工具，拿到结果再回答。
            // 只在**第一轮**做：一旦拿到最终文本就交给 Worker 走状态机，
            // 后续的 delta/snapshot 语义与纯文本路径完全一致。
            match run_tool_rounds(
                &state,
                account,
                conversation,
                run_id,
                device_id,
                &prompt_for_model,
                model.as_mut(),
            )
            .await
            {
                Ok((response, rounds)) => {
                    tool_steps = rounds;
                    precomputed = Some(response);
                }
                Err(reason) => {
                    interrupt(&state, account, conversation, run_id, &reason);
                    return;
                }
            }
        }

        // `ModelClient::complete` 是同步阻塞调用（agent-core 刻意不依赖 tokio）。
        // 在 async 上下文里直接跑它会卡住整个 worker 线程——`block_in_place` 把当前
        // 线程让给其它任务，是本项目里"同步端口 + 异步网关"的标准接法。
        let step_result = run_blocking(|| {
            let mut once = OnceModel {
                response: precomputed.take(),
            };
            worker.step(&mut once, Timestamp::system_now())
        });
        let signals = match step_result {
            Ok(signals) => signals,
            Err(error) => {
                // Worker 不把模型错误包装成终态（重试还是中断属于上层语义），
                // 本端点没有重试策略，因此这里形成确定的中断终态。
                tracing::error!(run_id = %run_id, error = %error, "模型调用失败，中断 Run");
                interrupt(&state, account, conversation, run_id, "模型调用失败");
                return;
            }
        };

        for signal in signals {
            // `completed` 的正文要留一份给"写成一条消息"那一步：`step` 会被 move 掉。
            let (step, completed_text) = match signal {
                WorkerSignal::Delta { text, .. } => (RunStep::Delta(text), None),
                WorkerSignal::Completed { text } => {
                    (RunStep::Completed(Some(text.clone())), Some(text))
                }
                WorkerSignal::Interrupted { reason, .. } => (RunStep::Interrupted(reason), None),
            };
            // **先写消息，再发 `run.completed`**。
            //
            // 反过来的话，客户端一收到"完成"就去看会话流，此刻消息还没落库，
            // 用户会看到"回复完成了但列表里没有这条"。这不是理论风险：全量跑测试时
            // 这个顺序会被稳定地抓到。
            //
            // 写消息失败不阻止发终态：正文在 `run:` 流里仍然完整，客户端能照常显示，
            // 只是这条回复没有进入会话列表（可重放修复）。
            // 一轮正常结束时，把产物写成一条**真正的消息**（created + committed）：
            // "AI 说过什么"从此是会话里的权威事实，而不是前端自己拼的一串字符串。
            // 失败不影响 Run 终态：正文在 `run:` 流里仍然完整，客户端能照常显示。
            if let Some(text) = completed_text {
                if let Err(error) = commit_assistant_message(
                    &state,
                    account,
                    conversation,
                    run_id,
                    &text,
                    &tool_steps,
                ) {
                    tracing::error!(
                        run_id = %run_id,
                        error = %error,
                        "写入 assistant 消息失败：回复只存在于 run 流"
                    );
                }
            }
            if let Err(error) = publish_and_fanout(&state, account, run_id, conversation, step) {
                // 写库失败意味着流已经不能继续生长。再尝试写 interrupted 大概率
                // 也会失败，但值得试一次——否则客户端会永远停在 running。
                tracing::error!(run_id = %run_id, error = %error, "Run 事件发布失败");
                interrupt(&state, account, conversation, run_id, "事件写入失败");
                return;
            }
            // 每条 delta 之后也要让出：一次模型调用可能返回多个块，
            // 连续写库会让订阅者看到“一股脑全部到达”，失去流式意义。
            tokio::time::sleep(STEP_INTERVAL).await;
            // 取消发生在一次模型调用中途：先把这条块发完再收尾，直接丢弃会让用户
            // 看到"文字少了一截"——中断的语义是"停止生成"，不是"删除已生成"。
            if state.take_cancel(run_id) {
                tracing::info!(run_id = %run_id, "取消命中，保留已发布文本后收尾");
                interrupt(&state, account, conversation, run_id, "用户取消");
                return;
            }
        }

        tracing::debug!(
            run_id = %run_id,
            steps,
            produced = worker.produced().chars().count(),
            terminal = worker.is_terminal(),
            "Run 推进一轮"
        );
    }

    // 正常走完时清掉可能残留的取消标记：取消请求与最后一条 delta 竞争时，
    // 标记可能是在后台任务已经决定收尾之后才插入的，没人会再消费它。
    state.forget_cancel(run_id);
    state.forget_steers(run_id);

    // 目标循环：这一轮正常结束、目标仍未提交结果时，自动进入下一轮。
    // 没有轮次上限：停止由模型 `goal` 工具、用户停止或本轮失败决定。
    if worker.run().status.as_str() == "completed" {
        if let Some(next) = state.goal_after_successful_run(account, conversation, run_id) {
            let next_run = RunId::new();
            // 先绑定再启动：prepare 失败时可以用 pause_by_run 把目标暂停。
            state.goal_attach_run(account, &next.goal.goal_id, next_run);
            if let Err(error) =
                prepare_run(&state, account, conversation, next_run, &next.prompt, false)
            {
                state.goal_pause_by_run(account, next_run, "目标循环下一轮无法启动");
                tracing::error!(
                    run_id = %next_run,
                    error = error.message,
                    "目标循环下一轮无法启动"
                );
            } else {
                spawn_run(
                    &state,
                    account,
                    conversation,
                    next_run,
                    next.prompt,
                    device_id,
                );
            }
        }
    }

    tracing::info!(
        run_id = %run_id,
        steps,
        produced = worker.produced().chars().count(),
        status = worker.run().status.as_str(),
        "Run 后台任务结束"
    );
}

/// 写一条 `run.interrupted` 并扇出；失败只记日志。
fn interrupt(
    state: &AppState,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    reason: &str,
) {
    state.forget_steers(run_id);
    // 目标循环在失败/取消/中断时暂停，不拿坏掉的环境烧下一轮。
    let _ = state.goal_pause_by_run(account, run_id, reason);
    if let Err(error) = publish_and_fanout(
        state,
        account,
        run_id,
        conversation,
        RunStep::Interrupted(reason.to_owned()),
    ) {
        tracing::error!(
            run_id = %run_id,
            reason,
            error = %error,
            "写入 run.interrupted 失败：该 Run 会停在 running"
        );
    }
}

/// 发布一条 Run 事件、读回它的权威事件并立刻扇出，返回分配的 `seq`。
///
/// # 为什么每条事件都要扇出
///
/// 落库只服务**后来**的订阅者（补发）与 `GET`。已经在线并订阅了 `run:<id>` 的会话
/// 不在写路径上，只能靠扇出拿到 `run.delta`。少调一次 [`AppState::fanout_event`]，
/// 那条增量就只存在于存储里，在线客户端要等下一次重连或轮询才能看见——这正是
/// M2 要修掉的“实时推送缺失”。
///
/// # 为什么读回事件而不是就地重新构造
///
/// 扇出的必须是**已经落库的那份权威事件**（`server_ts`、`correlation_id`、载荷截断
/// 都由 [`RunPublisher`] 决定）。用调用方手里的参数再造一个 `EventEnvelope`，只要两边
/// 有一处分歧，客户端就会收到一条“看起来一样、实际不同”的事件，并且与补发结果对不上。
fn publish_and_fanout(
    state: &AppState,
    account: AccountId,
    run_id: RunId,
    conversation: ConversationId,
    step: RunStep,
) -> Result<u64, String> {
    let seq = state.publish_run_event(account, run_id, conversation, step)?;
    let stream = StreamId::run(run_id);
    // `seq` 由 `Sequencer` 从 1 开始分配，减一安全。
    let outcome = state
        .with_ports(|ports| ports.replay_page(account, &stream, seq - 1, 1))
        .map_err(|error| error.to_string())?;
    let event = match outcome {
        ReplayResult::Events(page) => page
            .events
            .into_iter()
            .next()
            .ok_or_else(|| format!("刚写入的 seq={seq} 读不回来"))?,
        ReplayResult::SnapshotRequired { reason, .. } => {
            return Err(format!("刚写入的 seq={seq} 落在补发窗口之外: {reason}"));
        }
    };
    state.fanout_event(account, &event);
    Ok(seq)
}

/// 记事端口：把 AI 记下的内容追加到 `notes.jsonl`。
///
/// 选择"每行一个 JSON"而不是 Markdown：追加不会破坏已有内容，也不需要在写之前读全文。
struct FileNotes {
    path: std::path::PathBuf,
}

impl rein_agent_core::NotesPort for FileNotes {
    fn append(
        &self,
        _account_id: AccountId,
        text: &str,
        now: Timestamp,
    ) -> Result<String, rein_agent_core::AgentError> {
        use std::io::Write as _;
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| {
                rein_agent_core::AgentError::ModelFailed {
                    reason: format!("建不了记事目录 {}：{error}", parent.display()),
                }
            })?;
        }
        let note_id = format!("note_{}", now.as_millis());
        let line = json!({
            "id": note_id,
            "text": text,
            "at": now.as_millis(),
        })
        .to_string();
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
            .map_err(|error| rein_agent_core::AgentError::ModelFailed {
                reason: format!("打不开记事文件 {}：{error}", self.path.display()),
            })?;
        writeln!(file, "{line}").map_err(|error| rein_agent_core::AgentError::ModelFailed {
            reason: format!("写不进记事文件 {}：{error}", self.path.display()),
        })?;
        Ok(note_id)
    }
}

/// 长期记忆检索端口：把 `search_memory` 工具接到第二阶段宽松 Top-K 语义检索。
struct ServerMemorySearchPort {
    state: Arc<AppState>,
}

impl rein_agent_core::MemorySearchPort for ServerMemorySearchPort {
    fn search(
        &self,
        account_id: AccountId,
        query: &str,
        limit: usize,
    ) -> Result<Vec<rein_agent_core::MemoryMatch>, rein_agent_core::AgentError> {
        Ok(self.state.memory_search_relaxed(account_id, query, limit))
    }
}

/// 画像端口：把 `profile.remember` 的追加写到该账号的画像存储。
struct ProfileWrites {
    state: Arc<AppState>,
}

impl rein_agent_core::ProfilePort for ProfileWrites {
    fn append(
        &self,
        account_id: AccountId,
        text: &str,
    ) -> Result<String, rein_agent_core::AgentError> {
        self.state
            .profile_append(account_id, text)
            .map_err(|reason| rein_agent_core::AgentError::ModelFailed { reason })
    }
}

/// 执行 EffiBuddy 风格的模型循环，返回最终的文本回复与执行过的步骤。
///
/// # 为什么是 async
///
/// 因为审批要等：用户可能十几秒后才点"同意"。模型调用仍然是阻塞的（放进 `run_blocking`），
/// 但等待审批必须是异步的——在那里做阻塞 sleep 会卡住整个 worker 线程。
///
/// # 循环规则（来自 EffiBuddy `run_loop`）
///
/// - 模型不再请求工具才结束；**没有步数上限，也没有工具轮数上限**；
/// - 工具结果以 `role=tool` 消息回灌，不是拼进 user prompt；
/// - 长度截断会自动续写；用户插话只在步边界注入，先于最终收尾；
/// - 每一步仍逐个走审批台；取消在模型调用前、调用后与每个工具之前检查。
///
/// # 审批的三条出路
///
/// | 用户的选择 | 结果 |
/// | --- | --- |
/// | 同意这一次 | 签发一次性令牌并立即执行 |
/// | 以后都不用问 | 写入账号级放行表，然后同上 |
/// | 拒绝 / 超时 | 这一步按失败收尾，把原因回灌给模型，让它如实告诉用户 |
fn conversation_history(
    state: &AppState,
    account: AccountId,
    conversation: ConversationId,
) -> Vec<rein_agent_core::LoopMessage> {
    let stream = StreamId::conversation(conversation);
    let mut after_seq = 0_u64;
    let mut messages = Vec::new();

    loop {
        let outcome = state.with_ports(|ports| ports.replay_page(account, &stream, after_seq, 200));
        let Ok(ReplayResult::Events(page)) = outcome else {
            // 会话历史读不到时，仍可用画像 + 长期记忆加上当前这句开始对话。
            // 不把“读不到历史”伪装成“历史为空”而不留痕。
            tracing::warn!(
                conversation = %conversation,
                after_seq,
                "读取会话历史失败，模型只看到当前消息与用户画像"
            );
            break;
        };
        if page.events.is_empty() {
            break;
        }
        for event in &page.events {
            if event.kind.as_str() != MESSAGE_CREATED {
                continue;
            }
            let Some(text) = event.payload.get("text").and_then(Value::as_str) else {
                continue;
            };
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            match event
                .payload
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or("user")
            {
                "assistant" => {
                    messages.push(rein_agent_core::LoopMessage::assistant(text, Vec::new()))
                }
                "user" => messages.push(rein_agent_core::LoopMessage::user(text)),
                // system 消息不进模型对话：它是给界面/协议看的，混进来会变成
                // “伪装成用户说过的系统指令”。画像与记忆已经由系统提示负责。
                _ => {}
            }
        }
        if !page.has_more || page.cursor <= after_seq {
            break;
        }
        after_seq = page.cursor;
    }
    messages
}

async fn run_tool_rounds(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    device: Option<DeviceId>,
    prompt: &str,
    // `+ Send`：这个引用会跨 `.await`（等审批）活在 spawn 出来的任务里。
    model: &mut (dyn rein_agent_core::ModelClient + Send),
) -> Result<(rein_agent_core::ModelResponse, Vec<StepRecord>), String> {
    let tools = state.tools();
    let active_goal = state
        .goal_for(account, conversation)
        .filter(|goal| goal.status.loop_open());
    // 连接器开关是真正的执行门禁：只把该账号已导入且启用的工具交给模型。
    // `goal` 还要额外要求“当前会话有活动目标”，普通会话看不到它。
    let enabled_tools = state.enabled_tool_names(account);
    let prompts: Vec<rein_agent_core::ToolPrompt> = tools
        .prompts()
        .into_iter()
        .filter(|prompt| {
            enabled_tools.contains(&prompt.name) && (prompt.name != "goal" || active_goal.is_some())
        })
        .collect();
    let allowed_tools: BTreeSet<String> =
        prompts.iter().map(|prompt| prompt.name.clone()).collect();
    let mut steps: Vec<StepRecord> = Vec::new();

    // 用户画像保持静态完整注入；长期记忆改为两阶段选择性召回：
    // 1. 首轮预注入：纯库内居中语义门控（N<4 冷启动直通），仅把过线条目以保守提醒模板
    //    临时附加到当前轮用户消息末尾（不落库、不污染静态系统提示）；
    // 2. 工具检索：模型可随时调用免审批的 `search_memory` 走宽松 Top-K 查漏补缺。
    let profile = state.profile_view(account).profile;
    let preinject_hits = run_blocking(|| state.memory_preinject(account, prompt));
    let recall_block = rein_agent_core::render_recall_block(&preinject_hits);
    if !preinject_hits.is_empty() {
        tracing::info!(
            run_id = %run_id,
            recalled = preinject_hits.len(),
            "首轮选择性记忆预注入命中"
        );
    }
    let mut system = crate::system_prompt::build(
        Timestamp::system_now(),
        tools,
        &prompts,
        &crate::system_prompt::skills_dir_from_env(),
        &profile,
        &[],
    );
    if let Some(goal) = &active_goal {
        system.push_str("\n\n");
        system.push_str(&goal.system_section());
    }

    // 完整会话历史 + 当前这一句。EffiBuddy 的 harness 以 transcript 为状态；
    // 不把历史交给模型，它每次都会把用户当成刚认识的人，即使画像注入得再全。
    let mut history = conversation_history(state, account, conversation);
    if history
        .last()
        .is_none_or(|message| message.content.trim() != prompt.trim())
    {
        history.push(rein_agent_core::LoopMessage::user(prompt));
    }
    if let Some(block) = recall_block {
        if let Some(last_user) = history
            .iter_mut()
            .rev()
            .find(|message| message.role == rein_agent_core::LoopRole::User)
        {
            last_user.content = format!("{}\n\n{block}", last_user.content);
        }
    }
    let mut agent = AgentLoop::with_messages(Some(system), history, prompts);

    // 工具上下文里的设备：请求头带了就用它，没带才退回占位。
    // 审批令牌绑定设备，所以这个值必须尽量真实——见 `x-rein-device` 的说明。
    let device_id = device.unwrap_or_else(|| {
        tracing::warn!(
            run_id = %run_id,
            "请求没有带 x-rein-device，审批令牌将绑定一个临时设备 ID"
        );
        DeviceId::new()
    });

    loop {
        if state.take_cancel(run_id) {
            return Err("用户取消".to_owned());
        }
        // 步边界：上一轮模型与工具结果已经落账，把等待中的插话注入对话。
        for steer in state.take_steers(run_id) {
            agent.steer(steer);
        }
        agent.drain_steers_at_boundary();
        let request = agent.next_request().map_err(|error| error.to_string())?;
        let response = run_blocking(|| model.chat(&request)).map_err(|error| error.to_string())?;
        if state.take_cancel(run_id) {
            return Err("用户取消".to_owned());
        }
        // 模型调用期间到达的插话也要在决定“最终回答”前进入队列，这样 observe
        // 会把回合延长而不是丢掉。EffiBuddy 的 run_loop 在同样的边界检查。
        for steer in state.take_steers(run_id) {
            agent.steer(steer);
        }
        let progress = agent.observe(response).map_err(|error| error.to_string())?;

        match progress {
            LoopProgress::Continue => {}
            LoopProgress::Done { text } => return Ok((worker_response(&text), steps)),
            LoopProgress::CallTools(calls) => {
                for call in calls {
                    if state.take_cancel(run_id) {
                        agent.cancel_pending_tools("用户取消");
                        return Err("用户取消".to_owned());
                    }
                    if !allowed_tools.contains(&call.name) {
                        // 模型可能记住了上一轮的工具名而这一轮它已被隐藏（目标结束、
                        // 连接器关闭等）。必须明确回绝，不能绕过门禁直接执行。
                        let reason = format!("工具 {} 当前未启用", call.name);
                        steps.push(StepRecord {
                            title: call.name.clone(),
                            tool: call.name.clone(),
                            ok: false,
                        });
                        let _ = state.publish_step_started(
                            account,
                            run_id,
                            &call.name.clone(),
                            &call.name,
                        );
                        let _ = state
                            .publish_step_completed(account, run_id, &call.name, false, &reason);
                        agent
                            .tool_result(&call.id, format!("执行失败：{reason}"))
                            .map_err(|error| error.to_string())?;
                        continue;
                    }
                    let title = tools
                        .summary_of(&call.name)
                        .unwrap_or_else(|| call.name.clone());
                    let _ = state.publish_step_started(account, run_id, &title, &call.name);
                    let tool_call =
                        rein_agent_core::ToolCall::new(call.name.clone(), call.arguments.clone());
                    let outcome = execute_tool(state, account, run_id, &tool_call, device_id).await;

                    match outcome {
                        Ok(done) => {
                            steps.push(StepRecord {
                                title: title.clone(),
                                tool: call.name.clone(),
                                ok: true,
                            });
                            let summary = summarize_tool_value(&done.value);
                            let _ = state.publish_step_completed(
                                account, run_id, &call.name, true, &summary,
                            );
                            tracing::info!(
                                run_id = %run_id,
                                tool = %call.name,
                                auto = done.auto_approved,
                                "工具执行成功"
                            );
                            if call.name == "goal" {
                                // 模型只提交意图；真正的状态由宿主写入（与 EffiBuddy 一致）。
                                let action = done
                                    .value
                                    .pointer("/goal/action")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default();
                                let text = done
                                    .value
                                    .pointer("/goal/text")
                                    .and_then(Value::as_str)
                                    .unwrap_or_default();
                                let _ = state.goal_report_by_run(account, run_id, action, text);
                            }
                            let content = serde_json::to_string(&done.value)
                                .unwrap_or_else(|_| summary.clone());
                            agent
                                .tool_result(&call.id, content)
                                .map_err(|error| error.to_string())?;
                        }
                        Err(error) => {
                            steps.push(StepRecord {
                                title: title.clone(),
                                tool: call.name.clone(),
                                ok: false,
                            });
                            let reason = error.to_string();
                            let _ = state.publish_step_completed(
                                account, run_id, &call.name, false, &reason,
                            );
                            tracing::warn!(
                                run_id = %run_id,
                                tool = %call.name,
                                error = %reason,
                                "工具执行失败"
                            );
                            agent
                                .tool_result(&call.id, format!("执行失败：{reason}"))
                                .map_err(|error| error.to_string())?;
                        }
                    }
                }
            }
        }
    }
}

/// 把循环的最终文本包装成 Worker 能消费的 [`ModelResponse`]。
///
/// 切块只是为了保留界面的“逐段出现”；内容本身完整，Worker 会以 Stop 收尾。
fn worker_response(text: &str) -> rein_agent_core::ModelResponse {
    let chars: Vec<char> = text.chars().collect();
    let chunks = chars
        .chunks(ECHO_CHUNK_CHARS)
        .map(|chunk| chunk.iter().collect::<String>())
        .collect();
    rein_agent_core::ModelResponse {
        chunks,
        finish: rein_agent_core::FinishReason::Stop,
    }
}

/// 执行一次工具调用，需要审批时走审批台。
///
/// # 顺序是刻意的
///
/// **先等审批，再造上下文。** 审批等待是异步的，而 `ToolContext` 里挂着 `&dyn` 端口
/// （不是 `Sync`）；如果先造上下文再等，整个 future 就不再 `Send`，`tokio::spawn` 直接编不过。
/// 把 await 全部放在前面，同步段就只碰纯数据。
async fn execute_tool(
    state: &Arc<AppState>,
    account: AccountId,
    run_id: RunId,
    call: &rein_agent_core::ToolCall,
    device_id: DeviceId,
) -> Result<rein_agent_core::ToolOutcome, String> {
    let tools = state.tools();
    let needs_approval = tools.needs_approval(&call.name).unwrap_or(false);
    let auto_allowed = state.standing_snapshot().allows(account, &call.name);

    // 只有"需要审批且没有账号级放行"才打扰用户。
    let mut manual_grant = None;
    if needs_approval && !auto_allowed {
        let request_id = format!(
            "apr_{}_{}_{}",
            run_id,
            device_id,
            Timestamp::system_now().as_millis()
        );
        let title = tools
            .summary_of(&call.name)
            .unwrap_or_else(|| call.name.clone());
        state
            .approvals()
            .register(crate::approval_desk::PendingApproval {
                request_id: request_id.clone(),
                run_id: run_id.to_string(),
                tool: call.name.clone(),
                title,
                risk: tools.risk_of(&call.name).unwrap_or("writes_own_data"),
                decision: None,
            });

        let deadline = std::time::Instant::now() + crate::approval_desk::APPROVAL_TIMEOUT;
        let decision = loop {
            if let Some(decision) = state.approvals().decision_of(&request_id) {
                state.approvals().forget(&request_id);
                break Some(decision);
            }
            if std::time::Instant::now() >= deadline {
                state.approvals().forget(&request_id);
                break None;
            }
            tokio::time::sleep(crate::approval_desk::APPROVAL_POLL).await;
        };

        use crate::approval_desk::ApprovalDecision;
        match decision {
            Some(ApprovalDecision::Deny) => return Err("用户拒绝了这一步".to_owned()),
            None => {
                return Err("等待用户确认超时，这一步没有执行".to_owned());
            }
            Some(ApprovalDecision::Always) => {
                // 写进账号级放行表：**这是"以后都不用问"的唯一实现点**。
                state.allow_standing(account, &call.name);
                tracing::info!(
                    account = %account,
                    tool = %call.name,
                    "用户选择了以后都不用问"
                );
            }
            Some(ApprovalDecision::Once) => {
                // 签一张绑定当前设备 + 当前参数的一次性令牌。
                let now = Timestamp::system_now();
                manual_grant = Some(rein_agent_core::ApprovalGrant::issue(
                    account,
                    device_id,
                    &call.name,
                    &call.arguments,
                    account,
                    now,
                ));
            }
        }
    }

    // 同步段：造上下文、执行。这里没有再 await，所以 `&dyn` 端口可以安全借用。
    let notes = FileNotes {
        path: state.notes_path().to_path_buf(),
    };
    let profile = ProfileWrites {
        state: Arc::clone(state),
    };
    let memory_search = ServerMemorySearchPort {
        state: Arc::clone(state),
    };
    let agenda = crate::agenda_port::ProjectionAgendaPort::new(Arc::clone(state));
    let context = rein_agent_core::ToolContext {
        account_id: account,
        device_id,
        now: Timestamp::system_now(),
        focus: None,
        notes: Some(&notes),
        agenda: Some(&agenda),
        agenda_write: Some(&agenda),
        profile: Some(&profile),
        memory_search: Some(&memory_search),
    };
    let standing = state.standing_snapshot();
    // `search_memory` 可能触发本地 ONNX / 远程 `/embeddings` 阻塞推理，放到阻塞段执行。
    run_blocking(|| {
        tools
            .call_with_standing(call, &context, &standing, manual_grant.as_mut())
            .map_err(|error| error.to_string())
    })
}

/// 把工具返回值压成一行人话，供事件与回灌使用。
///
/// 截断到 500 字符：工具可能返回一大坨结构化数据，原样塞进 prompt 会挤掉用户的问题。
fn summarize_tool_value(value: &Value) -> String {
    let text = value.to_string();
    let mut summary: String = text.chars().take(500).collect();
    if text.chars().count() > 500 {
        summary.push('…');
    }
    summary
}

/// 把用户这一轮说的话写进会话流（`role=user`，无 `run_id`）。
///
/// 与 assistant 消息走同一条路径，区别只有两点：`role` 与 `run_id`。
fn commit_user_message(
    state: &AppState,
    account: AccountId,
    conversation: ConversationId,
    text: &str,
) -> Result<(), String> {
    let message_id = MessageId::new();
    let parts = json!([{ "kind": "text", "text": text, "format": "plain" }]);
    let (created_seq, committed_seq) = state.commit_message(
        account,
        conversation,
        message_id,
        "user",
        text,
        &parts,
        None,
    )?;
    for seq in [created_seq, committed_seq] {
        fanout_published(state, account, &StreamId::conversation(conversation), seq)?;
    }
    Ok(())
}

/// 在异步上下文里安全地执行一次同步阻塞调用。
///
/// `ModelClient::complete` 是同步签名（agent-core 不依赖 tokio），而网关是 async 的。
/// 两种运行时要分开处理：
///
/// - **多线程运行时**（生产）：`block_in_place` 把当前 worker 线程让出去，别的任务继续跑；
/// - **单线程运行时**（`#[tokio::test]` 的默认）：`block_in_place` 会直接 panic，
///   此时只能同步执行。测试里用的是回显模型（纯内存），阻塞几微秒不影响语义。
pub(crate) fn run_blocking<T>(work: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(work)
        }
        _ => work(),
    }
}

/// 按环境变量选择模型。
///
/// - 配置了 `REIN_AI_BASE_URL` + `REIN_AI_API_KEY` → OpenAI 兼容远端模型；
/// - 完全没配 → `EchoModel`（把 prompt 按字符块吐回来）；
/// - 只配了地址没配钥匙 → **错误**（这是配置写了一半，不是"未启用"）。
///
/// 本轮实际执行过的一步（用于同时写事件与消息 parts）。
#[derive(Debug, Clone)]
struct StepRecord {
    title: String,
    tool: String,
    ok: bool,
}
/// 把"已经拿到的模型回复"灌回 Worker 的适配器。
///
/// 工具轮在 Worker 之外完成（它需要注册表、审批、设备），但**状态机仍在 Worker 里**：
/// 于是把最终回复包成一个只发一次的模型，让 `step` 照常推进。
struct OnceModel {
    response: Option<rein_agent_core::ModelResponse>,
}

impl rein_agent_core::ModelClient for OnceModel {
    fn complete(
        &mut self,
        _request: &rein_agent_core::ModelRequest,
    ) -> Result<rein_agent_core::ModelResponse, rein_agent_core::AgentError> {
        self.response
            .take()
            .ok_or_else(|| rein_agent_core::AgentError::ModelFailed {
                reason: "预置响应已被取走：Worker 被多推进了一步".to_owned(),
            })
    }
}

pub(crate) fn build_model() -> Result<Box<dyn rein_agent_core::ModelClient + Send>, String> {
    // 一律走注册表（环境变量 + providers.json）：与 `/v1/providers` 展示给用户的是同一份配置，
    // 包括界面上保存的云端/本地模型、协议格式（chat/responses）、推理方言与自定义头。
    let store = rein_model_openai::JsonFileStore::from_env();
    let registry = rein_model_openai::ProviderRegistry::load(&store)?;
    let active = registry.resolve_active();
    let (Some(provider), Some(model)) = (active.provider, active.model) else {
        tracing::info!("未配置模型服务商，使用回显模型（链路验证用）");
        let echo = EchoModel::new(ECHO_CHUNK_CHARS).map_err(|error| error.to_string())?;
        return Ok(Box::new(echo));
    };

    if let Some(missing) = active.requested_missing {
        // 不静默替换：用户以为在用 A，实际跑的是 B，这种问题极难排查。
        tracing::warn!(
            requested = %missing,
            using = %model.id,
            "配置的模型不存在，已退回该服务商的默认模型"
        );
    }

    let wire_model = model.deployment.clone().unwrap_or_else(|| model.id.clone());
    let setting = provider.model_setting(&model.id);
    let reasoning = if setting.is_some_and(|value| !value.supports_reasoning) {
        None
    } else {
        let dialect = setting
            .map(|value| value.reasoning_dialect.as_str())
            .unwrap_or(provider.reasoning_dialect.as_str());
        let effort = setting
            .and_then(|value| value.reasoning_effort.clone())
            .unwrap_or_else(|| provider.reasoning_effort.clone());
        let param_name = setting.and_then(|value| value.reasoning_param_name.as_deref());
        rein_model_openai::ReasoningParams::from_config(dialect, &effort)
            .map(|params| params.with_param_name(param_name))
    };
    let max_tokens = setting
        .and_then(|value| value.max_output_tokens.or(value.max_tokens))
        .or(provider.max_tokens)
        .unwrap_or_else(output_token_budget);
    let temperature = setting
        .and_then(|value| value.temperature)
        .or(provider.temperature);
    let config = OpenAiConfig {
        base_url: provider.base_url.clone(),
        api_key: provider.api_key.clone(),
        model: wire_model,
        api_format: provider.api_format,
        extra_headers: provider.merged_headers(),
        max_tokens,
        reasoning,
        temperature,
        timeout: std::time::Duration::from_secs(rein_model_openai::DEFAULT_TIMEOUT_SECS),
        chunk_chars: rein_model_openai::DEFAULT_CHUNK_CHARS,
    };
    tracing::info!(
        provider = %provider.id,
        model = %config.model,
        base_url = %config.base_url,
        api_format = config.api_format.as_str(),
        local = provider.is_local(),
        tools = model.supports_tools(),
        "使用已配置模型"
    );
    Ok(Box::new(OpenAiModel::new(config)))
}

/// 输出 token 预算。
///
/// 与模型的**上下文长度**（`<8192:…>` 声明的那个）是两件事：这里限制的是"一次回答最多写多少"。
/// 推理模型会把思考也算进这个额度，所以缺省给得很宽。
fn output_token_budget() -> u32 {
    std::env::var("REIN_AI_MAX_TOKENS")
        .ok()
        .and_then(|value| value.trim().parse::<u32>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(rein_model_openai::DEFAULT_MAX_TOKENS)
}
/// 把一轮生成的正文写成一条 assistant 消息，并把两条事件扇出给 `conv:` 订阅者。
///
/// 两步之间客户端看到的是"只有正文的消息"——那是可用的降级，不是半成品。
fn commit_assistant_message(
    state: &AppState,
    account: AccountId,
    conversation: ConversationId,
    run_id: RunId,
    text: &str,
    steps: &[StepRecord],
) -> Result<(), String> {
    // 消息 ID 由服务端生成：它是这条回复的权威身份，客户端不能自己造。
    let message_id = MessageId::new();
    // 步骤在前、正文在后：读历史时"它做了什么"应该先于"它说了什么"。
    let mut parts = Vec::with_capacity(steps.len() + 1);
    for step in steps {
        parts.push(json!({
            "kind": "step",
            "title": step.title,
            "tool": step.tool,
            "status": if step.ok { "completed" } else { "failed" },
        }));
    }
    parts.push(json!({ "kind": "text", "text": text, "format": "markdown" }));
    let parts = Value::Array(parts);
    let (created_seq, committed_seq) = state.commit_message(
        account,
        conversation,
        message_id,
        "assistant",
        text,
        &parts,
        Some(run_id),
    )?;

    for seq in [created_seq, committed_seq] {
        fanout_published(state, account, &StreamId::conversation(conversation), seq)?;
    }
    tracing::info!(
        run_id = %run_id,
        message_id = %message_id,
        chars = text.chars().count(),
        "Run 产物已写成 assistant 消息"
    );
    Ok(())
}

/// 读回 `seq` 对应的权威事件并扇出（与 `publish_and_fanout` 同一条纪律）。
fn fanout_published(
    state: &AppState,
    account: AccountId,
    stream: &StreamId,
    seq: u64,
) -> Result<(), String> {
    let outcome = state
        .with_ports(|ports| ports.replay_page(account, stream, seq - 1, 1))
        .map_err(|error| error.to_string())?;
    match outcome {
        ReplayResult::Events(page) => match page.events.into_iter().next() {
            Some(event) => {
                state.fanout_event(account, &event);
                Ok(())
            }
            None => Err(format!("刚写入的 seq={seq} 读不回来")),
        },
        ReplayResult::SnapshotRequired { reason, .. } => {
            Err(format!("刚写入的 seq={seq} 落在补发窗口之外: {reason}"))
        }
    }
}

impl AppState {
    /// 用 [`RunPublisher`] 往 `run:<id>` 流写一条事件，返回服务端分配的 `seq`。
    ///
    /// 与命令路径共用同一个后端实例（见模块文档），并使用 [`AppState::with_backend_mut`]
    /// 保证“搬出 → 写 → 放回”在 panic 时也不会丢后端。
    ///
    /// # Errors
    ///
    /// 定序、事件落库或 outbox 入队失败时返回可读的错误文本。
    pub(crate) fn publish_run_event(
        &self,
        account: AccountId,
        run_id: RunId,
        conversation: ConversationId,
        step: RunStep,
    ) -> Result<u64, String> {
        // 每条事件都取一次服务端时钟：客户端时间只用于展示，事件排序只认 `seq`。
        let now = Timestamp::system_now();
        // 只对终态与起点计数：delta 的数量由 `rein_events_appended_total` 覆盖，
        // 再给 delta 单独一个计数器只会重复同一份信息。
        let lifecycle = match &step {
            RunStep::Started => Some(RunMetric::Started),
            RunStep::Completed(_) => Some(RunMetric::Completed),
            RunStep::Interrupted(_) => Some(RunMetric::Interrupted),
            RunStep::Delta(_) => None,
        };
        let published = with_publisher(self, |publisher| match step {
            RunStep::Started => publisher.start(account, run_id, conversation, now),
            RunStep::Delta(text) => publisher.delta(account, run_id, conversation, &text, now),
            RunStep::Completed(text) => {
                publisher.completed(account, run_id, conversation, text.as_deref(), now)
            }
            RunStep::Interrupted(reason) => {
                publisher.interrupted(account, run_id, conversation, &reason, now)
            }
        });
        let seq = published.map_err(|error: CoreServerError| error.to_string())?;
        // 打点放在 `?` 之后：失败的事件没有落库，计进去会让“事件数”与真实日志不一致。
        self.metrics().record_event_appended();
        if let Some(lifecycle) = lifecycle {
            self.metrics().record_run(lifecycle);
        }
        Ok(seq)
    }

    /// 把一条服务端生成的事件扇出给同账号、同频道的订阅者。
    ///
    /// `account` 是**已认证的调用方账号**：`run.*` 事件由服务端生成，没有发送者会话，
    /// 因此不能像命令路径那样“排除发送者”。这里显式比对账号，是为了在构造错误时
    /// 立即失败（拒绝扇出）而不是把事件投给另一个账号的订阅者。
    pub(crate) fn fanout_event(&self, account: AccountId, event: &EventEnvelope) {
        if event.account_id != account {
            tracing::error!(
                expected = %account,
                actual = %event.account_id,
                channel = %event.channel,
                seq = event.seq,
                "事件账号与调用方账号不一致，拒绝扇出"
            );
            return;
        }
        // 空串占位：`session_id` 形如 `sess_<n>`，永不等于空串，因此没有会话被排除。
        let report = self.fanout("", event);
        if report.has_overflow() {
            // 溢出本身由 `fanout` 内部告警；这里补充上下文，便于定位是哪个 Run。
            tracing::warn!(
                channel = %event.channel,
                seq = event.seq,
                overflowed = report.overflowed,
                "Run 事件扇出导致会话队列溢出"
            );
        }
    }
}

/// 在写锁内拿到一个 [`RunPublisher`]，用完把后端放回。
///
/// `RunPublisher` 按值持有端口，而 [`AppState::with_backend_mut`] 只给 `&mut`，
/// 所以先用 [`std::mem::take`] 换出一个空后端、构造发布器，结束时再 `into_ports()` 写回。
/// 这里用的是**发布器自己的** `into_ports`，不是 `CommandService::into_ports`
/// （后者会把后端搬出互斥量，见模块文档）。
///
/// `catch_unwind`：`with_backend_mut` 保证互斥量里的句柄不会丢，但它写回的是**这里换出
/// 的占位后端**；一旦 `f` panic，真实数据就会随栈展开丢失。把放回动作包在 unwind 之外，
/// 再把 panic 继续抛出，语义与 `with_backend_mut` 保持一致。
pub(crate) fn with_publisher<T>(
    state: &AppState,
    f: impl FnOnce(&mut RunPublisher<Backend>) -> T,
) -> T {
    state.with_backend_mut(|backend| {
        let mut publisher = RunPublisher::new(std::mem::take(backend));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&mut publisher)));
        *backend = publisher.into_ports();
        match result {
            Ok(value) => value,
            Err(payload) => std::panic::resume_unwind(payload),
        }
    })
}

/// 由 `run:<id>` 流的事件推导当前状态。
///
/// 规则（顺序不可交换）：
/// 1. 流不存在（`last_seq == 0`）或首条事件不是 `run.started` → `"unknown"`
///    （这个流不是本端点建立的，不能声称它“在运行”）；
/// 2. 最后一条事件是 `run.completed` → `"completed"`；
/// 3. 最后一条事件是 `run.interrupted` → `"interrupted"`；
/// 4. 其余（`run.started` / `run.delta` / `run.snapshot`）→ `"running"`。
///
/// 为什么看**整条流的尾部**而不是本次返回的分页：`limit=2` 的第一页永远只包含早期
/// 事件，按页推导会一直说 running，客户端永远等不到终态。终态事件只会出现在尾部，
/// 因此只读最后一条即可（两次单条 `replay`，不随流长度增长）。
///
/// 读不到时返回 `"unknown"` 而不是猜 `"running"`：把不可读当成“还在生成”会让调用方
/// 无限轮询，把不可读当成终态又会让它放弃一次仍在进行的 Run。
fn derive_run_status(
    state: &AppState,
    account: AccountId,
    stream: &StreamId,
    last_seq: u64,
) -> &'static str {
    if last_seq == 0 {
        return "unknown";
    }
    let head = state.with_ports(|ports| ports.replay_page(account, stream, 0, 1));
    let started = match head {
        Ok(ReplayResult::Events(page)) => page
            .events
            .first()
            .is_some_and(|event| event.kind.as_str() == RUN_STARTED),
        // 头部已被保留窗口裁剪：无法确认首条是 started，按“无法判定”处理。
        // Run 流通常只有几十条事件（默认保留 1000 条），正常路径不会走到这里。
        Ok(ReplayResult::SnapshotRequired { .. }) | Err(_) => false,
    };
    if !started {
        return "unknown";
    }
    let tail = state.with_ports(|ports| ports.replay_page(account, stream, last_seq - 1, 1));
    match tail {
        Ok(ReplayResult::Events(page)) => {
            match page.events.last().map(|event| event.kind.as_str()) {
                Some(RUN_COMPLETED) => "completed",
                Some(RUN_INTERRUPTED) => "interrupted",
                Some(_) => "running",
                None => "unknown",
            }
        }
        Ok(ReplayResult::SnapshotRequired { .. }) | Err(_) => "unknown",
    }
}

/// 读路径的 `limit`：缺省/非法用默认页大小，`0` 与超限收敛到 [`MAX_READ_LIMIT`]。
fn read_limit(query: &str) -> usize {
    match query_number::<usize>(query, "limit") {
        None => REPLAY_PAGE_LIMIT,
        Some(0) => MAX_READ_LIMIT,
        Some(limit) => limit.min(MAX_READ_LIMIT),
    }
}

/// 从查询串里取一个可解析的数字参数；缺省或解析失败都返回 `None`。
///
/// 手工解析而不是 `Query<T>`：`apps/server` 没有直接依赖 `serde`，而这里只需要两个
/// 无符号整数。不做百分号解码也是刻意的——数字参数不需要编码，接受 `%31` 只会让
/// “哪些写法算合法”多出一条没人测试的路径。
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
/// 单独写一个函数而不是 `reason.to_string()`：这里的字符串是**对外诊断契约**，
/// 显式枚举能在新增变体时提醒开发者回来决定线上名。
const fn gap_reason(reason: ReplayGap) -> &'static str {
    match reason {
        ReplayGap::WindowExceeded => "window_exceeded",
        ReplayGap::Trimmed => "trimmed",
        ReplayGap::UnknownStream => "unknown_stream",
    }
}

/// 请求形状非法的 400 响应（与 [`crate::routes_conv`] 使用同一个错误码）。
fn bad_request(message: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "error": ErrorCode::ProtocolInvalidFrame.as_str(),
            "message": message,
        })),
    )
        .into_response()
}

/// `GET /v1/runs/{run_id}/approvals`：这次 Run 还等着用户点头的步骤。
///
/// # 为什么不是事件推送
///
/// 见 `approval_desk` 的模块文档：审批要的是**一次可靠问答**，而事件是给"看得见的 UI"用的。
/// 目前壳还没有审批卡，用 HTTP 轮询是唯一不会要求客户端先实现事件消费的方式。
pub(crate) async fn list_approvals(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(run_id): Path<String>,
) -> Response {
    let Ok(run_id) = RunId::parse(&run_id) else {
        return bad_request("run_id 不是合法的 Run ID（形如 run_<uuid>）");
    };
    let pending = state.approvals().pending_for(&run_id.to_string());
    let _ = account_id; // 归属由 Run 的事件流控制；这里不额外暴露别的账号的 Run。

    let items: Vec<Value> = pending
        .into_iter()
        .map(|item| {
            json!({
                "request_id": item.request_id,
                "tool": item.tool,
                "title": item.title,
                "risk": item.risk,
            })
        })
        .collect();
    (StatusCode::OK, Json(json!({ "approvals": items }))).into_response()
}

/// `POST /v1/runs/{run_id}/approvals/{request_id}`：交决定。
///
/// 请求体 `{"decision": "once" | "always" | "deny"}`。
///
/// - `once`：只这一次；
/// - `always`：写入**账号级**放行表，以后这个工具不再询问；
/// - `deny`：拒绝。
///
/// 幂等：重复提交同一请求返回 200 但不改写已有决定——用户连点两下不该把
/// "拒绝"改成"同意"。
pub(crate) async fn decide_approval(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path((run_id, request_id)): Path<(String, String)>,
    Json(body): Json<Value>,
) -> Response {
    let Ok(_run_id) = RunId::parse(&run_id) else {
        return bad_request("run_id 不是合法的 Run ID（形如 run_<uuid>）");
    };
    let Some(raw) = body.get("decision").and_then(Value::as_str) else {
        return bad_request("缺少字符串字段 decision（once / always / deny）");
    };
    let Some(decision) = crate::approval_desk::ApprovalDecision::parse(raw) else {
        return bad_request("decision 只能是 once / always / deny");
    };

    let accepted = state.approvals().decide(&request_id, decision);
    if !accepted {
        // 已经决定过、或这个请求早就不在了（Run 超时收尾）。两种都按"没接住"回，
        // 让界面刷新一次而不是以为自己的点击生效了。
        return (
            StatusCode::CONFLICT,
            Json(json!({
                "error": "approval_not_pending",
                "message": "这条审批已经处理过，或等待已超时",
            })),
        )
            .into_response();
    }

    tracing::info!(
        account = %account_id,
        run_id = %run_id,
        request_id = %request_id,
        decision = %decision.as_str(),
        "用户对一步操作做出决定"
    );
    (
        StatusCode::OK,
        Json(json!({ "request_id": request_id, "decision": decision.as_str() })),
    )
        .into_response()
}

/// `GET /v1/approvals/standing`：列出当前账号所有已放行的工具（以及已注册工具清单）。
///
/// 对应产品语义：用户点了「以后都不用问」后，必须能在设置页看见哪些工具已放行并随时撤销。
pub(crate) async fn list_standing_approvals(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
) -> Response {
    let active = state.list_standing(account_id);
    let standing: Vec<Value> = active
        .into_iter()
        .map(|entry| {
            let title = state
                .tools()
                .summary_of(&entry.tool_name)
                .unwrap_or_else(|| entry.tool_name.clone());
            let risk = state
                .tools()
                .risk_of(&entry.tool_name)
                .unwrap_or("writes_own_data");
            json!({
                "tool": entry.tool_name,
                "title": title,
                "risk": risk,
                "created_at_ms": entry.created_at.as_millis(),
            })
        })
        .collect();
    let tools: Vec<Value> = state
        .tools()
        .specs()
        .into_iter()
        .map(|spec| {
            let risk = match spec.risk {
                rein_agent_core::ToolRisk::ReadOnly => "read_only",
                rein_agent_core::ToolRisk::WritesOwnData => "writes_own_data",
                rein_agent_core::ToolRisk::Destructive => "destructive",
            };
            json!({
                "name": spec.name,
                "summary": spec.summary,
                "risk": risk,
            })
        })
        .collect();
    (
        StatusCode::OK,
        Json(json!({
            "standing": standing,
            "tools": tools,
        })),
    )
        .into_response()
}

/// `DELETE /v1/approvals/standing/{tool_name}`：撤销指定工具的账号级自动放行。
///
/// 幂等：重复撤销返回 200（`revoked: false`），不报错。
pub(crate) async fn revoke_standing_approval(
    State(state): State<Arc<AppState>>,
    AccountAuth { account_id }: AccountAuth,
    Path(tool_name): Path<String>,
) -> Response {
    let trimmed = tool_name.trim();
    if trimmed.is_empty() {
        return bad_request("tool_name 不能为空");
    }
    let revoked = state.revoke_standing(account_id, trimmed);
    tracing::info!(
        account = %account_id,
        tool = %trimmed,
        revoked,
        "用户撤销账号级自动放行"
    );
    (
        StatusCode::OK,
        Json(json!({
            "tool": trimmed,
            "revoked": revoked,
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 直接读回某条 Run 流上的全部事件（测试辅助，上限 100 足够覆盖单测里的短 Run）。
    fn run_events(state: &AppState, account: AccountId, run_id: RunId) -> Vec<EventEnvelope> {
        match state
            .with_ports(|ports| ports.replay_page(account, &StreamId::run(run_id), 0, 100))
            .expect("内存后端补发不会失败")
        {
            ReplayResult::Events(page) => page.events,
            other => panic!("已存在的 Run 应可增量读取，实际: {other:?}"),
        }
    }

    #[test]
    fn publish_run_event_keeps_text_when_interrupted() {
        let state = AppState::new();
        let account = AccountId::new();
        let conversation = ConversationId::new();
        let run_id = RunId::new();

        assert_eq!(
            state
                .publish_run_event(account, run_id, conversation, RunStep::Started)
                .expect("写 started"),
            1
        );
        assert_eq!(
            state
                .publish_run_event(
                    account,
                    run_id,
                    conversation,
                    RunStep::Delta("你好".to_owned())
                )
                .expect("写 delta"),
            2
        );
        assert_eq!(
            state
                .publish_run_event(
                    account,
                    run_id,
                    conversation,
                    RunStep::Interrupted("模型调用失败".to_owned())
                )
                .expect("写 interrupted"),
            3
        );

        let events = run_events(&state, account, run_id);
        let kinds: Vec<&str> = events.iter().map(|event| event.kind.as_str()).collect();
        assert_eq!(kinds, vec![RUN_STARTED, "run.delta", RUN_INTERRUPTED]);
        // 中断不得伪装成完成，且已生成文本必须留在流里（delta 不被回滚）。
        assert_eq!(events[1].payload["text"], "你好");
        assert_eq!(events[2].payload["reason"], "模型调用失败");
        assert_eq!(
            derive_run_status(&state, account, &StreamId::run(run_id), 3),
            "interrupted"
        );
    }

    #[test]
    fn derive_run_status_tracks_terminal_events_and_unknown_streams() {
        let state = AppState::new();
        let account = AccountId::new();
        let conversation = ConversationId::new();

        // 没有 started 的流（不是本端点建立的）：不能声称“在运行”。
        let orphan = RunId::new();
        state
            .publish_run_event(
                account,
                orphan,
                conversation,
                RunStep::Delta("孤立增量".to_owned()),
            )
            .expect("写 delta");
        assert_eq!(
            derive_run_status(&state, account, &StreamId::run(orphan), 1),
            "unknown"
        );

        // started + delta 仍在运行。
        let running = RunId::new();
        let stream = StreamId::run(running);
        state
            .publish_run_event(account, running, conversation, RunStep::Started)
            .expect("写 started");
        state
            .publish_run_event(
                account,
                running,
                conversation,
                RunStep::Delta("进行中".to_owned()),
            )
            .expect("写 delta");
        assert_eq!(derive_run_status(&state, account, &stream, 2), "running");

        // completed 封存后变终态。
        state
            .publish_run_event(
                account,
                running,
                conversation,
                RunStep::Completed(Some("进行中".to_owned())),
            )
            .expect("写 completed");
        assert_eq!(derive_run_status(&state, account, &stream, 3), "completed");

        // 空流由调用方在 `last_seq == 0` 时短路（404），这里保证兜底不 panic。
        assert_eq!(
            derive_run_status(&state, account, &StreamId::run(RunId::new()), 0),
            "unknown"
        );
    }

    #[test]
    fn read_limit_is_lenient_and_capped() {
        assert_eq!(read_limit(""), REPLAY_PAGE_LIMIT);
        assert_eq!(read_limit("limit=abc"), REPLAY_PAGE_LIMIT);
        assert_eq!(read_limit("limit=0"), MAX_READ_LIMIT);
        assert_eq!(read_limit("limit=3"), 3);
        assert_eq!(read_limit("limit=99999"), MAX_READ_LIMIT);
        assert_eq!(read_limit("after_seq=7&limit=5"), 5);
        assert_eq!(query_number::<u64>("after_seq=7", "after_seq"), Some(7));
        assert_eq!(query_number::<u64>("after_seq=-1", "after_seq"), None);
        assert_eq!(query_number::<u64>("limit=5", "after_seq"), None);
    }
}

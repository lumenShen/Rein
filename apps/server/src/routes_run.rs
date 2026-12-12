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

use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rein_agent_core::echo::EchoModel;
use rein_agent_core::{ModelRequest, RunRecord, RunWorker, WorkerSignal};
use rein_domain::ids::{AccountId, ConversationId, RunId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::{RUN_COMPLETED, RUN_INTERRUPTED, RUN_STARTED};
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

/// 后台任务允许的最大模型调用步数。
///
/// `EchoModel` 一次调用就会给出终态；但 `ModelClient` 是开放端口，将来接供应商时
/// 可能返回 [`rein_agent_core::FinishReason::Length`] 并要求继续 `step`。没有上限的话，
/// 一个“永远返回 Length”的客户端会让后台任务永远占着这个 Run（且不断消耗事件序号）。
/// 超限按中断处理，绝不静默停在 running。
const MAX_WORKER_STEPS: u32 = 64;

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
    Json(body): Json<Value>,
) -> Response {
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
    // 不变式：这一步必须在 202 之前完成。失败时不能 spawn，也不能返回 202——
    // 一个没有 `run.started` 的 Run 对客户端而言根本不存在。
    let started_seq = match publish_and_fanout(
        &state,
        account_id,
        run_id,
        conversation_id,
        RunStep::Started,
    ) {
        Ok(seq) => seq,
        Err(error) => {
            tracing::error!(
                account_id = %account_id,
                conversation_id = %conversation_id,
                run_id = %run_id,
                error = %error,
                "写入 run.started 失败，拒绝领取该 Run"
            );
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "error": ErrorCode::InternalRetryable.as_str(),
                    "message": "Run 无法开始（事件写入失败），请重新发起",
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

    // 后台任务的错误只记日志：`JoinHandle` 没人 await，panic 会带走整个进程。
    // 这里 clone 一个 `Arc` 而不是借用 `state`：任务必须活过本次请求。
    tokio::spawn(drive_run(
        Arc::clone(&state),
        account_id,
        conversation_id,
        run_id,
        prompt,
    ));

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
) {
    let started_at = Timestamp::system_now();
    let record = RunRecord::new(run_id, conversation, started_at);
    let request = ModelRequest {
        run_id,
        prompt,
        // 记忆注入尚未接入；留空而不是塞占位文本，避免把“未实现”伪装成已检索的上下文。
        context: Vec::new(),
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
    let mut model = match EchoModel::new(ECHO_CHUNK_CHARS) {
        Ok(model) => model,
        Err(error) => {
            // 常量在编译期就是合法范围；走到这里说明常量被改坏，仍然要给终态。
            tracing::error!(run_id = %run_id, error = %error, "回显模型配置非法");
            interrupt(&state, account, conversation, run_id, "模型配置非法");
            return;
        }
    };

    let mut steps = 0_u32;
    while !worker.is_terminal() {
        if steps >= MAX_WORKER_STEPS {
            tracing::warn!(run_id = %run_id, steps, "模型调用超过步数上限，强制中断");
            interrupt(
                &state,
                account,
                conversation,
                run_id,
                "模型调用超过步数上限",
            );
            return;
        }
        steps += 1;

        // 每次模型调用前让出一次时间片（见 `STEP_INTERVAL` 的说明）：
        // 订阅者需要一段“运行中”的窗口，否则实时推送在观测上等同于不存在。
        tokio::time::sleep(STEP_INTERVAL).await;

        let signals = match worker.step(&mut model, Timestamp::system_now()) {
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
            let step = match signal {
                WorkerSignal::Delta { text, .. } => RunStep::Delta(text),
                WorkerSignal::Completed { text } => RunStep::Completed(Some(text)),
                WorkerSignal::Interrupted { reason, .. } => RunStep::Interrupted(reason),
            };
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
        }

        tracing::debug!(
            run_id = %run_id,
            steps,
            produced = worker.produced().chars().count(),
            terminal = worker.is_terminal(),
            "Run 推进一轮"
        );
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
fn with_publisher<T>(state: &AppState, f: impl FnOnce(&mut RunPublisher<Backend>) -> T) -> T {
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

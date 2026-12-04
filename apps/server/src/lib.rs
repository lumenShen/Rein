//! # Rein 服务端网关
//!
//! 可运行的 HTTP + WebSocket 骨架：
//!
//! - `GET /healthz`：存活与版本探测；
//! - `GET /v1/protocol`：协议能力自述，客户端据此选择帧版本与功能；
//! - `GET /v1/ws`：统一协议帧（规范 4.2）的 WebSocket 入口。
//!
//! ## 骨架阶段的认证状态
//!
//! **没有真实认证**：账号直接来自客户端的 `hello.requested_account_id`，设备来自
//! `hello.device_id`。规范 4.3 要求“服务端必须根据认证会话确定账号，并验证该设备是否
//! 属于账号”，`requested_account_id` 只是防串号的断言。因此在 M1 接入认证之前，
//! `/v1/protocol` 会声明 [`INSECURE_DEV_AUTH_MODE`]，并每次请求都打 `warn` 日志，
//! 提醒部署方这套服务**禁止用于生产**。
//!
//! ## 当前能力边界
//!
//! - 写路径已接 [`rein_server_core::CommandService`]：幂等、revision 校验与按流定序是真的，
//!   后端是进程内 [`rein_server_sync::InMemoryBackend`]，重启即丢，无法与客户端 cursor 对齐；
//! - 订阅只回显 cursor 并声明 `ready`，**没有**按账号 / 设备 / 插件授权重新检查（规范 4.3），
//!   也没有增量补发与快照，扇出尚未接入；
//! - AI Run 未实现（`GET /v1/protocol` 的 `features.ai_runs == "not_implemented"`）。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use rein_protocol::{
    ClientFrame, ErrorCode, MIN_SUPPORTED_VERSION, PROTOCOL_VERSION, Pong, ProtocolError,
    ReadyState, ServerError as ProtocolServerError, ServerFrame, SubscriptionReady, Welcome,
    ensure_supported,
};
use rein_server_core::{
    CommandContext, CommandService, ServerError as CoreServerError, Submission,
};
use rein_server_sync::InMemoryBackend;
use serde_json::json;
use tower_http::trace::TraceLayer;

/// 服务名，出现在 `/healthz` 与日志里。
pub const SERVICE_NAME: &str = "rein-server";

/// 骨架阶段的认证模式：账号由客户端 `hello` 声明，服务端不做认证。
///
/// 客户端看到这个值必须明白数据不隔离、不可当作安全服务使用。
pub const INSECURE_DEV_AUTH_MODE: &str = "insecure-dev";

/// 服务端要求的心跳周期（毫秒），通过 [`Welcome`] 下发给客户端。
pub const HEARTBEAT_INTERVAL_MS: u64 = 25_000;

/// 客户端帧类型（规范 4.2）。顺序即 `/v1/protocol` 的返回顺序。
const CLIENT_FRAMES: [&str; 6] = [
    "hello",
    "subscribe",
    "unsubscribe",
    "command",
    "ping",
    "resume",
];

/// 服务端帧类型（规范 4.2），`ServerFrame` 变体的 snake_case 线上名。
const SERVER_FRAMES: [&str; 9] = [
    "welcome",
    "ack",
    "event",
    "snapshot",
    "subscription_ready",
    "resync_required",
    "capabilities_changed",
    "error",
    "pong",
];

/// 全部统一错误码（规范 6.2 的 21 个 + 2 个已登记的扩展码）。
///
/// 这里显式列举而不是从 `serde` 反射：错误码是**对外契约**，新增时必须同步
/// `docs/protocol` 与客户端动作，让编译期提醒开发者回来登记比自动发现更安全。
const ALL_ERROR_CODES: [ErrorCode; 23] = [
    ErrorCode::AuthExpired,
    ErrorCode::DeviceRevoked,
    ErrorCode::AccountMismatch,
    ErrorCode::PermissionDenied,
    ErrorCode::FeatureDisabled,
    ErrorCode::PluginIncompatible,
    ErrorCode::CapabilityRevoked,
    ErrorCode::RateLimited,
    ErrorCode::DuplicateOp,
    ErrorCode::RevisionConflict,
    ErrorCode::SequenceGap,
    ErrorCode::ResyncRequired,
    ErrorCode::SnapshotExpired,
    ErrorCode::RunNotActive,
    ErrorCode::RunInterrupted,
    ErrorCode::DeviceOffline,
    ErrorCode::ApprovalRequired,
    ErrorCode::ApprovalExpired,
    ErrorCode::ActionDenied,
    ErrorCode::PayloadTooLarge,
    ErrorCode::InternalRetryable,
    ErrorCode::ProtocolUpgradeRequired,
    ErrorCode::ProtocolInvalidFrame,
];

/// 进程级共享状态。
///
/// `command` 用 [`std::sync::Mutex`] 粗粒度串行化：提交本身是同步、无 I/O 的，
/// 骨架阶段用一把锁换取“同 stream 定序不被打乱”即可；真实存储换 PostgreSQL 后
/// 应改为数据库事务与连接池。
#[derive(Debug)]
pub struct AppState {
    /// 写路径：幂等、revision、定序与权威事件构造。
    pub command: Mutex<CommandService<InMemoryBackend>>,
    /// 进程启动时间，用于 `/healthz` 的 `uptime_ms`。
    started_at: Timestamp,
    /// 认证模式，见 [`INSECURE_DEV_AUTH_MODE`]。
    auth_mode: &'static str,
    /// 进程内会话序号，生成 `sess_<n>`。跨进程不保证唯一，仅用于日志关联。
    next_session: AtomicU64,
}

/// 构造进程级共享状态。
#[must_use]
pub fn shared_state() -> Arc<AppState> {
    Arc::new(AppState {
        command: Mutex::new(CommandService::new(InMemoryBackend::new())),
        started_at: Timestamp::system_now(),
        auth_mode: INSECURE_DEV_AUTH_MODE,
        next_session: AtomicU64::new(1),
    })
}

/// 已建立的连接会话。只有 `hello` 成功后才存在（见 [`serve_socket`]）。
#[derive(Debug, Clone)]
pub struct Session {
    /// 服务端分配的会话标识，用于日志关联与错误 `request_id`。
    pub session_id: String,
    /// 会话账号。骨架阶段来自 `hello.requested_account_id`（**未认证**）。
    pub account_id: AccountId,
    /// 会话设备。
    pub device_id: DeviceId,
    /// 客户端实际使用的协议主版本。
    pub protocol_version: u16,
}

/// 为一次握手创建候选会话。
///
/// 调用方必须先确认 `hello` 成功（也就是拿到了 [`ServerFrame::Welcome`]）再采纳它：
/// 版本不受支持时连接应保持未初始化状态。
#[must_use]
pub fn new_session(state: &AppState, hello: &rein_protocol::Hello) -> Session {
    let ordinal = state.next_session.fetch_add(1, Ordering::Relaxed);
    Session {
        session_id: format!("sess_{ordinal}"),
        account_id: hello.requested_account_id,
        device_id: hello.device_id,
        protocol_version: hello.protocol_version,
    }
}

/// 构造 HTTP 路由。
///
/// 路由本身不做鉴权：认证属于连接票据（`hello` 之前的握手），骨架阶段整体缺省。
pub fn app(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/healthz", get(healthz))
        .route("/v1/protocol", get(protocol))
        .route("/v1/ws", get(upgrade))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// 存活探测。只报告进程信息，不触碰存储：健康检查不应因为下游慢而放大故障。
async fn healthz(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let elapsed_ms = Timestamp::system_now()
        .as_millis()
        .saturating_sub(state.started_at.as_millis())
        .max(0);
    Json(json!({
        "status": "ok",
        "service": SERVICE_NAME,
        "version": env!("CARGO_PKG_VERSION"),
        "protocol_version": PROTOCOL_VERSION,
        "uptime_ms": u64::try_from(elapsed_ms).unwrap_or(0),
    }))
}

/// 协议自述。客户端据此判断帧版本、错误码与功能可用性。
async fn protocol(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    tracing::warn!(
        auth_mode = state.auth_mode,
        "未实现真实认证：账号来自 Hello 的 requested_account_id，设备来自 Hello，禁止用于生产环境"
    );
    let error_codes: Vec<&'static str> = ALL_ERROR_CODES.iter().map(|code| code.as_str()).collect();
    Json(json!({
        "protocol_version": PROTOCOL_VERSION,
        "min_supported_version": MIN_SUPPORTED_VERSION,
        "client_frames": CLIENT_FRAMES,
        "server_frames": SERVER_FRAMES,
        "error_codes": error_codes,
        "auth_mode": state.auth_mode,
        // 明确能力边界：实时与持久化都是进程内存，AI Run 尚未实现。
        "features": {
            "realtime": "in-memory",
            "persistence": "in-memory",
            "ai_runs": "not_implemented",
        },
    }))
}

/// WebSocket 升级入口。
async fn upgrade(ws: WebSocketUpgrade, State(state): State<Arc<AppState>>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| serve_socket(socket, state))
}

/// 单连接主循环。
///
/// 帧处理顺序（规范 4.2 / 4.3）：
/// 1. 只有 `hello` 能建立会话；在此之前收到任何其它帧都回 `PROTOCOL_INVALID_FRAME`；
/// 2. 文本帧解析失败回 `PROTOCOL_INVALID_FRAME` 并**保持连接**（客户端可纠正后重发）；
/// 3. 二进制帧忽略并告警（协议只接受 JSON 文本帧）；
/// 4. 任何发送失败直接退出，不 panic。
pub async fn serve_socket(mut socket: WebSocket, state: Arc<AppState>) {
    let mut session: Option<Session> = None;
    loop {
        let now = Timestamp::system_now();
        let Some(message) = socket.recv().await else {
            tracing::debug!("WebSocket 连接已结束");
            break;
        };
        let message = match message {
            Ok(message) => message,
            Err(error) => {
                tracing::warn!(error = %error, "WebSocket 接收失败，关闭连接");
                break;
            }
        };

        let frames = match message {
            Message::Text(text) => match serde_json::from_str::<ClientFrame>(text.as_str()) {
                Ok(frame) => dispatch(&state, &mut session, frame, now).await,
                Err(error) => {
                    tracing::debug!(error = %error, "客户端帧解析失败");
                    vec![ServerFrame::Error(malformed_frame(&error))]
                }
            },
            Message::Binary(payload) => {
                tracing::warn!(
                    bytes = payload.len(),
                    "收到二进制帧：协议只接受 JSON 文本帧，已忽略"
                );
                continue;
            }
            // 传输层心跳由 axum 自动回应，协议层心跳走 ping/pong 帧。
            Message::Ping(_) | Message::Pong(_) => continue,
            Message::Close(_) => {
                tracing::debug!("收到 close 帧，关闭连接");
                break;
            }
        };

        if !send_frames(&mut socket, &frames).await {
            break;
        }
    }

    if let Some(session) = &session {
        tracing::debug!(
            session_id = %session.session_id,
            account_id = %session.account_id,
            device_id = %session.device_id,
            "会话结束"
        );
    }
}

/// 分发一帧：`hello` 之前没有会话，其它帧一律拒绝。
async fn dispatch(
    state: &Arc<AppState>,
    session: &mut Option<Session>,
    frame: ClientFrame,
    now: Timestamp,
) -> Vec<ServerFrame> {
    if session.is_none() {
        if let ClientFrame::Hello(hello) = &frame {
            // 会话只在 hello 成功后才建立：先给握手逻辑一个候选会话，
            // 只有返回 `welcome` 才采纳；版本不支持时连接保持未初始化。
            let mut candidate = new_session(state, hello);
            let response = handle_client_frame(state, &mut candidate, frame, now).await;
            let accepted = response
                .iter()
                .any(|frame| matches!(frame, ServerFrame::Welcome(_)));
            if accepted {
                session.replace(candidate);
            }
            return response;
        }
    }
    handle_frame_with_session(state, session.as_mut(), frame, now).await
}

/// 带会话门控的帧处理：没有会话（还没 `hello`）时只回协议错误。
///
/// 规范 4.3：账号与设备只能来自已建立的会话，因此未握手的连接不允许执行写命令；
/// 会话一旦建立就与账号、设备绑定，**二次 `hello` 一律拒绝**——否则同一连接可以在
/// 账号之间切换，连接级隔离形同虚设。切换账号必须新建连接。
pub async fn handle_frame_with_session(
    state: &Arc<AppState>,
    session: Option<&mut Session>,
    frame: ClientFrame,
    now: Timestamp,
) -> Vec<ServerFrame> {
    let Some(session) = session else {
        return vec![ServerFrame::Error(ProtocolServerError::new(
            ErrorCode::ProtocolInvalidFrame,
            "先发送 hello",
        ))];
    };
    if matches!(&frame, ClientFrame::Hello(_)) {
        tracing::warn!(
            session_id = %session.session_id,
            account_id = %session.account_id,
            device_id = %session.device_id,
            "已绑定连接收到二次 hello，拒绝切换账号与设备"
        );
        return vec![ServerFrame::Error(ProtocolServerError {
            code: ErrorCode::ProtocolInvalidFrame,
            message: "连接已绑定账号与设备；切换账号必须新建连接".to_owned(),
            retryable: false,
            request_id: Some(session.session_id.clone()),
            retry_after_ms: None,
        })];
    }
    handle_client_frame(state, session, frame, now).await
}

/// 处理一帧并返回要发送的帧（可能为空，例如 `unsubscribe` 是静默的）。
///
/// `now` 由调用方注入，保证同一次接收内的 `server_ts` 一致、逻辑可复现。
///
/// 本函数是**握手入口**：只有尚未采纳的候选会话才应在这里收到 `Hello`。
/// 已建立的连接必须经 [`handle_frame_with_session`] 门控，否则二次 `Hello` 会改写
/// 账号与设备；生产路径（[`serve_socket`]）只在 `session.is_none()` 时调用本函数。
pub async fn handle_client_frame(
    state: &Arc<AppState>,
    session: &mut Session,
    frame: ClientFrame,
    now: Timestamp,
) -> Vec<ServerFrame> {
    match frame {
        ClientFrame::Hello(hello) => {
            if let Err(error) = ensure_supported(hello.protocol_version) {
                return vec![protocol_error_frame(&CoreServerError::from(error), session)];
            }
            // 骨架阶段没有真实认证：账号来自 hello。M1 接入认证后必须改用认证会话的账号，
            // 并把 requested_account_id 降级为“防串号断言”，不一致时回 ACCOUNT_MISMATCH。
            session.account_id = hello.requested_account_id;
            session.device_id = hello.device_id;
            session.protocol_version = hello.protocol_version;
            vec![ServerFrame::Welcome(Welcome {
                v: PROTOCOL_VERSION,
                session_id: session.session_id.clone(),
                account_id: hello.requested_account_id,
                device_id: hello.device_id,
                server_ts: now,
                capability_version: hello.known_capability_version,
                protocol_version: PROTOCOL_VERSION,
                heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
            })]
        }
        ClientFrame::Ping(ping) => vec![ServerFrame::Pong(Pong {
            v: PROTOCOL_VERSION,
            client_send_ts: ping.client_send_ts,
            server_ts: now,
        })],
        ClientFrame::Subscribe(subscribe) => {
            // M1 必须按账号 / 设备 / 插件授权逐个 channel 重新检查（规范 4.3）：
            // 一个 channel 被拒不得导致其他合法 channel 全部失败。
            // 现在只回显 cursor 并声明 ready，**不代表**已做权限校验。
            let rein_protocol::Subscribe {
                request_id,
                subscriptions,
                ..
            } = subscribe;
            subscriptions
                .into_iter()
                .map(|subscription| {
                    ServerFrame::SubscriptionReady(SubscriptionReady {
                        v: PROTOCOL_VERSION,
                        request_id: request_id.clone(),
                        channel: subscription.channel,
                        state: ReadyState::Ready,
                        cursor: subscription.cursor.unwrap_or(0),
                    })
                })
                .collect()
        }
        // 协议中退订是静默的：幂等，且不回报错误（规范 4.2）。
        ClientFrame::Unsubscribe(_) => Vec::new(),
        ClientFrame::Resume(resume) => resume
            .cursors
            .into_iter()
            .map(|cursor| {
                ServerFrame::SubscriptionReady(SubscriptionReady {
                    v: PROTOCOL_VERSION,
                    request_id: "resume".to_owned(),
                    channel: cursor.stream_id,
                    state: ReadyState::Ready,
                    cursor: cursor.cursor,
                })
            })
            .collect(),
        ClientFrame::Command(command) => {
            let submission = Submission {
                op_id: command.op_id,
                stream_id: command.stream_id,
                kind: command.kind,
                expected_revision: command.expected_revision,
                correlation_id: command.correlation_id,
                payload: command.payload,
            };
            // 账号与设备只取会话，绝不读 payload 或帧内自报字段（规范 4.4）。
            let context = CommandContext {
                account_id: session.account_id,
                device_id: session.device_id,
                received_at: now,
            };
            let result = {
                // 锁中毒说明上一持有者 panic 过；这里继续使用内部状态而不是二次 panic，
                // 把故障留给日志与 `/healthz`，避免整条连接被一个坏命令拖死。
                let mut service = state.command.lock().unwrap_or_else(PoisonError::into_inner);
                service.submit(&context, submission)
            };
            match result {
                Ok(ack) => vec![ServerFrame::Ack(ack)],
                Err(error) => vec![protocol_error_frame(&error, session)],
            }
        }
    }
}

/// 服务端内部错误 → 协议错误帧。
///
/// `request_id` 用会话 ID：客户端报障时能与服务端日志对齐（规范 6.2 / 6.3），
/// 同时不泄漏账号、op_id 等业务信息。
fn protocol_error_frame(error: &CoreServerError, session: &Session) -> ServerFrame {
    ServerFrame::Error(error.to_protocol(Some(session.session_id.clone())))
}

/// 客户端帧解析失败 → `PROTOCOL_INVALID_FRAME`。
///
/// 只带解析器的位置信息，不回显原始载荷：载荷里可能有用户数据，日志与错误消息都不应落库。
fn malformed_frame(error: &serde_json::Error) -> ProtocolServerError {
    ProtocolServerError::from(ProtocolError::MalformedPayload(format!(
        "客户端帧解析失败: {error}"
    )))
}

/// 逐条发送；返回 `false` 表示连接已不可用，调用方应退出。
async fn send_frames(socket: &mut WebSocket, frames: &[ServerFrame]) -> bool {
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

#[cfg(test)]
mod tests {
    use super::*;
    use rein_domain::ids::{OpId, StreamId};
    use rein_protocol::{
        Ack, AckStatus, CapabilitiesChanged, ChannelKind, Command, EventEnvelope, EventKind, Hello,
        Ping, Resume, ResyncReason, ResyncRequired, Snapshot, StreamCursor, Subscribe, Unsubscribe,
    };

    fn now() -> Timestamp {
        Timestamp::from_millis(1_796_340_000_000)
    }

    /// `/v1/protocol` 的帧清单必须与真实序列化标签一致，防止新增变体后忘记登记。
    #[test]
    fn protocol_frame_lists_match_serialized_tags() {
        let account = AccountId::new();
        let stream = StreamId::timer();
        let server_frames = [
            ServerFrame::Welcome(Welcome {
                v: 1,
                session_id: "sess_1".to_owned(),
                account_id: account,
                device_id: DeviceId::new(),
                server_ts: now(),
                capability_version: 1,
                protocol_version: 1,
                heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
            }),
            ServerFrame::Ack(Ack {
                v: 1,
                op_id: OpId::new(),
                status: AckStatus::Accepted,
                server_ts: now(),
                stream_id: Some(stream.clone()),
                seq: Some(1),
                revision: None,
                event: None,
                error: None,
            }),
            ServerFrame::Event(EventEnvelope::new(
                account,
                stream.clone(),
                1,
                EventKind::parse("timer.changed").unwrap(),
                now(),
                json!({}),
            )),
            ServerFrame::Snapshot(Snapshot {
                v: 1,
                channel: stream.clone(),
                kind: ChannelKind::Doc,
                revision: Some(1),
                cursor: 1,
                payload: json!({}),
            }),
            ServerFrame::SubscriptionReady(SubscriptionReady {
                v: 1,
                request_id: "sub_1".to_owned(),
                channel: stream.clone(),
                state: ReadyState::Ready,
                cursor: 0,
            }),
            ServerFrame::ResyncRequired(ResyncRequired {
                v: 1,
                channel: stream.clone(),
                reason: ResyncReason::CursorExpired,
                server_ts: now(),
            }),
            ServerFrame::CapabilitiesChanged(CapabilitiesChanged {
                v: 1,
                account_id: account,
                device_id: DeviceId::new(),
                capability_version: 1,
                entitlements: Vec::new(),
                revoked_capabilities: Vec::new(),
                server_ts: now(),
            }),
            ServerFrame::Error(ProtocolServerError::new(
                ErrorCode::ProtocolInvalidFrame,
                "x",
            )),
            ServerFrame::Pong(Pong {
                v: 1,
                client_send_ts: now(),
                server_ts: now(),
            }),
        ];
        let tags: Vec<String> = server_frames
            .iter()
            .map(|frame| {
                serde_json::to_value(frame).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(tags, SERVER_FRAMES.map(str::to_owned).to_vec());

        let client_frames = [
            ClientFrame::Hello(Hello {
                v: 1,
                device_id: DeviceId::new(),
                client_version: "0.0.0-test".to_owned(),
                protocol_version: 1,
                requested_account_id: account,
                known_capability_version: 1,
            }),
            ClientFrame::Subscribe(Subscribe {
                v: 1,
                request_id: "sub_1".to_owned(),
                subscriptions: Vec::new(),
            }),
            ClientFrame::Unsubscribe(Unsubscribe {
                v: 1,
                request_id: "unsub_1".to_owned(),
                channels: Vec::new(),
            }),
            ClientFrame::Command(Command {
                v: 1,
                op_id: OpId::new(),
                stream_id: stream.clone(),
                kind: "timer.changed".to_owned(),
                expected_revision: None,
                correlation_id: None,
                payload: json!({}),
            }),
            ClientFrame::Ping(Ping {
                v: 1,
                client_send_ts: now(),
            }),
            ClientFrame::Resume(Resume {
                v: 1,
                cursors: vec![StreamCursor {
                    stream_id: stream,
                    cursor: 3,
                }],
            }),
        ];
        let tags: Vec<String> = client_frames
            .iter()
            .map(|frame| {
                serde_json::to_value(frame).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(tags, CLIENT_FRAMES.map(str::to_owned).to_vec());
    }

    #[test]
    fn error_code_list_is_unique_and_covers_extension_codes() {
        let mut codes: Vec<&'static str> =
            ALL_ERROR_CODES.iter().map(|code| code.as_str()).collect();
        let listed = codes.len();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), listed, "错误码清单里不应有重复项");
        assert!(codes.contains(&"AUTH_EXPIRED"));
        assert!(codes.contains(&"INTERNAL_RETRYABLE"));
        assert!(codes.contains(&"PROTOCOL_INVALID_FRAME"));
    }
}

//! `rein-server` 服务端子模块：socket

#[allow(unused_imports)]
use crate::consts::*;
#[allow(unused_imports)]
use crate::frame_error::*;
#[allow(unused_imports)]
use crate::handshake::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::router::*;
#[allow(unused_imports)]
use crate::session::*;
#[allow(unused_imports)]
use crate::state::*;

/// WebSocket 升级入口。
///
/// `HandshakeAuth` 必须排在 `ws` 之前：它负责在解析升级头之前完成认证。
pub(crate) async fn upgrade(
    State(state): State<Arc<AppState>>,
    HandshakeAuth(verified): HandshakeAuth,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| serve_socket(socket, state, verified))
}

/// 单连接主循环。
///
/// 帧处理顺序（规范 4.2 / 4.3 / 4.5）：
/// 1. 只有 `hello` 能建立会话；在此之前收到任何其它帧都回 `PROTOCOL_INVALID_FRAME`；
/// 2. 文本帧解析失败回 `PROTOCOL_INVALID_FRAME` 并**保持连接**（客户端可纠正后重发）；
/// 3. 二进制帧忽略并告警（协议只接受 JSON 文本帧）；
/// 4. 任何发送失败直接退出，不 panic；
/// 5. 每轮结束都把本会话有界队列里的事件写出去：ACK/错误是直接写回的，天然优先于 delta；
///    队列溢出（`Critical` 事件放不下）时发 `error` 后断开，客户端重连按 cursor 补发。
///
/// `authenticated` 是握手阶段（[`HandshakeAuth`]）已经验签的身份：ticket 模式下它**唯一**
/// 决定会话账号，`hello` 只能与它比对；`insecure-dev` 下恒为 `None`。
pub async fn serve_socket(
    mut socket: WebSocket,
    state: Arc<AppState>,
    authenticated: Option<VerifiedSession>,
) {
    let mut session: Option<Session> = None;
    // 唤醒通道只传“有新数据”，事件本体留在有界队列里，避免无限堆积。
    let (waker, mut waker_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let mut waker_registered = false;
    loop {
        let now = Timestamp::system_now();
        let mut frames: Vec<ServerFrame> = Vec::new();

        tokio::select! {
            received = socket.recv() => {
                let Some(message) = received else {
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
                match message {
                    Message::Text(text) => match serde_json::from_str::<ClientFrame>(text.as_str()) {
                        Ok(frame) => frames = dispatch(&state, authenticated.as_ref(), &mut session, frame, now).await,
                        Err(error) => {
                            tracing::debug!(error = %error, "客户端帧解析失败");
                            frames.push(ServerFrame::Error(malformed_frame(&error)));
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
                }
            }
            // 别的连接扇出的事件已经进了本会话的有界队列，醒来处理。
            _ = waker_rx.recv() => {}
        }

        let Some(session) = &session else {
            // 还没握手：没有会话就没有队列，只需把当前帧的响应写回。
            if !send_frames(&mut socket, &frames).await {
                break;
            }
            continue;
        };
        if !waker_registered {
            state.register_waker(&session.session_id, waker.clone());
            waker_registered = true;
        }
        let outcome = state.drain_mailbox(&session.session_id, now);
        frames.extend(outcome.frames);
        if !send_frames(&mut socket, &frames).await {
            break;
        }
        if outcome.close {
            tracing::warn!(
                session_id = %session.session_id,
                "会话队列溢出：已发送错误帧，关闭连接并要求客户端重连补发"
            );
            break;
        }
        // 一轮只发一批：队列里还有积压时给自己发一次唤醒，下一轮继续发，
        // 不让剩余事件一直等到客户端下一次发帧（那会让慢客户端看起来“卡住”）。
        let pending = {
            let hub = state.hub.lock().unwrap_or_else(PoisonError::into_inner);
            hub.mailbox_len(&session.session_id)
        };
        if pending > 0 && waker.send(()).is_err() {
            tracing::debug!(session_id = %session.session_id, "自唤醒通道已关闭，停止发送积压");
            break;
        }
    }

    if let Some(session) = &session {
        state.end_session(session);
    }
}

/// 分发一帧：`hello` 之前没有会话，其它帧一律拒绝。
///
/// `authenticated` 来自握手阶段的票据校验（ticket 模式），是候选会话身份的唯一来源。
pub(crate) async fn dispatch(
    state: &Arc<AppState>,
    authenticated: Option<&VerifiedSession>,
    session: &mut Option<Session>,
    frame: ClientFrame,
    now: Timestamp,
) -> Vec<ServerFrame> {
    if session.is_none() {
        if let ClientFrame::Hello(hello) = &frame {
            // 会话只在 hello 成功后才建立：先给握手逻辑一个候选会话，
            // 只有返回 `welcome` 才采纳；版本不支持或身份未认证时连接保持未初始化。
            let mut candidate = match new_session(state, authenticated, hello) {
                Ok(candidate) => candidate,
                Err(error) => {
                    tracing::warn!(error = %error, "会话建立失败：拒绝握手");
                    return vec![ServerFrame::Error(session_auth_error(&error))];
                }
            };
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
            // 身份来源按模式分支。ticket 模式下会话账号/设备在握手阶段就已经由票据确定，
            // `hello` 里的 `requested_account_id` / `device_id` 只是**断言**：不一致说明
            // 客户端在冒充别的账号或串了设备，必须回错误，绝不能用 hello 改写会话身份。
            match state.auth.mode {
                AuthMode::Ticket => {
                    let Some(verified) = session.verified.as_ref() else {
                        // 生产路径不会走到这里（握手阶段已经校验过票据）；若走到这里说明
                        // 调用方绕过了 upgrade 直接构造会话，只能拒绝——回退到自报账号
                        // 就等于把这次修复整体撤销。
                        tracing::warn!(
                            session_id = %session.session_id,
                            "ticket 模式下会话没有票据身份，拒绝 hello"
                        );
                        return vec![ServerFrame::Error(session_auth_error(
                            &AuthError::SessionNotAuthenticated,
                        ))];
                    };
                    if hello.requested_account_id != verified.account_id {
                        tracing::warn!(
                            session_id = %session.session_id,
                            account_id = %verified.account_id,
                            requested = %hello.requested_account_id,
                            "hello 的 requested_account_id 与票据账号不一致，拒绝握手"
                        );
                        return vec![ServerFrame::Error(ProtocolServerError {
                            code: ErrorCode::AccountMismatch,
                            message: "hello 请求的账号与连接票据不一致".to_owned(),
                            retryable: false,
                            request_id: Some(session.session_id.clone()),
                            retry_after_ms: None,
                        })];
                    }
                    if hello.device_id != verified.device_id {
                        // 设备与票据不一致属于“帧内容与已认证绑定冲突”，
                        // 协议里没有更精确的码，用 PROTOCOL_INVALID_FRAME 让客户端按协议缺陷上报。
                        tracing::warn!(
                            session_id = %session.session_id,
                            device_id = %verified.device_id,
                            requested = %hello.device_id,
                            "hello 的 device_id 与票据设备不一致，拒绝握手"
                        );
                        return vec![ServerFrame::Error(ProtocolServerError {
                            code: ErrorCode::ProtocolInvalidFrame,
                            message: "hello 的设备与连接票据不一致".to_owned(),
                            retryable: false,
                            request_id: Some(session.session_id.clone()),
                            retry_after_ms: None,
                        })];
                    }
                }
                AuthMode::InsecureDev => {
                    // 仅限本机开发：账号与设备完全来自客户端自报，任何能连到端口的人
                    // 都能读任意账号的历史（见 INSECURE_DEV_AUTH_MODE 与启动警告）。
                    session.account_id = hello.requested_account_id;
                    session.device_id = hello.device_id;
                }
            }
            session.protocol_version = hello.protocol_version;
            // `welcome` 回报会话的**真实**身份：ticket 模式即票据里的账号与设备。
            vec![ServerFrame::Welcome(Welcome {
                v: PROTOCOL_VERSION,
                session_id: session.session_id.clone(),
                account_id: session.account_id,
                device_id: session.device_id,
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
            // 这里已经接入的真实能力是：注册订阅（扇出用）、按保留窗口补发、窗口外要求重同步。
            let rein_protocol::Subscribe {
                request_id,
                subscriptions,
                ..
            } = subscribe;
            let mut frames = Vec::new();
            for subscription in subscriptions {
                frames.extend(state.subscribe_channel(session, &request_id, subscription, now));
            }
            frames
        }
        // 协议中退订是静默的：幂等，且不回报错误（规范 4.2）。
        ClientFrame::Unsubscribe(unsubscribe) => {
            let mut hub = state.hub.lock().unwrap_or_else(PoisonError::into_inner);
            for channel in &unsubscribe.channels {
                hub.unregister_channel(session.account_id, channel.as_str(), &session.session_id);
            }
            Vec::new()
        }
        ClientFrame::Resume(resume) => {
            // 重连恢复：语义与 subscribe 相同（补发 → 就绪 / 快照 → 就绪 / 要求重同步）。
            let mut frames = Vec::new();
            for entry in resume.cursors {
                let kind = channel_kind_of(&entry.stream_id);
                let subscription = Subscription {
                    channel: entry.stream_id,
                    kind,
                    cursor: Some(entry.cursor),
                    revision: None,
                };
                frames.extend(state.subscribe_channel(session, "resume", subscription, now));
            }
            frames
        }
        ClientFrame::Command(command) => {
            // 限流判定必须在 `submit` **之前**（见 [`AppState::write_limiter`]）：
            // `submit` 一旦被调用就已经分配了 `seq`，之后的拒绝只会留下序号空洞，
            // 让该流在所有设备上永久卡死。
            if let Err(retry_after_ms) = state.write_limiter().try_acquire(session.account_id, now)
            {
                let limit = state.write_limiter().config();
                state.metrics().record_command(CommandOutcome::RateLimited);
                // 审计：只记“谁、为什么、对哪个流”，不记 payload（载荷是用户数据）。
                tracing::warn!(
                    audit = true,
                    account = %session.account_id,
                    device = %session.device_id,
                    reason = "rate_limited",
                    stream = %command.stream_id,
                    retry_after_ms,
                    per_second = limit.per_second_rate(),
                    burst = limit.burst_capacity(),
                    "写命令被限流（审计）"
                );
                let error = ProtocolServerError::new(
                    ErrorCode::RateLimited,
                    format!(
                        "写命令过于频繁：账号上限 {} 条/秒（突发 {} 条），请按 retry_after_ms 退避后重试",
                        limit.per_second_rate(),
                        limit.burst_capacity()
                    ),
                )
                .with_retry_after_ms(retry_after_ms);
                return vec![ServerFrame::Ack(Ack {
                    v: PROTOCOL_VERSION,
                    op_id: command.op_id,
                    status: AckStatus::Rejected,
                    server_ts: now,
                    // 被限流的命令没有进入写路径：没有流、没有序号、没有事件。
                    stream_id: None,
                    seq: None,
                    revision: None,
                    event: None,
                    error: Some(error),
                })];
            }
            let submission = Submission {
                op_id: command.op_id,
                stream_id: command.stream_id.clone(),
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
            // 同步 SQLite 写会**阻塞线程**。直接在这里 `.await`，8 核机器上 8 个并发
            // 写命令就能占满全部 tokio worker：心跳、其它会话的 `drain_mailbox`、
            // `/healthz` 一起停摆——表现为「无关连接突然卡住」。
            //
            // 把提交搬到 blocking 线程池。锁在闭包内获取、闭包内释放，不跨 await；
            // 只把 `Arc<AppState>` 与值参数搬进去。
            //
            // 锁中毒说明上一持有者 panic 过；这里继续使用内部状态而不是二次 panic，
            // 把故障留给日志与 `/healthz`，避免整条连接被一个坏命令拖死。
            let state_for_submit = Arc::clone(state);
            let result = match tokio::task::spawn_blocking(move || {
                let mut service = state_for_submit
                    .command
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                service.submit(&context, submission)
            })
            .await
            {
                Ok(result) => result,
                // blocking 任务 panic 会返回 `JoinError`。不能 `unwrap`：
                // 一个坏命令不该让整条连接静默消失。
                Err(error) => Err(rein_server_core::ServerError::Backend(format!(
                    "写线程在提交命令时 panic：{error}"
                ))),
            };
            match result {
                Ok(ack) => {
                    match ack.status {
                        AckStatus::Accepted => {
                            state.metrics().record_command(CommandOutcome::Accepted);
                            // 事件在这里才算真的进了日志（`submit` 已追加 + 入 outbox）。
                            state.metrics().record_event_appended();
                        }
                        AckStatus::Duplicate => {
                            state.metrics().record_command(CommandOutcome::Duplicate);
                        }
                        AckStatus::Rejected => {
                            state.metrics().record_command(CommandOutcome::Rejected);
                        }
                    }
                    // 发送者已经拿到内嵌权威事件的 ACK，扇出时跳过自己，避免重复投递。
                    // 只有首次接受（`Accepted`）才扇出：`Duplicate` 说明事件早已提交并扇出过。
                    let broadcast = if ack.status == AckStatus::Accepted {
                        ack.event.clone()
                    } else {
                        None
                    };
                    let frames = vec![ServerFrame::Ack(ack)];
                    if let Some(event) = broadcast {
                        let report = state.fanout(&session.session_id, &event);
                        tracing::debug!(
                            channel = %event.channel,
                            seq = event.seq,
                            queued = report.queued,
                            merged = report.merged,
                            dropped = report.dropped,
                            overflowed = report.overflowed,
                            "权威事件已扇出"
                        );
                    }
                    frames
                }
                Err(error) => {
                    // 策略拒绝与归属不符是最常见的两类“写不进去”，必须能在指标与审计流里
                    // 分开看见：前者是调用方发错了种类（改请求即可），后者是越权或串号。
                    match &error {
                        CoreServerError::Policy(violation) => {
                            let reason = policy_rejection_reason(*violation);
                            state.metrics().record_command(CommandOutcome::Policy);
                            state.metrics().record_policy_rejection(reason);
                            tracing::warn!(
                                audit = true,
                                account = %session.account_id,
                                device = %session.device_id,
                                reason,
                                stream = %command.stream_id,
                                "写命令被策略拒绝（审计）"
                            );
                        }
                        CoreServerError::AccountMismatch => {
                            state.metrics().record_command(CommandOutcome::Rejected);
                            tracing::warn!(
                                audit = true,
                                account = %session.account_id,
                                device = %session.device_id,
                                reason = "account_mismatch",
                                stream = %command.stream_id,
                                "写命令的流归属校验失败（审计）"
                            );
                        }
                        _ => state.metrics().record_command(CommandOutcome::Rejected),
                    }
                    vec![protocol_error_frame(&error, session)]
                }
            }
        }
    }
}

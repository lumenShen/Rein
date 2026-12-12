//! `rein-server` 服务端子模块：session

#[allow(unused_imports)]
use crate::consts::*;
#[allow(unused_imports)]
use crate::imports::*;
#[allow(unused_imports)]
use crate::socket::*;
#[allow(unused_imports)]
use crate::state::*;

/// 把补发失败原因映射成协议层重同步原因。
///
/// 协议只有三种原因：增量淘汰与窗口超限都属于 `cursor_expired`（客户端重取快照即可），
/// 服务端不认识该流属于本地状态不可信。
pub(crate) fn resync_reason(reason: ReplayGap) -> ResyncReason {
    match reason {
        ReplayGap::Trimmed | ReplayGap::WindowExceeded => ResyncReason::CursorExpired,
        ReplayGap::UnknownStream => ResyncReason::LocalStateUnusable,
    }
}

/// `resume` 帧不携带频道类别，按 `StreamId` 前缀推断。
///
/// 只用于快照帧的展示元数据，不参与授权或应用语义；未知前缀按日志流处理。
pub(crate) fn channel_kind_of(channel: &StreamId) -> ChannelKind {
    match channel.channel_kind() {
        "timer" | "agenda" => ChannelKind::Doc,
        "run" => ChannelKind::Run,
        _ => ChannelKind::Log,
    }
}

/// 一轮出队的结果：要写回的帧，以及是否必须关闭连接。
#[derive(Debug, Clone)]
pub struct DrainOutcome {
    /// 要发给客户端的帧（可能为空）。
    pub frames: Vec<ServerFrame>,
    /// 为 `true` 时必须发送完帧后关闭连接（队列已无法保证事件完整）。
    pub close: bool,
}

/// 补发失败后需要重同步的上下文。
///
/// 打包成一个结构体而不是继续加参数：调用点顺序（cursor 与 reason 相邻且类型不同）最容易写错，
/// 具名字段让“哪个值对应哪一项”在代码里一目了然。
#[derive(Debug, Clone)]
pub(crate) struct ResyncContext {
    /// 需要重同步的频道。
    pub(crate) channel: StreamId,
    /// 频道语义类别（快照帧需要）。
    pub(crate) kind: ChannelKind,
    /// 服务端高水位或请求位置，取决于 `reason`。
    pub(crate) cursor: u64,
    /// 为什么不能增量补发。
    pub(crate) reason: ReplayGap,
}

/// 已建立的连接会话。只有 `hello` 成功后才存在（见 [`serve_socket`]）。
#[derive(Debug, Clone)]
pub struct Session {
    /// 服务端分配的会话标识，用于日志关联与错误 `request_id`。
    pub session_id: String,
    /// 会话账号：ticket 模式来自已验签的票据，`insecure-dev` 来自 `hello`（**未认证**）。
    pub account_id: AccountId,
    /// 会话设备：同上，只能来自服务端已验证的来源。
    pub device_id: DeviceId,
    /// 客户端实际使用的协议主版本。
    pub protocol_version: u16,
    /// 票据模式下的已验证身份；`insecure-dev` 为 `None`。
    ///
    /// 保留整份 [`VerifiedSession`] 而不是只留账号/设备：`hello` 的断言比对与审计日志
    /// 都需要 `ticket_id`，重新从 query 解析会让“会话绑定的票据”出现第二份来源。
    pub verified: Option<VerifiedSession>,
}

/// 为一次握手创建候选会话。
///
/// 调用方必须先确认 `hello` 成功（也就是拿到了 [`ServerFrame::Welcome`]）再采纳它：
/// 版本不受支持时连接应保持未初始化状态。
///
/// 身份来源按模式区分，这是本函数存在的全部意义：
/// - `ticket` 模式：账号与设备**只能**来自 [`VerifiedSession`]（握手 query 里的票据）；
///   `hello.requested_account_id` / `hello.device_id` 只是断言，由
///   [`handle_client_frame`] 比对，不参与身份赋值；
/// - `insecure-dev` 模式：沿用 `hello` 自报值（见 [`INSECURE_DEV_AUTH_MODE`] 的警告）。
///
/// # Errors
///
/// - ticket 模式下没有已认证身份（缺票据或调用方漏传 `authenticated`）时返回
///   [`AuthError::SessionNotAuthenticated`]，绝不回退到客户端自报账号；
/// - `REIN_ENV=production` 而认证模式不是 `ticket`（启动门槛本应已拒绝的防御性分支）时返回
///   [`AuthError::InsecureAuthInProduction`]：宁可不建会话，也不建一个“账号来自客户端”的会话。
pub fn new_session(
    state: &AppState,
    authenticated: Option<&VerifiedSession>,
    hello: &rein_protocol::Hello,
) -> Result<Session, AuthError> {
    // 生产下不允许用自报账号建会话：这是最后一道防御，任何到达这里的生产连接都说明
    // 上层 extractor 被绕过了，宁可让握手失败也不能建立一个“账号来自客户端”的会话。
    // 放在取会话序号之前，避免这种连接白白消耗序号（日志里 `sess_<n>` 会跳号）。
    if state.auth.is_misconfigured_for_release() {
        tracing::error!(
            env = state.auth.env.as_str(),
            auth_mode = state.auth.mode.as_str(),
            "生产模式下认证模式不是 ticket：拒绝建立会话"
        );
        return Err(AuthError::InsecureAuthInProduction);
    }
    let ordinal = state.next_session.fetch_add(1, Ordering::Relaxed);
    let (account_id, device_id, verified) = match state.auth.mode {
        AuthMode::Ticket => {
            let verified = authenticated
                .cloned()
                .ok_or(AuthError::SessionNotAuthenticated)?;
            (verified.account_id, verified.device_id, Some(verified))
        }
        AuthMode::InsecureDev => (
            // 仅限本机开发：账号完全来自客户端自报，任何能连到端口的人都能读任意账号。
            // 这条分支随认证接入逐步删除，绝不能成为生产环境的回退路径。
            hello.requested_account_id,
            hello.device_id,
            None,
        ),
    };
    Ok(Session {
        session_id: format!("sess_{ordinal}"),
        account_id,
        device_id,
        protocol_version: hello.protocol_version,
        verified,
    })
}

//! 连接状态机：握手、订阅、退避与重连恢复（规范 4.3 / 4.5）。
//!
//! 阶段推进是单向的：`Disconnected → Connecting → Handshaking → Subscribing → Ready`；
//! 任何一步失败都进入 `Backoff`，由 [`Backoff`] 计算下一次等待时间；
//! `Closed` 是终态，关闭后的会话不得复用，必须新建（避免把旧订阅与旧 cursor 带进新会话）。
//!
//! 状态机本身不做 I/O：读帧、发送与心跳由连接层驱动，这里只保证“收到什么帧时允许迁移到
//! 什么阶段”，非法迁移统一返回 [`SyncError::InvalidTransition`]。
//!
//! 重连只恢复当前路由和后台必需订阅，不恢复历史页面；恢复位置由
//! [`SyncSession::resume_frame`] 生成，cursor 缺省为 0（表示需要快照或从头补发）。

use rein_protocol::{PROTOCOL_VERSION, ReadyState, Resume, StreamCursor, Subscription};
use tracing::{debug, warn};

use crate::backoff::{Backoff, BackoffConfig};
use crate::error::SyncError;

/// 连接阶段。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SyncPhase {
    /// 尚未连接（初始状态）。
    Disconnected,
    /// 正在建立 socket。
    Connecting,
    /// socket 已打开，等待 `Welcome`。
    Handshaking,
    /// 已握手，等待 `SubscriptionReady`。
    Subscribing,
    /// 订阅就绪，可以收发事件与命令。
    Ready,
    /// 连接失败或断开，等待退避后重连。
    Backoff,
    /// 终态：用户退出、设备被撤销或不可恢复错误。
    Closed,
}

impl SyncPhase {
    /// 线上/日志表示。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Disconnected => "disconnected",
            Self::Connecting => "connecting",
            Self::Handshaking => "handshaking",
            Self::Subscribing => "subscribing",
            Self::Ready => "ready",
            Self::Backoff => "backoff",
            Self::Closed => "closed",
        }
    }
}

impl std::fmt::Display for SyncPhase {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 一次连接会话的状态机。
///
/// `subscriptions` 是“当前路由 + 后台必需订阅”，重连时原样复用并带上各自 cursor；
/// 不保存历史页面订阅，避免重连后把带宽浪费在用户已经离开的频道上。
#[derive(Debug)]
pub struct SyncSession {
    phase: SyncPhase,
    attempt: u32,
    subscriptions: Vec<Subscription>,
    backoff: Backoff,
}

impl SyncSession {
    #[must_use]
    pub fn new() -> Self {
        Self {
            phase: SyncPhase::Disconnected,
            attempt: 0,
            subscriptions: Vec::new(),
            backoff: Backoff::new(BackoffConfig::default()),
        }
    }

    #[must_use]
    pub const fn phase(&self) -> SyncPhase {
        self.phase
    }

    /// 当前会话需要（且只需）恢复的订阅。
    #[must_use]
    pub fn subscriptions(&self) -> &[Subscription] {
        &self.subscriptions
    }

    /// 替换订阅集合。切换路由或打开新页面时由连接层调用，未列出的频道不再恢复。
    pub fn set_subscriptions(&mut self, subscriptions: Vec<Subscription>) {
        self.subscriptions = subscriptions;
    }

    /// 连续失败次数；订阅就绪后归零（用于诊断与告警，不参与退避计算）。
    #[must_use]
    pub const fn attempt(&self) -> u32 {
        self.attempt
    }

    /// 开始连接。只有 `Disconnected` 与 `Backoff` 可以发起，其余阶段重复连接属于逻辑错误。
    ///
    /// # Errors
    ///
    /// 当前阶段不是 `Disconnected` / `Backoff` 时返回 [`SyncError::InvalidTransition`]；
    /// `Closed` 是终态，必须新建会话。
    pub fn begin_connect(&mut self) -> Result<(), SyncError> {
        self.transition(
            &[SyncPhase::Disconnected, SyncPhase::Backoff],
            SyncPhase::Connecting,
        )
    }

    /// socket 已打开：开始握手。
    ///
    /// # Errors
    ///
    /// 当前阶段不是 `Connecting` 时返回 [`SyncError::InvalidTransition`]。
    pub fn on_socket_open(&mut self) -> Result<(), SyncError> {
        self.transition(&[SyncPhase::Connecting], SyncPhase::Handshaking)
    }

    /// 收到 `Welcome`：账号与设备已确认，开始订阅。
    ///
    /// # Errors
    ///
    /// 当前阶段不是 `Handshaking` 时返回 [`SyncError::InvalidTransition`]。
    pub fn on_welcome(&mut self) -> Result<(), SyncError> {
        self.transition(&[SyncPhase::Handshaking], SyncPhase::Subscribing)
    }

    /// 收到 `SubscriptionReady`：订阅就绪，退避计数清零。
    ///
    /// 等价于 `on_subscriptions_ready_with_state(ReadyState::Ready)`，保留给只关心
    /// “订阅完成”这一事实的调用方。
    ///
    /// # Errors
    ///
    /// 当前阶段不是 `Subscribing` 时返回 [`SyncError::InvalidTransition`]。
    pub fn on_subscriptions_ready(&mut self) -> Result<(), SyncError> {
        self.on_subscriptions_ready_with_state(ReadyState::Ready)
    }

    /// 收到带状态的 `SubscriptionReady`。
    ///
    /// `state == Ready`：进入实时模式并清零退避。
    /// `state == ResyncRequired`：**留在** `Subscribing`，且不清零退避——服务端明确要求
    /// 重建本地状态，若这里也当成就绪，会把“必须重新取快照/从头订阅”的语义丢掉，
    /// 客户端会在空投影上逐条应用实时事件，再也检测不到缺口。
    ///
    /// # Errors
    ///
    /// 当前阶段不是 `Subscribing` 时返回 [`SyncError::InvalidTransition`]。
    pub fn on_subscriptions_ready_with_state(
        &mut self,
        state: ReadyState,
    ) -> Result<(), SyncError> {
        match state {
            ReadyState::Ready => {
                self.transition(&[SyncPhase::Subscribing], SyncPhase::Ready)?;
                self.attempt = 0;
                self.backoff.reset();
                Ok(())
            }
            ReadyState::ResyncRequired => {
                self.transition(&[SyncPhase::Subscribing], SyncPhase::Subscribing)?;
                debug!("订阅就绪帧要求重新同步，保持订阅阶段");
                Ok(())
            }
        }
    }

    /// 连接失败或断开：进入退避并返回下一次等待毫秒数。
    ///
    /// 已关闭的会话不再安排重连（返回 0，调用方不得据此重试）。
    pub fn on_failure(&mut self, entropy: u64) -> u64 {
        if self.phase == SyncPhase::Closed {
            warn!("同步会话已关闭，不再安排重连");
            return 0;
        }
        self.phase = SyncPhase::Backoff;
        self.attempt = self.attempt.saturating_add(1);
        let delay = self.backoff.next_delay(entropy);
        debug!(
            attempt = self.attempt,
            delay_ms = delay,
            "连接失败，安排退避重连"
        );
        delay
    }

    /// 服务端要求重新同步（`resync_required`）：回到订阅阶段。
    ///
    /// 保留订阅集合，后续按本地 cursor 补发或按快照恢复；`Closed` 是终态，不允许复活。
    ///
    /// # Errors
    ///
    /// 当前阶段不是 `Ready` / `Subscribing` 时返回 [`SyncError::InvalidTransition`]。
    pub fn on_resync_required(&mut self) -> Result<(), SyncError> {
        self.transition(
            &[SyncPhase::Ready, SyncPhase::Subscribing],
            SyncPhase::Subscribing,
        )
    }

    /// 关闭会话（终态）。重复关闭是幂等的。
    pub fn close(&mut self) {
        self.phase = SyncPhase::Closed;
        debug!("同步会话已关闭");
    }

    /// 重连恢复帧：每个订阅生成一个 cursor，缺省为 0（没有本地进度，需快照或从头补发）。
    #[must_use]
    pub fn resume_frame(&self) -> Resume {
        let cursors = self
            .subscriptions
            .iter()
            .map(|subscription| StreamCursor {
                stream_id: subscription.channel.clone(),
                cursor: subscription.cursor.unwrap_or(0),
            })
            .collect();
        Resume {
            v: PROTOCOL_VERSION,
            cursors,
        }
    }

    /// 统一迁移入口：只允许从 `allowed` 中的阶段迁移到 `to`，非法时保留原状态并返回错误。
    fn transition(&mut self, allowed: &[SyncPhase], to: SyncPhase) -> Result<(), SyncError> {
        if !allowed.contains(&self.phase) {
            return Err(SyncError::InvalidTransition {
                from: self.phase.as_str(),
                to: to.as_str(),
            });
        }
        debug!(from = self.phase.as_str(), to = to.as_str(), "同步阶段迁移");
        self.phase = to;
        Ok(())
    }
}

impl Default for SyncSession {
    fn default() -> Self {
        Self::new()
    }
}

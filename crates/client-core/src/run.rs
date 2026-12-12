//! AI Run 的客户端投影：把 `run.*` 事件变成“当前回答文本 + 状态”（规范 4.7）。
//!
//! 这一层解决的核心问题是**B 中途打开会话**：
//!
//! 1. B 订阅 `run:{run_id}` 流并从 cursor 补发。补发只能给出“cursor 之后发生了什么”，
//!    补不出“已经流过去的部分”；因此文本必须随每条事件落进本地投影
//!    （[`rein_storage::RunRepository::get_run`] 的 `text` 字段），而不是只活在 UI 内存。
//! 2. 流已经结束（`completed` / `interrupted`）时，补发会给出终态事件；终态之后不会再
//!    有 delta，B 必须用本地已存文本渲染，并在 [`RunTracker::is_terminal`] 为真时停止
//!    等待。把终态文本丢掉，就等于让 B 看到一个空的、永远停在“生成中”的回答。
//!
//! 事件应用与 agenda/timer 完全同源：复用 [`rein_storage::EventStore::apply_event`]，
//! 业务投影、`applied_ops` 与 cursor 在同一事务里提交；序号有空洞时 cursor 不动，
//! 调用方应请求补发或快照（规范 3.4 / 4.5）。
//!
//! 账号只来自已认证会话，事件账号不一致时直接拒绝且不写库（防串号）。

use rein_domain::ids::{AccountId, RunId};
use rein_protocol::EventEnvelope;
use rein_storage::repo::{ApplyOutcome, EventStore, RunRepository, RunView, run_state};
use tracing::{debug, warn};

use crate::error::ClientError;

/// 本端认识的 `run.*` 事件种类。
///
/// RunTracker 只处理这些种类：同一个存储实现也认识 `agenda.*` / `timer.changed`，
/// 若这里不拦截，误传的日程事件会被写进日程投影，而 Run 投影原地不动——调用方却以为
/// “这次 apply 成功”。存储层的白名单同样会拒绝未知种类，这里提前给出可区分的错误。
const RUN_KINDS: [&str; 5] = [
    rein_protocol::event::RUN_STARTED,
    rein_protocol::event::RUN_DELTA,
    rein_protocol::event::RUN_SNAPSHOT,
    rein_protocol::event::RUN_COMPLETED,
    rein_protocol::event::RUN_INTERRUPTED,
];

/// AI Run 投影跟踪器。
///
/// 一个实例固定绑定一个账号：Run 投影按 `account_id` 隔离，切换账号必须新建实例
/// （或重新登录），不能在同一个实例上临时改账号。
#[derive(Debug)]
pub struct RunTracker<S> {
    store: S,
    account: AccountId,
}

impl<S> RunTracker<S> {
    #[must_use]
    pub fn new(store: S, account: AccountId) -> Self {
        Self { store, account }
    }

    /// 本端会话账号。
    #[must_use]
    pub const fn account(&self) -> AccountId {
        self.account
    }

    #[must_use]
    pub fn store(&self) -> &S {
        &self.store
    }

    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }

    /// 取回存储，用于关闭跟踪器或交给其它服务共享同一个库句柄。
    #[must_use]
    pub fn into_store(self) -> S {
        self.store
    }
}

impl<S: RunRepository> RunTracker<S> {
    /// 读取当前 Run 投影；从未收到过该 Run 的事件时返回 `None`。
    ///
    /// # Errors
    ///
    /// 本地库不可用或投影行损坏时返回 [`ClientError::Storage`]。
    pub fn view(&self, run_id: RunId) -> Result<Option<RunView>, ClientError> {
        Ok(self.store.get_run(self.account, run_id)?)
    }

    /// **B 中途打开会话**需要的文本：当前已累积的可见文本。
    ///
    /// 终态（`completed` / `interrupted` / `failed` / `cancelled`）时仍返回最终文本：
    /// 中断的半截回答同样有展示价值，而且这是用户唯一能复制的副本。没有投影时返回
    /// `None`（说明本端还没收到该 Run 的任何事件，应先补发或取快照）。
    ///
    /// # Errors
    ///
    /// 本地库不可用时返回 [`ClientError::Storage`]。
    pub fn resume_text(&self, run_id: RunId) -> Result<Option<String>, ClientError> {
        Ok(self.view(run_id)?.map(|view| view.text))
    }

    /// 该 Run 是否已进入终态。
    ///
    /// 没有投影时返回 `false`（本端还不知道结果，不能替服务端判定“已结束”）。
    ///
    /// # Errors
    ///
    /// 本地库不可用时返回 [`ClientError::Storage`]。
    pub fn is_terminal(&self, run_id: RunId) -> Result<bool, ClientError> {
        Ok(self
            .view(run_id)?
            .is_some_and(|view| run_state::is_terminal(&view.status)))
    }
}

impl<S: RunRepository + EventStore> RunTracker<S> {
    /// 应用一条服务端权威 `run.*` 事件。
    ///
    /// 校验顺序与 [`crate::AgendaService::apply_authoritative`] /
    /// [`crate::TimerService::apply_authoritative`] 一致：
    ///
    /// 1. 协议主版本必须受支持（不同主版本的帧语义不兼容）；
    /// 2. 信封结构合法（`seq` 从 1 开始）；
    /// 3. 账号必须等于本端会话账号，否则 [`ClientError::AccountMismatch`] 且**不写库**
    ///    ——异常账号的数据一旦落库就会污染本地投影，而 cursor 还会越过它；
    /// 4. 种类必须是 `run.*`；
    /// 5. 交给 [`rein_storage::EventStore::apply_event`] 在同一事务内写投影、已应用
    ///    事件记录与 cursor。
    ///
    /// 返回值语义与 agenda/timer 相同：`Applied` 才代表数据与 cursor 一起提交；
    /// `Duplicate` 是幂等确认；`Gap` 表示缺更早的事件，调用方应请求补发或快照。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Protocol`]：协议版本不支持、`seq == 0` 或种类不是 `run.*`；
    /// - [`ClientError::AccountMismatch`]：事件账号不是本端会话账号；
    /// - [`ClientError::Storage`]：应用失败（事务回滚，cursor 不前进）。
    pub fn apply(&mut self, envelope: &EventEnvelope) -> Result<ApplyOutcome, ClientError> {
        rein_protocol::ensure_supported(envelope.v)
            .map_err(|_| ClientError::Protocol("协议版本不支持"))?;
        envelope
            .validate()
            .map_err(|_| ClientError::Protocol("事件 seq 必须从 1 开始"))?;
        if envelope.account_id != self.account {
            return Err(ClientError::AccountMismatch {
                expected: self.account,
                got: envelope.account_id,
            });
        }
        if !RUN_KINDS.contains(&envelope.kind.as_str()) {
            return Err(ClientError::Protocol("事件种类不是 run.*"));
        }
        let outcome = self.store.apply_event(envelope)?;
        match outcome {
            ApplyOutcome::Applied { cursor } => debug!(
                stream = %envelope.stream_id,
                seq = envelope.seq,
                kind = %envelope.kind,
                cursor,
                "AI Run 事件已应用"
            ),
            ApplyOutcome::Duplicate { cursor } => debug!(
                stream = %envelope.stream_id,
                seq = envelope.seq,
                cursor,
                "AI Run 事件重复投递，已按去重确认"
            ),
            // cursor 停在空洞之前：调用方应请求补发 [cursor+1, latest]，超出保留窗口
            // 时取快照；不得把 cursor 直接改成较大的 seq（规范 3.4 / 4.5）。
            ApplyOutcome::Gap { cursor, got } => warn!(
                stream = %envelope.stream_id,
                cursor,
                got,
                "AI Run 事件序号有空洞，cursor 不前进：先请求补发或快照"
            ),
        }
        Ok(outcome)
    }
}

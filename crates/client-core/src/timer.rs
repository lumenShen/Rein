//! 番茄钟写路径：语义命令 → 乐观文档 + outbox 入队 → 权威事件应用（规范 3.4 / 4.6）。
//!
//! 番茄钟同步的是**锚点 + 语义命令**，不是每秒剩余秒数：用户每按一次按钮才产生一个
//! `revision`，剩余时间由显示方用 `TimerDoc::remaining_ms(now)` 与本地单调时钟推算。
//! 因此本地投影写入的是完整 `TimerDoc` 快照 + 它的 `revision`，outbox 也只排队语义操作
//! （`start` / `pause` / `resume` / `reset` / `skip` / `update_config` 各一条），运行期间
//! 不产生任何写放大。
//!
//! 写路径顺序不可调换：
//!
//! 1. 读取当前文档（不存在则用 [`TimerDoc::new`] 初始化）；
//! 2. [`TimerDoc::apply`] 在内存里推进状态；非法迁移（例如空闲时 Pause）直接返回
//!    [`ClientError::Domain`]，不落任何数据；
//! 3. 生成**新的** [`OpId`]，把“乐观文档 + outbox 记录”交给
//!    [`rein_storage::TimerRepository::update_timer_doc_with_pending`] 在同一事务内写入。
//!
//! ACK 处理与日程同源：`accepted` / `duplicate` 先把内嵌权威事件交给
//! [`TimerService::apply_authoritative`]（走统一的 seq 应用逻辑），再推进 outbox 状态；
//! 序号有空洞时 cursor 不前进、pending 也不得标记为已接受。`rejected` 表示服务端从未
//! 提交该命令，必须撤销本地乐观文档（见 `TimerService` 的私有方法 `discard_optimistic_doc`）；
//! 拒绝回执**不应**携带内嵌事件，携带说明服务端实现异常，此时忽略事件、不推进 cursor，
//! 避免“先落权威快照再撤销”把已确认状态连根删掉。

use rein_domain::ids::{AccountId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_domain::timer::{TimerCommand, TimerConfig, TimerDoc};
use rein_protocol::{Ack, AckStatus, EventEnvelope};
use rein_storage::repo::{
    ApplyOutcome, EventStore, OutboxStore, PendingOp, PendingOpState, TimerRepository,
};
use tracing::{debug, warn};

use crate::error::ClientError;

/// 番茄钟写操作写入 outbox 时使用的种类，同时是服务端事件种类。
///
/// 与 [`crate::KIND_AGENDA_ITEM_UPSERTED`] 同理：协议目前没有把“命令种类”与“事件种类”
/// 建模成两个独立类型，而本地 `apply_event` 按事件种类分发投影。如果 outbox 里写
/// `timer.start` 之类的命令名，服务端回放的 `timer.changed` 就无法与本地写路径共用同一条
/// 白名单；命令与事件同名的简化留待 server-core 引入“命令 → 事件”映射表后再拆开。
pub const KIND_TIMER_CHANGED: &str = rein_protocol::event::TIMER_CHANGED;

/// 一次番茄钟用户操作的结果。
///
/// `doc` 是本次乐观应用后的本地快照，`revision` 只代表本地版本，**不是**服务端确认过的
/// 版本；服务端回 ACK 后由权威事件覆盖。`op` 是 outbox 中的同一条记录，可原样重发。
#[derive(Debug, Clone)]
pub struct TimerChange {
    pub doc: TimerDoc,
    pub op: PendingOp,
}

/// 番茄钟应用服务。
///
/// 一个实例固定绑定一个账号 + 一台设备：账号来自已认证会话，设备用于 `updated_by` 与
/// 幂等追踪。`TimerDoc::new` 与 `TimerCommand::apply` 都需要 `DeviceId`，因此构造时必须
/// 传入本端设备标识——不能在服务内部临时生成，否则同一台设备的多次操作会留下不同的
/// `updated_by`，排查时无法分辨“哪个客户端改的”。
///
/// 事件应用方法（[`TimerService::apply_authoritative`] /
/// [`TimerService::acknowledge`]）额外要求 `S: EventStore`：权威事件必须在同一事务内写
/// 业务数据、`applied_ops` 与 cursor（规范 3.4），没有事件存储能力的替身不该提供该能力。
/// 六个用户操作只依赖 [`TimerRepository`] + [`OutboxStore`]。
#[derive(Debug)]
pub struct TimerService<S> {
    store: S,
    owner: AccountId,
    device: DeviceId,
}

impl<S> TimerService<S> {
    #[must_use]
    pub fn new(store: S, owner: AccountId, device: DeviceId) -> Self {
        Self {
            store,
            owner,
            device,
        }
    }

    /// 本端会话账号。
    #[must_use]
    pub const fn owner(&self) -> AccountId {
        self.owner
    }

    /// 本端设备标识（写进 `TimerDoc::updated_by`）。
    #[must_use]
    pub const fn device(&self) -> DeviceId {
        self.device
    }

    #[must_use]
    pub fn store(&self) -> &S {
        &self.store
    }

    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }
}

impl<S: TimerRepository + OutboxStore> TimerService<S> {
    /// 开始新一轮专注：状态变 Running、`cycle_index` 归零、`revision` 加一。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地文档写入失败或 outbox 入队失败（整体回滚）。
    pub fn start(&mut self, now: Timestamp) -> Result<TimerChange, ClientError> {
        self.submit(&TimerCommand::Start, now)
    }

    /// 暂停运行中的番茄钟，冻结剩余毫秒。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Domain`]：当前不是 Running（空闲或已暂停），不写任何数据；
    /// - [`ClientError::Storage`]：本地写入失败。
    pub fn pause(&mut self, now: Timestamp) -> Result<TimerChange, ClientError> {
        self.submit(&TimerCommand::Pause, now)
    }

    /// 从暂停恢复：按冻结的剩余毫秒重算 `ends_at_server_ms`。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Domain`]：当前不是 Paused；
    /// - [`ClientError::Storage`]：本地写入失败。
    pub fn resume(&mut self, now: Timestamp) -> Result<TimerChange, ClientError> {
        self.submit(&TimerCommand::Resume, now)
    }

    /// 重置为空闲的 Focus 阶段并清零循环进度。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地写入失败。
    pub fn reset(&mut self, now: Timestamp) -> Result<TimerChange, ClientError> {
        self.submit(&TimerCommand::Reset, now)
    }

    /// 跳过当前阶段：完成 Focus 时先加 `cycle_index` 再按新计数决定短休/长休，
    /// 从休息回 Focus 时计数保持不变（判定逻辑在领域层 `TimerDoc::apply`，此处不重复）。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地写入失败。
    pub fn skip(&mut self, now: Timestamp) -> Result<TimerChange, ClientError> {
        self.submit(&TimerCommand::Skip, now)
    }

    /// 更新阶段配置；运行中修改只影响下一阶段（当前锚点不被悄悄改写）。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Domain`]：单阶段不在 1s..=4h 或 `cycles_before_long_break`
    ///   不在 1..=12；
    /// - [`ClientError::Storage`]：本地写入失败。
    pub fn update_config(
        &mut self,
        config: TimerConfig,
        now: Timestamp,
    ) -> Result<TimerChange, ClientError> {
        self.submit(&TimerCommand::UpdateConfig(config), now)
    }

    /// 当前本地文档；从未写入过时返回 `None`（调用方按空闲番茄钟展示）。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地库不可用或快照损坏。
    pub fn doc(&self) -> Result<Option<TimerDoc>, ClientError> {
        Ok(self
            .store
            .get_timer_doc(self.owner, StreamId::timer().as_str())?)
    }

    /// 仍需发送的写操作，按入队顺序排列。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地库不可用。
    pub fn pending(&self) -> Result<Vec<PendingOp>, ClientError> {
        Ok(self.store.pending_ops(self.owner)?)
    }

    /// 六个用户操作的公共实现：读 → 领域应用 → 新 OpId → 同事务写文档与 outbox。
    fn submit(
        &mut self,
        command: &TimerCommand,
        now: Timestamp,
    ) -> Result<TimerChange, ClientError> {
        let doc_id = StreamId::timer();
        let mut doc = match self.store.get_timer_doc(self.owner, doc_id.as_str())? {
            Some(doc) => doc,
            // 首次启动：用默认配置初始化。revision 0 表示“本地还没有权威版本”。
            None => TimerDoc::new(self.device),
        };
        // 命令前的 revision 是乐观并发控制的基准：服务端用它确认“客户端看到的状态”
        // 没有被人抢先改过。`apply` 之后 revision 自增，因此必须在应用前取值。
        let expected_revision = doc.revision;
        // 领域校验先于任何写入：非法迁移不得在本地时间轴上留下状态，也不得进 outbox。
        doc.apply(command, now, self.device)?;

        let op = PendingOp {
            account_id: self.owner,
            // 每条命令一个新 OpId：番茄钟命令不可合并（pause 之后再 start 与一次 skip
            // 语义不同），重发时按原 op_id 由服务端幂等去重。
            op_id: OpId::new(),
            stream_id: doc_id,
            kind: KIND_TIMER_CHANGED.to_owned(),
            expected_revision: Some(expected_revision),
            correlation_id: None,
            // 载荷是操作后的完整快照：同一 op_id 必须对应同一请求体，这里固定下来，
            // 重发时不再重新生成。
            payload: serde_json::to_value(&doc)
                .map_err(|_| ClientError::Protocol("番茄钟快照无法序列化为 JSON"))?,
            state: PendingOpState::Pending,
            created_at: now,
            retry_count: 0,
            last_error: None,
        };
        // 文档与 outbox 必须原子：否则会留下“看起来在跑但永不发送”的番茄钟，或
        // “命令已排队但界面没动”的状态。
        self.store
            .update_timer_doc_with_pending(self.owner, &doc, &op)?;

        debug!(
            account = %self.owner,
            device = %self.device,
            command = command.name(),
            revision = doc.revision,
            op = %op.op_id,
            "番茄钟命令已乐观应用并进入待同步队列"
        );
        Ok(TimerChange { doc, op })
    }
}

impl<S: TimerRepository + OutboxStore + EventStore> TimerService<S> {
    /// 应用服务端权威事件。
    ///
    /// 校验顺序与 [`crate::AgendaService::apply_authoritative`] 一致，并额外要求事件种类是
    /// `timer.changed`、流是 `timer:main`：同一个存储实现也认识 `agenda.*` 事件，若这里
    /// 不拦截，误传的日程事件会被写进日程投影，而番茄钟状态却原地不动。
    ///
    /// 账号不一致时直接拒绝且不写库（防串号）；其余结果由存储层在同一事务内保证
    /// “文档 + 已应用事件记录 + cursor”一起提交。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Protocol`]：协议版本不支持、`seq == 0`、种类或流不是番茄钟；
    /// - [`ClientError::AccountMismatch`]：事件账号不是本端会话账号；
    /// - [`ClientError::Storage`]：应用失败（事务回滚，cursor 不前进）。
    pub fn apply_authoritative(
        &mut self,
        envelope: &EventEnvelope,
    ) -> Result<ApplyOutcome, ClientError> {
        rein_protocol::ensure_supported(envelope.v)
            .map_err(|_| ClientError::Protocol("协议版本不支持"))?;
        envelope
            .validate()
            .map_err(|_| ClientError::Protocol("事件 seq 必须从 1 开始"))?;
        if envelope.account_id != self.owner {
            return Err(ClientError::AccountMismatch {
                expected: self.owner,
                got: envelope.account_id,
            });
        }
        if envelope.kind.as_str() != KIND_TIMER_CHANGED {
            return Err(ClientError::Protocol("番茄钟事件种类必须是 timer.changed"));
        }
        if envelope.stream_id != StreamId::timer() {
            return Err(ClientError::Protocol("番茄钟事件必须落在 timer:main"));
        }
        let outcome = self.store.apply_event(envelope)?;
        match outcome {
            ApplyOutcome::Applied { cursor } => debug!(
                seq = envelope.seq,
                cursor,
                revision = envelope.payload.get("revision").and_then(|v| v.as_u64()),
                "番茄钟权威快照已应用"
            ),
            ApplyOutcome::Duplicate { cursor } => debug!(
                seq = envelope.seq,
                cursor, "番茄钟权威事件重复投递，已按去重确认"
            ),
            // cursor 停在空洞之前：调用方应请求补发 [cursor+1, latest] 或取快照；
            // 不得把 cursor 直接改成较大的 seq（规范 3.4 / 4.5）。
            ApplyOutcome::Gap { cursor, got } => warn!(
                cursor,
                got, "番茄钟事件序号有空洞，cursor 不前进：先请求补发或快照"
            ),
        }
        Ok(outcome)
    }

    /// 处理番茄钟命令回执：先应用 ACK 内嵌的权威事件，再推进 outbox 状态。
    ///
    /// 顺序固定（规范 3.4 / 4.4）：
    ///
    /// 1. `Rejected` 单独先处理：服务端从未提交该命令，因此回执里**不应**携带内嵌事件。
    ///    若仍然带了（`ack.event.is_some()`），说明服务端实现异常：这里只记录 `warn!`
    ///    并**忽略**该事件，不调用 [`TimerService::apply_authoritative`]、不推进 cursor。
    ///    若照搬 `Accepted` 的顺序先应用事件再撤销，就会出现“cursor 已越过该 seq、权威
    ///    快照刚写进本地，随后又被当成乐观文档删掉”的永久空洞——扇出不会补发已越过的
    ///    seq，客户端从此既无文档也无来源；
    /// 2. `Accepted` / `Duplicate`（幂等命中）先走 [`TimerService::apply_authoritative`]。
    ///    若返回 [`ApplyOutcome::Gap`]，本地缺少更早的事件，把 pending 标成 `Accepted`
    ///    会让发送者误以为已追平，因此直接返回 `Gap`，不推进状态；
    /// 3. `Accepted` / `Duplicate` 都表示服务端已提交，把 pending 标成 `Accepted`；
    ///    `Duplicate` 是 ACK 重放或服务端幂等命中，状态推进本身幂等。
    ///
    /// 撤销乐观文档不得改变 cursor：删除本地文档不是权威事件，cursor 只能由
    /// [`TimerService::apply_authoritative`] 按 seq 推进（规范 3.4 / 4.5）。
    ///
    /// 返回 `Some(outcome)` 表示 ACK 带了权威事件并已交给序号应用逻辑；`None` 表示该
    /// ACK 只确认状态（或为 `Rejected`，其内嵌事件被忽略），权威事件稍后经扇出到达。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Storage`]：更新 outbox 或撤销乐观文档失败，或事件应用失败；
    /// - [`ClientError::AccountMismatch`]：内嵌事件账号与本端会话不一致；
    /// - [`ClientError::Protocol`]：内嵌事件版本不支持、结构非法或种类/流不是番茄钟。
    pub fn acknowledge(&mut self, ack: &Ack) -> Result<Option<ApplyOutcome>, ClientError> {
        if ack.status == AckStatus::Rejected {
            if ack.event.is_some() {
                // 拒绝回执不应携带事件：携带说明服务端实现异常。事件在这里不可信（它可能
                // 描述一条服务端声称“从未提交”的写入），更不能因为回执而丢掉本地权威状态。
                warn!(
                    op = %ack.op_id,
                    "拒绝回执携带了内嵌事件：拒绝回执不应携带事件，携带说明服务端实现异常；忽略该事件且不推进 cursor"
                );
            }
            // 服务端没有提交这条命令：先撤掉本地乐观文档，再标记状态。两步都不触碰 cursor。
            self.discard_optimistic_doc(ack.op_id)?;
            let message = ack.error.as_ref().map(|error| error.message.as_str());
            self.store.update_pending_state(
                self.owner,
                ack.op_id,
                PendingOpState::Rejected,
                message,
            )?;
            warn!(
                op = %ack.op_id,
                reason = message.unwrap_or("服务端未提供原因"),
                "番茄钟命令被拒绝，已撤销本地乐观文档，需要用户干预"
            );
            return Ok(None);
        }

        // 走到这里只可能是 Accepted / Duplicate：只有这两种状态允许应用内嵌权威事件。
        let applied = match ack.event.as_ref() {
            Some(envelope) => {
                let outcome = self.apply_authoritative(envelope)?;
                if let ApplyOutcome::Gap { cursor, got } = outcome {
                    warn!(
                        op = %ack.op_id,
                        cursor,
                        got,
                        "ACK 内嵌番茄钟事件序号有空洞，暂不推进 outbox 状态"
                    );
                    return Ok(Some(outcome));
                }
                Some(outcome)
            }
            None => None,
        };

        self.store
            .update_pending_state(self.owner, ack.op_id, PendingOpState::Accepted, None)?;

        Ok(applied)
    }

    /// 撤销被拒绝命令留下的乐观文档。
    ///
    /// 取舍：这里选择**删除**本地文档，而不是写回“上一条权威快照”。原因是
    /// [`TimerRepository::upsert_timer_doc`] 规定 revision 只进不退，写回旧快照会被
    /// `Conflict` 拒绝；若要绕过这条保护就必须伪造一个更高的 revision，那会把本地版本与
    /// 服务端版本混为一谈，后续 `expected_revision` 校验全错。删除之后下一次读取以
    /// [`TimerDoc::new`] 重新初始化，权威快照由后续事件 / 快照重新下发。
    ///
    /// 判定“本地文档仍是本命令的乐观结果”必须**整份文档等价**，不能用 `revision` 相等
    /// 近似：`revision` 是每份文档各自 +1 的本地计数，跨设备必然碰撞。典型故障是
    /// A、B 本地都是 revision 1，各自 `start` 都得到乐观 revision 2；B 的命令先被服务端
    /// 接受并以 revision 2 扇出，A 无条件覆盖成本地 revision 2；随后 A 的命令被
    /// `Rejected`——只看 revision 会把 B 的**权威快照**当成 A 的乐观结果删掉，而 cursor
    /// 已越过该 seq、扇出不会补发，客户端此后既没有文档也没有来源，与服务端版本永久错位。
    ///
    /// 因此这里要求 `current == optimistic`（`TimerDoc` 逐字段相等：状态、模式、配置、
    /// 循环进度、锚点与 `updated_by` 全部一致）**且** `current.updated_by == self.device`。
    /// 后一条在前一条通常成立时是冗余的，单独写出来是把“只撤销本设备写下的快照”这条语义
    /// 钉在代码里：即使将来 outbox 载荷来源变化（例如从归档记录恢复出别家设备的快照），
    /// 也绝不会删除别的设备写下的权威状态。
    ///
    /// 幂等保护：找不到 outbox 记录、载荷无法解析、本地无文档时只记录 `warn!` / `debug!`
    /// 后返回 `Ok`，不报错也不 panic（ACK 可能被重复投递）。
    fn discard_optimistic_doc(&mut self, op_id: OpId) -> Result<(), ClientError> {
        let Some(op) = self.store.pending_op(self.owner, op_id)? else {
            warn!(op = %op_id, "ACK 找不到对应的 outbox 记录，跳过乐观文档撤销");
            return Ok(());
        };
        let Ok(optimistic) = serde_json::from_value::<TimerDoc>(op.payload.clone()) else {
            warn!(op = %op_id, "被拒绝番茄钟命令的载荷无法解析，保留本地文档等待用户处理");
            return Ok(());
        };
        let Some(current) = self
            .store
            .get_timer_doc(self.owner, StreamId::timer().as_str())?
        else {
            // 已经撤销过，或从未写入：重放 ACK 的常见情形。
            debug!(op = %op_id, "本地没有番茄钟文档，无需撤销");
            return Ok(());
        };
        // 整份文档相等 + 作者是本设备，才足以证明“当前快照就是这条命令的乐观结果”。
        if current != optimistic || current.updated_by != self.device {
            warn!(
                op = %op_id,
                stored_revision = current.revision,
                expected_revision = optimistic.revision,
                stored_by = %current.updated_by,
                device = %self.device,
                "本地番茄钟文档已不是该命令的乐观结果（revision 相等不代表同一份内容），跳过撤销"
            );
            return Ok(());
        }
        let removed = self
            .store
            .delete_timer_doc(self.owner, StreamId::timer().as_str())?;
        debug!(
            account = %self.owner,
            op = %op_id,
            revision = optimistic.revision,
            removed,
            "已撤销被拒绝命令的乐观番茄钟文档"
        );
        Ok(())
    }
}

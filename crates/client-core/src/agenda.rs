//! 日程写路径：本地乐观应用 + outbox 入队 + 权威事件应用（规范 3.4 / 4.4）。
//!
//! 写路径的顺序不可调换：
//!
//! 1. 领域校验（`AgendaItem::validate`），失败不落任何数据；
//! 2. 本地乐观写入投影，让 UI 立刻可用；
//! 3. 同一 `op_id` 入队 outbox，重连后按原 `op_id` 重发，由服务端幂等去重。
//!
//! 第 2、3 步必须由存储层在**同一本地事务**内完成
//! （[`rein_storage::AgendaRepository::create_agenda_item_with_pending`]）：否则会留下
//! “永远不会同步的幽灵条目”或“没有本地反馈的待发操作”。
//!
//! 服务端回 ACK 后，发送者不能只把 pending 标记成功就跳到较大的 `seq`：
//! 必须把 ACK 内嵌的权威事件交给 [`AgendaService::apply_authoritative`]，走统一的
//! 序号应用逻辑；序号有空洞时 cursor 不前进，pending 也不得标记为已接受，由调用方
//! 请求补发或快照。`Rejected` 表示服务端从未提交该操作，必须同时撤销本地乐观投影。
//!
//! 本地投影与权威事件分开保存：只有 [`rein_storage::EventStore::apply_event`] 写入的
//! 数据才算权威，乐观数据不得混入 `applied_ops`。

use rein_domain::agenda::{
    AgendaAttachment, AgendaCheckIn, AgendaDetail, AgendaItem, AgendaStatus, AgendaSyncMode,
    Priority, RecurrenceRule,
};
use rein_domain::ids::{AccountId, DeviceId, EntityId, OpId, PluginId, StreamId};
use rein_domain::time::{TimeZoneId, Timestamp};
use rein_protocol::{Ack, AckStatus, EventEnvelope};
use rein_storage::{
    AgendaRepository, ApplyOutcome, CursorStore, EventStore, OutboxStore, PendingOp, PendingOpState,
};
use tracing::{debug, warn};

use crate::error::ClientError;

/// 日程写操作写入 outbox 时使用的种类。
///
/// 直接复用事件种类 [`rein_protocol::event::AGENDA_ITEM_UPSERTED`] 的字符串：协议目前
/// 没有把“命令种类”与“事件种类”建模成两个独立类型，而本地 `apply_event` 只按事件
/// 种类分发投影；若这里写 `agenda.item_create`，服务端回放的 `agenda.item_upserted`
/// 在存储层有白名单校验时就无法与本地写路径对齐。命令与事件同名是协议当前允许的
/// 简化，后续可以在 server-core 增加“命令 → 事件”映射表（例如
/// `agenda.item_create` → `agenda.item_upserted`），届时 outbox 再存命令种类并集中映射。
pub const KIND_AGENDA_ITEM_UPSERTED: &str = rein_protocol::event::AGENDA_ITEM_UPSERTED;

/// 新建日程的输入。
///
/// 这里只接收用户/插件声明的字段；`id`、`account_id`、`revision`、`status` 由服务层
/// 按会话与本地状态填写，调用方不得伪造。
#[derive(Debug, Clone)]
pub struct NewAgendaItem {
    pub title: String,
    pub start_at_utc: Timestamp,
    pub end_at_utc: Timestamp,
    /// 原始 IANA 时区；重复展开时必须保留，不能用固定偏移代替。
    pub time_zone: Option<TimeZoneId>,
    pub all_day: bool,
    pub priority: Priority,
    /// 点击投影后跳回的插件路由。
    pub action_route: Option<String>,
    pub source_plugin: PluginId,
    pub source_entity_id: String,
    /// 重复系列标识；`recurrence` 存在时必填（见领域校验）。
    pub series_id: Option<String>,
    pub recurrence: Option<RecurrenceRule>,
    /// 备注正文（用户手写）。
    pub note: Option<String>,
    /// 自定义位置。
    pub location: Option<String>,
    /// 附件元数据。
    pub attachments: Vec<AgendaAttachment>,
    /// 打卡状态；`None` = 这条日程不支持打卡。
    pub check_in: Option<AgendaCheckIn>,
    /// 来源插件填写的详情插槽。
    pub detail: Option<AgendaDetail>,
    /// 字段归属；`None` = 按来源推断（见 `AgendaItem::effective_sync_mode`）。
    pub sync_mode: Option<AgendaSyncMode>,
}

/// 乐观创建的结果。
///
/// `item.revision == 0` 表示本地乐观数据，不代表服务端版本；服务端接受后由权威事件
/// 携带真实 revision 覆盖。`op` 是 outbox 中的同一条记录，可原样重发。
#[derive(Debug, Clone)]
pub struct CreatedItem {
    pub item: AgendaItem,
    pub op: PendingOp,
}

/// 日程应用服务。
///
/// 一个实例固定绑定一个账号 + 一台设备：账号来自已认证会话，设备用于诊断与
/// 幂等追踪，禁止从 UI 参数临时切换。
///
/// 事件应用方法（[`AgendaService::apply_authoritative`] /
/// [`AgendaService::acknowledge`]）额外要求 `S: EventStore`：应用权威事件必须在
/// **同一事务**内写业务数据、`applied_ops` 与 cursor（规范 3.4），没有事件存储能力的
/// 替身不应该提供该能力。乐观写路径（[`AgendaService::create_item`]）只依赖
/// [`AgendaRepository`] + [`OutboxStore`]。
#[derive(Debug)]
pub struct AgendaService<S> {
    store: S,
    account: AccountId,
    device: DeviceId,
}

impl<S: AgendaRepository + OutboxStore + CursorStore> AgendaService<S> {
    #[must_use]
    pub fn new(store: S, account: AccountId, device: DeviceId) -> Self {
        Self {
            store,
            account,
            device,
        }
    }

    /// 本端会话账号。
    #[must_use]
    pub const fn account(&self) -> AccountId {
        self.account
    }

    /// 本端设备标识。
    #[must_use]
    pub const fn device(&self) -> DeviceId {
        self.device
    }

    /// 创建一条日程：本地乐观投影与 outbox 入队在同一事务内完成。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Domain`]：标题为空、时间区间非法、重复规则缺少 `series_id` 等；
    /// - [`ClientError::Storage`]：唯一投影键被占用、`op_id` 已在 outbox 中或存储不可用；
    /// - [`ClientError::Protocol`]：投影无法序列化为 JSON（正常不会发生）。
    pub fn create_item(
        &mut self,
        draft: NewAgendaItem,
        now: Timestamp,
    ) -> Result<CreatedItem, ClientError> {
        let item = AgendaItem {
            id: EntityId::new(),
            account_id: self.account,
            source_plugin: draft.source_plugin,
            source_entity_id: draft.source_entity_id,
            series_id: draft.series_id,
            title: draft.title,
            start_at_utc: draft.start_at_utc,
            end_at_utc: draft.end_at_utc,
            time_zone: draft.time_zone,
            all_day: draft.all_day,
            recurrence: draft.recurrence,
            status: AgendaStatus::Confirmed,
            priority: draft.priority,
            action_route: draft.action_route,
            note: draft.note,
            related_item_id: None,
            // 客户端创建条目的草稿没有训练明细（训练记录由迁移 / 运动插件写入）。
            workout: None,
            location: draft.location,
            attachments: draft.attachments,
            check_in: draft.check_in,
            detail: draft.detail,
            sync_mode: draft.sync_mode,
            revision: 0,
        };
        // 乐观数据也必须先过领域校验：非法条目永远不该出现在本地时间轴或 outbox。
        item.validate()?;

        let op = PendingOp {
            account_id: self.account,
            op_id: OpId::new(),
            stream_id: StreamId::agenda(self.account),
            // 事件种类见 [`KIND_AGENDA_ITEM_UPSERTED`]：必须与存储层投影处理一致。
            kind: KIND_AGENDA_ITEM_UPSERTED.to_owned(),
            // 乐观创建时条目 revision 是 0；服务端尚未建立该流（`None`）时不构成冲突。
            // 后续更新必须把“看到的 revision”带上，服务端据此拒绝并发覆盖。
            expected_revision: Some(item.revision),
            correlation_id: None,
            // 同一 op_id 必须对应同一请求体，因此这里固定快照，重发时不再重新生成。
            payload: serde_json::to_value(&item)
                .map_err(|_| ClientError::Protocol("日程条目无法序列化为 JSON"))?,
            state: PendingOpState::Pending,
            created_at: now,
            retry_count: 0,
            last_error: None,
        };
        // 投影写入与 outbox 入队必须原子：任一步失败整体回滚，绝不留下幽灵条目。
        self.store.create_agenda_item_with_pending(&item, &op)?;

        debug!(
            account = %self.account,
            device = %self.device,
            stream = %op.stream_id,
            op = %op.op_id,
            item = %item.id,
            "日程已乐观写入并进入待同步队列"
        );
        Ok(CreatedItem { item, op })
    }

    /// 应用服务端权威事件。
    ///
    /// 应用前先做协议校验：主版本必须受支持（规范 4.2，不同主版本的帧语义不兼容），
    /// 信封必须结构合法（`seq` 从 1 开始）；账号不一致时直接拒绝。任何校验失败都不
    /// 写入本地库，cursor 保持不变。其余结果由存储层在同一事务内保证
    /// “业务数据 + 已应用事件记录 + cursor”一起提交。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Protocol`]：协议版本不支持或信封结构非法（如 `seq == 0`）；
    /// - [`ClientError::AccountMismatch`]：事件账号不是本端会话账号；
    /// - [`ClientError::Storage`]：应用失败（事务回滚，cursor 不前进）。
    pub fn apply_authoritative(
        &mut self,
        envelope: &EventEnvelope,
    ) -> Result<ApplyOutcome, ClientError>
    where
        S: EventStore,
    {
        // 版本与结构校验必须先于任何写入：老客户端不得“尽力解析”新主版本（规范 4.2），
        // seq=0 表示服务端尚未分配序号，落库会让 cursor 语义失效。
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
        let outcome = self.store.apply_event(envelope)?;
        match outcome {
            ApplyOutcome::Applied { cursor } => debug!(
                stream = %envelope.stream_id,
                seq = envelope.seq,
                cursor,
                "权威事件已应用"
            ),
            ApplyOutcome::Duplicate { cursor } => debug!(
                stream = %envelope.stream_id,
                seq = envelope.seq,
                cursor,
                "权威事件重复投递，已按去重确认"
            ),
            // cursor 停在空洞之前：调用方应请求补发 [cursor+1, latest]，超出保留窗口
            // 时取快照；不得把 cursor 直接改成较大的 seq（规范 3.4 / 4.5）。
            ApplyOutcome::Gap { cursor, got } => warn!(
                stream = %envelope.stream_id,
                cursor,
                got,
                "检测到序号空洞，cursor 不前进：先请求补发或快照"
            ),
        }
        Ok(outcome)
    }

    /// 处理写命令回执：先应用 ACK 内嵌的权威事件，再推进 outbox 状态。
    ///
    /// 顺序固定（规范 3.4 / 4.4）：
    ///
    /// 1. `ack.event` 存在时**先**走 [`AgendaService::apply_authoritative`]。若返回
    ///    [`ApplyOutcome::Gap`]，说明本地缺少更早的事件：此时把 pending 标成
    ///    `Accepted` 会让发送者误以为本地已追平，因此直接返回 `Gap`，由调用方请求
    ///    补发或快照后再处理状态；
    /// 2. 再更新 pending 状态：`Accepted` / `Duplicate`（幂等命中）都表示服务端已提交；
    /// 3. `Rejected` 表示服务端从未提交该操作：先按 outbox 中的原始载荷删除本地乐观
    ///    投影，再标记 `Rejected`，避免 UI 留下一颗永远不会同步的幽灵条目。载荷无法
    ///    解析时仍标记 `Rejected`，但只记录 warn，不 panic。
    ///
    /// 返回 `Some(outcome)` 表示 ACK 带了权威事件并已交给序号应用逻辑；`None` 表示
    /// 该 ACK 只确认状态，权威事件稍后经扇出到达。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Storage`]：更新 outbox 或撤销乐观投影失败，或事件应用失败；
    /// - [`ClientError::AccountMismatch`]：内嵌事件账号与本端会话不一致；
    /// - [`ClientError::Protocol`]：内嵌事件版本不支持或结构非法。
    pub fn acknowledge(&mut self, ack: &Ack) -> Result<Option<ApplyOutcome>, ClientError>
    where
        S: EventStore,
    {
        // 拒绝回执**先于**事件应用处理：服务端拒绝时不应携带事件，若携带说明实现异常。
        // 先应用再撤销会造成 cursor 已越过该 seq、投影却被删掉的永久空洞——扇出不会再
        // 补发这条序号，客户端既没有数据也没有检测手段。番茄钟侧同源缺陷已按此修复。
        if ack.status == AckStatus::Rejected {
            if ack.event.is_some() {
                warn!(
                    op = %ack.op_id,
                    "拒绝回执携带了内嵌事件：视为服务端实现异常，忽略该事件且不推进 cursor"
                );
            }
            self.discard_optimistic_item(ack.op_id)?;
            let message = ack.error.as_ref().map(|error| error.message.as_str());
            self.store.update_pending_state(
                self.account,
                ack.op_id,
                PendingOpState::Rejected,
                message,
            )?;
            warn!(
                op = %ack.op_id,
                reason = message.unwrap_or("服务端未提供原因"),
                "写命令被拒绝，已撤销本地乐观投影，需要用户干预"
            );
            return Ok(None);
        }

        let applied = match ack.event.as_ref() {
            Some(envelope) => {
                let outcome = self.apply_authoritative(envelope)?;
                if let ApplyOutcome::Gap { cursor, got } = outcome {
                    // cursor 停在空洞之前：调用方应先重同步，不能把 pending 标成已接受。
                    warn!(
                        op = %ack.op_id,
                        stream = %envelope.stream_id,
                        cursor,
                        got,
                        "ACK 内嵌事件序号有空洞，暂不推进 outbox 状态"
                    );
                    return Ok(Some(outcome));
                }
                Some(outcome)
            }
            None => None,
        };

        self.store
            .update_pending_state(self.account, ack.op_id, PendingOpState::Accepted, None)?;

        Ok(applied)
    }

    /// 按 outbox 中的原始请求体删除被拒绝操作的乐观投影。
    ///
    /// 载荷里的 `id` 是 [`EntityId`]，但 [`AgendaItem`] 的 serde 形状序列化成裸 UUID，
    /// 日志与协议示例则使用带 `ent_` 前缀的文本，两种表示都接受。找不到 outbox 记录、
    /// 载荷缺少 `id` 或 ID 无法解析时只记录 warn：ACK 可能被重放，不能因此报错或 panic。
    ///
    /// **等价校验**：只有本地投影与 outbox 载荷里的条目**逐字段相同**才删除。
    /// 仅比较 `id` 不够——其它设备的权威事件可能已经覆盖了同一条目（例如同一实体的
    /// 改期成功而本条创建被拒），按 id 删除会抹掉已确认的权威数据，且 cursor 已经越过
    /// 该序号，之后不会再补发。
    fn discard_optimistic_item(&mut self, op_id: OpId) -> Result<(), ClientError> {
        let Some(op) = self.store.pending_op(self.account, op_id)? else {
            warn!(op = %op_id, "ACK 找不到对应的 outbox 记录，跳过乐观投影撤销");
            return Ok(());
        };
        let Ok(optimistic) = serde_json::from_value::<AgendaItem>(op.payload.clone()) else {
            warn!(
                op = %op_id,
                "被拒绝写操作的载荷不是合法日程条目，保留本地投影等待用户处理"
            );
            return Ok(());
        };
        let Some(current) = self.store.get_agenda_item(self.account, optimistic.id)? else {
            // 已经撤过，或从未写入：重放 ACK 的常见情形。
            debug!(op = %op_id, "本地没有对应日程投影，无需撤销");
            return Ok(());
        };
        if current != optimistic {
            warn!(
                op = %op_id,
                item = %optimistic.id,
                "本地日程投影已被后续权威结果覆盖，跳过撤销"
            );
            return Ok(());
        }
        let removed = self.store.delete_agenda_item(self.account, optimistic.id)?;
        debug!(
            account = %self.account,
            op = %op_id,
            item = %optimistic.id,
            removed,
            "已撤销被拒绝操作的乐观投影"
        );
        Ok(())
    }

    /// 仍需发送的写操作，按入队顺序排列。
    ///
    /// # Errors
    ///
    /// 存储不可用时返回 [`ClientError::Storage`]。
    pub fn pending(&self) -> Result<Vec<PendingOp>, ClientError> {
        Ok(self.store.pending_ops(self.account)?)
    }

    #[must_use]
    pub fn store(&self) -> &S {
        &self.store
    }

    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }
}

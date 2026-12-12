//! 会话消息写路径：本地乐观写入 + outbox 入队 + 权威事件应用（规范 3.4 / 4.4）。
//!
//! 与日程、番茄钟同源，但消息有两点本质差异：
//!
//! 1. **没有文档 revision**。`message.created` 是“追加一条事实”，不覆盖任何已有文档，
//!    因此不存在乐观并发控制，outbox 的 `expected_revision` 固定为 `None`；服务端只会
//!    校验 `conv:<id>` 的归属（未登记 / 非所有者一律 `AccountMismatch`）。
//! 2. **没有可回滚的“上一份快照”**。乐观写入时 [`MessageView::seq`] 写 `0`，服务端接受后
//!    由权威事件用真实 `seq`（从 1 开始）覆盖**同一个 `message_id`**。因此
//!    `seq == 0` 是“这条消息只存在于本机、尚未确认”的唯一标记，也是拒绝回执能否删除
//!    它的判据。
//!
//! 为什么被拒绝的消息必须删掉：服务端明确表示从未提交这条写入。继续展示它就是一条永远
//! 不会出现在任何其它设备上的幽灵消息——用户以为消息已经发出去了，对方却什么都没收到，
//! 而且重连也不会自愈（服务端没有这条事件可补发）。撤销是唯一诚实的结果。
//!
//! # 为什么“删除”是一次哨兵覆盖写
//!
//! [`MessageRepository`] 只提供覆盖写（消息一旦落库就是不可变的成品），没有删除接口。
//! 本层用“把同一 `message_id` 的行覆盖成哨兵 `seq`”表达删除：
//!
//! - 事件序号来自数据库的 `i64` 列，永远达不到 `DISCARDED_SEQ`，哨兵与任何真实序号
//!   都不会碰撞；
//! - 覆盖写走 [`MessageRepository::append_message`]——trait 里唯一的写入口，不引入新的
//!   存储契约，也不需要改动其它 crate；
//! - 读取侧（[`ConversationService::messages`]）过滤掉哨兵行，因此重启、换设备、重新
//!   打开会话都看不到它；
//! - 若服务端最终真的产出了同一 `message_id` 的权威事件（例如拒绝回执是误判），事件以
//!   真实 `seq` 覆盖同一行，消息自动恢复——最坏情况只是暂时隐藏，而不是永久丢数据。

use rein_domain::ids::{AccountId, ConversationId, DeviceId, MessageId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{Ack, AckStatus, EventEnvelope};
use rein_storage::repo::{
    ApplyOutcome, ConversationRepository, EventStore, MessageRepository, MessageRole, MessageView,
    OutboxStore, PendingOp, PendingOpState,
};
use tracing::{debug, warn};

use crate::error::ClientError;

/// 发送用户消息时 outbox 记录（也是服务端事件）使用的种类。
///
/// 与 [`crate::KIND_TIMER_CHANGED`] 同理：协议目前没有把“命令种类”与“事件种类”建模成
/// 两个独立类型，而本地 `apply_event` 按事件种类分发投影。若这里写 `message.send`
/// 之类的命令名，服务端回放的 `message.created` 就无法与本地写路径共用同一条白名单。
pub const KIND_MESSAGE_CREATED: &str = "message.created";

/// 单条消息正文的字符数上限。
///
/// 用 `chars().count()` 而不是字节数：中文、emoji 与拉丁字母的“观感长度”相近但字节数
/// 差好几倍，按字节拒绝会让中文用户莫名撞上限。上限放在应用服务层而不是 UI，是为了让
/// 所有端（桌面、Web、移动）共用同一条规则，否则同一句话在不同端会有不同合法性。
pub const MAX_MESSAGE_CHARS: usize = 8_000;

/// 本地未确认标记：乐观写入的消息用这个 `seq`，真实事件序号从 1 开始。
const UNCONFIRMED_SEQ: u64 = 0;

/// 本地撤销标记：写进 `messages.seq` 的哨兵值。
///
/// 取 `i64::MAX` 是因为 SQLite 的 `messages.seq` 是 `i64` 列（超出范围的 `u64` 会被
/// 存储层拒绝），而事件序号永远不可能增长到这个量级。选择“最大可达值”而不是 `0`
/// 或某个小数字，是为了让它与乐观消息（`0`）和任何真实序号都不可混淆。
const DISCARDED_SEQ: u64 = i64::MAX as u64;

/// 一次发送用户消息的结果。
///
/// `message.seq == 0` 表示本地乐观数据，**不是**服务端确认过的序号；服务端接受后由权威
/// 事件以真实 `seq` 覆盖同一个 `message_id`。`op` 是 outbox 中的同一条记录，可原样重发。
#[derive(Debug, Clone)]
pub struct MessageChange {
    /// 本地乐观写入的消息（`seq` 恒为 `0`）。
    pub message: MessageView,
    /// 与乐观写入配对的 outbox 记录。
    pub op: PendingOp,
}

/// 会话消息应用服务。
///
/// 一个实例固定绑定一个账号 + 一台设备：账号来自已认证会话，禁止从 UI 参数临时切换；
/// 设备只用于日志与诊断（消息载荷不带 `actor_device_id`，服务端从命令上下文填入）。
///
/// 事件应用方法（[`ConversationService::apply_authoritative`] /
/// [`ConversationService::acknowledge`]）额外要求 `S: EventStore`：权威事件必须在同一
/// 事务内写业务数据、`applied_ops` 与 cursor（规范 3.4），没有事件存储能力的替身不该
/// 提供该能力。发送路径只依赖 [`ConversationRepository`] + [`MessageRepository`] +
/// [`OutboxStore`]。
#[derive(Debug)]
pub struct ConversationService<S> {
    store: S,
    account: AccountId,
    device: DeviceId,
}

impl<S> ConversationService<S> {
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

    /// 本端设备标识（仅用于日志与诊断）。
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

impl<S> ConversationService<S>
where
    S: ConversationRepository + MessageRepository + OutboxStore,
{
    /// 发送一条用户消息：本地乐观写入 + outbox 入队。
    ///
    /// 写入顺序：
    ///
    /// 1. 校验正文（去空白后非空、字符数不超过 [`MAX_MESSAGE_CHARS`]），失败不落任何数据；
    /// 2. 生成新的 [`MessageId`]，以 `seq = 0`（本地未确认）写入消息投影——用户立刻能看到
    ///    自己的消息，而不是等一次网络往返；
    /// 3. 生成的 outbox 记录固定住 `message_id` / `conversation_id` / `role` / `text` /
    ///    `created_at`：同一 `op_id` 必须对应同一请求体，重发时不再重新生成（规范 4.4）。
    ///
    /// 两个 trait 没有“消息 + outbox 同事务”的合并入口（存储层只给日程与番茄钟提供了
    /// 原子写），因此这里退一步保证**最坏结果可恢复**：入队失败时立刻把乐观消息覆盖成
    /// 撤销标记，避免留下“看得见但永远不会发送”的幽灵消息。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Protocol`]：正文为空或超过字符上限；
    /// - [`ClientError::Storage`]：本地消息写入或 outbox 入队失败。
    pub fn send_message(
        &mut self,
        conversation_id: ConversationId,
        text: &str,
        now: Timestamp,
    ) -> Result<MessageChange, ClientError> {
        if text.trim().is_empty() {
            return Err(ClientError::Protocol("消息不能为空"));
        }
        // 正文按原样保存（不改写用户输入），因此长度也按原样统计。
        if text.chars().count() > MAX_MESSAGE_CHARS {
            return Err(ClientError::Protocol("消息超过 8000 字符上限"));
        }

        let message = MessageView {
            message_id: MessageId::new(),
            conversation_id,
            role: MessageRole::User,
            text: text.to_owned(),
            created_at: now,
            // 本地未确认标记：权威事件会用真实 seq 覆盖同一个 message_id。
            seq: UNCONFIRMED_SEQ,
        };

        let op = PendingOp {
            account_id: self.account,
            // 每条消息一个新 OpId：消息不可合并，重发按原 op_id 由服务端幂等去重。
            op_id: OpId::new(),
            stream_id: StreamId::conversation(conversation_id),
            kind: KIND_MESSAGE_CREATED.to_owned(),
            // 消息不看文档 revision：追加事实不存在“基于哪个版本”的语义。
            expected_revision: None,
            correlation_id: None,
            payload: serde_json::json!({
                "message_id": message.message_id.to_string(),
                "conversation_id": conversation_id.to_string(),
                "role": message.role.as_str(),
                "text": message.text.as_str(),
                "created_at": now.as_millis(),
            }),
            state: PendingOpState::Pending,
            created_at: now,
            retry_count: 0,
            last_error: None,
        };

        // 消息行与 outbox 记录必须同一个事务：分两步写时，进程若恰好死在两次写入之间，
        // 会留下一条永远发不出去、也不会被权威事件覆盖的本地消息（用户看见却说未同步）。
        self.store
            .append_message_with_pending(self.account, &message, &op)?;

        debug!(
            account = %self.account,
            device = %self.device,
            conversation = %conversation_id,
            message = %message.message_id,
            op = %op.op_id,
            chars = message.text.chars().count(),
            "消息已乐观写入并进入待同步队列"
        );
        Ok(MessageChange { message, op })
    }

    /// 分页读取本地消息（按事件 `seq` 升序）。
    ///
    /// 只返回 `seq > after_seq_exclusive` 的行，并过滤掉被拒绝命令留下撤销标记的行。
    /// `limit` 的宽松处理（`0` 返回空、超上限截断）由存储层负责；因为过滤发生在读取之后，
    /// 一页里若含撤销标记，返回条数可能少于 `limit`——调用方应以最后一条真实消息的
    /// `seq` 继续翻页，而不是把“不满一页”当成“没有更多”。
    ///
    /// **首页会追加本地未确认消息**：乐观消息的 `seq = 0`，而存储层的分页条件是严格的
    /// `seq > after_seq_exclusive`，任何 `after`（包括 `0`）都取不到它。若不补这一步，
    /// 用户刚发出的消息会在下一次读列表时凭空消失，直到 ACK 回来才出现。因此
    /// `after_seq_exclusive == 0`（首次加载）时，本方法额外从 outbox 载荷中找出仍在
    /// 发送中的消息、按入队顺序追加在已确认历史之后；这是唯一能凭 trait 接口定位
    /// `seq = 0` 行的地方。翻页（`after > 0`）不重复追加，因此同一条消息不会被翻两次。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地库不可用或消息行损坏。
    pub fn messages(
        &self,
        conversation_id: ConversationId,
        after_seq_exclusive: u64,
        limit: usize,
    ) -> Result<Vec<MessageView>, ClientError> {
        let mut rows =
            self.store
                .list_messages(self.account, conversation_id, after_seq_exclusive, limit)?;
        rows.retain(|row| !is_discarded(row));
        if after_seq_exclusive == 0 {
            // 未确认消息排在已确认历史之后：它们在时间上是最后发出的，但还没有权威 seq。
            rows.extend(self.unconfirmed_messages(conversation_id, limit)?);
        }
        Ok(rows)
    }

    /// 找出该会话里仍未被确认的本地消息（`seq == 0`）。
    ///
    /// `MessageRepository` 没有“按 seq 等于某个值”的查询，而分页条件是严格大于 `after`，
    /// 因此永远拿不到 `seq = 0` 的行（见 [`ConversationService::messages`] 的说明）。
    /// 唯一可用的索引是 outbox：一条消息仍未被确认，当且仅当它的原始请求体还在待发/待
    /// ACK 队列里。撤销标记（哨兵 `seq`）与已被权威事件覆盖的行都会被排除，因此本方法
    /// 不会把“已删除”或“已确认”的消息重新带出来。
    ///
    /// 已知边界：若服务端返回不带内嵌事件的 `Accepted`（协议要求必须内嵌），outbox 记录
    /// 会被标成已接受、消息仍停在 `seq = 0`，在下一条权威事件覆盖它之前读不到。这属于
    /// 服务端违约，客户端无法凭现有 trait 弥补（没有“按 seq 等于”的查询）；不另造状态。
    fn unconfirmed_messages(
        &self,
        conversation_id: ConversationId,
        limit: usize,
    ) -> Result<Vec<MessageView>, ClientError> {
        // `limit == 0` 表示“只探测有没有新消息”，不应额外带上本地未确认行。
        if limit == 0 {
            return Ok(Vec::new());
        }
        // 一条走索引的查询，取代「全量扫描 outbox + 每条一次 `get_message`」。
        // 旧实现每次进入会话首页都要把所有 pending 载荷反序列化一遍，再逐条点查；
        // 离线积压 100 条消息时就是 100 次额外查询——而离线恰是最需要流畅的场景。
        //
        // 撤销标记用的是哨兵 seq（`i64::MAX`）而不是 0，因此这里天然不会带出已删除消息。
        Ok(self
            .store
            .list_unconfirmed(self.account, conversation_id, limit)?)
    }

    /// 仍需发送的写操作（包含已发送待 ACK 的），按入队顺序排列。
    ///
    /// # Errors
    ///
    /// [`ClientError::Storage`]：本地库不可用。
    pub fn pending(&self) -> Result<Vec<PendingOp>, ClientError> {
        Ok(self.store.pending_ops(self.account)?)
    }
}

impl<S> ConversationService<S>
where
    S: ConversationRepository + MessageRepository + OutboxStore + EventStore,
{
    /// 应用服务端权威事件。
    ///
    /// 顺序：账号校验 → 协议版本/结构校验 → [`EventStore::apply_event`]。账号不一致时
    /// 直接拒绝且**不写库**（防串号）：同一份本地库里可能存在多个账号的数据，把别人的
    /// 事件应用进来会让会话历史永久混入不属于本账号的消息。
    ///
    /// 具体投影校验（`conv:` 流与载荷 `conversation_id` 是否一致、`role` 是否认识、`seq`
    /// 是否连续）由存储层在同一事务内完成；失败时事务回滚、cursor 不前进。
    ///
    /// # Errors
    ///
    /// - [`ClientError::AccountMismatch`]：事件账号不是本端会话账号（未写库）；
    /// - [`ClientError::Protocol`]：协议版本不支持或信封结构非法（如 `seq == 0`）；
    /// - [`ClientError::Storage`]：应用失败（事务回滚，cursor 不前进）。
    pub fn apply_authoritative(
        &mut self,
        envelope: &EventEnvelope,
    ) -> Result<ApplyOutcome, ClientError> {
        if envelope.account_id != self.account {
            return Err(ClientError::AccountMismatch {
                expected: self.account,
                got: envelope.account_id,
            });
        }
        // 老客户端不得“尽力解析”新主版本（规范 4.2）；`seq == 0` 表示服务端尚未分配
        // 序号，落库会让 cursor 语义失效。
        rein_protocol::ensure_supported(envelope.v)
            .map_err(|_| ClientError::Protocol("协议版本不支持"))?;
        envelope
            .validate()
            .map_err(|_| ClientError::Protocol("事件 seq 必须从 1 开始"))?;

        let outcome = self.store.apply_event(envelope)?;
        match outcome {
            ApplyOutcome::Applied { cursor } => debug!(
                stream = %envelope.stream_id,
                seq = envelope.seq,
                cursor,
                "会话消息权威事件已应用"
            ),
            ApplyOutcome::Duplicate { cursor } => debug!(
                stream = %envelope.stream_id,
                seq = envelope.seq,
                cursor,
                "会话消息权威事件重复投递，已按去重确认"
            ),
            // cursor 停在空洞之前：调用方应请求补发 [cursor+1, latest]，不得跳过空洞。
            ApplyOutcome::Gap { cursor, got } => warn!(
                stream = %envelope.stream_id,
                cursor,
                got,
                "会话消息事件序号有空洞，cursor 不前进：先请求补发或快照"
            ),
        }
        Ok(outcome)
    }

    /// 处理消息回执：`Rejected` 先撤销乐观消息，`Accepted`/`Duplicate` 先应用内嵌事件。
    ///
    /// 顺序固定（规范 3.4 / 4.4）：
    ///
    /// 1. `Rejected` **先于** apply 处理：服务端从未提交该命令，回执里不应携带内嵌事件。
    ///    若仍然带了，只 `warn!` 并忽略，不调用 [`ConversationService::apply_authoritative`]、
    ///    不推进 cursor。若照搬 `Accepted` 的顺序先应用再撤销，就会出现“cursor 已越过该
    ///    seq、权威消息刚写进本地，随后又被当成乐观数据删掉”的永久空洞——扇出不会补发
    ///    已越过的 seq，用户从此既看不到这条消息，也没有任何补发来源。
    /// 2. `Accepted` / `Duplicate`（幂等命中）先走
    ///    [`ConversationService::apply_authoritative`]。返回 [`ApplyOutcome::Gap`] 时本地
    ///    缺少更早的事件，把 pending 标成 `Accepted` 会让发送者误以为已追平，因此直接返回
    ///    `Gap`，不推进状态。
    /// 3. 两者都表示服务端已提交，把 pending 标成 `Accepted`；`Duplicate` 是 ACK 重放或
    ///    服务端幂等命中，状态推进本身幂等。
    ///
    /// 撤销乐观消息不触碰 cursor：删除本地行不是权威事件，cursor 只能由
    /// [`ConversationService::apply_authoritative`] 按 seq 推进（规范 3.4 / 4.5）。
    ///
    /// 返回 `Some(outcome)` 表示 ACK 带了权威事件并已交给序号应用逻辑；`None` 表示该
    /// ACK 只确认状态（或为 `Rejected`，其内嵌事件被忽略）。
    ///
    /// # Errors
    ///
    /// - [`ClientError::Storage`]：更新 outbox、撤销乐观消息或应用事件失败；
    /// - [`ClientError::AccountMismatch`]：内嵌事件账号与本端会话不一致；
    /// - [`ClientError::Protocol`]：内嵌事件版本不支持或结构非法。
    pub fn acknowledge(&mut self, ack: &Ack) -> Result<Option<ApplyOutcome>, ClientError> {
        if ack.status == AckStatus::Rejected {
            if ack.event.is_some() {
                // 拒绝回执不应携带事件：携带说明服务端实现异常。事件在这里不可信（它可能
                // 描述一条服务端声称“从未提交”的写入），更不能因为回执而丢掉本地状态。
                warn!(
                    op = %ack.op_id,
                    "拒绝回执携带了内嵌事件：拒绝回执不应携带事件，携带说明服务端实现异常；忽略该事件且不推进 cursor"
                );
            }
            // 服务端没有提交这条命令：先撤掉本地乐观消息，再标记状态。两步都不碰 cursor。
            self.discard_optimistic_message(ack.op_id)?;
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
                "消息发送被拒绝，已撤销本地乐观消息，需要用户干预"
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
                        stream = %envelope.stream_id,
                        cursor,
                        got,
                        "ACK 内嵌消息事件序号有空洞，暂不推进 outbox 状态"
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

    /// 按 outbox 中的原始请求体撤销被拒绝操作的乐观消息。
    ///
    /// **等价校验**：只有本地消息的 `role` / `text` / `created_at` 与载荷完全一致，且
    /// `seq` 仍是 [`UNCONFIRMED_SEQ`]，才把它标记为已撤销。只看 `message_id` 是不够的：
    /// 同一 `message_id` 可能已经被另一台设备的权威事件覆盖（`seq` 变成真实序号，内容也
    /// 可能被服务端规范化），此时删除会抹掉**已确认**的消息，而 cursor 已越过该 seq、
    /// 扇出不会再补发——客户端会永久少一条服务端历史里存在的消息。`seq == 0` 是“仍是
    /// 本机未确认”的唯一判据，其余字段相等则排除“同 id 但内容已被改写”的情况。
    ///
    /// 幂等保护：找不到 outbox 记录、载荷无法解析、本地无消息时只记录 `warn!` / `debug!`
    /// 后返回 `Ok`，不报错也不 panic（ACK 可能被重复投递）。
    fn discard_optimistic_message(&mut self, op_id: OpId) -> Result<(), ClientError> {
        let Some(op) = self.store.pending_op(self.account, op_id)? else {
            warn!(op = %op_id, "ACK 找不到对应的 outbox 记录，跳过乐观消息撤销");
            return Ok(());
        };
        let Some(payload) = parse_message_payload(&op.payload) else {
            warn!(
                op = %op_id,
                "被拒绝消息的载荷无法解析，保留本地消息等待用户处理"
            );
            return Ok(());
        };
        let Some(current) =
            self.store
                .get_message(self.account, payload.conversation_id, payload.message_id)?
        else {
            // 已经撤过，或从未写入：重放 ACK 的常见情形。
            debug!(op = %op_id, "本地没有对应消息，无需撤销");
            return Ok(());
        };
        if current.seq != UNCONFIRMED_SEQ
            || current.role != payload.role
            || current.text != payload.text
            || current.created_at != payload.created_at
        {
            warn!(
                op = %op_id,
                message = %current.message_id,
                seq = current.seq,
                "本地消息已不是该命令的乐观结果（可能已被权威事件覆盖），跳过撤销"
            );
            return Ok(());
        }
        self.store
            .append_message(self.account, &discarded_view(&current))?;
        debug!(
            account = %self.account,
            op = %op_id,
            message = %current.message_id,
            "已撤销被拒绝命令的乐观消息"
        );
        Ok(())
    }
}

/// 从 outbox 载荷还原一条消息的身份与内容。
///
/// 载荷是线上形状，ID 带 `msg_` / `conv_` 前缀，因此用 [`MessageId::parse`] /
/// [`ConversationId::parse`] 而不是 serde（`MessageId` 的 serde 表示是裸 UUID，
/// 与线上载荷不一致）。两条路径都用它：拒绝回执靠它做撤销前的等价校验，读取首页靠它
/// 定位仍在发送中的 `seq = 0` 消息。任一字段缺失或非法都返回 `None`，由调用方按
/// “无法解析、不做任何猜测”处理。
fn parse_message_payload(payload: &serde_json::Value) -> Option<MessagePayload> {
    let raw_message_id = payload
        .get("message_id")
        .and_then(serde_json::Value::as_str)?;
    let raw_conversation = payload
        .get("conversation_id")
        .and_then(serde_json::Value::as_str)?;
    let raw_role = payload.get("role").and_then(serde_json::Value::as_str)?;
    let text = payload.get("text").and_then(serde_json::Value::as_str)?;
    let created_at = payload
        .get("created_at")
        .and_then(serde_json::Value::as_i64)?;
    Some(MessagePayload {
        message_id: MessageId::parse(raw_message_id).ok()?,
        conversation_id: ConversationId::parse(raw_conversation).ok()?,
        role: MessageRole::parse(raw_role).ok()?,
        text: text.to_owned(),
        created_at: Timestamp::from_millis(created_at),
    })
}

/// 消息 outbox 载荷的内容（只保留本地判定需要的字段）。
struct MessagePayload {
    message_id: MessageId,
    conversation_id: ConversationId,
    role: MessageRole,
    text: String,
    created_at: Timestamp,
}

/// 把一条本地消息覆盖成撤销标记。
///
/// 保留原内容、只把 `seq` 换成哨兵：万一需要排查“这条被拒绝的消息原本是什么”，库里还
/// 留有原文；读取侧靠哨兵过滤，不会把它当成正常消息展示。保留原内容也让重复的拒绝回执
/// 天然幂等——第二次看到的 `seq` 已不是 `0`，等价校验会直接跳过。
fn discarded_view(message: &MessageView) -> MessageView {
    MessageView {
        message_id: message.message_id,
        conversation_id: message.conversation_id,
        role: message.role,
        text: message.text.clone(),
        created_at: message.created_at,
        seq: DISCARDED_SEQ,
    }
}

/// 该行是否是本地撤销标记（不可见消息）。
fn is_discarded(message: &MessageView) -> bool {
    message.seq == DISCARDED_SEQ
}

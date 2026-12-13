//! AI Run 的服务端发布路径：Worker 产出 → 定序 → 权威事件（规范 4.7）。
//!
//! Worker 只产出 [`rein_agent_core::WorkerSignal`] 这样的“候选信号”，真正的
//! `run:*` 流事件必须由服务端**定序后**写入事件表并进 outbox 扇出。本模块就是这条
//! 落地路径：它把一次 Worker 信号变成一条带 `seq` 的权威事件。
//!
//! ```text
//! WorkerSignal::Delta        → run.delta       （追加语义）
//! RunWorker::snapshot()      → run.snapshot    （完整文本，替换语义）
//! WorkerSignal::Completed    → run.completed
//! WorkerSignal::Interrupted  → run.interrupted （保留已生成文本）
//! 领取 Run                   → run.started
//! ```
//!
//! # 为什么不走 `CommandPolicy`
//!
//! [`crate::command::CommandService`] 的路径要过三道客户端向的关卡：同一 `op_id` 的
//! 幂等记录、`expected_revision` 乐观并发、[`crate::policy::CommandPolicy`] 白名单。
//! 这三件事的语义都是“**客户端**发起了一次写，服务端决定是否接受”：
//!
//! - `run.*` 事件不是客户端发起的，没有 `op_id` 可去重（Worker 每条信号本来只产生一次，
//!   重复投递由 `(account_id, stream_id, seq)` 唯一约束兜住）；
//! - Worker 写的是**追加式**事件流，不存在“文档 revision 被并发覆盖”的问题，套上
//!   revision 校验只会让同一 Run 的第二个 delta 被假冲突拒绝；
//! - `CommandPolicy` 的存在理由是拒绝“客户端可以任意伪造 kind 落库、让所有设备
//!   cursor 永久卡死”。Run 事件的种类由本模块**硬编码**，调用方无法指定，白名单在
//!   这里没有可防御的攻击面。
//!
//! 相反，若让 Run 事件走 `CommandService`，它会被写进 `idempotent_ops`：同一 Worker
//! 对同一个 `op_id` 发第二条 delta 会被当成“重放”返回第一条的结果，文本直接丢掉。
//! 因此这里只复用**定序 + 落库 + 入队**这三个原语，不复用策略与幂等。
//!
//! # 账号来源
//!
//! 事件账号一律取调用方传入的 `account`（由调用方从**已认证的 Run 记录**取），
//! 不从 payload 读。payload 里的 `account_id` 只用于本地投影的防御性校验。

use rein_domain::ids::{AccountId, ConversationId, MessageId, RunId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::{
    MESSAGE_COMMITTED, MESSAGE_CREATED, RUN_COMPLETED, RUN_DELTA, RUN_INTERRUPTED, RUN_SNAPSHOT,
    RUN_STARTED, STEP_COMPLETED, STEP_STARTED,
};
use rein_protocol::{EventEnvelope, EventKind, PROTOCOL_VERSION, ProtocolError};
use serde_json::json;

use crate::error::ServerError;
use crate::ports::CommandPorts;

/// 中断原因的最大长度（字符数）。
///
/// 原因来自模型供应商或 Worker 的错误文本，可能带上整段 HTTP 响应体。事件是永久
/// 日志：超长原因会被扇出到每台设备、进 outbox、进客户端投影。这里**截断而不是报错**
/// ——拒绝一条中断事件会让 Run 永远停在 `running`，比丢掉原因尾部危险得多。
pub const MAX_REASON_CHARS: usize = 200;

/// AI Run 的服务端发布器。
///
/// 只依赖 [`CommandPorts`] 的三个子端口（`Sequencer` / `EventSink` / `OutboxQueue`），
/// 但它要求完整的 `CommandPorts` 约束，以便与 `CommandService` 共用同一个后端实例。
#[derive(Debug)]
pub struct RunPublisher<P: CommandPorts> {
    ports: P,
}

impl<P: CommandPorts> RunPublisher<P> {
    /// 用一组端口构造发布器。
    #[must_use]
    pub fn new(ports: P) -> Self {
        Self { ports }
    }

    /// 只读访问端口，便于观测（事件数、outbox 积压）或回读已发布事件。
    #[must_use]
    pub fn ports(&self) -> &P {
        &self.ports
    }

    /// 取回端口，用于关闭发布器或继续执行其它写路径。
    #[must_use]
    pub fn into_ports(self) -> P {
        self.ports
    }

    /// 发布 `run.started`：Worker 领取 Run 并进入 `running`。
    ///
    /// 不携带文本：文本只由 delta/snapshot 累积，让 started 也带文本会造成
    /// “同一段文本被两条事件各写一次”的重复。
    ///
    /// # Errors
    ///
    /// 定序、事件落库或 outbox 入队失败时返回 [`ServerError`]。
    pub fn start(
        &mut self,
        account: AccountId,
        run_id: RunId,
        conversation_id: ConversationId,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        let payload = json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "status": "running",
        });
        self.emit(account, run_id, RUN_STARTED, now, payload)
    }

    /// 发布 `run.delta`：**追加**一段增量文本。
    ///
    /// 空 `text` 直接返回 [`ServerError::Protocol`]，不产生事件：空 delta 会在客户端
    /// 制造无意义的帧与索引，并白白消耗该流的 `seq`（`DeltaCoalescer` 与
    /// `RunWorker::step` 同样丢弃空串）。这里选择**报错**而不是静默跳过：静默跳过
    /// 会让调用方拿不到 seq 却以为已经发布，后续按 seq 对账时出现无法解释的缺口。
    ///
    /// # Errors
    ///
    /// `text` 为空时返回协议错误；定序、落库或入队失败时返回 [`ServerError`]。
    pub fn delta(
        &mut self,
        account: AccountId,
        run_id: RunId,
        conversation_id: ConversationId,
        text: &str,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        if text.is_empty() {
            return Err(ServerError::Protocol(ProtocolError::MalformedPayload(
                "空 delta 不得产生 run.delta 事件".to_owned(),
            )));
        }
        let payload = json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "text": text,
        });
        self.emit(account, run_id, RUN_DELTA, now, payload)
    }

    /// 发布 `run.snapshot`：用**完整文本**替换客户端已合并的增量。
    ///
    /// 用途是合帧压缩、上下文重建与 B 端重同步：客户端把已追加的 delta 整体换成这一份，
    /// 因此文本必须是“到目前为止的全部内容”，不能是增量。
    ///
    /// # Errors
    ///
    /// 定序、落库或入队失败时返回 [`ServerError`]。
    pub fn snapshot(
        &mut self,
        account: AccountId,
        run_id: RunId,
        conversation_id: ConversationId,
        text: &str,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        let payload = json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "text": text,
        });
        self.emit(account, run_id, RUN_SNAPSHOT, now, payload)
    }

    /// 发布 `run.completed`：终态封存。
    ///
    /// `final_text` 为 `None` 时载荷文本为空，客户端投影会**保留**已累积文本：终态事件
    /// 不是“正文”，重发全文会让长回答在每条流上多传一倍字节。传 `Some` 只在调用方
    /// 确实持有权威全文（例如 Worker 的累积结果）时使用。
    ///
    /// # Errors
    ///
    /// 定序、落库或入队失败时返回 [`ServerError`]。
    pub fn completed(
        &mut self,
        account: AccountId,
        run_id: RunId,
        conversation_id: ConversationId,
        final_text: Option<&str>,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        let payload = json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "text": final_text.unwrap_or_default(),
        });
        self.emit(account, run_id, RUN_COMPLETED, now, payload)
    }

    /// 发布 `run.interrupted`：终态封存，**保留**已生成文本。
    ///
    /// 载荷不带 `text`：中断前的正文已经通过 delta 投影到客户端，副本只会让“哪份是
    /// 权威全文”变得含糊。原因超过 [`MAX_REASON_CHARS`] 时截断（见该常量）。
    ///
    /// # Errors
    ///
    /// 定序、落库或入队失败时返回 [`ServerError`]。
    pub fn interrupted(
        &mut self,
        account: AccountId,
        run_id: RunId,
        conversation_id: ConversationId,
        reason: &str,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        let payload = json!({
            "run_id": run_id.to_string(),
            "conversation_id": conversation_id.to_string(),
            "text": "",
            "reason": truncate_reason(reason),
        });
        self.emit(account, run_id, RUN_INTERRUPTED, now, payload)
    }

    /// 定序 → 落库 → 入队，返回分配的 `seq`。
    ///
    /// 顺序与 [`crate::command::CommandService::submit`] 的第 5–6 步一致：先分配 seq
    /// 再写事件，事件写入成功后入队。真实 PostgreSQL 适配层必须把这两步放进**同一
    /// 事务**——事件已提交而 outbox 没入队，在线客户端会收不到；反过来则会投递一条
    /// 不存在的事件。内存替身无法模拟崩溃窗口，语义由存储适配层负责（规范 4.4）。
    fn emit(
        &mut self,
        account: AccountId,
        run_id: RunId,
        kind: &str,
        now: Timestamp,
        payload: serde_json::Value,
    ) -> Result<u64, ServerError> {
        // 流由 run_id 唯一决定：不接受调用方传入流，避免事件被投到别的 Run 上。
        let stream_id = StreamId::run(run_id);
        let event_kind = EventKind::parse(kind)?;
        let seq = self.ports.next_seq(account, &stream_id)?;
        let event = EventEnvelope {
            v: PROTOCOL_VERSION,
            account_id: account,
            channel: stream_id.clone(),
            stream_id,
            seq,
            kind: event_kind,
            // Worker 生成的事件没有客户端 op_id，也没有来源设备：这两列是“哪个客户端的
            // 哪次写操作”的追踪字段，伪造一个只会在排查时误导。
            op_id: None,
            actor_device_id: None,
            causation_id: None,
            // correlation_id 用来把日志、事件与 Run 串起来（规范 4.2 的用途之一）。
            correlation_id: Some(run_id.to_string()),
            server_ts: now,
            payload,
        };
        self.ports.append(&event)?;
        self.ports.enqueue(&event)?;
        Ok(seq)
    }

    /// 一步开始：模型决定调用某个工具。
    ///
    /// `title` 是给人看的一句话（"查看今天的日程"），`tool` 是技术标识。
    /// 两者都进事件：界面显示 `title`，排障看 `tool`。
    pub fn step_started(
        &mut self,
        account: AccountId,
        run_id: RunId,
        title: &str,
        tool: &str,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        self.emit(
            account,
            run_id,
            STEP_STARTED,
            now,
            json!({ "title": title, "tool": tool }),
        )
    }

    /// 一步结束。`ok=false` 时 `error` 必须给出可读原因。
    pub fn step_completed(
        &mut self,
        account: AccountId,
        run_id: RunId,
        tool: &str,
        ok: bool,
        summary: &str,
        now: Timestamp,
    ) -> Result<u64, ServerError> {
        self.emit(
            account,
            run_id,
            STEP_COMPLETED,
            now,
            json!({ "tool": tool, "ok": ok, "summary": summary }),
        )
    }

    /// 把一条消息写进会话流：`message.created` + `message.committed`。
    ///
    /// # 为什么是两条事件
    ///
    /// 消息行必须带 `seq` 才能进分页与"未确认消息"语义，这件事只能由 `message.created`
    /// 完成；而结构化内容（`parts`/`state`/`run_id`）要等一轮生成结束才齐，属于
    /// `message.committed`。拆成两条的好处是：**第二条失败时，第一条仍然是一条可用
    /// 的消息**（客户端会用正文合成单段 `Text`），而不是整段回复消失。
    ///
    /// # 与 `run:*` 的相同点
    ///
    /// 都不走 `CommandPolicy`、没有 `op_id` 幂等：这是"服务端生成的事实"，不是客户端
    /// 的一次写操作。
    ///
    /// # 没有幂等保护的后果
    ///
    /// 本方法必须由后台任务**单次**调用。若将来加入 Run 重试，必须先把"这条 Run 是否
    /// 已经写过 assistant 消息"落库再判重，否则会写出两条一模一样的回复。
    ///
    /// # Errors
    ///
    /// 定序、落库或入队任一步失败时返回 [`ServerError`]；已写入的第一条不会回滚——
    /// 这正是"两条事件"的取舍：宁可多一条只有正文的消息，也不要丢整段回复。
    // 两条事件共用同一组字段（会话、消息、角色、正文、Run），拆成结构体只会在调用方
    // 多一层解包、并把「同一份内容写两次」这件事藏起来；保留平铺参数。
    #[allow(clippy::too_many_arguments)]
    pub fn commit_message(
        &mut self,
        account: AccountId,
        conversation: ConversationId,
        message_id: MessageId,
        role: &str,
        text: &str,
        parts: &serde_json::Value,
        run_id: Option<RunId>,
        now: Timestamp,
    ) -> Result<(u64, u64), ServerError> {
        let stream_id = StreamId::conversation(conversation);
        let correlation = run_id.map(|id| id.to_string());

        let created_seq = self.ports.next_seq(account, &stream_id)?;
        let created = EventEnvelope {
            v: PROTOCOL_VERSION,
            account_id: account,
            channel: stream_id.clone(),
            stream_id: stream_id.clone(),
            seq: created_seq,
            kind: EventKind::parse(MESSAGE_CREATED)?,
            op_id: None,
            actor_device_id: None,
            causation_id: None,
            correlation_id: correlation.clone(),
            server_ts: now,
            payload: json!({
                "message_id": message_id.to_string(),
                "conversation_id": conversation.to_string(),
                "role": role,
                "text": text,
                "created_at": now.as_millis(),
            }),
        };
        self.ports.append(&created)?;
        self.ports.enqueue(&created)?;

        let committed_seq = self.ports.next_seq(account, &stream_id)?;
        let committed = EventEnvelope {
            v: PROTOCOL_VERSION,
            account_id: account,
            channel: stream_id.clone(),
            stream_id: stream_id.clone(),
            seq: committed_seq,
            kind: EventKind::parse(MESSAGE_COMMITTED)?,
            op_id: None,
            actor_device_id: None,
            causation_id: None,
            correlation_id: correlation,
            server_ts: now,
            payload: json!({
                "message_id": message_id.to_string(),
                "conversation_id": conversation.to_string(),
                "role": role,
                "state": "final",
                "run_id": run_id.map(|id| id.to_string()),
                "parts": parts,
            }),
        };
        self.ports.append(&committed)?;
        self.ports.enqueue(&committed)?;

        Ok((created_seq, committed_seq))
    }
}

/// 把中断原因截断到 [`MAX_REASON_CHARS`] 个字符。
///
/// 按字符而不是字节截断：中英文混排的字节切分会破坏 UTF-8，SQLite 与 JSON 都会拒绝。
fn truncate_reason(reason: &str) -> String {
    if reason.chars().count() <= MAX_REASON_CHARS {
        return reason.to_owned();
    }
    reason.chars().take(MAX_REASON_CHARS).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_reason_keeps_short_text_and_caps_long_text() {
        assert_eq!(truncate_reason("模型断流"), "模型断流");
        let long = "错".repeat(MAX_REASON_CHARS + 50);
        let capped = truncate_reason(&long);
        assert_eq!(capped.chars().count(), MAX_REASON_CHARS);
        assert!(long.starts_with(&capped));
    }

    #[test]
    fn truncate_reason_does_not_split_utf8() {
        // 每个汉字 3 字节：按字节截断会切出非法 UTF-8，按字符截断不会。
        let reason = "断".repeat(MAX_REASON_CHARS);
        let capped = truncate_reason(&reason);
        assert_eq!(capped.chars().count(), MAX_REASON_CHARS);
        assert!(capped.is_char_boundary(capped.len()));
    }
}

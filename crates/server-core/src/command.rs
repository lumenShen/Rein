//! 写路径：幂等命令提交与权威事件构造（规范 4.4）。
//!
//! ```text
//! A 本地乐观应用（pending）
//!   → command(op_id, expected_revision?)
//!   → 服务端鉴权、schema 校验、幂等检查
//!   → 数据库事务：更新 stream.last_seq、写事件/文档、写事务 outbox
//!   → 提交 → ACK（含权威事件）→ outbox 扇出
//! ```
//!
//! 本模块只做“决策 + 定序 + 构造事件”，不碰 I/O：所有持久化通过 [`CommandPorts`] 注入。
//! 账号**永远**取自已认证会话（[`CommandContext::account_id`]），绝不从 `payload` 或帧里读取，
//! 否则客户端可以伪造 `account_id` 写入其他账号的流。

use rein_domain::ids::{AccountId, ConversationId, DeviceId, OpId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::{Ack, AckStatus, EventEnvelope, EventKind, PROTOCOL_VERSION, ProtocolError};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::error::ServerError;
use crate::policy::CommandPolicy;
use crate::ports::{CommandPorts, StoredOp};

/// 已通过鉴权的命令提交。
///
/// 构造它之前，调用方必须完成：会话认证、账号归属校验、设备是否属于账号、
/// 功能开关与插件授权检查（规范 4.3）。这里只负责幂等、定序与事件构造。
#[derive(Debug, Clone)]
pub struct Submission {
    /// 客户端生成的幂等标识；同一设备重发必须沿用原 `op_id`。
    pub op_id: OpId,
    /// 目标同步流；`seq` 按流独立分配。
    pub stream_id: StreamId,
    /// 事件种类（`domain.action` 形式的小写点分名）。
    pub kind: String,
    /// 文档类流的乐观并发控制；不匹配时返回 `REVISION_CONFLICT`。
    pub expected_revision: Option<u64>,
    /// 串联日志、AI Run 或设备任务的关联标识。
    pub correlation_id: Option<String>,
    /// 由 `kind` 对应 JSON Schema 校验过的载荷；服务端原样写入事件。
    pub payload: Value,
}

/// 命令上下文：来自已认证会话与连接，不由客户端自报。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CommandContext {
    /// 已认证会话确定的账号。
    pub account_id: AccountId,
    /// 发起命令的设备。
    pub device_id: DeviceId,
    /// 服务端接收时间；事件与 ACK 都使用它，保证可复现与可排序。
    pub received_at: Timestamp,
}

/// 命令提交服务。
#[derive(Debug)]
pub struct CommandService<P: CommandPorts> {
    ports: P,
    /// 白名单策略。默认 [`CommandPolicy::strict_local`]：安全的默认值不能靠调用方记得设置。
    policy: CommandPolicy,
}

impl<P: CommandPorts> CommandService<P> {
    /// 用一组端口构造服务，使用默认的 [`CommandPolicy::strict_local`] 策略。
    ///
    /// 默认必须是最小允许集合：任何客户端都可以提交任意 `kind`，默认放宽等于把所有
    /// 部署一起暴露在“不可投影事件写进日志、cursor 永久卡死”的故障下。
    #[must_use]
    pub fn new(ports: P) -> Self {
        Self {
            ports,
            policy: CommandPolicy::strict_local(),
        }
    }

    /// 用显式策略构造服务。
    ///
    /// 只有接入新投影（例如插件自有流）时才应该传入比默认更宽的策略；放开范围必须
    /// 写在这里的调用点上，方便审计“谁允许了哪些种类”。
    #[must_use]
    pub fn with_policy(ports: P, policy: CommandPolicy) -> Self {
        Self { ports, policy }
    }

    /// 当前生效的命令策略。
    #[must_use]
    pub fn policy(&self) -> &CommandPolicy {
        &self.policy
    }

    /// 只读访问端口，便于观测（事件数、outbox 积压等）。
    #[must_use]
    pub fn ports(&self) -> &P {
        &self.ports
    }

    /// 取回端口，用于关闭服务或继续执行发布等写操作。
    #[must_use]
    pub fn into_ports(self) -> P {
        self.ports
    }

    /// 提交一条命令。
    ///
    /// 顺序（不可交换）：
    /// 1. 计算 `request_hash`（`stream_id|kind|expected_revision|payload` 的 SHA-256 十六进制）；
    /// 2. 幂等查询：命中同 hash → 返回首次结果（`Duplicate`，含首次权威事件），
    ///    不分配 `seq`、不写事件；命中异 hash → [`ServerError::IdempotencyConflict`]；
    /// 3. `expected_revision` 校验；
    /// 4. **命令策略校验**（[`CommandPolicy::check`]）：流前缀与事件种类必须匹配，
    ///    载荷必须是非空 JSON object；不通过时直接返回错误，不分配 `seq`、不写任何表；
    /// 5. **归属校验**：`agenda:` 流必须属于当前账号；`conv:` 流必须在
    ///    [`ConversationPort`] 里登记给当前账号，未登记同样拒绝
    ///    （两者都不区分“不存在”与“不属于你”，对外统一 `AccountMismatch`）；
    /// 6. 分配 `seq`、构造权威事件；
    /// 7. `EventSink::append` → `OutboxQueue::enqueue` → `IdempotencyStore::record`；
    /// 8. 返回带权威事件的 ACK。
    ///
    /// # Errors
    ///
    /// 幂等冲突、revision 冲突、事件种类非法、被命令策略拒绝、流归属校验失败，
    /// 或端口故障。
    pub fn submit(
        &mut self,
        ctx: &CommandContext,
        submission: Submission,
    ) -> Result<Ack, ServerError> {
        let Submission {
            op_id,
            stream_id,
            kind,
            expected_revision,
            correlation_id,
            payload,
        } = submission;

        // 1) 幂等指纹。payload 走确定性序列化：对象键序由 serde_json::Map 决定，
        //    同一客户端重发的字节序一致即可稳定比较；跨语言客户端应重放原始载荷。
        //    `expected_revision` 必须参与指纹：同 op 同载荷但 revision 意图不同，
        //    是另一次请求，不能返回旧成功结果。
        let request_hash = request_hash(&stream_id, &kind, expected_revision, &payload)?;

        // 2) 幂等查询必须先于定序：重复 op_id 不得再分配 seq 或写事件。
        if let Some(stored) = self.ports.lookup(ctx.account_id, ctx.device_id, op_id)? {
            if stored.request_hash == request_hash {
                // 返回第一次操作的相同结果与序号，便于 ACK 丢失后的恢复（规范 4.4）。
                // `event` 必须是首次的权威事件：只回 seq 会让客户端无法替换乐观数据。
                return Ok(Ack {
                    v: PROTOCOL_VERSION,
                    op_id,
                    status: AckStatus::Duplicate,
                    server_ts: stored.server_ts,
                    stream_id: Some(stored.stream_id),
                    seq: Some(stored.seq),
                    revision: stored.revision,
                    event: Some(stored.event),
                    error: None,
                });
            }
            // 同 ID 不同请求体属于协议错误，不能返回旧结果冒充成功（规范 4.4）。
            return Err(ServerError::IdempotencyConflict { op_id });
        }

        // 3) 乐观并发控制。读取发生在追加之前，因此写入后的 revision 需要 +1。
        //    流尚未建立（None）视为“首次写入”，不构成冲突。
        let current_revision = self.ports.revision(ctx.account_id, &stream_id)?;
        if let (Some(expected), Some(actual)) = (expected_revision, current_revision) {
            if actual != expected {
                return Err(ServerError::RevisionConflict { expected, actual });
            }
        }
        let revision = current_revision.map(|current| current + 1);

        // 4) 白名单与最小形状校验。必须发生在 `next_seq` **之前**：被拒绝的命令不允许
        //    留下任何痕迹（不占号、不写事件/outbox/幂等表），否则一次坏命令就会在流里
        //    留下一个客户端永远无法应用的空洞。
        //
        //    为什么未知 kind 必须拒绝而不是静默接受：客户端 `apply_event` 只认识本端已
        //    实现投影的种类，未知种类会返回 `Unsupported` 并保持 cursor 不动（规范 4.2）。
        //    事件一旦落库，高水位已经越过它，客户端之后每条事件都会被判成序号空洞，
        //    该账号该流在所有设备上永久卡死。静默接受等于把故障写进持久日志。
        let event_kind = EventKind::parse(&kind)?;
        self.policy.check(&stream_id, &event_kind, &payload)?;

        // 4.1) 流归属校验：`agenda:` 流必须属于当前会话账号。
        // 否则已认证的账号可以往别人的流里写事件，再借扇出/补发把数据投给受害者。
        // policy 只校验了“后缀是合法账号”，账号等于谁必须由这里用会话上下文判定。
        if let Some(suffix) = stream_id.as_str().strip_prefix("agenda:")
            && let Ok(owner) = rein_domain::ids::AccountId::parse(suffix)
            && owner != ctx.account_id
        {
            return Err(ServerError::AccountMismatch);
        }

        // 4.2) 会话归属校验：`conv:` 流属于**登记过**的账号，而不是流名里写的账号
        //      （会话流名只带 `conv_` 前缀，不带账号）。归属是权威表里的一条记录，
        //      所以这里必须查 [`ConversationPort`]，不能像 `agenda:` 那样解析后缀。
        //
        //      为什么“会话不存在”也返回 `AccountMismatch` 而不是 NotFound 一类：
        //      对调用方而言“不存在”和“不属于你”必须不可区分，否则攻击者可以用错误码
        //      差异枚举“哪些 conv_<uuid> 真实存在”，再针对性尝试越权写入或订阅。
        //      两种情况的处置也完全一致：拒绝写入，且不留下任何痕迹。
        //
        //      为什么不能“不存在就自动创建”：自动创建等于谁是第一个写入者谁就拥有该
        //      会话，归属表退化成摆设（任何账号都能抢占未登记的会话 ID），
        //      正是这层校验要防的串号。
        if let Some(suffix) = stream_id.as_str().strip_prefix("conv:")
            && let Ok(conversation) = ConversationId::parse(suffix)
        {
            match self.ports.conversation_owner(conversation) {
                Some(owner) if owner == ctx.account_id => {}
                // 不属于当前账号，或会话根本不存在：对外都只能是同一个错误。
                Some(_) | None => return Err(ServerError::AccountMismatch),
            }
        }

        // 5) 定序与权威事件。actor 与 account 都来自会话上下文，不读 payload。
        let seq = self.ports.next_seq(ctx.account_id, &stream_id)?;
        let event = EventEnvelope {
            v: PROTOCOL_VERSION,
            account_id: ctx.account_id,
            channel: stream_id.clone(),
            stream_id: stream_id.clone(),
            seq,
            kind: event_kind,
            op_id: Some(op_id),
            actor_device_id: Some(ctx.device_id),
            causation_id: None,
            correlation_id: correlation_id.clone(),
            server_ts: ctx.received_at,
            payload,
        };

        // 6) 真实 PostgreSQL 实现必须把下面三步放进**同一事务**（规范 4.4）：
        //      append      → 写 events，并推进 stream.last_seq / doc.revision
        //      enqueue     → 写 sync_outbox，与事件同事务提交
        //      record      → 写 idempotent_ops，唯一约束兜住并发重放
        //    内存实现无法模拟“提交后进程崩溃”的窗口：中途失败会留下部分写入，
        //    因此这里的顺序只是逻辑顺序，崩溃恢复语义由真实存储适配层负责。
        self.ports.append(&event)?;
        self.ports.enqueue(&event)?;
        self.ports.record(StoredOp {
            account_id: ctx.account_id,
            device_id: ctx.device_id,
            op_id,
            request_hash,
            stream_id: stream_id.clone(),
            seq,
            server_ts: ctx.received_at,
            event: event.clone(),
            revision,
            kind,
            payload: event.payload.clone(),
        })?;

        // 7) 权威事件内嵌在 ACK 里：发送者不必等扇出即可替换本地乐观数据。
        Ok(Ack {
            v: PROTOCOL_VERSION,
            op_id,
            status: AckStatus::Accepted,
            server_ts: ctx.received_at,
            stream_id: Some(stream_id),
            seq: Some(seq),
            revision,
            event: Some(event),
            error: None,
        })
    }
}

/// 计算幂等指纹：`stream_id | kind | expected_revision` 与 payload 序列化结果的
/// SHA-256 十六进制摘要。
///
/// 选择 SHA-256 是为了让“同一 `op_id`、不同请求”几乎不可能被判成同一请求；
/// 这里的哈希**只用于判等与防碰撞**，不用于机密性（不能当密钥派生或消息认证使用）。
/// `expected_revision` 的规范文本为 `none` / `some:<n>`，避免 `None` 与任何数字混淆。
fn request_hash(
    stream_id: &StreamId,
    kind: &str,
    expected_revision: Option<u64>,
    payload: &Value,
) -> Result<String, ServerError> {
    let payload = serde_json::to_string(payload)
        .map_err(|error| ProtocolError::MalformedPayload(format!("命令载荷无法序列化: {error}")))?;
    let revision = match expected_revision {
        Some(revision) => format!("some:{revision}"),
        None => "none".to_owned(),
    };
    let mut hasher = Sha256::new();
    for field in [
        stream_id.as_str().as_bytes(),
        kind.as_bytes(),
        revision.as_bytes(),
        payload.as_bytes(),
    ] {
        // 长度前缀让字段边界无歧义，避免 `a|b` 之类的拼接歧义被判成同一请求。
        hasher.update(u64::try_from(field.len()).unwrap_or(u64::MAX).to_be_bytes());
        hasher.update(field);
    }
    Ok(hex_lower(&hasher.finalize()))
}

/// 小写十六进制编码；摘要固定 32 字节，格式化为 64 字符。
fn hex_lower(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_hex_matches_reference_vectors() {
        // 参考向量：SHA-256("abc") 与 SHA-256("")。
        assert_eq!(
            hex_lower(&Sha256::digest(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hex_lower(&Sha256::digest(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn request_hash_is_stable_and_input_sensitive() {
        let stream = StreamId::timer();
        let payload = serde_json::json!({"text": "hi"});
        let first = request_hash(&stream, "message.created", None, &payload).unwrap();
        let again = request_hash(&stream, "message.created", None, &payload).unwrap();
        assert_eq!(first, again, "同输入必须稳定");
        assert_eq!(first.len(), 64, "SHA-256 十六进制摘要固定 64 字符");
        assert_ne!(
            first,
            request_hash(
                &StreamId::agenda(AccountId::new()),
                "message.created",
                None,
                &payload
            )
            .unwrap()
        );
        assert_ne!(
            first,
            request_hash(&stream, "timer.changed", None, &payload).unwrap()
        );
        assert_ne!(
            first,
            request_hash(&stream, "message.created", Some(0), &payload).unwrap(),
            "expected_revision 必须参与指纹"
        );
        assert_ne!(
            first,
            request_hash(&stream, "message.created", Some(1), &payload).unwrap()
        );
        assert_ne!(
            first,
            request_hash(
                &stream,
                "message.created",
                None,
                &serde_json::json!({"text": "yo"})
            )
            .unwrap()
        );
    }
}

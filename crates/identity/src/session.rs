//! 连接票据（session ticket）与能力协商。
//!
//! # 这不是生产级认证
//!
//! 当前实现是**开发期的服务端对称绑定**：服务端持有 `server_secret`，用自己的密钥
//! 对 `account_id + device_id + ticket_id + issued_at + expires_at` 计算
//! `SHA-256` 摘要并下发；客户端只负责携带票据，无法自行伪造，但：
//!
//! - 它不是 HMAC（没有内外层密钥分离），也不是 Ed25519 之类的数字签名；
//! - 它是开发期占位：没有票据级撤销列表（设备撤销仍然会立即让票据失效），
//!   没有防重放计数，也没有多实例共享的密钥管理；
//! - 不提供机密性，票据内容在链路上是明文（Web 端需要 TLS）。
//!
//! **生产替换点是 [`TicketIssuer`] 的签名实现**（`signature_for` 与 `verify` 的
//! 校验逻辑）。替换时按仓库约定必须：先提升协议主版本、保留旧票据的验证窗口
//! （迁移期双读），确认所有在途客户端升级后再移除旧算法；不得静默更换算法让存量
//! 票据一夜之间全部失效。
//!
//! # 票据为什么必须绑定账号 + 设备
//!
//! 只绑定账号的票据可以被复制到任意设备，等于绕开设备撤销；只绑定设备则无法区分
//! 同一设备上的多个账号。因此票据同时绑定两者，并且验签后还要回查注册表确认设备
//! 仍在、未被撤销、且确实属于票据里的账号。

use std::fmt;

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::device::{CapabilityChange, DeviceRecord};
use crate::error::IdentityError;
use crate::registry::DeviceRegistry;

/// 票据 ID 的最大字符数。
pub const MAX_TICKET_ID_CHARS: usize = 64;

/// 会话 ID 的最大字符数（与 `welcome.session_id` 的字符串长度上限一致）。
pub const MAX_SESSION_ID_CHARS: usize = 128;

/// 摘要计算时各字段之间的分隔字节（ASCII Unit Separator）。
///
/// 用不可打印字符而不是 `|` 之类：`ticket_id` 是调用方生成的字符串，如果分隔符
/// 可能出现在字段里，就会出现 “a|b” 与 “a” + “b” 摘要相同的拼接歧义。
const FIELD_SEPARATOR: u8 = 0x1f;

/// 服务端签发的连接票据。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionTicket {
    /// 票据标识，由调用方生成（用于日志关联与幂等），非空且不超过 64 字符。
    pub ticket_id: String,
    /// 票据绑定的账号。
    pub account_id: AccountId,
    /// 票据绑定的设备。
    pub device_id: DeviceId,
    /// 签发时刻（UTC 毫秒）。
    pub issued_at: Timestamp,
    /// 过期时刻（UTC 毫秒）；`now >= expires_at` 即不可用。
    pub expires_at: Timestamp,
    /// 签名的**小写**十六进制表示（SHA-256，64 字符）。
    pub signature: String,
}

/// 票据签发/校验器。
///
/// 持有服务端密钥与票据有效期。`Debug` 手工实现，避免密钥随日志泄漏。
#[derive(Clone)]
pub struct TicketIssuer {
    server_secret: [u8; 32],
    ttl_ms: i64,
}

impl fmt::Debug for TicketIssuer {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // 密钥不参与 Debug 输出；泄漏一次就等于所有人可以自签票据。
        f.debug_struct("TicketIssuer")
            .field("server_secret", &"<redacted>")
            .field("ttl_ms", &self.ttl_ms)
            .finish()
    }
}

/// 校验通过后的会话身份。
///
/// 只包含服务端**已验证**的字段：调用方不得再回读客户端自报的 `hello.requested_account_id`
/// 作为授权依据。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerifiedSession {
    /// 已验证的账号。
    pub account_id: AccountId,
    /// 已验证的设备。
    pub device_id: DeviceId,
    /// 已验证的票据 ID，便于把会话与票据审计串起来。
    pub ticket_id: String,
}

/// 能力协商结果。
///
/// `delta == None` 表示客户端已知版本与服务端一致，握手时无需补发能力；
/// `Some` 时必须让客户端用 `added` / `removed` 更新本地集合，并以 `version` 为准。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilityNegotiation {
    /// 服务端当前的能力版本。
    pub version: u64,
    /// 需要下发的增量；`None` 表示无需下发。
    pub delta: Option<CapabilityChange>,
}

impl TicketIssuer {
    /// 创建签发器。
    ///
    /// 拒绝全零密钥与 `ttl_ms <= 0`：全零密钥等价于“任何人都知道密钥”，
    /// 小于等于零的有效期会让票据一签出就过期（或永不过期，取决于比较方向），
    /// 两种情况都只会在生产里变成事故，所以在这里直接失败。
    pub fn new(server_secret: [u8; 32], ttl_ms: i64) -> Result<Self, IdentityError> {
        if server_secret.iter().all(|byte| *byte == 0) {
            return Err(IdentityError::Invalid(
                "server_secret 不得为全零".to_owned(),
            ));
        }
        if ttl_ms <= 0 {
            return Err(IdentityError::Invalid("ttl_ms 必须为正数".to_owned()));
        }
        Ok(Self {
            server_secret,
            ttl_ms,
        })
    }

    /// 票据有效期（毫秒）。
    #[must_use]
    pub const fn ttl_ms(&self) -> i64 {
        self.ttl_ms
    }

    /// 签发票据。
    ///
    /// `expires_at = issued_at + ttl_ms`，用饱和加法：极端时间戳下宁可让票据立刻
    /// 过期，也不能让溢出回绕成“很长一段时间内都有效”。
    pub fn issue(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        ticket_id: impl Into<String>,
        now: Timestamp,
    ) -> Result<SessionTicket, IdentityError> {
        let ticket_id = ticket_id.into();
        validate_ticket_id(&ticket_id)?;
        let expires_at = Timestamp::from_millis(now.as_millis().saturating_add(self.ttl_ms));
        let signature = self.signature_for(account_id, device_id, &ticket_id, now, expires_at);
        Ok(SessionTicket {
            ticket_id,
            account_id,
            device_id,
            issued_at: now,
            expires_at,
            signature,
        })
    }

    /// 校验票据并返回已验证的会话身份。
    ///
    /// 检查顺序固定，任何一步失败都直接返回错误，**不会**返回“部分通过”的结果：
    ///
    /// 1. 签名（先验签，避免攻击者用伪造票据探测设备存在性）；
    /// 2. 过期（`now >= expires_at`，到期时刻本身不可再用）；
    /// 3. 设备是否存在（跨账号 → `AccountMismatch`，不存在 → `UnknownDevice`）；
    /// 4. 设备是否被撤销（撤销必须立刻让存量票据失效，不能等票据自然到期）；
    /// 5. 票据账号与设备记录账号是否一致（防御记录被错误搬移）。
    ///
    /// 第 4 步是关键：如果只在签发时检查撤销状态，被撤销设备的票据还能继续用到
    /// 过期，撤销就失去了“立刻断开”的意义。
    pub fn verify(
        &self,
        ticket: &SessionTicket,
        registry: &DeviceRegistry,
        now: Timestamp,
    ) -> Result<VerifiedSession, IdentityError> {
        let expected = self.signature_for(
            ticket.account_id,
            ticket.device_id,
            &ticket.ticket_id,
            ticket.issued_at,
            ticket.expires_at,
        );
        if !constant_time_eq(expected.as_bytes(), ticket.signature.as_bytes()) {
            return Err(IdentityError::TicketInvalid);
        }
        if now >= ticket.expires_at {
            return Err(IdentityError::TicketExpired);
        }
        let record = registry.get(ticket.account_id, ticket.device_id)?;
        if !record.is_usable(now) {
            return Err(IdentityError::DeviceRevoked(ticket.device_id.to_string()));
        }
        if record.account_id != ticket.account_id {
            return Err(IdentityError::AccountMismatch);
        }
        Ok(VerifiedSession {
            account_id: record.account_id,
            device_id: record.device_id,
            ticket_id: ticket.ticket_id.clone(),
        })
    }

    /// 依客户端已知能力版本计算需要下发的增量。
    ///
    /// - 版本相同 → `delta: None`，握手不需要额外负载；
    /// - 客户端 `known == 0`（首次握手/刚重装）→ 视为空集，`added` 为全部能力；
    /// - 其它版本差异 → `added` 为当前全部能力、`removed` 为空：服务端不保存历史
    ///   能力快照，无法算出真正的差集，因此约定“版本不同就以全量替换本地集合”。
    ///
    /// 能力版本**不是授权**：版本变化只说明设备能做什么变了，不代表用户允许 AI
    /// 使用这些能力；授权检查仍走账号侧的 entitlement / grant。
    #[must_use]
    pub fn negotiate(
        &self,
        device: &DeviceRecord,
        known_capability_version: u64,
    ) -> CapabilityNegotiation {
        if known_capability_version == device.capability_version {
            return CapabilityNegotiation {
                version: device.capability_version,
                delta: None,
            };
        }
        let added: Vec<String> = device.capabilities.iter().cloned().collect();
        CapabilityNegotiation {
            version: device.capability_version,
            delta: Some(CapabilityChange {
                changed: true,
                added,
                removed: Vec::new(),
                version: device.capability_version,
            }),
        }
    }

    /// 计算票据签名：`SHA-256(secret ‖ 0x1f ‖ account ‖ 0x1f ‖ device ‖ 0x1f ‖
    /// ticket_id ‖ 0x1f ‖ issued_at_ms ‖ 0x1f ‖ expires_at_ms)` 的小写十六进制。
    ///
    /// 账号与设备用 `Display`（带 `acc_` / `dev_` 前缀）编码，保证不同 ID 类型的
    /// 同一 UUID 文本不会互相冒充。
    ///
    /// 再次强调：这是对称摘要绑定，不是 HMAC 也不是数字签名。替换算法时必须提升
    /// 协议版本并保留迁移窗口（见模块文档）。
    fn signature_for(
        &self,
        account_id: AccountId,
        device_id: DeviceId,
        ticket_id: &str,
        issued_at: Timestamp,
        expires_at: Timestamp,
    ) -> String {
        let mut hasher = Sha256::new();
        hasher.update(self.server_secret);
        for field in [
            account_id.to_string(),
            device_id.to_string(),
            ticket_id.to_owned(),
            issued_at.as_millis().to_string(),
            expires_at.as_millis().to_string(),
        ] {
            hasher.update([FIELD_SEPARATOR]);
            hasher.update(field.as_bytes());
        }
        hex_lower(&hasher.finalize())
    }
}

impl VerifiedSession {
    /// 构造 `welcome` 帧的载荷（不依赖 protocol crate）。
    ///
    /// 为什么把 `device` 作为入参：`welcome.capability_version` 必须等于设备当前
    /// 能力版本，否则客户端无法判断是否需要协商；宁可显式传记录，也不在这里猜一个
    /// 默认值（那会让客户端永远停在旧版本）。
    ///
    /// 输出字段与协议 `Welcome` 一致，ID 使用带前缀的字符串形式（`acc_…` / `dev_…`），
    /// 与协议帧的 ID 编码保持一致。`type` 字段是帧标签，这里直接带上，便于调用方
    /// 原样发送。
    pub fn to_welcome(
        &self,
        device: &DeviceRecord,
        session_id: impl Into<String>,
        now: Timestamp,
        protocol_version: u16,
        heartbeat_interval_ms: u64,
    ) -> Result<serde_json::Value, IdentityError> {
        let session_id = session_id.into();
        if session_id.trim().is_empty() || session_id.chars().count() > MAX_SESSION_ID_CHARS {
            return Err(IdentityError::Invalid(
                "session_id 非法（空或过长）".to_owned(),
            ));
        }
        if device.account_id != self.account_id {
            return Err(IdentityError::AccountMismatch);
        }
        if device.device_id != self.device_id {
            return Err(IdentityError::Invalid(
                "welcome 的设备与会话不一致".to_owned(),
            ));
        }
        Ok(serde_json::json!({
            "type": "welcome",
            "v": protocol_version,
            "session_id": session_id,
            "account_id": self.account_id.to_string(),
            "device_id": self.device_id.to_string(),
            "server_ts": now.as_millis(),
            "capability_version": device.capability_version,
            "protocol_version": protocol_version,
            "heartbeat_interval_ms": heartbeat_interval_ms,
        }))
    }
}

/// 校验票据 ID：非空、非纯空白、不超过 64 字符。
fn validate_ticket_id(ticket_id: &str) -> Result<(), IdentityError> {
    if ticket_id.trim().is_empty() {
        return Err(IdentityError::Invalid("ticket_id 不能为空".to_owned()));
    }
    if ticket_id.chars().count() > MAX_TICKET_ID_CHARS {
        return Err(IdentityError::Invalid(format!(
            "ticket_id 超过 {MAX_TICKET_ID_CHARS} 个字符"
        )));
    }
    Ok(())
}

/// 常量时间比较，避免用响应时间泄漏签名前缀的匹配长度。
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right) {
        diff |= a ^ b;
    }
    diff == 0
}

/// 小写十六进制编码；SHA-256 摘要 32 字节固定输出 64 字符。
fn hex_lower(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

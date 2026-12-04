//! 高风险操作的一次性审批令牌（见规范 5.5）。
//!
//! 审批绑定**具体账号 + 具体动作 + 具体参数 + 具体设备**，一次使用后立即失效：
//! 允许“打开记事本”不等于允许“任意 shell”，因此执行前必须同时校验：
//!
//! 1. 账号一致（令牌不能跨账号复用）；
//! 2. 未过期；
//! 3. 未被使用过；
//! 4. 设备一致；
//! 5. 动作一致；
//! 6. 参数摘要一致。
//!
//! 默认仍需逐项确认或直接禁止：任意命令行/脚本、凭据与敏感文件读取、
//! 删除/发送/发布/购买等不可逆操作、绕过锁屏或安全软件。

use std::collections::BTreeMap;

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::error::AgentError;

/// 一次性审批令牌。
#[derive(Debug, Clone)]
pub struct ApprovalGrant {
    /// 审批记录 ID，用于审计与幂等回执。
    pub grant_id: String,
    /// 授权所属账号；执行时必须与当前账号一致。
    pub account_id: AccountId,
    /// 许可执行的设备；跨设备复用视为无效。
    pub device_id: DeviceId,
    /// 动作标识的哈希/摘要，例如 `windows.app.launch`。
    pub action_hash: String,
    /// 参数摘要，由 [`digest_parameters`] 生成。
    pub parameters_digest: String,
    /// 批准人（可能是账号本人或管理员）。
    pub approved_by: AccountId,
    /// 过期时刻（UTC 毫秒）。
    pub expires_at: Timestamp,
    /// 首次成功消费的时刻；`Some` 表示令牌已用完。
    pub used_at: Option<Timestamp>,
}

impl ApprovalGrant {
    /// 是否已过期。到期时刻本身不可再用。
    #[must_use]
    pub fn is_expired(&self, now: Timestamp) -> bool {
        now >= self.expires_at
    }

    /// 校验令牌是否可用于本次请求。
    ///
    /// 检查顺序固定为 账号 → 过期 → 已用 → 设备 → 动作 → 摘要，保证错误稳定可测；
    /// 只有全部通过才允许执行。账号检查必须最先执行：令牌属于 `self.account_id`，
    /// 当前会话账号不一致时即使其它字段全部匹配也不得复用。这里不消耗令牌，
    /// 真正执行前应调用 [`ApprovalGrant::consume`]。
    pub fn verify(
        &self,
        account_id: AccountId,
        now: Timestamp,
        device_id: DeviceId,
        action_hash: &str,
        parameters_digest: &str,
    ) -> Result<(), AgentError> {
        if account_id != self.account_id {
            return Err(AgentError::ApprovalAccountMismatch);
        }
        if self.is_expired(now) {
            return Err(AgentError::ApprovalExpired);
        }
        if self.used_at.is_some() {
            return Err(AgentError::ApprovalAlreadyUsed);
        }
        if device_id != self.device_id {
            return Err(AgentError::ApprovalDeviceMismatch);
        }
        if action_hash != self.action_hash {
            return Err(AgentError::ApprovalActionMismatch);
        }
        if parameters_digest != self.parameters_digest {
            return Err(AgentError::ApprovalDigestMismatch);
        }
        Ok(())
    }

    /// 校验并消费令牌：先 [`ApprovalGrant::verify`]，成功后写入 `used_at`。
    ///
    /// 校验失败时不改动 `used_at`，调用方可以修正请求后用同一令牌重试；
    /// 成功后任何再次消费都会返回 [`AgentError::ApprovalAlreadyUsed`]。
    pub fn consume(
        &mut self,
        account_id: AccountId,
        now: Timestamp,
        device_id: DeviceId,
        action_hash: &str,
        parameters_digest: &str,
    ) -> Result<(), AgentError> {
        self.verify(account_id, now, device_id, action_hash, parameters_digest)?;
        self.used_at = Some(now);
        Ok(())
    }
}

/// 计算参数摘要：SHA-256，输出 64 位小写十六进制。
///
/// 同一份参数必须得到同一摘要，因此先把参数递归规范化：对象键按
/// [`BTreeMap`] 升序排列，再用 `serde_json::to_string` 紧凑编码；数组保持原顺序
/// （顺序本身是参数语义的一部分）。这样既不依赖 `HashMap` 的随机种子，也不依赖
/// `serde_json` 的 `preserve_order` 特性。
///
/// 注意：哈希只用于把审批**绑定**到具体参数、防止误用与重放，**不是机密性保护**，
/// 也不能替代签名或防篡改凭据。参数原文不应写入日志。
#[must_use]
pub fn digest_parameters(parameters: &Value) -> String {
    // `Value` 的序列化不会失败（对象键总是字符串、数字不含 NaN/Infinity）；
    // 兜底为空串只为满足“生产代码不 panic”的约束。
    let canonical = serde_json::to_string(&canonical_value(parameters)).unwrap_or_default();
    let digest = Sha256::digest(canonical.as_bytes());

    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push(char::from(HEX[usize::from(byte >> 4)]));
        out.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    out
}

/// 递归规范化参数值：对象键按字典序排序，数组保持原顺序。
fn canonical_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<String, Value> = map
                .iter()
                .map(|(key, item)| (key.clone(), canonical_value(item)))
                .collect();
            Value::Object(sorted.into_iter().collect())
        }
        Value::Array(items) => Value::Array(items.iter().map(canonical_value).collect()),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => value.clone(),
    }
}

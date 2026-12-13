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

/// 账号级「以后这类步骤都不用问」。
///
/// # 语义（按产品决定，不是安全上的最优解）
///
/// 用户点一次「以后都不用问」，就等于说：**这个工具，AI 以后做任何事都不用再问我**。
/// 判断标准只有"哪个工具"，**不看参数**：同一个工具换个时间、换个时长，照样放行。
///
/// 这与 [`ApprovalGrant`] 的关系是**策略与令牌分离**：
///
/// - 常设许可记在账号上（跨设备、跨会话）；
/// - 令牌仍然绑定**当前设备 + 当前参数**，由服务端在命中常设许可时自动签发并立即消费。
///
/// 这样做的好处是执行路径一行不改（[`crate::tools::ToolRegistry::call`] 的校验顺序原样），
/// 而"账号级"落在策略层。代价见 [`crate::tools::ToolRegistry::call_with_standing`] 的文档。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StandingApproval {
    /// 所属账号。
    pub account_id: AccountId,
    /// 被放行的工具名（与 [`ApprovalGrant::action_hash`] 同一个值）。
    pub tool_name: String,
    /// 建立时刻（审计用）。
    pub created_at: Timestamp,
    /// 首次批准来自哪台设备。**只用于审计**，不作为作用域。
    pub origin_device_id: Option<DeviceId>,
    /// 撤销时刻；`Some` 表示已失效。
    pub revoked_at: Option<Timestamp>,
}

impl StandingApproval {
    /// 是否仍然有效。
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.revoked_at.is_none()
    }
}

/// 账号级放行表。
///
/// 键是 `(账号, 工具名)`——刻意**不含参数**：这正是"以后都不问"的含义。
/// 不含插件：用户看到的按钮是"这个动作以后别问我"，而动作就是工具名。
#[derive(Debug, Default, Clone)]
pub struct StandingTable {
    entries: BTreeMap<(AccountId, String), StandingApproval>,
}

impl StandingTable {
    /// 空表。
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// 建立或覆盖一条放行。重复调用幂等（同一账号+工具只保留一条）。
    ///
    /// 覆盖语义：再次允许会把 `revoked_at` 清空、`created_at` 刷新——
    /// 用户"先撤销又点了一次允许"应当重新生效，而不是被历史撤销记录挡住。
    pub fn allow(&mut self, mut approval: StandingApproval) {
        approval.revoked_at = None;
        self.entries
            .insert((approval.account_id, approval.tool_name.clone()), approval);
    }

    /// 撤销一条放行。返回是否真的存在（不存在时返回 `false` 而不是报错：
    /// 撤销是幂等操作，界面上重复点不应该出现错误）。
    pub fn revoke(&mut self, account_id: AccountId, tool_name: &str, now: Timestamp) -> bool {
        match self
            .entries
            .get_mut(&(account_id, tool_name.to_owned()))
        {
            Some(entry) => {
                entry.revoked_at = Some(now);
                true
            }
            None => false,
        }
    }

    /// 这个账号的这个工具是否已被放行。
    #[must_use]
    pub fn allows(&self, account_id: AccountId, tool_name: &str) -> bool {
        self.entries
            .get(&(account_id, tool_name.to_owned()))
            .is_some_and(StandingApproval::is_active)
    }

    /// 列出某账号下所有有效放行（设置页"这几个步骤已放行"用它）。
    #[must_use]
    pub fn active_for(&self, account_id: AccountId) -> Vec<&StandingApproval> {
        self.entries
            .values()
            .filter(|entry| entry.account_id == account_id && entry.is_active())
            .collect()
    }

    /// 条目总数（含已撤销），用于诊断。
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// 是否为空。
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// 自动签发的一次性令牌的有效期（毫秒）。
///
/// 很短：它由服务端在同一个调用栈里签发并立即消费，活得久只会扩大
/// "日志里出现一个可用令牌"的窗口。
pub const AUTO_GRANT_TTL_MS: i64 = 60_000;

impl ApprovalGrant {
    /// 签发一张一次性令牌。
    ///
    /// `grant_id` 由（账号, 设备, 动作, 参数, 时刻）派生：同一毫秒内对同一动作的两次签发
    /// 会得到同一个 ID，这正好是"审计里去重"想要的；不同参数则必然不同。
    #[must_use]
    pub fn issue(
        account_id: AccountId,
        device_id: DeviceId,
        action_hash: &str,
        parameters: &Value,
        approved_by: AccountId,
        now: Timestamp,
    ) -> Self {
        let digest = digest_parameters(parameters);
        let grant_id = derive_grant_id(account_id, device_id, action_hash, &digest, now);
        Self {
            grant_id,
            account_id,
            device_id,
            action_hash: action_hash.to_owned(),
            parameters_digest: digest,
            approved_by,
            expires_at: Timestamp::from_millis(now.as_millis().saturating_add(AUTO_GRANT_TTL_MS)),
            used_at: None,
        }
    }
}

fn derive_grant_id(
    account_id: AccountId,
    device_id: DeviceId,
    action_hash: &str,
    parameters_digest: &str,
    now: Timestamp,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(account_id.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(device_id.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(action_hash.as_bytes());
    hasher.update(b"|");
    hasher.update(parameters_digest.as_bytes());
    hasher.update(b"|");
    hasher.update(now.as_millis().to_be_bytes());
    let digest = hasher.finalize();
    let mut id = String::from("grt_");
    for byte in &digest[..12] {
        use std::fmt::Write as _;
        let _ = write!(id, "{byte:02x}");
    }
    id
}

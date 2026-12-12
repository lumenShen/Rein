//! 设备记录：账号 + 设备是连接与授权的边界（规范 3.2「设备记录」）。
//!
//! 为什么要有服务端设备记录，而不是每帧现取客户端自报字段：
//! - 设备归属（`account_id`）必须由服务端保存，客户端自报的 `device_id` /
//!   `requested_account_id` 只能当断言，不能当授权依据；
//! - 撤销必须可审计（保留 `revoked_at` 而不是删除记录）且**立即**生效；
//! - `capability_version` 让客户端只在变化时补发能力增量，而不是每条消息都比对
//!   整个能力集合。
//!
//! 提醒：`capabilities` 表示“这台设备实际能执行什么”，**不等于用户已授权 AI 使用**。
//! 授权（entitlement / grant）单独保存在账号侧（见 `architecture.md` 第 10 节），
//! 能力集合只用于判定平台与运行时是否支持某个功能。

use std::collections::BTreeSet;
use std::fmt;

use rein_domain::ids::{AccountId, DeviceId};
use rein_domain::time::Timestamp;
use serde::{Deserialize, Serialize};

use crate::error::IdentityError;

/// 支持的最低协议主版本。
///
/// 这两个常量与 protocol crate 的版本窗口对齐，但本 crate **不直接依赖** protocol：
/// 身份层只需要判断“握手声明的版本是否落在可接受区间”，不解析任何帧形状。
/// 版本窗口变化时必须同步两侧常量，否则会出现“协议已升版但握手被拒”或反之。
pub const MIN_PROTOCOL: u16 = 1;

/// 支持的最高协议主版本。
pub const MAX_PROTOCOL: u16 = 1;

/// `device_name` 允许的最大字符数（不是字节数，中文设备名同样按字符计）。
pub const MAX_DEVICE_NAME_CHARS: usize = 64;

/// `app_version` 允许的最大字符数。
pub const MAX_APP_VERSION_CHARS: usize = 32;

/// 单个能力名称允许的最大字符数。
pub const MAX_CAPABILITY_CHARS: usize = 64;

/// 设备平台。
///
/// 平台的取值参与“四态”判定中的 `supported`（当前平台是否支持该插件），
/// 因此序列化形状固定为小写单词，不能随手改成 `Windows` / `WIN32`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    /// Windows 桌面端。
    Windows,
    /// Android 端。
    Android,
    /// 浏览器 Web 端。
    Web,
}

impl Platform {
    /// 线上/日志中的稳定字符串形式。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Windows => "windows",
            Self::Android => "android",
            Self::Web => "web",
        }
    }
}

impl fmt::Display for Platform {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 一次能力集合变化的结果。
///
/// `changed == false` 时 `added` / `removed` 为空且版本不变：重复上报同一份能力
/// （例如客户端每次重连都发全量能力）不得把版本号推高，否则服务端会误判“能力变了”
/// 并给所有客户端下发无意义的 `capabilities_changed`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilityChange {
    /// 内容是否真的变化。
    pub changed: bool,
    /// 新增的能力（升序、已去重）。
    pub added: Vec<String>,
    /// 被移除的能力（升序、已去重）。
    pub removed: Vec<String>,
    /// 变化后的能力版本；未变化时为原版本。
    pub version: u64,
}

/// 服务端保存的设备记录。
///
/// 记录一旦建立，`device_id` 与 `account_id` 都不再变化：设备换账号必须重新注册，
/// 否则历史审计与撤销语义都会失效。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceRecord {
    /// 设备标识；同一设备换账号时视为“另一份记录”。
    pub device_id: DeviceId,
    /// 设备所属账号，服务端权威字段。
    pub account_id: AccountId,
    /// 平台。
    pub platform: Platform,
    /// 展示用设备名（例如 “家里的台式机”），不参与鉴权。
    pub device_name: String,
    /// 客户端应用版本，用于最低版本与灰度判断（不是协议版本）。
    pub app_version: String,
    /// 客户端实现的协议主版本。
    pub protocol_version: u16,
    /// 设备实际可执行的能力集合（升序、去重）。
    pub capabilities: BTreeSet<String>,
    /// 能力集合的版本；`0` 表示“没有任何能力版本”。
    pub capability_version: u64,
    /// 最近一次活跃时间；只前进，不后退。
    pub last_seen_at: Timestamp,
    /// 撤销时刻；`Some` 表示该设备的所有票据与会话都必须立即失效。
    pub revoked_at: Option<Timestamp>,
}

impl DeviceRecord {
    /// 新建设备记录并校验字段。
    ///
    /// 校验规则（越界一律拒绝，不做静默裁剪，避免把错误数据写进审计）：
    /// - `device_name` 非空白且不超过 [`MAX_DEVICE_NAME_CHARS`] 个字符；
    /// - `app_version` 非空白且不超过 [`MAX_APP_VERSION_CHARS`] 个字符；
    /// - `protocol_version` 落在 [`MIN_PROTOCOL`]`..=`[`MAX_PROTOCOL`] 内；
    /// - 每个能力名非空白且不超过 [`MAX_CAPABILITY_CHARS`] 个字符，重复项自动去重。
    ///
    /// 能力版本从 `0`（无能力）或 `1`（声明了至少一个能力）开始：协商逻辑把
    /// `known_capability_version == 0` 当作“客户端还没拿到任何版本”的首次协商，
    /// 所以有能力的设备不能停在版本 `0`，否则客户端会误以为无需协商。
    // 参数多是因为它必须一次给全所有权威字段；拆成 builder 会把“字段缺失”从编译期
    // 错误变成运行时错误，而设备记录里的每个字段都参与鉴权或审计，不能有默认值。
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        device_id: DeviceId,
        account_id: AccountId,
        platform: Platform,
        device_name: impl Into<String>,
        app_version: impl Into<String>,
        protocol_version: u16,
        capabilities: impl IntoIterator<Item = impl Into<String>>,
        now: Timestamp,
    ) -> Result<Self, IdentityError> {
        let device_name = device_name.into();
        let app_version = app_version.into();
        validate_text("device_name", &device_name, MAX_DEVICE_NAME_CHARS)?;
        validate_text("app_version", &app_version, MAX_APP_VERSION_CHARS)?;
        if !(MIN_PROTOCOL..=MAX_PROTOCOL).contains(&protocol_version) {
            return Err(IdentityError::UnsupportedProtocol(protocol_version));
        }
        let capabilities = collect_capabilities(capabilities)?;
        let capability_version = u64::from(!capabilities.is_empty());
        Ok(Self {
            device_id,
            account_id,
            platform,
            device_name,
            app_version,
            protocol_version,
            capabilities,
            capability_version,
            last_seen_at: now,
            revoked_at: None,
        })
    }

    /// 设备当前是否可用。
    ///
    /// 撤销是即时的：`revoke` 写入的 `revoked_at` 不需要“等下一个心跳”才生效，
    /// 否则被撤销的设备还能在窗口期继续读写数据。`now` 目前不参与判定，保留参数
    /// 是为了将来加入心跳超时/设备有效期时不必改签名。
    #[must_use]
    pub fn is_usable(&self, _now: Timestamp) -> bool {
        self.revoked_at.is_none()
    }

    /// 是否已被撤销。
    #[must_use]
    pub const fn is_revoked(&self) -> bool {
        self.revoked_at.is_some()
    }

    /// 撤销设备。
    ///
    /// 幂等：重复撤销不覆盖首次的 `revoked_at`，保证审计里记录的是真正生效的时刻，
    /// 而不是最后一次运维操作的时间。
    ///
    /// 当前实现不会失败；保留 `Result` 是为了持久化接入后“审计写入失败”能上报，
    /// 那时改签名会让所有调用点跟着变形。
    pub fn revoke(&mut self, now: Timestamp) -> Result<(), IdentityError> {
        if self.revoked_at.is_none() {
            self.revoked_at = Some(now);
        }
        Ok(())
    }

    /// 记录一次活跃。
    ///
    /// 只前进不后退：多实例部署下 `now` 可能来自不同机器、甚至出现回拨，
    /// 让 `last_seen_at` 倒退会破坏“最久未活跃淘汰”的排序，也可能让撤销前的
    /// 活跃时间被覆盖。因此更旧的时间直接忽略。
    pub fn touch(&mut self, now: Timestamp) {
        if now > self.last_seen_at {
            self.last_seen_at = now;
        }
    }

    /// 更新能力集合并返回增量。
    ///
    /// - 只有集合内容变化时才把 `capability_version` 加一，重复上报同一份能力
    ///   返回 `changed == false` 且版本不变；
    /// - 无论是否变化都 `touch(now)`：上报能力本身就是设备活跃的证据；
    /// - 版本用饱和加法，避免极端情况下 debug 构建 panic；
    /// - 校验失败时返回错误且**不改动任何字段**（校验先于 `touch`），调用方可以
    ///   修正后重试，不会留下半更新状态。
    pub fn update_capabilities(
        &mut self,
        capabilities: impl IntoIterator<Item = impl Into<String>>,
        now: Timestamp,
    ) -> Result<CapabilityChange, IdentityError> {
        let next = collect_capabilities(capabilities)?;
        self.touch(now);
        if next == self.capabilities {
            return Ok(CapabilityChange {
                changed: false,
                added: Vec::new(),
                removed: Vec::new(),
                version: self.capability_version,
            });
        }
        let added: Vec<String> = next.difference(&self.capabilities).cloned().collect();
        let removed: Vec<String> = self.capabilities.difference(&next).cloned().collect();
        self.capabilities = next;
        self.capability_version = self.capability_version.saturating_add(1);
        Ok(CapabilityChange {
            changed: true,
            added,
            removed,
            version: self.capability_version,
        })
    }
}

/// 校验非空文本字段。
///
/// 用 `trim()` 判空：只含空白的名字在 UI 与日志里等于没有名字，允许它通过会让
/// 设备列表出现无法区分的条目。
fn validate_text(field: &str, value: &str, max_chars: usize) -> Result<(), IdentityError> {
    if value.trim().is_empty() {
        return Err(IdentityError::Invalid(format!("{field} 不能为空")));
    }
    if value.chars().count() > max_chars {
        return Err(IdentityError::Invalid(format!(
            "{field} 超过 {max_chars} 个字符"
        )));
    }
    Ok(())
}

/// 校验并去重能力集合。
///
/// 用 [`BTreeSet`] 而不是 `HashSet`：输出顺序稳定，能力版本比较与日志、
/// 快照都不依赖哈希种子。
fn collect_capabilities(
    capabilities: impl IntoIterator<Item = impl Into<String>>,
) -> Result<BTreeSet<String>, IdentityError> {
    let mut set = BTreeSet::new();
    for raw in capabilities {
        let name = raw.into();
        if name.trim().is_empty() || name.chars().count() > MAX_CAPABILITY_CHARS {
            return Err(IdentityError::InvalidCapability(name));
        }
        set.insert(name);
    }
    Ok(set)
}

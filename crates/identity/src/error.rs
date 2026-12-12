//! 身份与设备错误。

use thiserror::Error;

/// 身份层结构化错误。
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum IdentityError {
    /// 设备未注册或已被移除。
    #[error("设备不存在: {0}")]
    UnknownDevice(String),
    /// 设备已被撤销，票据与会话都不可继续使用。
    #[error("设备已撤销: {0}")]
    DeviceRevoked(String),
    /// 会话票据过期。
    #[error("票据已过期")]
    TicketExpired,
    /// 票据签名或绑定信息不匹配。
    #[error("票据无效")]
    TicketInvalid,
    /// 设备属于其它账号，禁止跨账号复用。
    #[error("设备不属于该账号")]
    AccountMismatch,
    /// 协议版本不受支持。
    #[error("协议版本不受支持: {0}")]
    UnsupportedProtocol(u16),
    /// 输入字段非法。
    #[error("非法输入: {0}")]
    Invalid(String),
    /// 同一 `device_id` 已注册在同一账号下。
    ///
    /// 重复注册不是“更新”：设备记录的 `account_id` 建立后不可变，能力与活跃时间
    /// 必须走 [`crate::DeviceRecord::update_capabilities`] / `touch`，否则调用方会
    /// 以为自己在改记录，实际可能覆盖撤销状态。
    #[error("设备已注册: {0}")]
    AlreadyRegistered(String),
    /// 单账号设备数超过上限。
    ///
    /// 默认策略是淘汰最久未活跃的设备（见
    /// [`crate::DeviceRegistry::enforce_max_devices`]）；本变体只在调用方选择
    /// “直接拒绝注册”而不是“淘汰旧设备”时使用。
    #[error("设备数量超过上限: {0}")]
    TooManyDevices(usize),
    /// 能力名称非法（空、仅空白或超长）。
    #[error("非法能力: {0}")]
    InvalidCapability(String),
    /// 设备快照文件的格式版本不受支持。
    ///
    /// 未知版本必须报错，**不能**当成空表加载：快照里含能力与撤销状态，
    /// “读成空表再回写”会把全部设备与撤销记录一起覆盖掉。
    #[error("设备快照版本不受支持: 找到 {found}，期望 {expected}")]
    UnsupportedSnapshotVersion {
        /// 文件里声明的版本（超出 `u32` 的值记为 `u32::MAX`，避免截断后误判为支持）。
        found: u32,
        /// 当前代码支持的版本（[`crate::SNAPSHOT_VERSION`]）。
        expected: u32,
    },
}

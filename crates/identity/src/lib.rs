//! # Rein 身份与设备
//!
//! 账号、设备与会话的身份规则（对应规范 3.2「多账号与设备身份」）。
//!
//! 目标是把当前 `insecure-dev` 的“客户端自报账号”收拢成一个可测试的纯逻辑层：
//! - 设备注册表持有 `platform / app_version / protocol_version / capabilities /
//!   capability_version / last_seen_at / revoked_at`；
//! - 连接票据（session ticket）绑定 `account_id + device_id + 过期时间`，由服务端签发，
//!   客户端不能自行伪造；
//! - 设备撤销后，同一设备的票据立即失效，已建立的会话必须被拒绝续用；
//! - 能力版本变化只影响增量协商，不允许把“设备能做什么”当成“用户已授权 AI 做什么”。
//!
//! 本 crate 不做网络、数据库和系统时钟读取：所有时间都由调用方以 `Timestamp` 传入，
//! 因此可以在单元测试里确定性地覆盖过期与撤销。
//!
//! 当前边界（不要误读）：
//! - 票据签名是**开发期对称摘要**，不是 HMAC / Ed25519，也没有密钥轮换；
//! - 注册表是内存实现：`persist` 只提供快照的序列化与加载校验（含版本门槛），
//!   文件读写、原子替换属于应用层，本 crate **不做任何 IO**；也没有多实例共享；
//! - 真实认证、TLS、账号登录流程仍未实现，账号来源必须是上层认证结果，
//!   绝不能回退到 `hello.requested_account_id`。
#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used, clippy::panic))]

pub mod account;
pub mod device;
pub mod error;
pub mod persist;
pub mod registry;
pub mod session;

pub use account::{
    ACCOUNTS_DIR, CACHE_DIR, ConnectionBinding, LOCAL_DB_FILE, PLUGIN_DATA_DIR, SYNC_STATE_DIR,
    account_data_dir,
};
pub use device::{CapabilityChange, DeviceRecord, MAX_PROTOCOL, MIN_PROTOCOL, Platform};
pub use error::IdentityError;
pub use persist::{DeviceSnapshot, InstallReport, SNAPSHOT_VERSION};
pub use registry::DeviceRegistry;
pub use session::{
    CapabilityNegotiation, MAX_SESSION_ID_CHARS, MAX_TICKET_ID_CHARS, SessionTicket, TicketIssuer,
    VerifiedSession,
};

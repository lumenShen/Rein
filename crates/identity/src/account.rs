//! 账号作用域：一条连接只绑定一个账号 + 一个设备（规范 3.2「账号隔离」）。
//!
//! 本模块只放**账号级**的纯逻辑，不碰文件系统：
//!
//! - 本地数据目录的相对路径如何由 `account_id` 推导（`app-data/accounts/{account_id}`）；
//! - 一条连接绑定的账号/设备如何校验客户端断言。
//!
//! 为什么需要这层：
//! - `hello.requested_account_id` 只是客户端断言，授权必须来自服务端认证结果；
//!   断言不匹配时返回 `ACCOUNT_MISMATCH` 是为了尽早发现“客户端串号”，而不是
//!   用断言决定账号；
//! - 多账号快速切换必须销毁旧连接及其订阅后重连，**不能**在同一条连接上换账号，
//!   否则旧账号的订阅、游标与在途命令会写进新账号的上下文；
//! - 退出登录要撤销连接、清理内存密钥、取消订阅、停止设备任务，但是否删除本地
//!   数据必须由用户明确选择，不能默认误删（目录按账号隔离正好支持“保留数据”）。

use rein_domain::ids::{AccountId, DeviceId};

use crate::error::IdentityError;

/// 本地账号目录的父目录名。
pub const ACCOUNTS_DIR: &str = "accounts";

/// 账号本地数据库文件名。
pub const LOCAL_DB_FILE: &str = "rein.db";

/// 账号插件数据子目录名。
pub const PLUGIN_DATA_DIR: &str = "plugin-data";

/// 账号缓存子目录名。
pub const CACHE_DIR: &str = "cache";

/// 账号同步状态子目录名（cursor、订阅与恢复状态）。
pub const SYNC_STATE_DIR: &str = "sync-state";

/// 账号在本地数据根下的相对目录，例如 `accounts/acc_0190…`。
///
/// `AccountId` 的 `Display` 是 `acc_<uuid>`，字符集固定为字母、数字、`_` 与 `-`，
/// 因此可以直接作为单层路径片段使用：不含路径分隔符、不含 `..`、不含盘符。
/// 这里仍然只返回字符串而不是拼绝对路径，避免把平台路径规则带进身份层。
#[must_use]
pub fn account_data_dir(account_id: AccountId) -> String {
    format!("{ACCOUNTS_DIR}/{account_id}")
}

/// 一条连接的身份绑定。
///
/// 创建后再校验 `hello` 里的自报字段；绑定本身不随连接存活期改变。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConnectionBinding {
    account_id: AccountId,
    device_id: DeviceId,
}

impl ConnectionBinding {
    /// 绑定账号与设备。
    ///
    /// 调用方应使用**已验证**的会话身份（[`crate::VerifiedSession`]）构造它，
    /// 而不是客户端自报的字段。
    #[must_use]
    pub const fn new(account_id: AccountId, device_id: DeviceId) -> Self {
        Self {
            account_id,
            device_id,
        }
    }

    /// 绑定的账号。
    #[must_use]
    pub const fn account_id(&self) -> AccountId {
        self.account_id
    }

    /// 绑定的设备。
    #[must_use]
    pub const fn device_id(&self) -> DeviceId {
        self.device_id
    }

    /// 校验 `hello` / `resume` 里的自报字段。
    ///
    /// 账号不一致 → [`IdentityError::AccountMismatch`]；设备不一致 →
    /// [`IdentityError::Invalid`]（这不是账号问题，用 `AccountMismatch` 会误导上层
    /// 去重试换账号）。
    ///
    /// 同一连接上的二次 `hello` 永远不合法：它要么与绑定一致（重复握手，协议层应
    /// 返回 `PROTOCOL_INVALID_FRAME`），要么不一致（试图换账号）。本方法只报告
    /// “断言是否与绑定一致”，拒绝二次握手由协议层按连接状态执行。
    pub fn assert_requested(
        &self,
        requested_account_id: AccountId,
        requested_device_id: DeviceId,
    ) -> Result<(), IdentityError> {
        if requested_account_id != self.account_id {
            return Err(IdentityError::AccountMismatch);
        }
        if requested_device_id != self.device_id {
            return Err(IdentityError::Invalid(
                "hello/resume 的设备与连接绑定不一致".to_owned(),
            ));
        }
        Ok(())
    }
}

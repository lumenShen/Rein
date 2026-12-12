//! 账号作用域验收测试：本地目录命名与连接绑定断言。
//!
//! 这些规则看似琐碎，但直接决定“账号数据是否会被写进别人的目录”和
//! “客户端能否在同一条连接上悄悄换账号”，因此必须由身份层给出可测的结论。

#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use rein_domain::ids::{AccountId, DeviceId};
use rein_identity::account::{
    ACCOUNTS_DIR, CACHE_DIR, LOCAL_DB_FILE, PLUGIN_DATA_DIR, SYNC_STATE_DIR,
};
use rein_identity::{ConnectionBinding, IdentityError, account_data_dir};

#[test]
fn account_data_dir_is_a_single_safe_segment() {
    let account = AccountId::new();
    let dir = account_data_dir(account);

    assert_eq!(dir, format!("{ACCOUNTS_DIR}/{account}"));
    assert!(
        dir.starts_with("accounts/acc_"),
        "目录名必须带账号前缀: {dir}"
    );
    // 恰好两层：父目录 + 账号目录。账号目录本身不能含分隔符或 `..`，
    // 否则拼接 app-data 时可能逃逸到别的账号甚至别的目录。
    let segments: Vec<&str> = dir.split('/').collect();
    assert_eq!(segments.len(), 2);
    assert!(!segments[1].contains(".."));
    assert!(!segments[1].contains('\\'));
    assert!(
        segments[1]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'),
        "账号目录名只允许字母、数字、下划线与连字符"
    );

    // 不同账号必须落到不同目录。
    assert_ne!(dir, account_data_dir(AccountId::new()));

    // 目录内的固定名称保持稳定（schema 与清理脚本依赖这些名字）。
    assert_eq!(LOCAL_DB_FILE, "rein.db");
    assert_eq!(PLUGIN_DATA_DIR, "plugin-data");
    assert_eq!(CACHE_DIR, "cache");
    assert_eq!(SYNC_STATE_DIR, "sync-state");
}

#[test]
fn connection_binding_rejects_account_or_device_switch() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let binding = ConnectionBinding::new(account, device);

    assert_eq!(binding.account_id(), account);
    assert_eq!(binding.device_id(), device);

    // 断言一致：握手可以继续。
    assert_eq!(binding.assert_requested(account, device), Ok(()));

    // 换账号：返回 AccountMismatch，让上层拒绝连接而不是悄悄切换上下文。
    assert_eq!(
        binding.assert_requested(AccountId::new(), device),
        Err(IdentityError::AccountMismatch)
    );
    // 换设备：属于请求字段错误，不是账号问题。
    assert!(matches!(
        binding.assert_requested(account, DeviceId::new()),
        Err(IdentityError::Invalid(_))
    ));
}

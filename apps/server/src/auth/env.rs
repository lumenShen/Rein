//! 认证的子模块：env

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::error::*;
#[allow(unused_imports)]
use super::release::*;
#[allow(unused_imports)]
use super::ticket::*;
#[allow(unused_imports)]
use super::*;

/// 读取环境变量的原始取值。
///
/// `Ok(None)` = 未设置（此时才允许用默认值），`Err` = 取值不是合法 UTF-8。
/// 统一走这一个入口，避免每个变量各写一遍“未设置 / 读失败”的分支而漏掉一种。
pub(crate) fn read_raw_var(name: &'static str) -> Result<Option<String>, AuthError> {
    match std::env::var(name) {
        Ok(raw) => Ok(Some(raw)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(error) => Err(AuthError::Env {
            name,
            detail: error.to_string(),
        }),
    }
}

/// 读取 `REIN_DEVICE_AUTOREGISTER`。
pub(crate) fn read_autoregister() -> Result<bool, AuthError> {
    match read_raw_var(ENV_DEVICE_AUTOREGISTER)?.as_deref() {
        None => Ok(false),
        Some(raw) => parse_autoregister(raw),
    }
}

/// 解析 `REIN_DEVICE_AUTOREGISTER` 的取值（空值视为未设置）。
///
/// 只接受 `0` / `1`：其它取值说明部署配置写错了，
/// 猜一个默认值会让“以为开了/以为关了”都变成事故。
pub(crate) fn parse_autoregister(raw: &str) -> Result<bool, AuthError> {
    match raw.trim() {
        "" | "0" => Ok(false),
        "1" => Ok(true),
        other => Err(AuthError::Env {
            name: ENV_DEVICE_AUTOREGISTER,
            detail: format!("只接受 0 或 1，实际为 {other:?}"),
        }),
    }
}

/// 十六进制密钥解析：`Err` 是给部署方看的原因。
///
/// 拆成独立的 `String` 错误而不是 [`AuthError`]，是为了让 [`SecretSetting::from_raw`]
/// 这个纯函数不必构造 `AuthError`（它只描述状态，不描述“拒绝启动”）。
pub(crate) fn parse_secret_hex(raw: &str) -> Result<[u8; 32], String> {
    let bytes = decode_hex(raw.trim()).map_err(str::to_owned)?;
    let secret: [u8; 32] = bytes
        .as_slice()
        .try_into()
        .map_err(|_| format!("期望 64 位十六进制（32 字节），实际 {} 字节", bytes.len()))?;
    Ok(secret)
}

/// 读取 `REIN_ALLOW_INSECURE_BIND`。
///
/// # Errors
///
/// 取值不是 `0` / `1` 时返回 [`AuthError::Env`]：覆盖开关关系安全边界，猜一个默认值
/// 会让“以为关了/以为开了”都变成事故。环境变量不是合法 UTF-8 时同样报错。
pub fn read_allow_insecure_bind() -> Result<bool, AuthError> {
    match std::env::var(ENV_ALLOW_INSECURE_BIND) {
        Ok(raw) => parse_allow_insecure_bind(Some(&raw)),
        Err(std::env::VarError::NotPresent) => Ok(false),
        Err(error) => Err(AuthError::Env {
            name: ENV_ALLOW_INSECURE_BIND,
            detail: error.to_string(),
        }),
    }
}

/// 解析 `REIN_ALLOW_INSECURE_BIND` 的取值（空值视为未设置）。
///
/// 单独拆成纯函数，让“哪些写法算开启”可以被单测固定：Rust 2024 里 `std::env::set_var`
/// 是 `unsafe`，测试不应通过改环境变量来覆盖这条安全开关。
pub(crate) fn parse_allow_insecure_bind(raw: Option<&str>) -> Result<bool, AuthError> {
    match raw.map(str::trim) {
        None | Some("") | Some("0") => Ok(false),
        Some("1") => Ok(true),
        Some(other) => Err(AuthError::Env {
            name: ENV_ALLOW_INSECURE_BIND,
            detail: format!("只接受 0 或 1，实际为 {other:?}"),
        }),
    }
}

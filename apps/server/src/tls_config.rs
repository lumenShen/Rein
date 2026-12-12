//! `REIN_TLS_MODE`：**谁终止 TLS** 的显式声明，以及“这份配置能不能发布”的判定。
//!
//! # 本服务不实现 TLS
//!
//! `axum::serve` 直接跑明文 HTTP/1.1（含 WebSocket 升级），本 crate 里没有任何 TLS 终止
//! 代码，也没有引入 TLS 依赖。票据是**连接级 bearer 凭证**：明文链路上任何能抓包的人都能
//! 重放它冒充账号，直到票据过期。正确的发布形态是由前置代理（nginx / Caddy / 云负载均衡）
//! 终止 TLS，并把明文回源到本进程所在的回环或内网地址。
//!
//! # 为什么“每次启动打一条警告”不够
//!
//! 警告是**可以忽略**的：它不改变进程行为，部署方在 CI 日志里刷过去、在容器平台里根本
//! 看不到 stderr，服务照样“启动成功”并对外提供明文端口。于是“有没有传输加密”这件事
//! 只能靠人记得检查清单——而人会忘。
//!
//! 因此把 TLS 终止方变成一条**声明**：
//!
//! - `REIN_ENV=production` 时必须显式写 `REIN_TLS_MODE=terminated-by-proxy`，否则拒绝启动
//!   （[`TlsViolation::NotDeclaredInProduction`]）；
//! - `dev` 下允许不声明（默认 [`TlsMode::Disabled`]，并在启动时打 warn）。
//!
//! 声明的价值不在“让进程多做一件事”，而在**把默认值从危险改成不可能**：不写就起不来，
//! 部署方必须做出选择；写错（拼错、写成 `tls`、写成空串）同样是拒绝启动，而不是静默
//! 落回“明文”。
//!
//! # 为什么是声明而不是“配置校验”
//!
//! 本进程无法验证前置代理是否真的终止了 TLS（它只看到回环上的明文）。这条声明是**部署
//! 契约**，不是运行期事实：它买到的保证是“没有人能在没做选择的情况下把明文端口发布出去”，
//! 而不是“TLS 一定生效”。代码与文档都不应把它说成后者。
//!
//! 判定是**纯函数**（[`tls_violations`] / [`validate`]）：不读环境变量、不碰进程状态，
//! 因此每条不变式都能用参数化单测覆盖，而不是只能“起一个进程看它退不退出”。这与
//! [`crate::store_config::server_store_violations`] 的组织方式一致；环境变量的读取集中在
//! [`TlsMode::from_env`]。

use std::fmt;

use crate::auth::ReleaseEnv;

/// 环境变量名：TLS 终止方声明。
pub const ENV_TLS_MODE: &str = "REIN_TLS_MODE";

/// `disabled`：本进程直接对外提供明文 HTTP/WS（仅允许在 `dev` 下出现）。
pub const TLS_MODE_DISABLED: &str = "disabled";

/// `terminated-by-proxy`：前置代理终止 TLS，明文只回源到本进程。
pub const TLS_MODE_TERMINATED_BY_PROXY: &str = "terminated-by-proxy";

/// 可接受的取值，出现在“取值非法”的拒绝消息里。
///
/// 显式列举而不是让人去翻文档：拒绝启动的那一行是部署方唯一会读的东西。
pub const ACCEPTED_TLS_VALUES: &[&str] = &[TLS_MODE_DISABLED, TLS_MODE_TERMINATED_BY_PROXY];

/// TLS 终止方。
///
/// 只有两个取值，因为本进程只有两种真实形态：要么明文对外（开发），要么明文只回源
/// （生产，TLS 在代理上）。**没有**“本进程终止 TLS”这一项——它没有实现。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TlsMode {
    /// 未声明 TLS 终止方：本进程的端口就是对外入口（仅 `dev` 允许）。
    #[default]
    Disabled,
    /// 声明由前置代理终止 TLS；本进程仍只监听明文，部署方负责把明文限制在回环/内网。
    TerminatedByProxy,
}

impl TlsMode {
    /// 线上名（启动摘要与 `/v1/protocol` 的 `tls_mode` 字段）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Disabled => TLS_MODE_DISABLED,
            Self::TerminatedByProxy => TLS_MODE_TERMINATED_BY_PROXY,
        }
    }

    /// 是否声明了“前置代理终止 TLS”。
    #[must_use]
    pub const fn is_terminated_by_proxy(self) -> bool {
        matches!(self, Self::TerminatedByProxy)
    }

    /// 解析 `REIN_TLS_MODE` 的取值（纯函数，不读环境变量）。
    ///
    /// - 未设置 → [`TlsMode::Disabled`]（`dev` 的默认值；`production` 会由
    ///   [`tls_violations`] 拒绝）；
    /// - `disabled` / `terminated-by-proxy`（两侧空白忽略）→ 对应变体；
    /// - 其他任何取值（含**显式空串**）→ [`TlsModeError::Unknown`]。
    ///
    /// # 为什么空串必须报错（与 `REIN_SERVER_STORE` 相反）
    ///
    /// 这是安全开关，失败方向必须与 `REIN_ENV` 一致：部署脚本里一个未展开的
    /// `REIN_TLS_MODE=`（例如 `${TLS_MODE}` 变量拼错）如果被当成“未设置 → disabled”，
    /// 就会把一份本想声明“前置代理终止 TLS”的配置静默变成明文入口。默认值只允许出现在
    /// **变量缺失**这一种情况。
    ///
    /// # Errors
    ///
    /// 取值未识别时返回 [`TlsModeError::Unknown`]。
    pub fn parse(raw: Option<&str>) -> Result<Self, TlsModeError> {
        let Some(raw) = raw else {
            return Ok(Self::Disabled);
        };
        let trimmed = raw.trim();
        if trimmed == TLS_MODE_DISABLED {
            return Ok(Self::Disabled);
        }
        if trimmed == TLS_MODE_TERMINATED_BY_PROXY {
            return Ok(Self::TerminatedByProxy);
        }
        Err(TlsModeError::Unknown {
            raw: trimmed.to_owned(),
        })
    }

    /// 从环境变量读取并做发布判定（语法 + 门槛）。
    ///
    /// # Errors
    ///
    /// - 取值未识别（含空串）；
    /// - 环境变量不是合法 UTF-8（Windows 上可能出现）；
    /// - 声明 `production` 却没有声明 `terminated-by-proxy`。
    pub fn from_env(env: ReleaseEnv) -> Result<Self, TlsConfigError> {
        let raw = match std::env::var(ENV_TLS_MODE) {
            Ok(raw) => Some(raw),
            Err(std::env::VarError::NotPresent) => None,
            Err(std::env::VarError::NotUnicode(_)) => return Err(TlsConfigError::NotUnicode),
        };
        let mode = Self::parse(raw.as_deref()).map_err(TlsConfigError::Mode)?;
        validate(env, mode)?;
        Ok(mode)
    }
}

impl fmt::Display for TlsMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// `REIN_TLS_MODE` 的取值错误。
///
/// `Display` 就是拒绝启动时打印的那一行，所以它必须同时说清三件事：改哪个变量、允许哪些值、
/// **为什么这件事不能糊弄过去**（本服务不实现 TLS）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TlsModeError {
    /// 未识别的取值（含显式空串，原样回显）。
    Unknown {
        /// 原始取值；空串也会出现在这里，消息里用 `""` 表示。
        raw: String,
    },
}

impl fmt::Display for TlsModeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unknown { raw } => write!(
                f,
                "{ENV_TLS_MODE}={raw:?} 无法识别：可接受的值为 {}；\
                 本服务不实现 TLS，明文端口必须由前置代理终止 TLS，请显式声明谁来终止",
                accepted_values()
            ),
        }
    }
}

impl std::error::Error for TlsModeError {}

/// 可接受取值的可读清单（用于拒绝消息与测试断言）。
#[must_use]
pub fn accepted_values() -> String {
    let mut values = String::new();
    for (index, value) in ACCEPTED_TLS_VALUES.iter().enumerate() {
        if index > 0 {
            values.push_str(" / ");
        }
        values.push('`');
        values.push_str(value);
        values.push('`');
    }
    values
}

/// 一条“TLS 声明”违规。
///
/// 与 [`crate::auth::ProductionViolation`] 一样，`Display` 必须给**可操作的**改正动作：
/// 改哪个变量、改成什么值。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TlsViolation {
    /// `production` 下没有声明 `REIN_TLS_MODE=terminated-by-proxy`。
    ///
    /// 这是本模块存在的全部理由：不声明就意味着“明文的对外端口”，而进程不会自己发现
    /// 这一点（它只看到自己绑定成功、`/healthz` 正常）。
    NotDeclaredInProduction,
}

impl fmt::Display for TlsViolation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotDeclaredInProduction => write!(
                f,
                "缺少 {ENV_TLS_MODE}={TLS_MODE_TERMINATED_BY_PROXY}：本服务不实现 TLS，\
                 生产部署必须由前置代理终止 TLS 并显式声明；未声明时进程只提供明文 HTTP/WS，\
                 票据可被抓包重放冒充账号"
            ),
        }
    }
}

/// 生产模式不变式：`production` 必须是 [`TlsMode::TerminatedByProxy`]。
///
/// 纯函数（不读环境变量）。`dev` 恒返回空：本机开发直接连明文端口是刻意的。
///
/// 注意这里判定的是“**声明**有没有做”，不是“TLS 有没有生效”——后者本进程无法验证
/// （见模块文档）。
#[must_use]
pub fn tls_violations(env: ReleaseEnv, mode: TlsMode) -> Vec<TlsViolation> {
    if !env.is_production() || mode.is_terminated_by_proxy() {
        return Vec::new();
    }
    vec![TlsViolation::NotDeclaredInProduction]
}

/// 启动门槛的合并入口（纯函数）：语法已解析，只做发布判定。
///
/// `from_env` 与测试共用它，因此“`production` 缺声明就拒绝”这条规则只有一份实现。
///
/// # Errors
///
/// 返回 [`TlsConfigError::Production`]（内含全部违规项）。
pub fn validate(env: ReleaseEnv, mode: TlsMode) -> Result<(), TlsConfigError> {
    let violations = tls_violations(env, mode);
    if violations.is_empty() {
        Ok(())
    } else {
        Err(TlsConfigError::Production(violations))
    }
}

/// TLS 声明配置错误（语法错误与发布违规合并成一个类型，`main` 只看一个 `Err`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TlsConfigError {
    /// 取值无法解析。
    Mode(TlsModeError),
    /// 环境变量不是合法 UTF-8。
    NotUnicode,
    /// 声明了 `production` 却没有声明 TLS 终止方。
    Production(Vec<TlsViolation>),
}

impl fmt::Display for TlsConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Mode(error) => f.write_str(&error.to_string()),
            Self::NotUnicode => write!(
                f,
                "{ENV_TLS_MODE} 不是合法的 UTF-8 字符串：拒绝启动（TLS 终止方必须是明文配置）"
            ),
            Self::Production(violations) => {
                let reasons: Vec<String> = violations.iter().map(ToString::to_string).collect();
                f.write_str(&reasons.join("；"))
            }
        }
    }
}

impl std::error::Error for TlsConfigError {}

#[cfg(test)]
mod tests {
    // 测试断言用 unwrap/expect 是刻意的：断言失败要立刻指出哪一条不变式破了。
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn unset_defaults_to_disabled_and_is_allowed_in_dev() {
        assert_eq!(TlsMode::parse(None).unwrap(), TlsMode::Disabled);
        assert!(validate(ReleaseEnv::Dev, TlsMode::Disabled).is_ok());
    }

    #[test]
    fn production_requires_explicit_terminated_by_proxy() {
        assert_eq!(
            tls_violations(ReleaseEnv::Production, TlsMode::Disabled),
            vec![TlsViolation::NotDeclaredInProduction]
        );
        assert!(validate(ReleaseEnv::Production, TlsMode::TerminatedByProxy).is_ok());
    }

    #[test]
    fn empty_value_is_rejected_instead_of_defaulting() {
        let error = TlsMode::parse(Some("")).expect_err("显式空串必须拒绝");
        let message = error.to_string();
        assert!(message.contains(ENV_TLS_MODE), "消息要指名变量: {message}");
        assert!(
            message.contains(TLS_MODE_TERMINATED_BY_PROXY),
            "消息要列出可接受值: {message}"
        );
        assert!(
            message.contains("不实现 TLS"),
            "消息要说清本服务不实现 TLS: {message}"
        );
    }
}

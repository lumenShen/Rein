//! 认证的子模块：mode

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::error::*;
#[allow(unused_imports)]
use super::release::*;
#[allow(unused_imports)]
use super::*;

/// 认证模式。
///
/// `InsecureDev` 只允许本机开发：任何能连到端口的人都能读任意账号的数据
/// （见 [`crate::INSECURE_DEV_AUTH_MODE`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMode {
    /// 不做认证，账号取自客户端自报的 `hello.requested_account_id`。
    InsecureDev,
    /// 连接票据认证：账号与设备来自服务端验证过的票据。
    Ticket,
}

impl AuthMode {
    /// 线上名（`/v1/protocol` 的 `auth_mode`）。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InsecureDev => crate::INSECURE_DEV_AUTH_MODE,
            Self::Ticket => TICKET_AUTH_MODE,
        }
    }

    /// 解析 `REIN_AUTH_MODE` 的取值，未识别的一律报错而不是猜一个默认值。
    ///
    /// 拼写错误（例如 `Ticket` / `tickets`）如果被静默当成默认值，部署方会以为
    /// 认证已开启，实际仍是 `insecure-dev`。
    pub fn parse(raw: &str) -> Result<Self, AuthError> {
        match raw.trim() {
            "" => Ok(Self::InsecureDev),
            value if value == crate::INSECURE_DEV_AUTH_MODE => Ok(Self::InsecureDev),
            value if value == TICKET_AUTH_MODE => Ok(Self::Ticket),
            other => Err(AuthError::UnknownMode(other.to_owned())),
        }
    }
}

impl fmt::Display for AuthMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// 发布环境（`REIN_ENV`）。
///
/// `Dev` 是本机开发的默认值；`Production` 会强制一组发布不变式（见
/// [`production_violations`]），任何一条不满足都拒绝启动。
///
/// # 为什么是一个独立的环境变量，而不是“让部署方自觉设 ticket”
///
/// 见模块文档“为什么发布必须是一条显式声明”。一句话：`REIN_AUTH_MODE` 的默认值就是
/// 不安全的那个，所以“忘记配置”无法与“故意这么配”区分。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReleaseEnv {
    /// 本机开发（默认）：认证可以不启用，但不允许声明自己可发布。
    Dev,
    /// 生产：只接受票据认证，且不允许任何削弱认证的开关。
    Production,
}

impl ReleaseEnv {
    /// 线上名，出现在 `/v1/protocol` 的 `env` 与启动摘要里。
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Dev => "dev",
            Self::Production => "production",
        }
    }

    /// 是否声明为生产环境。
    #[must_use]
    pub const fn is_production(self) -> bool {
        matches!(self, Self::Production)
    }

    /// 解析 `REIN_ENV`，只接受 `dev` / `production`。
    ///
    /// # Errors
    ///
    /// 其他任何取值（含显式空串）都返回 [`AuthError::UnknownReleaseEnv`]。
    ///
    /// # 为什么这里连空串都算错误（与 [`AuthMode::parse`] 相反）
    ///
    /// 两级配置的失败方向必须不同。`REIN_AUTH_MODE` 空串落到 `insecure-dev`，是“更不安全
    /// 但至少能跑本机开发”；而 `REIN_ENV=` 空串如果落到 `dev`，等于**把生产部署静默降级成
    /// 开发环境**——认证门槛、绑定门槛全部按 dev 判定，而进程看起来一切正常。发布环境
    /// 的默认值必须出现在“变量缺失”这一种情况，其余一律拒绝启动。
    pub fn parse(raw: &str) -> Result<Self, AuthError> {
        match raw.trim() {
            "dev" => Ok(Self::Dev),
            "production" => Ok(Self::Production),
            other => Err(AuthError::UnknownReleaseEnv(other.to_owned())),
        }
    }
}

impl fmt::Display for ReleaseEnv {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

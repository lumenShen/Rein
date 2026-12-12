//! 认证的子模块：bind

#[allow(unused_imports)]
use super::env::*;
#[allow(unused_imports)]
use super::error::*;
#[allow(unused_imports)]
use super::mode::*;
#[allow(unused_imports)]
use super::*;

/// 启动期绑定判定的结果。
///
/// 唯一需要调用方区别对待的只有 [`BindAllowance::InsecureOverride`]：它是“配置有风险但被
/// 显式覆盖”的状态，必须每次启动都打印警告；把它和 [`BindAllowance::Safe`] 合并成
/// `()` 会让警告依赖调用方记性。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BindAllowance {
    /// 组合本身安全：`insecure-dev` 绑在回环地址上，或任意 `ticket` 模式的绑定。
    Safe,
    /// `insecure-dev` 绑定非回环地址，被 `REIN_ALLOW_INSECURE_BIND=1` 显式放行。
    InsecureOverride(SocketAddr),
}

/// `insecure-dev` 是否允许监听该地址。
///
/// 纯函数：不读环境变量、不碰进程状态，因此绑定策略可以被单测钉住，而不是只能启动进程验证。
///
/// # Errors
///
/// `AuthMode::InsecureDev` + 非回环地址时返回 [`AuthError::InsecureBind`]。
///
/// # 为什么按 IP 判断而不是按字符串
///
/// 调用方先把 `REIN_BIND`（可能是 `localhost:8080`）解析成 [`SocketAddr`] 再进来，
/// 判定只看真正会监听的 IP：`SocketAddr::ip().is_loopback()` 覆盖 `127.0.0.0/8` 与 `::1`，
/// 而 `0.0.0.0` / `::` / 局域网地址一律视为“对外可达”。按字符串比较会漏掉 `127.0.0.5`
/// 与 `localhost` 这类等价写法。
pub fn bind_is_allowed(mode: AuthMode, addr: &SocketAddr) -> Result<(), AuthError> {
    match mode {
        // ticket 模式有服务端能验证的身份，监听范围由部署方决定（TLS 尚未实现，但那是另一件事）。
        AuthMode::Ticket => Ok(()),
        AuthMode::InsecureDev if addr.ip().is_loopback() => Ok(()),
        AuthMode::InsecureDev => Err(AuthError::InsecureBind { addr: *addr }),
    }
}

/// 完整启动门槛：`Err` 表示必须拒绝启动，`Ok(InsecureOverride)` 表示放行但必须告警。
///
/// `allow_insecure_bind` 来自 `REIN_ALLOW_INSECURE_BIND`（见 [`read_allow_insecure_bind`]）。
/// 覆盖只对 [`AuthError::InsecureBind`] 生效：其它配置错误不能被“覆盖开关”顺带压掉。
///
/// # 为什么覆盖开关要看 `ReleaseEnv`
///
/// 覆盖开关的本意是“在受控联调机上明知有风险地放行”。生产环境没有这种场景：声明
/// `REIN_ENV=production` 之后仍然以 `insecure-dev` 对外监听，就是一条无认证的写入口，
/// 无论谁打过哪个开关。因此这里把环境作为判定输入——`Production` 下
/// `allow_insecure_bind` 完全不参与决策，而不是“由调用方记得别传 true”。
///
/// # Errors
///
/// 不允许覆盖、而地址又不在允许集合内时返回 [`AuthError::InsecureBind`]。
pub fn bind_allowance(
    env: ReleaseEnv,
    mode: AuthMode,
    addr: &SocketAddr,
    allow_insecure_bind: bool,
) -> Result<BindAllowance, AuthError> {
    match bind_is_allowed(mode, addr) {
        Ok(()) => Ok(BindAllowance::Safe),
        // `env == ReleaseEnv::Dev` 是硬条件：生产下覆盖开关不生效。
        Err(AuthError::InsecureBind { addr: refused })
            if allow_insecure_bind && env == ReleaseEnv::Dev =>
        {
            Ok(BindAllowance::InsecureOverride(refused))
        }
        Err(error) => Err(error),
    }
}

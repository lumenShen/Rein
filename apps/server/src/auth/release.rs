//! 认证的子模块：release

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::env::*;
#[allow(unused_imports)]
use super::error::*;
#[allow(unused_imports)]
use super::mode::*;
#[allow(unused_imports)]
use super::*;

/// `REIN_SERVER_SECRET` 的启动期状态（区分“没设置”与“设置了但不可用”）。
///
/// 两种失败给部署方的动作不同（补一个变量 vs 修一个变量的格式），合并成一个
/// `Option<[u8; 32]>` 会让启动提示退化成“密钥有问题”，等于让部署方去猜。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SecretSetting {
    /// 环境变量未设置。
    Missing,
    /// 已设置但无法使用；`String` 是给部署方看的原因。
    Invalid(String),
    /// 64 位十六进制、32 字节。
    Valid([u8; 32]),
}

impl SecretSetting {
    /// 从原始取值构造。纯函数：不读环境变量，因此“哪些写法算合法”可以被单测钉住
    /// （Rust 2024 里 `std::env::set_var` 是 `unsafe`，测试无法安全地改环境变量）。
    #[must_use]
    pub fn from_raw(raw: Option<&str>) -> Self {
        match raw {
            None => Self::Missing,
            Some(text) => match parse_secret_hex(text) {
                Ok(secret) => Self::Valid(secret),
                Err(reason) => Self::Invalid(reason),
            },
        }
    }

    /// 可用的密钥（仅 [`SecretSetting::Valid`]）。
    #[must_use]
    pub const fn secret(&self) -> Option<[u8; 32]> {
        match self {
            Self::Valid(secret) => Some(*secret),
            Self::Missing | Self::Invalid(_) => None,
        }
    }
}

/// 启动期读到的、与“这份配置能不能发布”有关的全部输入。
///
/// 它是一份**数据快照**而不是“读环境变量的入口”：判定逻辑只看它
/// （[`production_violations`]），这样参数化测试不需要动进程环境。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseConfig {
    /// `REIN_ENV`。
    pub env: ReleaseEnv,
    /// `REIN_AUTH_MODE`。
    pub auth_mode: AuthMode,
    /// `REIN_SERVER_SECRET`。
    pub secret: SecretSetting,
    /// `REIN_DEVICE_AUTOREGISTER`。
    pub device_autoregister: bool,
    /// `REIN_ALLOW_INSECURE_BIND`。
    pub allow_insecure_bind: bool,
    /// `REIN_DEVICES_FILE`：设备快照文件（未设置 = 只存在内存）。
    pub devices_file: DevicesFileSetting,
}

impl ReleaseConfig {
    /// 从环境变量读取。
    ///
    /// 只做“读取 + 语法解析”，不做发布判定：判定在 [`production_violations`]，这样
    /// “哪些组合算非法发布”可以脱离进程状态测试。
    ///
    /// # Errors
    ///
    /// - `REIN_ENV` / `REIN_AUTH_MODE` 取值未识别；
    /// - `REIN_DEVICE_AUTOREGISTER` / `REIN_ALLOW_INSECURE_BIND` 不是 `0` / `1`；
    /// - 环境变量不是合法 UTF-8（Windows 上可能出现）。
    pub fn from_env() -> Result<Self, AuthError> {
        let env = match read_raw_var(ENV_RELEASE)? {
            Some(raw) => ReleaseEnv::parse(&raw)?,
            None => ReleaseEnv::Dev,
        };
        let auth_mode = match read_raw_var(ENV_AUTH_MODE)? {
            Some(raw) => AuthMode::parse(&raw)?,
            None => AuthMode::InsecureDev,
        };
        // 先按 `Option<&str>` 交出原始值：`SecretSetting` 自己区分“没设置”与“格式错”。
        let secret_raw = read_raw_var(ENV_SERVER_SECRET)?;
        let secret = SecretSetting::from_raw(secret_raw.as_deref());
        let devices_raw = read_raw_var(ENV_DEVICES_FILE)?;
        Ok(Self {
            env,
            auth_mode,
            secret,
            device_autoregister: read_autoregister()?,
            allow_insecure_bind: read_allow_insecure_bind()?,
            devices_file: DevicesFileSetting::from_raw(devices_raw.as_deref()),
        })
    }
}

/// 一条“生产模式不变式”违规。
///
/// 每个变体都对应**可操作的**改正动作（改哪个变量、改成什么），因为这条信息会原样出现在
/// 拒绝启动的 stderr 里；写成“生产配置非法”只会让人去翻源码。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProductionViolation {
    /// 认证模式不是 `ticket`（显式写 `insecure-dev` 同样算违规，不是“覆盖”）。
    AuthModeNotTicket {
        /// 实际读到的模式。
        actual: AuthMode,
    },
    /// 缺少 `REIN_SERVER_SECRET`。
    MissingSecret,
    /// `REIN_SERVER_SECRET` 不是 64 位十六进制。
    InvalidSecret(String),
    /// 生产环境仍设置了 `REIN_ALLOW_INSECURE_BIND`。
    InsecureBindOverride,
    /// 生产环境打开了 `REIN_DEVICE_AUTOREGISTER`。
    DeviceAutoregister,
    /// 生产环境没有配置 `REIN_DEVICES_FILE`（设备只会存在内存，重启即全部丢失）。
    DevicesFileMissing,
    /// 生产环境的写路径后端不持久化（`REIN_SERVER_STORE` 未设为 `sqlite:<path>`）。
    ///
    /// 由 `crate::store_config::server_store_violations` 产出（判定与 `ReleaseConfig` 分开，
    /// 因为后端配置在装配顺序上先于认证构造被解析，理由见该模块的文档）。
    ServerStoreNotPersistent {
        /// 实际选用的后端取值（`memory` / `sqlite:<path>`）。
        actual: String,
    },
}

impl fmt::Display for ProductionViolation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AuthModeNotTicket { actual } => write!(
                f,
                "{ENV_AUTH_MODE}={actual} 不能发布：必须显式设为 {TICKET_AUTH_MODE}（生产不允许覆盖）"
            ),
            Self::MissingSecret => write!(
                f,
                "缺少 {ENV_SERVER_SECRET}：生产环境必须提供 64 位十六进制密钥（32 字节）"
            ),
            Self::InvalidSecret(reason) => write!(
                f,
                "{ENV_SERVER_SECRET} 非法（{reason}）：必须是 64 位十六进制密钥（32 字节）"
            ),
            Self::InsecureBindOverride => write!(
                f,
                "{ENV_ALLOW_INSECURE_BIND} 在生产环境不生效也不该出现：请删除该变量，\
                 并改用 {TICKET_AUTH_MODE} 认证"
            ),
            Self::DeviceAutoregister => write!(
                f,
                "{ENV_DEVICE_AUTOREGISTER}=1 在生产环境被禁止：任意持票设备自助注册会让\
                 账号边界由持票人自己划定，必须设为 0 或删除该变量"
            ),
            Self::DevicesFileMissing => write!(
                f,
                "缺少 {ENV_DEVICES_FILE}：生产环境必须把设备注册表持久化到文件，\
                 否则每次重启都会丢掉全部设备（票据全部失效、所有设备都要重新配对）"
            ),
            Self::ServerStoreNotPersistent { actual } => write!(
                f,
                "{ENV_SERVER_STORE}={actual} 不能发布：内存后端重启即丢序号、幂等记录与\
                 会话归属（客户端 cursor 会永久错位）；必须设为 sqlite:<path>"
            ),
        }
    }
}

/// 生产模式不变式：返回全部违规项（空 = 允许按 production 启动）。
///
/// 纯函数：不读环境变量、不碰进程状态，因此每条不变式都能被参数化单测覆盖，
/// 而不是只能靠“起一个进程看它退不退出”。
///
/// 设计要点：
/// - **不做短路**：一次返回全部问题，部署方改一轮就能过，而不是改一条重启一次；
/// - `dev` 恒返回空：这些规则只约束“声明了要发布”的配置，本机开发不受影响；
/// - 检查 `allow_insecure_bind` 本身（而不是“非回环绑定”）：生产里这个变量唯一的作用
///   就是削弱认证，出现即说明部署方的心智模型与发布要求不符，早点失败比“默默不生效”好。
#[must_use]
pub fn production_violations(config: &ReleaseConfig) -> Vec<ProductionViolation> {
    if !config.env.is_production() {
        return Vec::new();
    }
    let mut violations = Vec::new();
    if config.auth_mode != AuthMode::Ticket {
        violations.push(ProductionViolation::AuthModeNotTicket {
            actual: config.auth_mode,
        });
    }
    match &config.secret {
        SecretSetting::Missing => violations.push(ProductionViolation::MissingSecret),
        SecretSetting::Invalid(reason) => {
            violations.push(ProductionViolation::InvalidSecret(reason.clone()));
        }
        SecretSetting::Valid(_) => {}
    }
    if config.allow_insecure_bind {
        violations.push(ProductionViolation::InsecureBindOverride);
    }
    if config.device_autoregister {
        violations.push(ProductionViolation::DeviceAutoregister);
    }
    // 设备持久化是发布要求的一部分：没有文件时注册表只存在内存，重启即丢，
    // 而进程本身看起来完全正常（`/healthz` 正常、日志正常）。这类“重启即丢身份”
    // 的失败方式无法在运行期被发现，只能在启动门槛上拦。
    if !config.devices_file.is_configured() {
        violations.push(ProductionViolation::DevicesFileMissing);
    }
    violations
}

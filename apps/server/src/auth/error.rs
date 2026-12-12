//! 认证的子模块：error

#[allow(unused_imports)]
use super::consts::*;
#[allow(unused_imports)]
use super::mode::*;
#[allow(unused_imports)]
use super::release::*;
#[allow(unused_imports)]
use super::*;

/// 认证配置与票据校验的结构化错误。
///
/// 每个变体都对应一个**可操作的**原因：启动失败时进程必须打印到 stderr，
/// 让部署方知道改哪个环境变量；握手失败时只把“票据无效”这类安全消息回给客户端。
#[derive(Debug)]
pub enum AuthError {
    /// `REIN_AUTH_MODE` 取值未识别。
    UnknownMode(String),
    /// `REIN_ENV` 取值未识别（含显式空串）。
    UnknownReleaseEnv(String),
    /// 生产模式违反发布不变式：拒绝启动，一次列出全部原因。
    Production(Vec<ProductionViolation>),
    /// 生产模式下仍在使用 `insecure-dev` 认证（启动门槛本应已拒绝的防御性分支）。
    InsecureAuthInProduction,
    /// 读取环境变量失败（非 UTF-8 等），或取值不在允许集合内。
    Env {
        /// 变量名。
        name: &'static str,
        /// 具体原因。
        detail: String,
    },
    /// ticket 模式缺少 `REIN_SERVER_SECRET`。
    MissingSecret,
    /// `REIN_SERVER_SECRET` 不是 64 位十六进制或无法使用。
    InvalidSecret(String),
    /// 票据签发器构造失败（例如全零密钥、非正有效期）。
    TicketIssuer(IdentityError),
    /// 设备快照加载失败（启动期）。
    ///
    /// production 下必须拒绝启动：空表意味着“所有设备都已丢失”，而服务看起来一切正常。
    DevicesStore(DeviceStoreError),
    /// 设备变更（注册/撤销）无法落盘。
    DeviceTable(DeviceTableError),
    /// 握手请求没有 `?ticket=`。
    MissingTicket,
    /// 票据不是十六进制或不是合法的 `SessionTicket` JSON。
    MalformedTicket(String),
    /// 票据校验失败（签名 / 过期 / 设备 / 账号绑定）。
    Ticket(IdentityError),
    /// 当前没有启用 ticket 认证，却尝试校验票据。
    TicketModeRequired,
    /// ticket 模式下没有已认证身份，却要建立会话。
    SessionNotAuthenticated,
    /// `insecure-dev` 模式绑定了非回环地址：任何能连到端口的人都能读任意账号。
    InsecureBind {
        /// 被拒绝的监听地址。
        addr: SocketAddr,
    },
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownMode(value) => write!(
                f,
                "{ENV_AUTH_MODE} 取值非法: {value:?}（只接受 {:?} 或 {:?}）",
                crate::INSECURE_DEV_AUTH_MODE,
                TICKET_AUTH_MODE
            ),
            Self::Env { name, detail } => write!(f, "读取环境变量 {name} 失败: {detail}"),
            Self::UnknownReleaseEnv(value) => write!(
                f,
                "{ENV_RELEASE} 取值非法: {value:?}（只接受 {:?} 或 {:?}）",
                ReleaseEnv::Dev.as_str(),
                ReleaseEnv::Production.as_str()
            ),
            Self::Production(violations) => {
                // 一次列出全部违规项：这个字符串会直接进 stderr 与日志，是部署方唯一的线索。
                write!(
                    f,
                    "{ENV_RELEASE}={} 拒绝启动（{} 项不满足发布要求）: ",
                    ReleaseEnv::Production.as_str(),
                    violations.len()
                )?;
                for (index, violation) in violations.iter().enumerate() {
                    if index > 0 {
                        f.write_str("；")?;
                    }
                    write!(f, "{violation}")?;
                }
                Ok(())
            }
            Self::InsecureAuthInProduction => write!(
                f,
                "生产模式（{ENV_RELEASE}={}）下不允许 {} 认证：账号必须来自服务端验签的连接票据",
                ReleaseEnv::Production.as_str(),
                crate::INSECURE_DEV_AUTH_MODE
            ),
            Self::MissingSecret => write!(
                f,
                "ticket 模式必须设置 {ENV_SERVER_SECRET}（64 位十六进制密钥）；\
                 缺少密钥时拒绝启动，不会静默降级为 {}",
                crate::INSECURE_DEV_AUTH_MODE
            ),
            Self::InvalidSecret(reason) => {
                write!(f, "{ENV_SERVER_SECRET} 非法: {reason}")
            }
            Self::TicketIssuer(error) => write!(f, "票据签发器初始化失败: {error}"),
            Self::DevicesStore(error) => write!(f, "设备注册表无法加载: {error}"),
            Self::DeviceTable(error) => write!(f, "设备变更失败: {error}"),
            Self::MissingTicket => {
                write!(f, "缺少连接票据（握手 query 参数 {TICKET_QUERY_PARAM}）")
            }
            Self::MalformedTicket(reason) => write!(f, "票据无法解析: {reason}"),
            Self::Ticket(error) => write!(f, "票据校验失败: {error}"),
            Self::TicketModeRequired => {
                write!(f, "当前不是 {TICKET_AUTH_MODE} 模式，不能校验票据")
            }
            Self::SessionNotAuthenticated => {
                write!(f, "ticket 模式下缺少已认证的票据身份，拒绝建立会话")
            }
            Self::InsecureBind { addr } => write!(
                f,
                "{} 模式只允许绑定回环地址（127.0.0.1 / ::1 / localhost），拒绝绑定 {addr}：\
                 事件与票据明文传输、账号可被冒充，任何能连到端口的人都能读任意账号。\
                 受控环境如确需强制放行，请设置 {ENV_ALLOW_INSECURE_BIND}=1（启动时会持续告警）",
                crate::INSECURE_DEV_AUTH_MODE
            ),
        }
    }
}

impl std::error::Error for AuthError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::TicketIssuer(error) | Self::Ticket(error) => Some(error),
            Self::DevicesStore(error) => Some(error),
            Self::DeviceTable(error) => Some(error),
            _ => None,
        }
    }
}

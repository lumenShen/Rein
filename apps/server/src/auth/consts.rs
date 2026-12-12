//! 认证的子模块：consts

#[allow(unused_imports)]
use super::release::*;
#[allow(unused_imports)]
use super::*;

/// `REIN_AUTH_MODE=ticket` 的线上名，出现在 `/v1/protocol` 的 `auth_mode`。
pub const TICKET_AUTH_MODE: &str = "ticket";

/// 环境变量：认证模式（`insecure-dev` 默认 / `ticket`）。
pub const ENV_AUTH_MODE: &str = "REIN_AUTH_MODE";

/// 环境变量：ticket 模式的票据签名密钥，64 位十六进制（32 字节）。
pub const ENV_SERVER_SECRET: &str = "REIN_SERVER_SECRET";

/// 环境变量：开发期是否允许自动注册未登记的设备（`1` 开启，默认 `0`）。
pub const ENV_DEVICE_AUTOREGISTER: &str = "REIN_DEVICE_AUTOREGISTER";

/// 环境变量：是否显式允许 `insecure-dev` 绑定非回环地址（`1` 开启，默认 `0`）。
///
/// 只用于“我确实知道自己在做什么”的受控环境（例如临时联调机）：打开后每次启动都会
/// 打印一条警告，写明事件与票据明文、账号可被冒充。
pub const ENV_ALLOW_INSECURE_BIND: &str = "REIN_ALLOW_INSECURE_BIND";

/// 环境变量：发布环境（`dev` 默认 / `production`）。
///
/// 与 [`ENV_AUTH_MODE`] 的区别：后者描述“账号从哪来”，前者描述“这份配置允不允许被发布”。
/// 声明 `production` 会触发一组启动期不变式（见 [`production_violations`]）。
pub const ENV_RELEASE: &str = "REIN_ENV";

/// 握手 query 里携带票据的参数名。
pub const TICKET_QUERY_PARAM: &str = "ticket";

/// 票据有效期（毫秒）。
///
/// 5 分钟：票据只用于“建立连接”，不是长期凭证；有效期越长，泄漏后的可用窗口越大。
/// 客户端应当在每次重连前重新取票（真实签发服务接入后再做自动续期）。
pub const TICKET_TTL_MS: i64 = 5 * 60 * 1000;

/// 自动注册设备时写入的客户端版本占位值。
///
/// 自动注册发生在握手之前、还没看到 `hello`，拿不到真实 `client_version`；
/// 写占位值并保留 `REIN_DEVICE_AUTOREGISTER` 开关（默认关闭），让它只服务于本机联调。
pub(crate) const AUTOREGISTER_APP_VERSION: &str = "0.1.0";

//! 握手阶段的账号认证（连接票据）。
//!
//! # 为什么账号不能来自 `hello`
//!
//! 订阅补发已经能按账号返回真实历史事件，此时“账号 = 客户端自报的
//! `hello.requested_account_id`”等价于**任何人都能读任意账号的历史**。所以账号必须来自
//! 服务端能验证的东西，也就是 `rein-identity` 签发的连接票据
//! （[`SessionTicket`]：`account_id + device_id + ticket_id + 有效期` + 服务端密钥摘要）。
//!
//! # 为什么票据放在握手 query 里
//!
//! 票据是**连接级**的（一台设备一条连接一个账号），放在 `/v1/ws?ticket=<hex>` 里可以在
//! 建立 WebSocket 之前就拒绝（HTTP 401），不需要“先连上再发一帧说我没通过认证”。
//! 这样也不用改动 `crates/protocol` 的 `Hello` / `Welcome`：协议帧里没有、也不该有
//! “服务端签名”这类只在传输层出现的字段。
//!
//! 票据内容是 `SessionTicket` 的 JSON 的小写十六进制编码（不是 URL 编码的 JSON）：
//! 十六进制只含 `[0-9a-f]`，放进 query 不需要额外转义，也避免了各家客户端对
//! `+` / `%` / `&` 处理不一致的问题。
//!
//! # 为什么缺密钥时必须拒绝启动
//!
//! `REIN_AUTH_MODE=ticket` 是部署方明确声明的“我要真实认证”。如果缺
//! `REIN_SERVER_SECRET` 时悄悄退回 `insecure-dev`，进程会正常起来、`/healthz` 正常、
//! 日志容易被忽略，但账号隔离已经消失——这是最坏的一种失败：**安全属性静默降级**。
//! 因此配置错误一律在启动时就以明确原因退出（见 `main.rs`），不做任何回退。
//!
//! # 为什么 `insecure-dev` 不能在非回环地址上启动
//!
//! `insecure-dev` 的含义是“账号来自客户端自报”。它绑在 `0.0.0.0` 上时，本机开发与
//! “对局域网/公网开放的无认证服务”在行为上完全一致：`/healthz` 正常、`/v1/protocol`
//! 甚至如实自述 `insecure-dev`，但没有任何机制保证读到它的人会停下来。因此绑定地址与
//! 认证模式的组合必须在**启动门槛**上判定（[`bind_is_allowed`]）：非回环 + `insecure-dev`
//! 一律拒绝启动，只有显式设置 `REIN_ALLOW_INSECURE_BIND=1` 才放行，且每次启动都打警告。
//! `ticket` 模式不受此限制：它已经有服务端能验证的身份，监听范围由部署方决定。
//!
//! # 为什么“发布”必须是一条显式声明（`REIN_ENV=production`）
//!
//! 上面几条门槛解决的是“某个开关用错时不至于静默降级”，但它们都建立在同一层假设上：
//! 部署方会主动把 `REIN_AUTH_MODE` 设成 `ticket`。而 `REIN_AUTH_MODE` 的**默认值**正是
//! `insecure-dev`，所以“忘记配置”与“故意用开发模式”在配置层面完全一样——是否发布只存在
//! 于文档和部署者的记忆里。`REIN_ENV=production` 把这件事变成一次**启动自检**：声明发布
//! 之后，其它相关开关会被逐条核对（认证模式、密钥、覆盖开关、设备自动注册），任一条不满足
//! 就以可操作原因拒绝启动。
//!
//! 三个刻意的设计选择：
//!
//! 1. `production` **不允许覆盖**：不存在“`REIN_ENV=production` 但 `REIN_AUTH_MODE=insecure-dev`”
//!    这种组合，`REIN_ALLOW_INSECURE_BIND` 也不会被尊重。覆盖开关的意义是给受控联调环境
//!    留出口；一旦允许它在生产生效，“可发布”就退化成“部署方记得别打开那个变量”。
//! 2. `REIN_DEVICE_AUTOREGISTER=1` 在生产是危险的默认：它让任何持有效签名票据的设备**自助**
//!    注册进注册表，而设备归属是账号隔离的最后一层（票据只声明“这台设备要在这个账号下用”，
//!    设备记录才是服务端认可的归属）。允许自助注册等于让持票人自己划定账号边界。
//! 3. 判定全部抽成不读环境变量的纯函数（[`production_violations`]），`from_env` 只负责
//!    “读 + 调用”。否则每条不变式都只能靠启动进程来验证，测试会慢到没人愿意补。
//!
//! 另外：本服务**没有**实现 TLS，生产部署必须由前置代理终止 TLS。这条不能只写在文档里，
//! 见 `main.rs` 的启动摘要——每次以 `production` 启动都必须看得见。
//!
//! # 为什么生产必须有 `REIN_DEVICES_FILE`
//!
//! 设备注册表是账号隔离的最后一层：票据只声明“这台设备要在这个账号下用”，服务端认可的
//! 归属在设备记录里。注册表只存在内存时，**每次重启都会丢掉全部设备**——票据全部验签
//! 失败、每台设备都要重新配对，而进程本身一切正常（`/healthz` 正常、日志正常）。
//! 这类“重启即丢身份”的失败无法在运行期被发现，只能作为启动门槛：
//! `REIN_ENV=production` 未配置该变量时 [`production_violations`] 返回
//! [`ProductionViolation::DevicesFileMissing`]，进程拒绝启动。加载失败同理
//! （[`AuthError::DevicesStore`]）；`dev` 下允许带空表继续跑，但启动摘要会写
//! `devices_load_failed=true`，让“我正在用空设备表服务”无法被忽略。
#![allow(unused_imports)]

pub(crate) use std::fmt;
pub(crate) use std::net::SocketAddr;
pub(crate) use std::sync::{Mutex, MutexGuard, PoisonError};

pub(crate) use rein_domain::ids::{AccountId, DeviceId};
pub(crate) use rein_domain::time::Timestamp;
pub(crate) use rein_identity::{
    DeviceRecord, DeviceSnapshot, IdentityError, Platform, SessionTicket, TicketIssuer,
    VerifiedSession,
};

pub(crate) use crate::devices::{
    DeviceStore, DeviceStoreError, DeviceTable, DeviceTableError, DevicesFileSetting,
    ENV_DEVICES_FILE, RevokeOutcome,
};
// 只为了在 [`ProductionViolation`] 的 Display 里引用变量名（`{ENV_SERVER_STORE}` 的格式捕获）：
// 变量名的唯一来源是 `store_config`，这里不复制字面量。
pub(crate) use crate::store_config::ENV_SERVER_STORE;
// 本文件原来是 1364 行的单文件认证实现，按“常量 / 模式 / 绑定策略 / 发布不变式 / 状态 / 错误 / 环境变量 / 票据”拆成子模块。

mod bind;
mod consts;
mod env;
mod error;
mod mode;
mod release;
mod state;
mod ticket;

#[cfg(test)]
mod tests;

pub use bind::*;
pub use consts::*;
pub use error::*;
pub use mode::*;
pub use release::*;
pub use state::*;

// 环境变量与票据解析只在认证内部使用。
pub(crate) use env::*;
// 启动路径（bin crate）要用到这一项，必须真正对外可见。
pub use env::read_allow_insecure_bind;
pub(crate) use ticket::*;

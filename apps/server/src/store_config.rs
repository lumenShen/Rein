//! `REIN_SERVER_STORE`：选择写路径后端，以及“这份配置能不能发布”的判定。
//!
//! # 取值
//!
//! - 未设置 / 空 / `memory`：进程内 [`rein_server_sync::InMemoryBackend`]——序号、幂等记录、
//!   revision、会话归属**重启后全部丢失**（默认值，仅适合开发与测试）；
//! - `sqlite:<path>`：SQLite 文件后端 [`rein_server_store::ServerStore`]——上述状态都在文件里，
//!   进程重启后继续按同一套 `seq` 补发。
//!
//! `sqlite:` 之后为空 → 拒绝启动。不“回落到内存”而不是随便选一个路径：空路径在
//! SQLite 里会打开一个临时数据库，进程会**看起来启动成功**，然后所有账号的数据都落进
//! 一个即将被清理的文件名里——这是最坏的一种“配置写错了但服务正常”。
//!
//! 未知前缀同样拒绝启动并列出可接受值：把 `postgres:` 静默当成 `memory` 会让一份声明了
//! 持久化的部署悄悄退化成“重启即丢”，而 `/healthz` 一切正常。
//!
//! # 为什么 `production` 必须是 `sqlite:<path>`
//!
//! 内存后端重启即丢：`streams.last_seq` 回到 0、幂等记录消失、会话归属清空。后果不是
//! “丢一点数据”，而是**客户端永久错乱**——已落库的历史事件还在客户端本地（cursor > 0），
//! 而服务端声称“从未建立该流”，重连后每次订阅都会得到 `resync_required`；重复提交的
//! `op_id` 会被当成新命令再执行一次；`conv:` 写入则因为归属表空了而全部被拒。
//! 这些故障在运行期没有健康检查能发现（进程正常、端点正常），只能在启动门槛上拦。
//!
//! 判定是**纯函数**（[`server_store_violations`]）：不读环境变量、不碰进程状态，
//! 因此可以用参数化单测覆盖，而不是只能“起一个进程看它退不退出”。它与
//! [`crate::auth::production_violations`] 分开是因为后者的输入是 [`release`] 的
//! `ReleaseConfig`，而这份配置在装配顺序上先于认证构造被解析（见 `main.rs`）；
//! 两者返回同一个 [`ProductionViolation`] 类型，拒绝启动时的措辞因此保持一致。
//!
//! [`release`]: crate::auth

use std::fmt;
use std::path::PathBuf;

use rein_server_store::ServerStore;

use crate::auth::{ProductionViolation, ReleaseEnv};
use crate::backend::{Backend, BackendError};

/// 环境变量名。
pub const ENV_SERVER_STORE: &str = "REIN_SERVER_STORE";

/// 内存后端的取值（默认）。
pub const MEMORY_STORE: &str = "memory";

/// SQLite 后端的取值前缀。
pub const SQLITE_PREFIX: &str = "sqlite:";

/// 可接受的取值，出现在“未知前缀”的拒绝消息里。
///
/// 显式列举而不是让人去翻文档：拒绝启动的消息是部署方唯一会读的那一行。
pub const ACCEPTED_VALUES: [&str; 2] = ["memory", "sqlite:<path>"];

/// 解析后的后端配置。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerStoreConfig {
    /// 进程内内存后端。
    Memory,
    /// SQLite 文件后端。
    Sqlite {
        /// 数据库文件路径（父目录必须已存在，见 [`ServerStore::open`]）。
        path: PathBuf,
    },
}

/// 配置错误。每一种都对应一条**可操作的**改正动作。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerStoreConfigError {
    /// `sqlite:` 之后没有路径。
    EmptyPath,
    /// 前缀不认识（含 `sqlite` 之外的一切）。
    UnknownScheme {
        /// 原始取值（原样回显，方便定位是哪份配置写错了）。
        raw: String,
    },
    /// 环境变量不是合法 UTF-8（Windows 上可能出现）。
    NotUnicode,
    /// 声明了 `production` 但后端不持久化（可能有多条不变式）。
    Production(Vec<ProductionViolation>),
}

impl fmt::Display for ServerStoreConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyPath => write!(
                f,
                "{ENV_SERVER_STORE}={SQLITE_PREFIX} 后缺少数据库文件路径：拒绝启动\
                 （空路径会把库建到未定义位置）；请写成 {SQLITE_PREFIX}<path>，或删除该变量改用 {MEMORY_STORE}"
            ),
            Self::UnknownScheme { raw } => {
                write!(
                    f,
                    "{ENV_SERVER_STORE}={raw} 无法识别：可接受的值为 {}",
                    accepted_values()
                )
            }
            Self::NotUnicode => write!(
                f,
                "{ENV_SERVER_STORE} 不是合法的 UTF-8 字符串：拒绝启动（后端选择必须是明文配置）"
            ),
            Self::Production(violations) => {
                let reasons: Vec<String> = violations.iter().map(ToString::to_string).collect();
                write!(f, "{}", reasons.join("；"))
            }
        }
    }
}

impl std::error::Error for ServerStoreConfigError {}

/// 可接受取值的可读清单（用于拒绝消息）。
#[must_use]
pub fn accepted_values() -> String {
    let mut values = String::new();
    for (index, value) in ACCEPTED_VALUES.iter().enumerate() {
        if index > 0 {
            values.push_str(" / ");
        }
        values.push('`');
        values.push_str(value);
        values.push('`');
    }
    values
}

impl ServerStoreConfig {
    /// 只做语法解析（不读环境变量、不做发布判定）。
    ///
    /// 未设置与空串都按默认值 [`ServerStoreConfig::Memory`]：空变量在部署脚本里很常见
    /// （`REIN_SERVER_STORE=` 表示“用默认”），把它当错误只会制造噪音。注意这与
    /// `sqlite:`（有前缀、无路径）**不同**——后者是明确的“我要持久化但没写路径”。
    ///
    /// # Errors
    ///
    /// `sqlite:` 后为空、前缀未知时返回错误。
    pub fn parse(raw: Option<&str>) -> Result<Self, ServerStoreConfigError> {
        let Some(raw) = raw else {
            return Ok(Self::Memory);
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(Self::Memory);
        }
        if trimmed == MEMORY_STORE {
            return Ok(Self::Memory);
        }
        let Some(path) = trimmed.strip_prefix(SQLITE_PREFIX) else {
            return Err(ServerStoreConfigError::UnknownScheme {
                raw: trimmed.to_owned(),
            });
        };
        let path = path.trim();
        if path.is_empty() {
            return Err(ServerStoreConfigError::EmptyPath);
        }
        Ok(Self::Sqlite {
            path: PathBuf::from(path),
        })
    }

    /// 从环境变量读取并做发布判定。
    ///
    /// `env` 来自已经解析好的发布环境（`REIN_ENV`），因此这里的判定是纯函数
    /// [`Self::validate_for_env`] 的直接调用，不需要再读第二个变量。
    ///
    /// # Errors
    ///
    /// 取值无法解析、不是合法 UTF-8，或声明 `production` 却选了非持久化后端时返回错误。
    pub fn from_env(env: ReleaseEnv) -> Result<Self, ServerStoreConfigError> {
        let raw = match std::env::var(ENV_SERVER_STORE) {
            Ok(raw) => Some(raw),
            Err(std::env::VarError::NotPresent) => None,
            Err(std::env::VarError::NotUnicode(_)) => {
                return Err(ServerStoreConfigError::NotUnicode);
            }
        };
        let config = Self::parse(raw.as_deref())?;
        config.validate_for_env(env)?;
        Ok(config)
    }

    /// 发布门槛：`production` 必须是 [`ServerStoreConfig::Sqlite`]。
    ///
    /// `dev` 恒通过：本机开发用内存后端是刻意的（进程退出就干净）。
    ///
    /// # Errors
    ///
    /// 返回 [`ServerStoreConfigError::Production`]（内含全部违规项）。
    pub fn validate_for_env(&self, env: ReleaseEnv) -> Result<(), ServerStoreConfigError> {
        let violations = server_store_violations(env, self);
        if violations.is_empty() {
            Ok(())
        } else {
            Err(ServerStoreConfigError::Production(violations))
        }
    }

    /// 该配置是否会把状态写进磁盘。
    #[must_use]
    pub const fn is_persistent(&self) -> bool {
        matches!(self, Self::Sqlite { .. })
    }

    /// 启动摘要与 `/v1/protocol` 用的取值：`memory` 或 `sqlite:<path>`。
    #[must_use]
    pub fn summary(&self) -> String {
        match self {
            Self::Memory => MEMORY_STORE.to_owned(),
            Self::Sqlite { path } => format!("{SQLITE_PREFIX}{}", path.display()),
        }
    }

    /// 打开对应的后端；SQLite 会先执行迁移。
    ///
    /// 迁移失败即拒绝启动（返回错误由 `main` 转成非零退出码）：带着半套 schema 提供服务
    /// 会让写入在运行期随机失败，而故障现场（哪张表缺列）要到生产数据上才会暴露。
    ///
    /// # Errors
    ///
    /// 父目录不存在、SQLite 打开失败或迁移失败时返回 [`BackendError::Store`]。
    pub fn open_backend(&self) -> Result<Backend, BackendError> {
        match self {
            Self::Memory => Ok(Backend::memory()),
            Self::Sqlite { path } => {
                let store = ServerStore::open(path)?;
                store.migrate()?;
                Ok(Backend::sqlite(store))
            }
        }
    }
}

/// 生产模式不变式：后端必须持久化。
///
/// 纯函数（不读环境变量）。`dev` 恒返回空。
#[must_use]
pub fn server_store_violations(
    env: ReleaseEnv,
    config: &ServerStoreConfig,
) -> Vec<ProductionViolation> {
    if !env.is_production() || config.is_persistent() {
        return Vec::new();
    }
    vec![ProductionViolation::ServerStoreNotPersistent {
        actual: config.summary(),
    }]
}

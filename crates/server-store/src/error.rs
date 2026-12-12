//! 存储层错误模型与向端口错误（[`ServerError`]）的一次性折叠。
//!
//! 为什么存储层需要自己的错误类型：装配层、运维工具与测试要能区分“文件坏了”“SQLite 忙”
//! “revision 回退”“同一 `op_id` 不同请求体”这些完全不同的处置方式；而端口 trait 只允许
//! 暴露 [`ServerError`]。折叠集中在本模块（[`StoreError::into_server_error`]），
//! 这样每个端口实现只写 `map_err(ServerError::from)`，不会各自拼错误码、出现同一故障
//! 多种表现。
//!
//! 所有 SQL 错误统一经过 [`map_sqlite_error`]：不让 `rusqlite::Error` 直接漏到端口边界，
//! 否则上层会看到“SQLite 特有的错误形状”，把实现细节绑进业务代码。

use rein_domain::ids::{ConversationId, OpId, StreamId};
use rein_server_core::ServerError;
use thiserror::Error;

/// 服务端持久化后端的错误。
#[derive(Debug, Error)]
pub enum StoreError {
    /// 连接、事务、繁忙或其它 SQL 故障。细节只进服务端日志，不进对外消息。
    #[error("存储故障: {0}")]
    Backend(String),

    /// 库里的内容与 schema 语义不一致（无法解析的 ID、坏 `kind`、非法序号等）。
    ///
    /// 单独成类而不沿用 [`StoreError::Backend`]：这类故障**不会**因为重试而变好，
    /// 必须由运维排查数据；混进“暂时不可用”里会让排障方向完全跑偏。
    #[error("存储内容与 schema 不一致: {0}")]
    Corrupt(String),

    /// 唯一约束或状态冲突（重复 `seq`、`outbox` 重复入队等）。
    #[error("存储冲突: {0}")]
    Conflict(String),

    /// 同一 `(account, device, op_id)` 携带了不同的请求体。
    ///
    /// 与 [`StoreError::Conflict`] 分开：这是**协议错误**，对外必须折叠成 `DUPLICATE_OP`
    /// 而不是可重试的 `INTERNAL_RETRYABLE`（规范 4.4 / 6.2）。
    #[error("同一 op_id 的请求体与首次记录不一致: {op_id}")]
    IdempotencyConflict {
        /// 冲突的操作 ID。
        op_id: OpId,
    },

    /// `revision` 只允许单调不减，回退表示调用方把顺序搞错了。
    ///
    /// 为什么禁止回退：`revision` 是文档类流的乐观并发控制凭据。允许写小值会让两个并发
    /// 写者都认为自己的 `expected_revision` 成立，后写者覆盖前者的结果却“没有冲突”，
    /// 客户端再也无法判断本地状态是否被别人改过。
    #[error("revision 不允许回退: stream={stream_id} current={current} attempted={attempted}")]
    RevisionRegression {
        /// 涉及的流。
        stream_id: StreamId,
        /// 库里已有的 revision。
        current: u64,
        /// 调用方试图写入的 revision。
        attempted: u64,
    },

    /// schema 版本高于本程序支持的版本：迁移只向前，旧程序不得读写新 schema。
    #[error("schema 版本不受支持: {0}")]
    Unsupported(String),
}

impl StoreError {
    /// 折叠为端口错误。
    ///
    /// 除幂等冲突与 revision 回退外一律折叠成 [`ServerError::Backend`]：协议层的错误码
    /// 集合里没有“数据坏了”这一档，借用 `INTERNAL_RETRYABLE` 并在服务端日志里保留细节
    /// （[`ServerError::to_protocol`] 负责不把细节发给客户端）。
    #[must_use]
    pub fn into_server_error(self) -> ServerError {
        match self {
            Self::Backend(detail) | Self::Conflict(detail) | Self::Unsupported(detail) => {
                ServerError::Backend(detail)
            }
            Self::Corrupt(detail) => ServerError::Backend(format!("存储内容不一致: {detail}")),
            Self::IdempotencyConflict { op_id } => ServerError::IdempotencyConflict { op_id },
            Self::RevisionRegression {
                current, attempted, ..
            } => ServerError::RevisionConflict {
                expected: attempted,
                actual: current,
            },
        }
    }
}

impl From<StoreError> for ServerError {
    fn from(error: StoreError) -> Self {
        error.into_server_error()
    }
}

/// 统一的 SQL 错误折叠。
///
/// 只做分类，不改写语义：忙碌/加锁是可重试的后端故障，损坏是不可重试的数据故障，
/// 唯一约束冲突是确定性的业务/写入冲突。
#[must_use]
pub(crate) fn map_sqlite_error(error: &rusqlite::Error) -> StoreError {
    match error {
        rusqlite::Error::SqliteFailure(code, _) => match code.code {
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => {
                StoreError::Backend(format!("SQLite 繁忙：{error}"))
            }
            rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase => {
                StoreError::Corrupt(format!("SQLite 数据文件损坏：{error}"))
            }
            rusqlite::ErrorCode::ConstraintViolation => {
                StoreError::Conflict(format!("SQLite 唯一约束冲突：{error}"))
            }
            _ => StoreError::Backend(format!("SQLite 错误：{error}")),
        },
        _ => StoreError::Backend(format!("SQLite 错误：{error}")),
    }
}

impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        map_sqlite_error(&error)
    }
}

/// 会话归属登记失败。
///
/// 不复用 [`StoreError`] 作为唯一错误类型：登记失败有两种性质完全不同的原因——
/// “这个会话已经属于别人”（确定性拒绝，调用方要停下来）与“存储暂时不可用”（可以重试），
/// 用一个扁平的错误字符串会让调用方把两者混为一谈。也不复用
/// `rein_server_sync::ConversationRegistrationError`：本 crate 在分层上不能依赖
/// `server-sync`，变体名与其保持一致（[`RegistrationError::OwnedByOther`]），
/// 装配层按名字做一一映射即可。
#[derive(Debug, Error)]
pub enum RegistrationError {
    /// 该会话已登记给另一个账号。
    ///
    /// 归属**不提供原地转移**：换所有者会改变历史消息的可见范围，那是数据迁移，
    /// 必须显式完成，不能靠一次“再登记”悄悄发生。也不回显现有所有者，
    /// 避免调用方把错误消息当成信息泄露渠道。
    #[error("会话已归属其他账号: {conversation_id}")]
    OwnedByOther {
        /// 冲突的会话 ID。
        conversation_id: ConversationId,
    },

    /// 存储故障（连接、事务、读写）。
    #[error(transparent)]
    Store(#[from] StoreError),
}

//! `server-store` 子模块：account_delete

use crate::consts::*;
use crate::imports::*;

/// 账号删除（[`ServerStore::delete_account_data`]）在各表实际删除的行数。
///
/// 单独成形而不是返回一个总数：删除是不可逆操作，事后审计必须能回答“到底删了哪些表、
/// 各多少行”。只暴露计数、不回显任何业务内容——标题、正文、载荷都不属于审计信息。
///
/// 字段名与表名一一对应（`events` 表、`streams` 表……），唯一的别名是
/// `agenda_items`：它是 `agenda_projection` 的行数，对调用方来说语义就是“日程条目”。
/// `idempotency` / `revisions` / `outbox` 不在端点契约的响应体里，但**必须**一起删并计数：
/// 幂等表存着首次请求的完整事件与载荷，留着它等于“账号数据已删除”之后仍能读回正文；
/// `revisions` 与 `outbox` 则是指向已删流/事件的残留引用。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AccountDeletionReport {
    /// `events` 表删除的行数。
    pub events: u64,
    /// `streams` 表删除的行数（该账号的流高水位）。
    pub streams: u64,
    /// `conversation_index` 表删除的行数（侧栏索引）。
    pub conversation_index: u64,
    /// `conversations` 表删除的行数（会话归属，写路径的授权依据）。
    pub conversations: u64,
    /// `agenda_projection` 表删除的行数（即“日程条目数”）。
    pub agenda_items: u64,
    /// `timer_projection` 表删除的行数。
    pub timer_projection: u64,
    /// `projection_state` 表删除的行数（投影水位）。
    pub projection_state: u64,
    /// `idempotency` 表删除的行数。
    pub idempotency: u64,
    /// `revisions` 表删除的行数。
    pub revisions: u64,
    /// `outbox` 表删除的行数（尚未投递的扇出缓冲）。
    pub outbox: u64,
}

impl AccountDeletionReport {
    /// 所有表加起来删了多少行（审计日志用；不进入端点响应体）。
    #[must_use]
    pub const fn total(&self) -> u64 {
        self.events
            .saturating_add(self.streams)
            .saturating_add(self.conversation_index)
            .saturating_add(self.conversations)
            .saturating_add(self.agenda_items)
            .saturating_add(self.timer_projection)
            .saturating_add(self.projection_state)
            .saturating_add(self.idempotency)
            .saturating_add(self.revisions)
            .saturating_add(self.outbox)
    }
}

/// 归一化会话列表的 `limit`：`0` → [`MAX_CONVERSATION_LIMIT`]，超限夹到上限。
///
/// 由两个后端（SQLite 与内存）**共用**同一个函数，避免“同一请求在 `memory` 模式下返回
/// 500 条、在 `sqlite` 模式下返回别的数量”这种只在发布后才发现的差异。
/// 缺省值（[`DEFAULT_CONVERSATION_LIMIT`]）不在这里处理：那属于“请求没给 limit”的解析
/// 规则，只在路由层决定。
#[must_use]
pub fn clamp_conversation_limit(limit: usize) -> usize {
    if limit == 0 {
        MAX_CONVERSATION_LIMIT
    } else {
        limit.min(MAX_CONVERSATION_LIMIT)
    }
}

pub(crate) fn count_to_u64(count: i64, table: &str) -> Result<u64, StoreError> {
    u64::try_from(count).map_err(|_| StoreError::Corrupt(format!("{table} 的行数异常: {count}")))
}

/// 执行一条按账号删除的语句，把 `rows_affected` 折算成 `u64`。
///
/// 单独成形而不是在 [`ServerStore::delete_account_data`] 里重复十遍：十张表的删除语义必须
/// 完全一致（同一个账号参数、同一种错误折叠、同一种计数口径），任何一处写错都应当是一处
/// 可审阅的改动。`rows_affected` 由 SQLite 给出，是**实际**删除的行数——不是 `COUNT(*)`
/// 预估（两者在并发写入下可能不同）。
pub(crate) fn delete_account_rows(
    tx: &Transaction<'_>,
    sql: &str,
    account: &str,
) -> Result<u64, StoreError> {
    let removed = tx
        .execute(sql, params![account])
        .map_err(|error| map_sqlite_error(&error))?;
    u64::try_from(removed)
        .map_err(|_| StoreError::Backend(format!("删除行数超出 u64 表示范围: {removed}（{sql}）")))
}

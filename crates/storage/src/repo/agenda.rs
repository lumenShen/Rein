//! 存储仓储接口的子模块：agenda

#[allow(unused_imports)]
use super::types::*;
#[allow(unused_imports)]
use super::*;

/// 日程投影仓储。
///
/// 投影唯一键是 `source_plugin + source_entity_id + occurrence_key`（见规范 3.3），
/// 同一投影重复写入必须幂等覆盖；不同 `id` 抢占同一投影键属于数据冲突。
pub trait AgendaRepository: Send + Sync {
    /// 写入或覆盖一条日程投影。
    fn upsert_agenda_item(&mut self, item: &AgendaItem) -> Result<(), StorageError>;

    /// 读取单条日程投影。
    fn get_agenda_item(
        &self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<Option<AgendaItem>, StorageError>;

    /// 列出与 `[from, to)` 有交集的日程投影，按开始时间升序。
    fn list_agenda_between(
        &self,
        account_id: AccountId,
        from: Timestamp,
        to: Timestamp,
    ) -> Result<Vec<AgendaItem>, StorageError>;

    /// 删除一条日程投影，返回是否真的删除了记录。
    fn delete_agenda_item(
        &mut self,
        account_id: AccountId,
        id: EntityId,
    ) -> Result<bool, StorageError>;

    /// 在同一本地事务内写入乐观投影，并把对应的写操作入队 outbox。
    ///
    /// 乐观写入与 outbox 入队必须原子（规范 3.4 / 4.4）：
    /// - 投影写成功而入队失败，会在 UI 留下一颗永远不会同步的幽灵条目；
    /// - 入队成功而投影失败，会让用户以为操作已生效。
    ///
    /// 实现要求：
    /// - 两步在同一事务内完成，任一步失败整体回滚；
    /// - 已存在同一 `op_id` 时返回 [`StorageError::Conflict`]，不得用新请求体覆盖
    ///   已入队记录（同一 `op_id` 必须对应同一请求体）；
    /// - `item.account_id` 与 `op.account_id` 不一致时返回 [`StorageError::Conflict`]。
    fn create_agenda_item_with_pending(
        &mut self,
        item: &AgendaItem,
        op: &PendingOp,
    ) -> Result<(), StorageError>;
}

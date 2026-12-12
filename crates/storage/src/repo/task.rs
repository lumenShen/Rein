//! 存储仓储接口的子模块：task

#[allow(unused_imports)]
use super::message::*;
#[allow(unused_imports)]
use super::types::*;
#[allow(unused_imports)]
use super::*;

/// [`TaskRepository::list_tasks`] 的默认页大小。
///
/// 取 200 而不是更大：一屏任务通常几十条，200 条足够覆盖“翻两屏”，又不会让首次打开
/// 时把几千条任务的 JSON 全部反序列化。需要更多请显式传 `limit`。
pub const TASK_PAGE_DEFAULT_LIMIT: usize = 200;

/// [`TaskRepository::list_tasks`] 单次最多返回的行数。
pub const TASK_PAGE_MAX_LIMIT: usize = 1000;

/// 任务仓储。
///
/// # 为什么任务投影不能靠幂等覆盖
///
/// 投影的唯一键是 `source_plugin + source_entity_id + occurrence_key`，而任务的
/// `occurrence_key` 就是投影起点 `due_at - estimated_ms`。**任务一改期，键就变了**：
/// `ON CONFLICT (account_id, id)` 只能命中“同一条任务”的行，无法按新键把旧键对应的
/// 行清掉。结果是时间轴上同时存在改期前、改期后两条投影，自动排程还会把旧时段当成
/// 仍被占用。
///
/// 所以实现必须把上次写入的投影键记在任务的投影记账列（SQLite 里的
/// `tasks.last_projection_key`）：
/// 1. 写/覆盖任务行；
/// 2. 计算新投影；
/// 3. 读上次的投影键；
/// 4. 旧键存在且与新键不同 → **先按 `account_id + projection_key` 删旧行**，再写新行；
/// 5. 新投影为 `None`（取消/无截止时间）且旧键存在 → 删旧行并清空记账；
/// 6. 返回对应的 [`ProjectionSync`]。
///
/// 旧键为空时用 [`Task::projection_owner_key`]（不含 occurrence）兜底清理同源遗留行：
/// 那可能是旧版本写入、或投影行被别的路径写坏留下的孤儿，没有旧键可查。
pub trait TaskRepository: Send + Sync {
    /// 写入或覆盖一条任务，**不动**投影，也**不清空**已记录的投影键。
    ///
    /// 只用于“应用权威结果 / 快照回填”这条路径。清空投影记账会让下一次带投影的写入
    /// 找不到该删的旧行，因此普通覆盖写必须保留 `last_projection_key`。
    fn upsert_task(&mut self, task: &Task) -> Result<(), StorageError>;

    /// 读取单条任务；不存在返回 `None`。
    fn get_task(&self, account_id: AccountId, id: EntityId) -> Result<Option<Task>, StorageError>;

    /// 列出某账号的任务，按 `(due_at.is_none(), due_at, created_at, id)` 升序。
    ///
    /// # 排序契约（与历史实现逐字一致，不得改变）
    ///
    /// 1. 有截止时间的在前，无截止时间的排最后；
    /// 2. 同一截止时间内按 `created_at` 升序；
    /// 3. 最后用 `id` 兜底，保证同一毫秒内的顺序稳定（`id` 唯一，因此这是一个全序）。
    ///
    /// 顺序必须稳定且与旧实现完全一致：列表与时间轴把“前后”当成用户可见语义，同一条
    /// 任务在两次读取之间换位置会被当成“被改过”，进而触发无意义的重排与提示。因此
    /// 实现可以把排序下推到数据库，但**不得**改变这四项的组合顺序。
    ///
    /// # `limit`
    ///
    /// 读路径宽松（见 [`MessageRepository::list_messages`] 的同一取舍）：
    /// - `limit == 0` 返回默认页大小 [`TASK_PAGE_DEFAULT_LIMIT`] 条，而不是空 `Vec`——
    ///   任务列表是首页必备内容，“调用方忘了传 limit”不应该让界面空白；
    /// - `limit > ` [`TASK_PAGE_MAX_LIMIT`] 截断到上限。
    ///
    /// 需要“全部任务”的调用方（导出、全量重算）必须自己按 `limit` 分页：把全表当成
    /// 默认行为会让任务数量增长后首页越来越慢。
    fn list_tasks(&self, account_id: AccountId, limit: usize) -> Result<Vec<Task>, StorageError>;

    /// 删除一条任务及其投影，返回是否真的删除了任务行。
    ///
    /// 投影必须一起删除：任务不存在了，时间轴上继续显示它只能是幽灵条目。删除按
    /// 投影键与任务 id 两条线索进行，避免改期过的旧行因为引擎不同而漏删。
    fn delete_task(&mut self, account_id: AccountId, id: EntityId) -> Result<bool, StorageError>;

    /// 写入任务并同步它的日程投影，返回投影层面发生了什么。
    ///
    /// 语义见 trait 文档的 1–6 步。整个同步必须原子：删旧行成功而写新行失败时，
    /// 事务回滚会恢复旧行，绝不能出现“旧的删了、新的没写”导致任务从时间轴消失。
    fn upsert_task_with_projection(&mut self, task: &Task) -> Result<ProjectionSync, StorageError>;

    /// 在同一本地事务内写入任务、同步投影并把写操作入队 outbox。
    ///
    /// 实现要求：
    /// - 任务行、投影、outbox 三者同事务提交，任一步失败整体回滚（否则会出现“任务
    ///   存了但服务端不知道”或“投影改了但队列里没有这次操作”）；
    /// - `op.kind` 必须是 `agenda.item_upserted`（协议目前命令种类与事件种类同值），
    ///   否则返回 [`StorageError::Conflict`]：ACK 与事件投影将无法对齐；
    /// - outbox 的 payload 是**投影后的 `AgendaItem` JSON**，由实现生成，保证重发时
    ///   服务端拿到的就是本地展示的那一条；
    /// - 任务取消或无截止时间时没有投影可同步，因此**不入队**，该 op 视为已被本地
    ///   消化，返回 [`ProjectionSync::Removed`]；
    /// - `task.account_id` 与 `op.account_id` 不一致 → [`StorageError::Conflict`]；
    /// - 同一 `op_id` 已存在 → [`StorageError::Conflict`]，且不得用新请求体覆盖已入队
    ///   记录（同一 `op_id` 必须对应同一请求体）。
    fn create_task_with_pending(
        &mut self,
        task: &Task,
        op: &PendingOp,
    ) -> Result<ProjectionSync, StorageError>;
}

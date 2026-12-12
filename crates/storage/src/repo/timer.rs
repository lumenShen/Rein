//! 存储仓储接口的子模块：timer

#[allow(unused_imports)]
use super::agenda::*;
#[allow(unused_imports)]
use super::types::*;
#[allow(unused_imports)]
use super::*;

/// 番茄钟状态文档仓储。
///
/// 番茄钟同步的是**锚点 + 语义命令**，不是每一帧剩余秒数（规范 4.6）：剩余时间永远
/// 可以由 `status`、`ends_at_server_ms`、`remaining_ms_on_pause` 与当前时间算出，
/// 因此投影只需保存 `TimerDoc` 快照与它的 `revision`，不需要按秒写 tick 行。这样做
/// 的收益是写放大与服务端 seq 消耗都只与“用户真正操作了几次”相关，而不是与运行
/// 时长相关；代价是显示方必须自己用本地单调时钟推算剩余时间，不能把本地 tick 当
/// 权威。
///
/// 一个账号只有一份番茄钟文档（`doc_id = timer:main`），所以表键是
/// `(account_id, doc_id)`，与 `agenda_items` 的实体键不同：文档可再生、只保留最新
/// revision，不需要逐条历史。
pub trait TimerRepository: Send + Sync {
    /// 覆盖写入一份番茄钟文档快照。
    ///
    /// 与 [`TimerRepository::update_timer_doc_with_pending`] 的区别在于这里不写 outbox，
    /// 只用于“应用权威结果”这条路径（ACK 内嵌事件之后的本地回填、快照恢复）。
    ///
    /// 实现要求：
    /// - 同一 `doc_id` 覆盖写，`revision` **只进不退**：新 `revision` 小于库内已有值时
    ///   返回 [`StorageError::Conflict`] 并保持原快照，不得回退；
    /// - 相等 revision 允许覆盖（同一 revision 的重放幂等，内容相同时无副作用）。
    fn upsert_timer_doc(&mut self, owner: AccountId, doc: &TimerDoc) -> Result<(), StorageError>;

    /// 读取某账号的番茄钟文档；从未写入过时返回 `None`。
    ///
    /// 返回 `None` 表示“本地还没有任何权威或乐观状态”，调用方应以
    /// [`TimerDoc::new`] 初始化，而不是把它当成错误（首次启动的常见情形）。
    fn get_timer_doc(
        &self,
        owner: AccountId,
        doc_id: &str,
    ) -> Result<Option<TimerDoc>, StorageError>;

    /// 在同一本地事务内写入乐观文档并把对应的写操作入队 outbox。
    ///
    /// 与 [`AgendaRepository::create_agenda_item_with_pending`] 同源（规范 3.4 / 4.4）：
    /// 文档写成功而入队失败会留下一个永远不会同步的“看起来在跑”的番茄钟；入队成功而
    /// 文档写失败则会让用户以为操作已生效。
    ///
    /// 实现要求：
    /// - 两步在同一事务内完成，任一步失败整体回滚；
    /// - `op.stream_id` 必须是 [`StreamId::timer`]（`timer:main`），否则返回
    ///   [`StorageError::Conflict`]：写错的流会让 ACK 与事件投影对不上；
    /// - `op.account_id` 与 `owner` 不一致时返回 [`StorageError::Conflict`]；
    /// - 同一 `op_id` 已存在时返回 [`StorageError::Conflict`]，且不得用新请求体覆盖
    ///   已入队记录（同一 `op_id` 必须对应同一请求体）。
    fn update_timer_doc_with_pending(
        &mut self,
        owner: AccountId,
        doc: &TimerDoc,
        op: &PendingOp,
    ) -> Result<(), StorageError>;

    /// 删除一份番茄钟文档，返回是否真的删除了记录。
    ///
    /// 唯一用途是**回滚被拒绝的乐观写入**：服务端明确没有提交该命令时，本地不能继续
    /// 展示一个从未被接受的运行状态。这里选择“删除”而不是“写回旧快照”，因为
    /// [`TimerRepository::upsert_timer_doc`] 禁止 revision 回退，写回旧快照要么被
    /// `Conflict` 拒绝，要么得伪造一个更高的 revision 把本地版本与权威版本混为一谈；
    /// 删除后下一次读取以 [`TimerDoc::new`] 重新初始化，权威快照由后续事件/快照补齐。
    fn delete_timer_doc(&mut self, owner: AccountId, doc_id: &str) -> Result<bool, StorageError>;
}

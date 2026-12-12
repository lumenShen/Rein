//! `server-store` 的 `impl ServerStore` 片段：store_account_delete

use crate::account_delete::*;
use crate::error::*;
use crate::imports::*;
use crate::store::*;

impl ServerStore {
    /// **不可逆**：删除一个账号的全部业务数据，返回各表实际删除的行数。
    ///
    /// # 删除范围
    ///
    /// 一次 `BEGIN IMMEDIATE` 事务内删除该账号在下列表中的**每一行**：
    ///
    /// | 表 | 为什么属于“账号数据” |
    /// | --- | --- |
    /// | `events` | 权威事件（消息正文、日程标题都在载荷里） |
    /// | `streams` | 该账号的流高水位；留着会让“已删除”的流仍出现高水位 |
    /// | `conversation_index` | 会话标题与最近活动时间（用户数据） |
    /// | `conversations` | 会话归属（写路径的授权依据） |
    /// | `agenda_projection` / `timer_projection` / `projection_state` | 当前状态与投影水位（派生视图，但同样由账号数据生成） |
    /// | `idempotency` | 首次请求的完整事件与载荷（**正文也在这里**） |
    /// | `revisions` | 指向已删流的乐观并发版本号 |
    /// | `outbox` | 尚未投递的事件引用（投递出去就是已删数据） |
    ///
    /// # 为什么一个事务
    ///
    /// 半删的库是最糟的中间态：事件没了但幂等记录还在，客户端重发会拿到一个指向不存在
    /// 事件的 ACK；或者投影删了而流还在，读路径会永久回退折叠。删除失败必须等于**没发生**
    /// （事务整体回滚），而不是“删了一半，剩下的靠人收拾”。
    ///
    /// # 为什么不删设备 / 票据
    ///
    /// 设备与账号是两张表的关系：设备行记录“这台机器属于这个账号”，属于身份层
    /// （`rein-identity` / `DeviceRegistry`），不在本 crate。删掉业务数据后设备行会变成
    /// 孤儿，下一次登录重新绑定即可；而顺手删设备会让“重新登录”变成一次不可恢复的配对
    /// 丢失（用户得重新走配对流程，且旧设备的撤销记录一并消失）。这是**本批次明确不做**
    /// 的部分，见 `apps/server/src/routes_account_delete.rs` 的模块文档。
    ///
    /// # 幂等
    ///
    /// 第二次调用不会报错：所有 `DELETE` 都按 `account_id` 匹配，已经删过的行自然为 0。
    /// 返回的计数如实描述“这一次删了多少行”，调用方需要“首次结果”时由 HTTP 层的
    /// `idempotency-key` 回执负责。
    ///
    /// # Errors
    ///
    /// 存储故障（磁盘满、库损坏、被加锁超时）时返回错误；此时事务已回滚，数据完整保留。
    pub fn delete_account_data(
        &self,
        account_id: AccountId,
    ) -> Result<AccountDeletionReport, StoreError> {
        // SQL 语句放在方法旁边而不是 `schema` 模块：删除是一组**必须同事务**执行的语句，
        // 把它们排在一起才能一眼看出“中途失败会回滚什么”。这些语句不带业务条件，
        // 唯一的过滤就是账号——任何按 `kind`/时间/范围的“精细删除”都不属于本方法。
        const DELETE_EVENTS: &str = "DELETE FROM events WHERE account_id = ?1";
        const DELETE_STREAMS: &str = "DELETE FROM streams WHERE account_id = ?1";
        const DELETE_CONVERSATION_INDEX: &str =
            "DELETE FROM conversation_index WHERE account_id = ?1";
        const DELETE_CONVERSATIONS: &str = "DELETE FROM conversations WHERE account_id = ?1";
        const DELETE_AGENDA_PROJECTION: &str =
            "DELETE FROM agenda_projection WHERE account_id = ?1";
        const DELETE_TIMER_PROJECTION: &str = "DELETE FROM timer_projection WHERE account_id = ?1";
        const DELETE_PROJECTION_STATE: &str = "DELETE FROM projection_state WHERE account_id = ?1";
        const DELETE_IDEMPOTENCY: &str = "DELETE FROM idempotency WHERE account_id = ?1";
        const DELETE_REVISIONS: &str = "DELETE FROM revisions WHERE account_id = ?1";
        const DELETE_OUTBOX: &str = "DELETE FROM outbox WHERE account_id = ?1";

        let mut conn = self.connection()?;
        // `IMMEDIATE` 立刻拿写锁：与注册归属、追加事件同一把锁，删除期间不会有写入插进
        // 两次 DELETE 之间（那样会留下“删完之后又写进来一条”的事件）。
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| map_sqlite_error(&error))?;
        let account = account_id.to_string();
        let report = AccountDeletionReport {
            events: delete_account_rows(&tx, DELETE_EVENTS, &account)?,
            streams: delete_account_rows(&tx, DELETE_STREAMS, &account)?,
            conversation_index: delete_account_rows(&tx, DELETE_CONVERSATION_INDEX, &account)?,
            conversations: delete_account_rows(&tx, DELETE_CONVERSATIONS, &account)?,
            agenda_items: delete_account_rows(&tx, DELETE_AGENDA_PROJECTION, &account)?,
            timer_projection: delete_account_rows(&tx, DELETE_TIMER_PROJECTION, &account)?,
            projection_state: delete_account_rows(&tx, DELETE_PROJECTION_STATE, &account)?,
            idempotency: delete_account_rows(&tx, DELETE_IDEMPOTENCY, &account)?,
            revisions: delete_account_rows(&tx, DELETE_REVISIONS, &account)?,
            outbox: delete_account_rows(&tx, DELETE_OUTBOX, &account)?,
        };
        // 任何一条 SQL 失败都会在 `?` 处提前返回，`tx` 随 drop 回滚；只有全部成功才提交。
        tx.commit().map_err(|error| map_sqlite_error(&error))?;
        Ok(report)
    }
}

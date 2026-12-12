//! `server-store` 的 `impl ServerStore` 片段：store_projection_reads

use crate::error::*;
use crate::imports::*;
use crate::projection;
use crate::projection::*;
use crate::store::*;

impl ServerStore {
    /// 该账号的日程投影（按写入顺序，`limit == 0` 表示不设上限）。
    ///
    /// # 这不是「当前日程」的唯一真相
    ///
    /// 投影是**派生视图**，权威内容仍在 `agenda:<acc>` 流里。调用方必须先用
    /// [`ServerStore::agenda_projection_high_water`] 与 [`ServerStore::last_seq`] 比较，
    /// 相等才可以用它直接回答快照；否则应回退到折叠（见 crate 模块文档的「投影」一节）。
    ///
    /// # Errors
    ///
    /// 存储故障，或投影行里的 ID / revision / seq 无法解码（[`StoreError::Corrupt`]）时返回错误。
    pub fn agenda_projection(
        &self,
        account_id: AccountId,
        limit: usize,
    ) -> Result<Vec<ProjectedAgendaItem>, StoreError> {
        let conn = self.connection()?;
        projection::read_agenda(&conn, account_id, limit)
    }

    /// 日程投影的高水位（最后一次写入任何条目的流序号）；表为空时 `None`。
    ///
    /// 与 [`ServerStore::last_seq`] 相等才说明投影追平了流。**注意**：删除最后一条剩余
    /// 条目会让高水位回落到更早的写入，之后读到下一次 upsert 之前都会回退折叠——这是
    /// 「表里没有墓碑行」的直接后果，正确性不受影响，只是那段时间读得慢。
    ///
    /// # Errors
    ///
    /// 存储故障或投影里的 `seq` 非法时返回错误。
    pub fn agenda_projection_high_water(
        &self,
        account_id: AccountId,
    ) -> Result<Option<u64>, StoreError> {
        let conn = self.connection()?;
        projection::agenda_high_water(&conn, account_id)
    }

    /// 投影水位与坏载荷计数：`(已应用到哪个流序号, 跳过的坏载荷数)`，未写入过则为 `None`。
    ///
    /// # Errors
    ///
    /// 读水位表失败时返回错误。
    pub fn agenda_watermark(
        &self,
        account_id: AccountId,
    ) -> Result<Option<(u64, u32)>, StoreError> {
        let conn = self.connection()?;
        projection::agenda_watermark(&conn, account_id)
    }

    /// 某个日程条目当前的 `(revision, seq)`；条目不在投影里时 `None`。
    ///
    /// 这是写路径算「下一个 revision」的 O(log n) 来源（`(account_id, item_id)` 是主键）。
    /// 调用方同样必须先确认投影可信（见 [`ServerStore::agenda_projection_high_water`]）。
    ///
    /// # Errors
    ///
    /// 存储故障或投影行无法解码时返回错误。
    /// 读单条日程投影（含完整 JSON）。
    ///
    /// 写路径用它做 **PATCH 合并**：请求里没给的字段保留原值。
    pub fn agenda_item(
        &self,
        account_id: AccountId,
        item_id: EntityId,
    ) -> Result<Option<ProjectedAgendaItem>, StoreError> {
        let conn = self.connection()?;
        projection::read_agenda_item(&conn, account_id, item_id)
    }

    pub fn agenda_item_revision(
        &self,
        account_id: AccountId,
        item_id: EntityId,
    ) -> Result<Option<(u64, u64)>, StoreError> {
        let conn = self.connection()?;
        projection::agenda_item_revision(&conn, account_id, item_id)
    }

    /// 该账号的番茄钟投影；从未写入过时 `None`。
    ///
    /// 与日程一样：`seq == streams.last_seq` 才说明它可信（见 crate 模块文档）。
    ///
    /// # Errors
    ///
    /// 存储故障或投影行无法解码时返回错误。
    pub fn timer_projection(
        &self,
        account_id: AccountId,
    ) -> Result<Option<ProjectedTimer>, StoreError> {
        let conn = self.connection()?;
        projection::read_timer(&conn, account_id)
    }
}

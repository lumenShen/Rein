//! 测试辅助：构造领域实体。
//!
//! 只在本 crate 的单元测试里可用（`#[cfg(test)]`），不进产物。
//! 存在的理由：`AgendaItem` 有十余个字段，每个用到它的测试各写一遍构造表达式，
//! 会在字段增删时散落成一堆编译错误，还会让「这条测试关心什么」被噪声淹没。

use crate::agenda::{AgendaItem, AgendaStatus, Priority};
use crate::ids::{AccountId, DeviceId, EntityId, PluginId};
use crate::time::Timestamp;

/// 一条最小可用的日程条目：已确认、非全天、普通优先级、无重复。
pub(crate) fn agenda_item(start_at: Timestamp, end_at: Timestamp) -> AgendaItem {
    AgendaItem {
        id: EntityId::new(),
        account_id: AccountId::new(),
        source_plugin: PluginId::parse("rein.focus").expect("内置插件 ID 合法"),
        source_entity_id: format!("test:{}", DeviceId::new()),
        series_id: None,
        title: "测试条目".to_owned(),
        start_at_utc: start_at,
        end_at_utc: end_at,
        time_zone: None,
        all_day: false,
        recurrence: None,
        status: AgendaStatus::Confirmed,
        priority: Priority::Normal,
        action_route: None,
        note: None,
        related_item_id: None,
        workout: None,
        location: None,
        attachments: Vec::new(),
        check_in: None,
        detail: None,
        sync_mode: None,
        revision: 1,
    }
}

//! 日程写端点的子模块：consts

#[allow(unused_imports)]
use super::parse::*;
#[allow(unused_imports)]
use super::*;

/// 日程标题的字符数上限。
///
/// 按**字符**而不是字节：中文与 emoji 的观感长度相近而字节数差好几倍，按字节拒绝会让
/// 中文用户莫名撞上限（与消息端点的 `MAX_MESSAGE_CHARS` 同一理由）。取值与
/// `rein_domain::task::MAX_TITLE_CHARS`（任务标题 200）保持一致，避免同一个壳里
/// 「任务标题能存、日程标题不能存」这种说不清的区别。
pub(crate) const MAX_AGENDA_TITLE_CHARS: usize = 200;

/// 未提供 `source_plugin` 时的默认来源。
///
/// 壳里手工新建的日程没有来源插件，但 [`AgendaItem`] 的 `source_plugin` 是受校验的插件
/// ID（写入口会调用 `PluginId::parse`，见 [`parse_upsert`]），留空不可能通过。默认成内置的
/// `rein.timetable` 而不是造一个：投影键（`source_plugin + source_entity_id +
/// occurrence_key`）必须有值，且客户端 UI 用它决定点击后跳到哪里。
pub(crate) const DEFAULT_SOURCE_PLUGIN: &str = "rein.timetable";

/// `status` 的缺省值：用户在壳里显式新建的日程就是「已确认」。
///
/// 领域文档里「AI 创建的条目默认 `Proposed`」说的是 AI 生成路径；那条路径不经过本端点
/// （它有自己的策略与确认流程）。这里默认 `confirmed`，AI 想写 `proposed` 必须显式传。
pub(crate) const DEFAULT_STATUS: &str = "confirmed";

/// `priority` 的缺省值。
pub(crate) const DEFAULT_PRIORITY: &str = "normal";

/// 可接受的 `status` 取值（与 `AgendaStatus` 的 serde 线上名一致）。
///
/// 与 `AgendaStatus` 的五态一一对应。这个数组原来只有三态，于是领域层加了 `Completed`
/// 之后 HTTP 仍然拒收——「标记完成」按钮点了没反应。新增状态时必须同时检查这里。
pub(crate) const STATUS_VALUES: [&str; 5] = [
    "proposed",
    "confirmed",
    "in_progress",
    "completed",
    "cancelled",
];

/// 可接受的 `priority` 取值（与 `Priority` 的 serde 线上名一致）。
pub(crate) const PRIORITY_VALUES: [&str; 4] = ["low", "normal", "high", "urgent"];

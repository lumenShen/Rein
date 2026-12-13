//! `todos` / `pomodoro_sessions` → v3 的 [`AgendaItem`]。
//!
//! 映射规则逐条对应 `docs/v2-migration-analysis.md` §2.1 与 §2.3：
//!
//! | v2 | v3 | 说明 |
//! |---|---|---|
//! | `id` | `source_entity_id = "v2:todo:<id>"` | 去重键；重复导入是覆盖而不是新增 |
//! | `title` | `title` | 原样；空标题补“未命名” |
//! | `date` + `start_min` | `start_at_utc` | 本地零点 − 偏移 + 分钟数 |
//! | `duration_min` | `end_at_utc` | 缺省 60 分钟 |
//! | `priority` 0..3 | `Priority` | 0→Low … 3→Urgent，越界夹到边界 |
//! | `status='done'` | `Completed` | 2026-12-11 起 v3 有「已完成」状态（原先是 `Cancelled`） |
//! | `status='doing'` | `InProgress` | 2026-12-11 起保留「进行中」（原先抹平为 `Confirmed`） |
//! | `category` | `action_route` | `v2://category/<category>`，不丢信息 |
//! | `notes` | `AgendaItem::note` | 2026-12-11 起保留正文，仍按条计数 |
//!
//! 专注块（§2.3）同样产出 `AgendaItem`，但**不写 timer 流**：v3 的 timer 只保存“当前
//! 番茄钟状态”（`TimerDoc`），没有历史；把 v2 的历史塞进去既会把当前状态压平，也会让
//! “正在专注”的界面突然显示一段几周前的记录。做成日程条目则能在时间轴上看见它们。

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::{EntityId, PluginId};
use rein_domain::time::Timestamp;
use rusqlite::Connection;

use std::collections::HashMap;

use crate::rows;
use crate::timeconv::{self, MILLIS_PER_MINUTE};
use crate::{ImportError, ImportOptions, ImportReport, ids};

const TABLE_TODOS: &str = "todos";
const TABLE_FOCUS: &str = "pomodoro_sessions";

/// 迁移来源插件：固定的 `rein.v2`，事后可以一次性筛出“从 v2 迁来的条目”。
const SOURCE_PLUGIN: &str = "rein.v2";

const DEFAULT_TITLE: &str = "未命名";
const DEFAULT_DURATION_MINUTES: i64 = 60;

/// `AgendaItem::validate` 允许的 `action_route` 上限（**字节**，见领域层的 `route.len()`）。
const ACTION_ROUTE_MAX_BYTES: usize = 512;

pub(crate) fn plan_todos(
    conn: &Connection,
    options: &ImportOptions,
    report: &mut ImportReport,
) -> Result<(Vec<AgendaItem>, HashMap<i64, EntityId>), ImportError> {
    let source_plugin = PluginId::parse(SOURCE_PLUGIN)
        .map_err(|error| ImportError::decode(TABLE_TODOS, -1, error.to_string()))?;
    let rows = rows::fetch(
        conn,
        TABLE_TODOS,
        "SELECT id, title, notes, date, start_min, duration_min, category, priority, status, \
         created_at FROM todos ORDER BY id",
        [],
    )?;

    let mut agenda = Vec::with_capacity(rows.len());
    // `todo.id` → 派生出的 `EntityId`。`pomodoro_sessions.todo_id` 要靠它找回
    // 「这次专注服务的是哪条待办」——去重键是 `v2:todo:<id>`，但实体 ID 还依赖
    // 那一行的开始时间，所以只能在这里记下来，不能事后重算。
    let mut todo_ids: HashMap<i64, EntityId> = HashMap::new();
    for row in &rows {
        let Some(id) = row.integer(0, "id")? else {
            return Err(ImportError::decode(TABLE_TODOS, row.row, "主键 id 为 NULL"));
        };
        let title = row.text(1, "title")?.unwrap_or_default();
        let notes = row.text(2, "notes")?;
        let date_text = row.text(3, "date")?;
        let start_min = row.integer(4, "start_min")?;
        let duration_min = row.integer(5, "duration_min")?;
        let category = row.text(6, "category")?;
        let priority = row.integer(7, "priority")?;
        let status = row.text(8, "status")?;
        let created_at = row.text(9, "created_at")?;

        // `date` 为空 → 用 `created_at` 的日期。`created_at` 是 UTC，先换算到本地再取日期：
        // 直接截字符串会让晚上的条目落到前一天（见 timeconv 的 local_date_of）。
        // `date` 存在但解不出来（手工改坏的库）时同样退回 `created_at`。
        let created = created_at
            .as_deref()
            .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes));
        let date = date_text
            .as_deref()
            .and_then(timeconv::parse_date)
            .or_else(|| {
                created.and_then(|instant| {
                    timeconv::local_date_of(instant, options.utc_offset_minutes)
                })
            });
        let Some(date) = date else {
            // 既没有合法 date 也没有可用 created_at：这条无法定位到时间轴，只能跳过。
            report.skipped_rows += 1;
            continue;
        };
        let Some(midnight) = timeconv::local_midnight_utc(date, options.utc_offset_minutes) else {
            report.skipped_rows += 1;
            continue;
        };

        // `start_min` 为空 → 全天：起点是本地零点，`all_day = true`。
        let start = match start_min {
            Some(minutes) => {
                let Some(start) = minutes
                    .checked_mul(MILLIS_PER_MINUTE)
                    .and_then(|delta| midnight.as_millis().checked_add(delta))
                else {
                    report.skipped_rows += 1;
                    continue;
                };
                Timestamp::from_millis(start)
            }
            None => midnight,
        };
        let all_day = start_min.is_none();

        // 文档只说“`duration_min` 为空时默认 60 分钟”。0 / 负数没有写——但它们会让
        // `end <= start`，而 v3 的 `AgendaItem::validate` 明确要求 `end > start`，
        // 硬塞进去等于把一次可修的迁移变成一堆写不进库的条目，因此与“为空”同样按缺省处理。
        let duration_minutes = match duration_min {
            Some(minutes) if minutes > 0 => minutes,
            _ => DEFAULT_DURATION_MINUTES,
        };
        let Some(end) = duration_minutes
            .checked_mul(MILLIS_PER_MINUTE)
            .and_then(|delta| start.as_millis().checked_add(delta))
        else {
            report.skipped_rows += 1;
            continue;
        };
        let end = Timestamp::from_millis(end);
        if end <= start {
            report.skipped_rows += 1;
            continue;
        }

        // `done` → `Completed`：2026-12-11 起 v3 有了「已完成」状态。
        //
        // 在这之前 `done` 只能压成 `Cancelled`——用户勾掉的待办在 v3 里显示为「已取消」，
        // 语义完全相反（见 `docs/v2-migration-analysis.md` §2.4 的订正）。
        // 已完成仍然显示在时间轴上（`is_visible_on_timeline` 包含它），
        // 因为「那天做完了什么」本身就是用户想回看的内容。
        let normalized = status
            .as_deref()
            .map(|value| value.trim().to_ascii_lowercase());
        let status = match normalized.as_deref() {
            Some("done") => {
                report.done_as_completed += 1;
                AgendaStatus::Completed
            }
            // `doing` 保留为「进行中」。原先它被抹平成 `Confirmed`，
            // 于是「正在做」与「还没开始」在 v3 里无法区分——这是比 `done`
            // 更隐蔽的损失，因为界面上完全看不出差异。
            Some("doing") => {
                report.doing_as_in_progress += 1;
                AgendaStatus::InProgress
            }
            _ => AgendaStatus::Confirmed,
        };

        // 备注现在有地方放了（`AgendaItem::note`），不再丢弃。
        // 仍然计数——这个数字的语义从「丢弃了多少条备注」变成「迁移了多少条备注」，
        // 字段名保持不变以免破坏已有的报告解析；文档 §2.4 已注明。
        let note = notes
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        if note.is_some() {
            report.dropped_notes += 1;
        }

        let source_entity_id = format!("v2:todo:{id}");
        // 确定性 ID：同一行永远派生出同一个实体 ID（见 crate 文档与 ids 模块）。
        let entity_id = ids::entity_id(&source_entity_id, start)?;
        todo_ids.insert(id, entity_id);
        agenda.push(AgendaItem {
            id: entity_id,
            account_id: options.account_id,
            source_plugin: source_plugin.clone(),
            source_entity_id,
            series_id: None,
            title: non_empty_title(&title),
            start_at_utc: start,
            end_at_utc: end,
            // v2 只存本地墙钟，没有 IANA 时区名；导入时拿不到它，留空而不是编一个。
            time_zone: None,
            all_day,
            recurrence: None,
            status,
            priority: map_priority(priority),
            action_route: Some(category_route(category.as_deref())),
            note,
            related_item_id: None,
            // 待办不是训练记录。
            workout: None,
            // v2 的待办没有位置 / 附件 / 打卡：留空，界面按「没有」处理。
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            // 待办的业务字段归待办插件；备注与打卡仍归用户。
            sync_mode: None,
            // 本地投影不是服务端权威结果，revision 从 0 起。
            revision: 0,
        });
    }
    Ok((agenda, todo_ids))
}

/// `pomodoro_sessions` → 日程里的专注块。
pub(crate) fn plan_focus_blocks(
    conn: &Connection,
    options: &ImportOptions,
    report: &mut ImportReport,
    todo_ids: &HashMap<i64, EntityId>,
) -> Result<Vec<AgendaItem>, ImportError> {
    let source_plugin = PluginId::parse(SOURCE_PLUGIN)
        .map_err(|error| ImportError::decode(TABLE_FOCUS, -1, error.to_string()))?;
    let rows = rows::fetch(
        conn,
        TABLE_FOCUS,
        // todo_id 必须取：它是「这次专注服务哪条待办」的唯一来源。
        "SELECT id, todo_id, started_at, ended_at, focus_min, completed FROM pomodoro_sessions \
         ORDER BY id",
        [],
    )?;

    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(id) = row.integer(0, "id")? else {
            return Err(ImportError::decode(TABLE_FOCUS, row.row, "主键 id 为 NULL"));
        };
        let todo_id = row.integer(1, "todo_id")?;
        let started_at = row.text(2, "started_at")?;
        let ended_at = row.text(3, "ended_at")?;
        let focus_min = row.real(4, "focus_min")?;
        let completed = row.integer(5, "completed")?;
        // 只保留能对上号的关联：`todo_id` 为空、或指向一条本次没有迁出的待办时留空。
        let linked_todo = todo_id.and_then(|raw| todo_ids.get(&raw).copied());

        let Some(start) = started_at
            .as_deref()
            .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes))
        else {
            // 没有起点就没有块可放：计数后跳过。
            report.skipped_rows += 1;
            continue;
        };
        let parsed_end = ended_at
            .as_deref()
            .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes));

        // 标题里的分钟数取整：v2 的 `focus_min` 是 REAL，界面上写“专注 25 分钟”，
        // 不能出现“专注 24.999999 分钟”。
        let focus_minutes = focus_min
            .filter(|value| value.is_finite() && *value > 0.0)
            .map_or(0, |value| value.round() as i64);
        let end = match parsed_end {
            Some(end) if end > start => end,
            // `ended_at` 缺失或倒挂时按专注时长补一个终点，保证 `end > start`。
            _ => {
                let minutes = if focus_minutes > 0 { focus_minutes } else { 1 };
                let millis = minutes
                    .checked_mul(MILLIS_PER_MINUTE)
                    .and_then(|delta| start.as_millis().checked_add(delta));
                let Some(millis) = millis else {
                    report.skipped_rows += 1;
                    continue;
                };
                Timestamp::from_millis(millis)
            }
        };

        let source_entity_id = format!("v2:focus:{id}");
        let status = if completed == Some(0) {
            // 没跑完的番茄钟与“取消”同义：它确实发生过，但不是一次完整的专注。
            AgendaStatus::Cancelled
        } else {
            AgendaStatus::Confirmed
        };
        // **不**写 timer 流（见模块文档）：只产出日程条目。
        items.push(AgendaItem {
            id: ids::entity_id(&source_entity_id, start)?,
            account_id: options.account_id,
            source_plugin: source_plugin.clone(),
            source_entity_id,
            series_id: None,
            title: format!("专注 {focus_minutes} 分钟"),
            start_at_utc: start,
            end_at_utc: end,
            time_zone: None,
            all_day: false,
            recurrence: None,
            status,
            // v2 的番茄钟没有优先级概念；Normal 是“不要凭空造出重要性”的默认值。
            priority: Priority::Normal,
            // 留空：v2 没有对应的专注详情页路由，编一个指向不存在页面的链接比不链接更糟。
            action_route: None,
            note: None,
            // 指向这次专注服务的那条待办。`todo_id` 为空或指向已删除的待办时留空——
            // 编一个指向不存在条目的链接比不链接更糟。
            related_item_id: linked_todo,
            // 专注块不是训练记录。
            workout: None,
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            sync_mode: None,
            revision: 0,
        });
    }
    Ok(items)
}

/// 空标题补“未命名”：v3 的 `AgendaItem::validate` 拒绝空白标题，而 v2 的 `title` 只是
/// `NOT NULL`，允许空串与纯空格。
fn non_empty_title(title: &str) -> String {
    if title.trim().is_empty() {
        DEFAULT_TITLE.to_owned()
    } else {
        title.to_owned()
    }
}

/// v2 的 `priority` 是 0..3 的整数；越界时夹到最近的合法档位而不是丢弃条目。
fn map_priority(value: Option<i64>) -> Priority {
    match value.unwrap_or(0).clamp(0, 3) {
        0 => Priority::Low,
        1 => Priority::Normal,
        2 => Priority::High,
        _ => Priority::Urgent,
    }
}

/// `category` → `action_route`：把 v2 的分类原样塞进一条伪路由，不丢信息。
fn category_route(category: Option<&str>) -> String {
    let category = category
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("general");
    let mut route = format!("v2://category/{category}");
    truncate_bytes(&mut route, ACTION_ROUTE_MAX_BYTES);
    route
}

/// 按字节截断，但只在字符边界上切（v3 的 `action_route` 上限按字节算）。
///
/// 营养 / 运动两个域的路由（`v2://meal/<meal_type>` / `v2://workout/<type>` /
/// `v2://workout_plan/<plan_id>`）同样用它：三处都把 v2 的自由文本原样拼进路由，长度只能在
/// 这里兜住。
pub(crate) fn truncate_bytes(text: &mut String, max_bytes: usize) {
    if text.len() <= max_bytes {
        return;
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
}

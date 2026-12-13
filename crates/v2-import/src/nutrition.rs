//! `meal_logs` + `foods` → v3 的 [`AgendaItem`]。
//!
//! 映射规则来自 `docs/v2-migration-analysis.md` 的营养部分（v2 的 `meal_logs` / `foods`）：
//!
//! | v2 | v3 | 说明 |
//! |---|---|---|
//! | `meal_logs.id` | `source_entity_id = "v2:meal:<id>"` | 去重键；重复导入是覆盖而不是新增 |
//! | `meal_type` | `title` 的前缀 | `breakfast`→早餐、`lunch`→午餐、`dinner`→晚餐、`snack`→加餐；未知原样 |
//! | `foods.name` + `grams` | `title` 的后半段 | `<食物名> <克重>g`，克重四舍五入到整数 |
//! | `date` | `start_at_utc` | 本地零点 + 该餐次的默认时刻（见 [`MEAL_SLOTS`]） |
//! | — | `end_at_utc` | 固定 30 分钟：v2 只记了日期与餐次，没有起止时刻 |
//! | `meal_type` | `action_route` | `v2://meal/<meal_type>`，不丢信息 |
//! | `note` | — | **丢弃**并按条计入 `dropped_meal_notes`（v3 的 `AgendaItem` 没有正文） |
//!
//! ## 与 `todos` 的三处刻意差异
//!
//! 1. **来源插件是 `rein.nutrition`**，不是 `rein.v2`：营养是独立功能，事后要能单独筛出
//!    “这些是从 v2 的餐次迁来的”而不与待办混在一起。
//! 2. **`note` 单独计数**（`dropped_meal_notes`）。若与 `todos.notes` 共用一个计数，用户在
//!    报告里看到“丢弃备注 7 条”时无法判断丢的是待办备注还是饮食备注——两者的补救办法不同。
//! 3. **时间只有“餐次默认时刻”**：v2 的 `meal_logs` 没有 `start_min`，只有 `date` 与
//!    `meal_type`。按餐次给一个符合直觉的时刻（早餐 07:30 …），比堆在零点更好读，也不会
//!    与“全天”条目混淆（`all_day` 恒为 `false`）。
//!
//! ## 缺表
//!
//! 营养是 v2 后期才有的功能，老库没有 `meal_logs` / `foods` 是正常的。调用方
//! （[`crate::plan_import`]）先用 `schema::verify_optional` 判断该域是否可用，不可用时
//! 根本不会调用本模块——这里假定两张表都在，且本模块读取的列都存在。

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::PluginId;
use rein_domain::time::Timestamp;
use rusqlite::Connection;

use crate::agenda::truncate_bytes;
use crate::rows;
use crate::timeconv::{self, MILLIS_PER_MINUTE};
use crate::{ImportError, ImportOptions, ImportReport, ids};

const TABLE_MEALS: &str = "meal_logs";

/// 迁移来源插件：营养域固定 `rein.nutrition`。
const SOURCE_PLUGIN: &str = "rein.nutrition";

/// 一餐占用的时长（分钟）。v2 只记了“哪天的哪一餐”，没有起止时刻；30 分钟是“一顿饭”的
/// 合理占位，也保证 `end > start`（v3 的 `AgendaItem::validate` 的硬要求）。
const MEAL_DURATION_MINUTES: i64 = 30;

/// 未知餐次的默认时刻：中午 12:00（一天里最中性的时刻）。
const DEFAULT_SLOT_MINUTES: i64 = 12 * 60;

/// `meal_type` → (标题里的中文标签, 当天默认分钟数)。
///
/// 时刻按“大多数人的作息”取：早餐 07:30、午餐 12:00、晚餐 18:30、加餐 15:00。
/// v2 的 `meal_type` 是自由文本（`TEXT NOT NULL`，没有 CHECK），因此未知值**原样**保留，
/// 时刻回落到 [`DEFAULT_SLOT_MINUTES`]——不猜一个它可能不属于的餐次。
const MEAL_SLOTS: [(&str, &str, i64); 4] = [
    ("breakfast", "早餐", 7 * 60 + 30),
    ("lunch", "午餐", 12 * 60),
    ("dinner", "晚餐", 18 * 60 + 30),
    ("snack", "加餐", 15 * 60),
];

/// `AgendaItem::validate` 允许的 `action_route` 上限（**字节**）。
const ACTION_ROUTE_MAX_BYTES: usize = 512;

/// 食物名为 NULL / 空串时的占位（外键坏了才可能出现）。
const FALLBACK_FOOD_NAME: &str = "未命名食物";

/// 餐次为 NULL / 空串时的占位（`TEXT NOT NULL` 允许空串）。
const FALLBACK_MEAL_LABEL: &str = "餐次";

/// 读出全部餐次并翻译成日程条目。
pub(crate) fn plan(
    conn: &Connection,
    options: &ImportOptions,
    report: &mut ImportReport,
) -> Result<Vec<AgendaItem>, ImportError> {
    let source_plugin = PluginId::parse(SOURCE_PLUGIN)
        .map_err(|error| ImportError::decode(TABLE_MEALS, -1, error.to_string()))?;

    // LEFT JOIN 而不是 JOIN：`food_id` 指向一条不存在的食物时（手工改过、或外键约束被
    // 关掉的旧库），仍然迁出这条餐次记录，只是标题里用占位名——丢一行用户的真实记录
    // 比显示“未命名食物”更糟。
    let rows = rows::fetch(
        conn,
        TABLE_MEALS,
        "SELECT m.id, m.date, m.meal_type, m.grams, m.note, m.created_at, f.name \
         FROM meal_logs AS m LEFT JOIN foods AS f ON f.id = m.food_id ORDER BY m.id",
        [],
    )?;

    let mut agenda = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(id) = row.integer(0, "id")? else {
            return Err(ImportError::decode(TABLE_MEALS, row.row, "主键 id 为 NULL"));
        };
        let date_text = row.text(1, "date")?;
        let meal_type = row.text(2, "meal_type")?;
        let grams = row.real(3, "grams")?;
        let note = row.text(4, "note")?;
        let created_text = row.text(5, "created_at")?;
        let food_name = row.text(6, "name")?;

        // `date` 为空或解不出来时退回 `created_at` 的**本地**日期（与 todos 一致）：
        // 直接按 UTC 截日期会让晚间记录落到前一天。
        let date = date_text
            .as_deref()
            .and_then(timeconv::parse_date)
            .or_else(|| {
                created_text
                    .as_deref()
                    .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes))
                    .and_then(|instant| {
                        timeconv::local_date_of(instant, options.utc_offset_minutes)
                    })
            });
        let Some(date) = date else {
            // 既没有合法 date 也没有可用 created_at：这条无法落到时间轴上。
            report.skipped_rows += 1;
            continue;
        };
        let Some(midnight) = timeconv::local_midnight_utc(date, options.utc_offset_minutes) else {
            report.skipped_rows += 1;
            continue;
        };

        let raw_type = meal_type.as_deref().map(str::trim).unwrap_or_default();
        let (label, slot_minutes) = meal_slot(raw_type);
        let start = slot_minutes
            .checked_mul(MILLIS_PER_MINUTE)
            .and_then(|delta| midnight.as_millis().checked_add(delta))
            .map(Timestamp::from_millis);
        let Some(start) = start else {
            report.skipped_rows += 1;
            continue;
        };
        let end = MEAL_DURATION_MINUTES
            .checked_mul(MILLIS_PER_MINUTE)
            .and_then(|delta| start.as_millis().checked_add(delta))
            .map(Timestamp::from_millis);
        let Some(end) = end else {
            report.skipped_rows += 1;
            continue;
        };

        // v3 的 `AgendaItem` 没有正文字段：备注只能丢掉，但按条计数（单独一个字段，
        // 见模块文档的“三处刻意差异”）。
        if note
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        {
            report.dropped_meal_notes += 1;
        }

        let food_name = food_name
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or(FALLBACK_FOOD_NAME);
        let source_entity_id = format!("v2:meal:{id}");
        agenda.push(AgendaItem {
            id: ids::entity_id(&source_entity_id, start)?,
            account_id: options.account_id,
            source_plugin: source_plugin.clone(),
            source_entity_id,
            series_id: None,
            title: meal_title(label, food_name, grams),
            start_at_utc: start,
            end_at_utc: end,
            // v2 只存本地日期，没有 IANA 时区名；留空而不是编一个。
            time_zone: None,
            all_day: false,
            recurrence: None,
            // 一条餐次记录就是“确实发生了的一餐”；v2 没有取消 / 进行中的概念。
            status: AgendaStatus::Confirmed,
            // 吃饭没有优先级；Normal 是“不要凭空造出重要性”的默认值。
            priority: Priority::Normal,
            action_route: Some(meal_route(raw_type)),
            note: None,
            related_item_id: None,
            // 餐次不是训练记录。
            workout: None,
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            sync_mode: None,
            revision: 0,
        });
    }
    Ok(agenda)
}

/// `meal_type` → (标题标签, 当天分钟数)。未知值原样作为标签，时刻用默认值。
fn meal_slot(meal_type: &str) -> (&str, i64) {
    let meal_type = meal_type.trim();
    if let Some((_, label, minutes)) = MEAL_SLOTS
        .iter()
        .find(|(key, _, _)| key.eq_ignore_ascii_case(meal_type))
    {
        return (label, *minutes);
    }
    if meal_type.is_empty() {
        return (FALLBACK_MEAL_LABEL, DEFAULT_SLOT_MINUTES);
    }
    (meal_type, DEFAULT_SLOT_MINUTES)
}

/// 标题：`<餐次> · <食物名> <克重>g`。
///
/// 克重缺失（NULL / 非有限数）时**省略**克重，而不是写一个 0——`0g` 会被读成“没有吃”，
/// 而真实含义是“不知道吃了多少”。
fn meal_title(label: &str, food: &str, grams: Option<f64>) -> String {
    match grams.filter(|value| value.is_finite()) {
        // 四舍五入到整数；负数（手工改坏的库）夹到 0。`as i64` 对超大值饱和，不会 panic。
        Some(value) => format!("{label} · {food} {}g", value.round().max(0.0) as i64),
        None => format!("{label} · {food}"),
    }
}

/// `meal_type` → `action_route`：把 v2 的餐次原样塞进一条伪路由（与 `v2://category/...` 同构）。
fn meal_route(meal_type: &str) -> String {
    let meal_type = if meal_type.is_empty() {
        "unknown"
    } else {
        meal_type
    };
    let mut route = format!("v2://meal/{meal_type}");
    truncate_bytes(&mut route, ACTION_ROUTE_MAX_BYTES);
    route
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meal_types_map_to_labels_and_default_times() {
        assert_eq!(meal_slot("breakfast"), ("早餐", 450));
        assert_eq!(meal_slot("lunch"), ("午餐", 720));
        assert_eq!(meal_slot("dinner"), ("晚餐", 1110));
        assert_eq!(meal_slot("snack"), ("加餐", 900));
        // 大小写与前后空格不该改变结果。
        assert_eq!(meal_slot(" Lunch "), ("午餐", 720));
        // 未知餐次：原样显示，时刻回落到 12:00。
        assert_eq!(meal_slot("brunch"), ("brunch", 720));
        // 空串：标题不能是空的，用一个中性的占位。
        assert_eq!(meal_slot(""), ("餐次", 720));
    }

    #[test]
    fn grams_are_rounded_and_omitted_when_unknown() {
        assert_eq!(meal_title("早餐", "米饭", Some(12.6)), "早餐 · 米饭 13g");
        assert_eq!(meal_title("早餐", "米饭", Some(199.5)), "早餐 · 米饭 200g");
        // 负数夹到 0；缺失时整段省略。
        assert_eq!(meal_title("早餐", "米饭", Some(-3.0)), "早餐 · 米饭 0g");
        assert_eq!(meal_title("早餐", "米饭", None), "早餐 · 米饭");
        assert_eq!(meal_title("早餐", "米饭", Some(f64::NAN)), "早餐 · 米饭");
    }

    #[test]
    fn routes_are_short_and_never_empty() {
        assert_eq!(meal_route("breakfast"), "v2://meal/breakfast");
        assert_eq!(meal_route(""), "v2://meal/unknown");
        let long = "x".repeat(1024);
        assert_eq!(meal_route(&long).len(), ACTION_ROUTE_MAX_BYTES);
    }
}

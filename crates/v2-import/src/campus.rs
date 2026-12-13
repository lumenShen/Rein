//! `campus_*` → 日程条目（课程表）。
//!
//! v2 的「课程同步系统」以三张表为核心：
//!
//! | 表 | 作用 |
//! |---|---|
//! | `campus_semesters` | 学期：`start_date` / `total_weeks` |
//! | `campus_courses` | 课程：名称 |
//! | `campus_sessions` | 上课安排：星期几 + 上下课时间 + **周次列表** |
//!
//! ## 为什么展开成多条而不是用重复规则
//!
//! `campus_sessions.weeks` 是 `[7,8]`、`[3,4,…,18]` 这样的**任意子集**。
//! v3 的 `RecurrenceRule` 是「从某天起每周/每天重复」，**不能跳过指定周**
//! （见 `docs/v2-migration-analysis.md` §10）。
//!
//! 所以这里按周展开：一条 session × N 周 = N 条条目。
//! 真实库里 31 条 session 平均 10 周，展开约 300 条——比「只迁第一周」
//! 或者「迁成每周重复（放假也显示上课）」都更接近事实。
//!
//! 代价是条目数变多，但每一条都对应「那天真的要去上课」。
//!
//! ## 只迁最新一个学期
//!
//! v2 可以有多个学期。全展开会让同一天的课重复出现（老学期的课早就上完了）。
//! 这是**刻意的取舍**，计数写进报告（`campus_semesters_skipped`），不隐瞒。

use rein_domain::agenda::{AgendaDetail, AgendaItem, AgendaStatus, AgendaSyncMode, Priority};
use rein_domain::ids::PluginId;
use rein_domain::time::Timestamp;
use rusqlite::Connection;

use crate::schema::Availability;
use crate::{ImportError, ImportOptions, ImportReport, ids};

/// 课程条目的来源插件名。
///
/// 与 `rein.timetable` 区分：课表是其它来源（手工录入 / 另一套同步）投影的，
/// 校园课程表来自教务系统。混用会让插件页把两个来源合并成一个，用户看不出
/// 哪些课是同步来的。
pub(crate) const SOURCE_PLUGIN: &str = "v2.campus";

struct SessionRow {
    session_id: i64,
    course_name: String,
    weekday: i64,
    start_time: String,
    end_time: String,
    weeks: Vec<i64>,
    room: Option<String>,
}

/// 解析 `weeks` 列（JSON 数组）。
///
/// 坏数据只影响这一条：返回空数组，调用方计一行跳过，不中断整次迁移。
fn parse_weeks(raw: &str) -> Vec<i64> {
    serde_json::from_str::<Vec<serde_json::Value>>(raw)
        .map(|values| {
            values
                .into_iter()
                .filter_map(|value| value.as_i64())
                // 学期最多几十周；99 这种是脏数据，不是「第 99 周还有课」。
                .filter(|week| *week > 0 && *week <= 60)
                .collect()
        })
        .unwrap_or_default()
}

/// 解析 `HH:MM` 成本地分钟数。非法返回 `None`。
fn parse_clock(raw: &str) -> Option<i64> {
    let (hour, minute) = raw.trim().split_once(':')?;
    let hour: i64 = hour.trim().parse().ok()?;
    let minute: i64 = minute.trim().parse().ok()?;
    if !(0..24).contains(&hour) || !(0..60).contains(&minute) {
        return None;
    }
    Some(hour * 60 + minute)
}

/// 本地日期 `YYYY-MM-DD` → 当天 00:00 的 UTC 毫秒（按 `--offset-minutes`）。
fn local_midnight_ms(date: &str, offset_minutes: i64) -> Option<i64> {
    let (year, rest) = date.trim().split_once('-')?;
    let (month, day) = rest.split_once('-')?;
    let year: i32 = year.parse().ok()?;
    let month: u8 = month.parse().ok()?;
    let day: u8 = day.parse().ok()?;
    let month = time::Month::try_from(month).ok()?;
    let first = time::Date::from_calendar_date(year, month, day).ok()?;
    let epoch = time::Date::from_calendar_date(1970, time::Month::January, 1).ok()?;
    let days = first.to_julian_day() - epoch.to_julian_day();
    Some(i64::from(days) * 86_400_000 - offset_minutes * 60_000)
}

/// 读课程表并展开成条目。
pub(crate) fn plan_campus(
    conn: &Connection,
    options: &ImportOptions,
    report: &mut ImportReport,
    availability: &Availability,
) -> Result<Vec<AgendaItem>, ImportError> {
    if !availability.is_available() {
        return Ok(Vec::new());
    }
    let plugin = PluginId::parse(SOURCE_PLUGIN).map_err(|error| {
        ImportError::Schema(format!("来源插件名 `{SOURCE_PLUGIN}` 非法: {error}"))
    })?;

    // rusqlite 的错误都用 `decode` 包一层：报告里要能看出是**哪张表**出错。
    // 「读库失败」这种消息在 65 张表的库上等于没有信息。
    let decode =
        |error: rusqlite::Error| ImportError::decode("campus_semesters", -1, error.to_string());
    let session_error =
        |error: rusqlite::Error| ImportError::decode("campus_sessions", -1, error.to_string());

    // 最新学期（`start_date` 最大的那个）。
    let mut semesters = conn
        .prepare(
            "SELECT id, start_date, total_weeks FROM campus_semesters ORDER BY start_date DESC",
        )
        .map_err(decode)?;
    let mut rows = semesters.query([]).map_err(decode)?;
    let mut picked: Option<(i64, String, i64)> = None;
    let mut total_semesters = 0_usize;
    while let Some(row) = rows.next().map_err(decode)? {
        total_semesters += 1;
        if picked.is_none() {
            let id: i64 = row.get(0).map_err(decode)?;
            let start: String = row.get(1).map_err(decode)?;
            let weeks: i64 = row.get::<_, Option<i64>>(2).unwrap_or(None).unwrap_or(0);
            picked = Some((id, start, weeks));
        }
    }
    drop(rows);
    drop(semesters);

    let Some((semester_id, semester_start, total_weeks)) = picked else {
        return Ok(Vec::new());
    };
    report.campus_semesters_skipped = total_semesters.saturating_sub(1);

    let Some(semester_start_ms) =
        local_midnight_ms(&semester_start, i64::from(options.utc_offset_minutes))
    else {
        report.campus_unavailable = Some(format!(
            "学期 {semester_id} 的开始日期 `{semester_start}` 无法解析"
        ));
        return Ok(Vec::new());
    };

    let mut stmt = conn
        .prepare(
            "SELECT s.id, c.course_name, s.weekday, s.start_time, s.end_time, s.weeks, s.room \
             FROM campus_sessions s \
             JOIN campus_courses c ON c.id = s.course_id \
             WHERE s.semester_id = ?1 \
             ORDER BY s.weekday, s.start_time",
        )
        .map_err(session_error)?;
    let sessions = stmt
        .query_map([semester_id], |row| {
            Ok(SessionRow {
                session_id: row.get(0)?,
                course_name: row.get(1)?,
                weekday: row.get(2)?,
                start_time: row.get(3)?,
                end_time: row.get(4)?,
                weeks: parse_weeks(&row.get::<_, String>(5)?),
                room: row.get(6).unwrap_or(None),
            })
        })
        .map_err(session_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(session_error)?;
    drop(stmt);

    let mut items = Vec::new();
    for session in sessions {
        let (Some(start_minute), Some(end_minute)) = (
            parse_clock(&session.start_time),
            parse_clock(&session.end_time),
        ) else {
            report.skipped_rows += 1;
            continue;
        };
        if end_minute <= start_minute || session.weeks.is_empty() {
            report.skipped_rows += 1;
            continue;
        }
        // `weekday`：1=周一 … 7=周日。
        if !(1..=7).contains(&session.weekday) {
            report.skipped_rows += 1;
            continue;
        }
        let day_offset = session.weekday - 1;
        for week in &session.weeks {
            if total_weeks > 0 && *week > total_weeks {
                // 超出学期的周次：数据源的问题，不是「这节课上到第 25 周」。
                report.skipped_rows += 1;
                continue;
            }
            let day_ms = semester_start_ms + (week - 1) * 7 * 86_400_000 + day_offset * 86_400_000;
            let start = Timestamp::from_millis(day_ms + start_minute * 60_000);
            let end = Timestamp::from_millis(day_ms + end_minute * 60_000);
            // 每一周是**独立条目**：`source_entity_id` 必须带周次，
            // 否则第 3 周和第 4 周去重时会互相吞掉。
            let source_entity_id = format!("v2:campus:{}:{week}", session.session_id);
            let id = ids::entity_id(&source_entity_id, start)?;
            // 教室放 `location` 而不是拼进标题：拼进标题后标题既不能按课程名搜索，
            // 也不能排序（见 `AgendaItem::location` 的文档）。房间为空时留 `None`。
            let room = session
                .room
                .as_deref()
                .map(str::trim)
                .filter(|room| !room.is_empty())
                .map(ToOwned::to_owned);
            items.push(AgendaItem {
                id,
                account_id: options.account_id,
                source_plugin: plugin.clone(),
                source_entity_id,
                series_id: Some(format!("v2:campus:{}", session.session_id)),
                title: session.course_name.clone(),
                start_at_utc: start,
                end_at_utc: end,
                // 与待办一致：不写时区，让壳用本地时区显示。
                time_zone: None,
                all_day: false,
                recurrence: None,
                status: AgendaStatus::Confirmed,
                priority: Priority::Normal,
                action_route: Some(format!("v2://campus/{}", session.session_id)),
                note: None,
                related_item_id: None,
                // 课程不是训练记录。
                workout: None,
                location: room,
                attachments: Vec::new(),
                check_in: None,
                // 详情插槽：v2 的课程表只存「第几周」，没有教师/学分。
                // 把周次放进插槽，壳就能在详情面板显示「学期第 N 周」，
                // 而不必解析标题或 `source_entity_id`。
                detail: Some(AgendaDetail {
                    summary: Some(format!("学期第 {week} 周")),
                    fields: Vec::new(),
                    links: Vec::new(),
                }),
                // 课表插件拥有标题/时间；备注与打卡仍归用户。
                sync_mode: Some(AgendaSyncMode::Shared),
                revision: 0,
            });
            report.campus_items += 1;
        }
    }

    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_weeks_reads_json_arrays() {
        assert_eq!(parse_weeks("[7,8]"), vec![7, 8]);
        assert_eq!(parse_weeks("[3,4,5]"), vec![3, 4, 5]);
        // 非数字被过滤，不是整条失败。
        assert_eq!(parse_weeks("[1,\"x\",2]"), vec![1, 2]);
        // 坏 JSON → 空数组（调用方计一行跳过）。
        assert!(parse_weeks("not json").is_empty());
        // 超出合理范围的周次被丢掉。
        assert!(parse_weeks("[0,99]").is_empty());
    }

    #[test]
    fn parse_clock_rejects_impossible_times() {
        assert_eq!(parse_clock("14:30"), Some(14 * 60 + 30));
        assert_eq!(parse_clock("8:25"), Some(8 * 60 + 25));
        assert_eq!(parse_clock("00:00"), Some(0));
        assert_eq!(parse_clock("24:00"), None);
        assert_eq!(parse_clock("14:60"), None);
        assert_eq!(parse_clock("abc"), None);
        assert_eq!(parse_clock(""), None);
    }

    #[test]
    fn local_midnight_matches_the_utc_offset() {
        // 2026-09-14 00:00 本地（UTC+8）= 2026-09-13 16:00 UTC
        let ms = local_midnight_ms("2026-09-14", 480).unwrap();
        let date = time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(ms) * 1_000_000)
            .unwrap()
            .to_offset(time::UtcOffset::UTC);
        assert_eq!(date.year(), 2026);
        assert_eq!(u8::from(date.month()), 9);
        assert_eq!(date.day(), 13);
        assert_eq!(date.hour(), 16);
    }
}

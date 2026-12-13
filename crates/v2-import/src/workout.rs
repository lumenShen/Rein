//! v2 的**简单版**训练记录 `workouts` → [`AgendaItem`]，以及两套健身表之间的判重。
//!
//! ## v2 有两套健身表（这是最容易只看到一套的地方）
//!
//! ```text
//! workouts          (第一版)  一次训练的总账：名称 / 类型 / 日期 / 开始分钟 / 时长 / 热量 / 备注
//! workout_sessions  (0002)    一次训练会话（active / finished / aborted）——详细版
//! workout_sets      (0013)    逐组明细（重量 × 次数），workout_id 指向 workouts.id
//! workout_plans     (0003)    计划模板（“以后怎么做”），不是已经发生的事
//! ```
//!
//! 关键事实（从 v2 的 `src-tauri/src/db.rs` 与 `modules/session/commands.rs` 读出来）：
//!
//! - `session_finish` 在**同一个事务**里先往 `workouts` 写一条汇总行，再把逐组明细写进
//!   `workout_sets`（`workout_sets.workout_id` 指向 **`workouts.id`**，不是会话 id），
//!   最后把 `workout_sessions.status` 置为 `finished`；
//! - `workouts` 从迁移 0007 起有 `session_id` 列指回来源会话；手动补录的记录为 NULL。
//!
//! 所以“旧版 `workouts` 与新版会话混用”不是异常，而是**正常路径**：一次跟着课程完成的训练
//! 会同时留下两种记录。判重规则见 [`links`]：同一次训练只保留详细版，简单版计入
//! `workout_duplicates_merged`。
//!
//! ## 简单版的映射
//!
//! | v2 | v3 | 说明 |
//! |---|---|---|
//! | `id` | `source_entity_id = "v2:workout:<id>"` | 去重键；与详细版的 `v2:workout_session:<id>` 是两个命名空间 |
//! | `name` | `title` | 原样（trim）；空名补“训练”。**不带时长**：左栏已经渲染了时长 |
//! | `date` + `start_min` | `start_at_utc` | 本地零点 + 分钟；`start_min` 为空 → 全天条目 |
//! | `duration_min` | `end_at_utc` | 四舍五入到整分钟；缺失 / 非正 → 1 分钟（0 长度区间会被 v3 拒绝） |
//! | `type` | `action_route` | `v2://workout/<type>`（详细版用 `v2://workout_plan/<plan_id>`，两者不撞） |
//! | `note` | — | **丢弃**并按条计入 `dropped_workout_notes`（与待办 / 餐次备注分开计）。`AgendaItem.note` 现在有位置，但运动备注是训练内的记录，留在这里会与「这条日程的备注」混淆） |
//!
//! `kcal` / `intensity` / `effort` / `hr_json` 没有对应的 v3 字段，同样丢弃（不单独计数：
//! 它们是数值型附属信息，与用户手写的备注不同类）。
//!
//! ## 计划模板为什么不迁
//!
//! `workout_plans` 描述的是“以后要怎么做”（动作清单 + 组数安排），不是“已经做了什么”。
//! 把它迁成日程会凭空造出一堆**没有发生过**的训练——用户的时间轴上会出现“计划中的胸推日”。
//! v3 的 `AgendaItem::workout` 只记录**已经发生**的组（v2 的 `workout_sets`），没有“模板”
//! 语义；模板需要独立的 `workout` 流 + `workout.logged` / `workout.planned` 事件（见
//! `docs/trainnote-analysis.md` §4）。所以这里只数数量（`workout_plans_skipped`），
//! 等 v3 的运动流落地后再迁；**不**把 `exercises_json` 塞进 agenda 的任何字段凑数。
//!
//! ## 容量摘要与动作清单
//!
//! 详细版的标题要带“训练容量 = 组数 × 重量 × 次数”。v2 的逐组明细挂在 `workouts.id` 上，
//! 所以只能顺着 [`links`] 归属到会话：本模块算好 `会话 id → SetSummary`，交给
//! [`crate::fitness`] 拼进标题。没有重量数据（有氧只记秒数 / 只有自重 / 库里没有
//! `workout_sets`）时不写容量后缀，标题只留计划名。
//!
//! 同一批逐组明细还会折叠成 `AgendaItem::workout`（动作 → 组），让用户点开一条训练记录就能
//! 照着再练一遍。它和容量摘要共用 [`links`] 的归属，不各自判断“这条记录属于哪次训练”。

use std::collections::{HashMap, HashSet};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::PluginId;
use rein_domain::time::Timestamp;
use rusqlite::Connection;

use crate::agenda::truncate_bytes;
use crate::fitness::{self, SetSummary};
use crate::rows;
use crate::schema::FitnessTables;
use crate::timeconv::{self, MILLIS_PER_MINUTE};
use crate::{ImportError, ImportOptions, ImportReport, ids};

const TABLE_WORKOUTS: &str = "workouts";
const TABLE_PLANS: &str = "workout_plans";

/// 迁移来源插件：运动域固定 `rein.fitness`。
const SOURCE_PLUGIN: &str = "rein.fitness";

/// `duration_min` 缺失 / 非正时的块长（分钟）。
///
/// v3 的 `AgendaItem::validate` 要求 `end > start`：0 分钟的记录写不进库，所以给 1 分钟，
/// 而不是 0。界面渲染的时长会是 1 分钟——这比“这条记录根本不在时间轴上”好。
const MIN_DURATION_MINUTES: i64 = 1;

/// `AgendaItem::validate` 允许的 `action_route` 上限（**字节**）。
const ACTION_ROUTE_MAX_BYTES: usize = 512;

/// 一条 `workouts` 行，按本工具读取的列解码。
#[derive(Debug, Clone, PartialEq)]
struct WorkoutRow {
    id: i64,
    name: String,
    /// v2 的列名是 `type`（`strength` / `cardio` / `run`…）；`type` 在 Rust 里是关键字。
    workout_type: String,
    /// 本地日期字符串（`2026-03-02`），解析推迟到确实要用的时候。
    date: Option<String>,
    start_min: Option<i64>,
    duration_min: Option<f64>,
    note: Option<String>,
    /// v2 迁移 0007 加的列；0007 之前的库里没有它，读出来恒为 `None`。
    session_id: Option<i64>,
}

impl WorkoutRow {
    fn local_date(&self) -> Option<time::Date> {
        self.date.as_deref().and_then(timeconv::parse_date)
    }
}

/// 运动域的入口：简单版映射 + 详细版映射 + 两边的判重/容量归属。
pub(crate) fn plan(
    conn: &Connection,
    options: &ImportOptions,
    report: &mut ImportReport,
    tables: &FitnessTables,
) -> Result<Vec<AgendaItem>, ImportError> {
    let source_plugin = PluginId::parse(SOURCE_PLUGIN)
        .map_err(|error| ImportError::decode(TABLE_WORKOUTS, -1, error.to_string()))?;

    // 顺序不是随意的：明细的归属要先把“哪条简单记录属于哪个会话”算出来，而详细版映射又
    // 需要容量摘要与动作清单。所以：读会话 → 读简单版 → 读逐组明细 → 关联 → 摘要/明细
    // → 映射详细版 → 映射简单版。
    let sessions = if tables.sessions {
        fitness::read_sessions(conn)?
    } else {
        Vec::new()
    };
    let workouts = if tables.simple {
        read_workouts(conn, tables)?
    } else {
        Vec::new()
    };
    let sets = if tables.sets {
        fitness::read_sets(conn)?
    } else {
        Vec::new()
    };
    let links = links(&workouts, &sessions, options);
    // `workouts.id → 会话 id`：容量摘要与动作清单共用这一份归属，避免两处对“哪条记录属于
    // 哪次训练”产生分歧。
    let owner: HashMap<i64, i64> = workouts
        .iter()
        .zip(&links)
        .filter_map(|(row, link)| link.map(|session| (row.id, session)))
        .collect();
    let summaries = summaries(&sets, &owner);
    let details = fitness::workout_details(&sets, &owner);

    let detailed = fitness::plan(sessions, options, report, &summaries, &details)?;
    report.workout_sets_summarized = report
        .workout_sets_summarized
        .saturating_add(detailed.sets_summarized);

    // 计划模板：只数数量（见模块文档“计划模板为什么不迁”）。
    if tables.plans {
        report.workout_plans_skipped = plan_template_count(conn)?;
    }

    let mut agenda = Vec::with_capacity(workouts.len() + detailed.agenda.len());
    for (row, link) in workouts.iter().zip(&links) {
        // 备注先计数、再决定这条记录的去向：无论它是被合并、迁出还是跳过，`note` 都会丢
        // （运动备注不写进日程投影，见模块文档）。漏掉合并的那部分，报告就会说“没有备注丢失”，
        // 而用户明明写过。
        if row
            .note
            .as_deref()
            .is_some_and(|note| !note.trim().is_empty())
        {
            report.dropped_workout_notes += 1;
        }
        if is_duplicate(*link, &detailed.identities) {
            // 同一次训练的两条记录：详细版已经产出了条目（并且带着容量），简单版让位。
            report.workout_duplicates_merged += 1;
            continue;
        }
        match map_row(row, options, &source_plugin)? {
            Some(item) => agenda.push(item),
            // 没有可用的日期：这条无法落到时间轴上。
            None => report.skipped_rows += 1,
        }
    }
    agenda.extend(detailed.agenda);
    Ok(agenda)
}

/// 读出全部 `workouts` 行（按 `id` 升序）。
///
/// `session_id` 是迁移 0007 才加的列：老库里没有它，就用 `NULL` 占位，让 SQL 形状保持一致。
fn read_workouts(
    conn: &Connection,
    tables: &FitnessTables,
) -> Result<Vec<WorkoutRow>, ImportError> {
    let link = if tables.session_link {
        "session_id"
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT id, name, type, date, start_min, duration_min, note, {link} FROM workouts \
         ORDER BY id"
    );
    let rows = rows::fetch(conn, TABLE_WORKOUTS, &sql, [])?;
    let mut workouts = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(id) = row.integer(0, "id")? else {
            return Err(ImportError::decode(
                TABLE_WORKOUTS,
                row.row,
                "主键 id 为 NULL",
            ));
        };
        workouts.push(WorkoutRow {
            id,
            name: row.text(1, "name")?.unwrap_or_default(),
            workout_type: row.text(2, "type")?.unwrap_or_default(),
            date: row.text(3, "date")?,
            start_min: row.integer(4, "start_min")?,
            duration_min: row.real(5, "duration_min")?,
            note: row.text(6, "note")?,
            session_id: row.integer(7, "session_id")?,
        });
    }
    Ok(workouts)
}

/// 每条 `workouts` 行 → 它来源的会话 id（判断不出来时是 `None`）。
///
/// 两条规则，优先级从高到低：
///
/// 1. **`session_id`**（v2 迁移 0007+）：`session_finish` 在写汇总行时就把会话 id 填进去了，
///    这是精确关联；它指到一个不存在的会话（用户删过）时退回推断。
/// 2. **同一天 + 同一个名字**（0007 之前的老库）：`session_finish` 当时把 `plan_name` 原样写进
///    `workouts.name`、把当天日期写进 `date`，所以“本地日期相同且名称相同”就是同一次训练。
///    同一天同名有多条会话时取 **id 最小的**，保证同一份库两次规划得到同一份计划。
///
/// 这个关联同时被两处使用：判重（[`is_duplicate`]）与容量归属（[`summaries`]）。放在一处，
/// 两处就不会对“哪条记录属于哪次会话”产生分歧。
fn links(
    workouts: &[WorkoutRow],
    sessions: &[fitness::SessionRow],
    options: &ImportOptions,
) -> Vec<Option<i64>> {
    let existing: HashSet<i64> = sessions.iter().map(|session| session.id).collect();
    let mut inferred: HashMap<(String, String), i64> = HashMap::new();
    for session in sessions {
        let Some(date) = session_local_date(session, options) else {
            continue;
        };
        let key = inference_key(date, &session.plan_name);
        inferred
            .entry(key)
            .and_modify(|id| *id = (*id).min(session.id))
            .or_insert(session.id);
    }

    workouts
        .iter()
        .map(|workout| {
            if let Some(session_id) = workout.session_id
                && existing.contains(&session_id)
            {
                return Some(session_id);
            }
            workout
                .local_date()
                .and_then(|date| inferred.get(&inference_key(date, &workout.name)).copied())
        })
        .collect()
}

/// 推断关联用的键：（本地日期，小写计划名）。
fn inference_key(date: time::Date, name: &str) -> (String, String) {
    (
        date.to_string(),
        fitness::normalized_name(name).to_lowercase(),
    )
}

/// 会话的本地日期（`started_at` 按 `utc_offset_minutes` 换算；解不出来时 `None`）。
fn session_local_date(
    session: &fitness::SessionRow,
    options: &ImportOptions,
) -> Option<time::Date> {
    session
        .started_at
        .as_deref()
        .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes))
        .and_then(|start| timeconv::local_date_of(start, options.utc_offset_minutes))
}

/// 这条简单记录是不是“同一次训练”的简版？
///
/// `link` 已经包含了两种关联来源（见 [`links`]）；只有对应会话**真的产出了条目**时才算重复。
/// 被跳过的会话（`active` / 时间不可解析）没有详细版可保留，这时把简单版记录留下来才是对的——
/// 否则两次记录都没了。
fn is_duplicate(link: Option<i64>, identities: &[fitness::SessionIdentity]) -> bool {
    link.is_some_and(|session_id| identities.iter().any(|identity| identity.id == session_id))
}

/// 逐组明细 → 每个会话的容量摘要。
///
/// 只算 `kind='strength'`、`warmup=0`、`reps>0` 的组：
///
/// - 热身组不是训练量（v2 自己也算 `warmup=1` 的组）；
/// - 有氧组（`kind != 'strength'`）只有秒数，容量对它没有意义；
/// - `reps` 缺失 / 非正的组是“没做完”，不产生容量。
///
/// 重量缺失或为 0（自重训练）的组仍然算“组数”，只是不加容量——这样“4 个动作 16 组”在
/// 自重日也是对的事实（标题里没有 kg 后缀，见 [`crate::fitness`]）。
///
/// `owner` 是 `workouts.id → 会话 id`；与 [`fitness::workout_details`] 共用，所以同一份
/// 明细不会在两处得到不同的归属。
fn summaries(sets: &[fitness::SetRow], owner: &HashMap<i64, i64>) -> HashMap<i64, SetSummary> {
    let mut summaries: HashMap<i64, SetSummary> = HashMap::new();
    if owner.is_empty() {
        return summaries;
    }

    // 同一次会话理论上只挂一条 `workouts` 行；用累加器是为了动作名能跨行去重。
    let mut accumulated: HashMap<i64, Accumulated> = HashMap::new();
    for set in sets {
        let Some(workout_id) = set.workout_id else {
            // 外键坏了才会 NULL：这一组不属于任何训练，跳过它比整次迁移失败好。
            continue;
        };
        let Some(&session_id) = owner.get(&workout_id) else {
            // 这条 `workouts` 行没能归属到会话（会话被删、日期解析不出来…）。
            continue;
        };
        let entry = accumulated.entry(session_id).or_default();
        // 明细行数按“折叠进摘要的组”计，含热身与有氧：报告要说明有多少明细只剩一行标题。
        entry.rows += 1;

        if !set.kind.trim().eq_ignore_ascii_case("strength") {
            continue;
        }
        if set.warmup {
            continue;
        }
        let Some(reps) = set.reps else {
            continue;
        };
        if reps <= 0 {
            continue;
        }
        let weight = set
            .weight_kg
            .filter(|value| value.is_finite() && *value > 0.0);

        entry.exercises.insert(fitness::exercise_identity(set));
        entry.sets += 1;
        entry.volume_kg += weight.unwrap_or(0.0) * reps as f64;
    }

    for (session_id, accumulated) in accumulated {
        summaries.insert(
            session_id,
            SetSummary {
                exercises: accumulated.exercises.len(),
                sets: accumulated.sets,
                volume_kg: accumulated.volume_kg,
                rows: accumulated.rows,
            },
        );
    }
    summaries
}

/// 一个会话在逐组明细上的累加器（收口成 [`SetSummary`]）。
#[derive(Debug, Default)]
struct Accumulated {
    exercises: HashSet<String>,
    sets: usize,
    volume_kg: f64,
    rows: usize,
}

/// `workout_plans` 的条数（模板不迁，只报数量）。
fn plan_template_count(conn: &Connection) -> Result<usize, ImportError> {
    let rows = rows::fetch(conn, TABLE_PLANS, "SELECT COUNT(*) FROM workout_plans", [])?;
    let count = match rows.first() {
        Some(row) => row.integer(0, "COUNT(*)")?.unwrap_or(0),
        None => 0,
    };
    Ok(usize::try_from(count.max(0)).unwrap_or(usize::MAX))
}

/// 一条 `workouts` 行 → 日程条目；`None` = 没有可用的时间（调用方计入 `skipped_rows`）。
///
/// 备注的计数**不在这里**：合并 / 跳过的记录同样会丢备注，调用方在决定去向之前统一计数。
fn map_row(
    row: &WorkoutRow,
    options: &ImportOptions,
    source_plugin: &PluginId,
) -> Result<Option<AgendaItem>, ImportError> {
    // `date` 是本地日期字符串；解不出来就没有时间轴位置可放。
    let Some(date) = row.local_date() else {
        return Ok(None);
    };
    let Some(midnight) = timeconv::local_midnight_utc(date, options.utc_offset_minutes) else {
        return Ok(None);
    };

    // `start_min` 为空 → 全天条目（起点是本地零点）；有值 → 零点 + 分钟。
    // 负数 / 超过一天的分钟数不修正：v2 里那是脏数据，照它写的放，而不是悄悄改成全天。
    let (start, all_day) = match row.start_min {
        Some(minutes) => {
            let Some(start) = minutes
                .checked_mul(MILLIS_PER_MINUTE)
                .and_then(|delta| midnight.as_millis().checked_add(delta))
            else {
                return Ok(None);
            };
            (Timestamp::from_millis(start), false)
        }
        None => (midnight, true),
    };

    let minutes = block_minutes(row.duration_min);
    let Some(end) = minutes
        .checked_mul(MILLIS_PER_MINUTE)
        .and_then(|delta| start.as_millis().checked_add(delta))
        .map(Timestamp::from_millis)
    else {
        return Ok(None);
    };

    // v3 的 `AgendaItem` 没有正文字段：备注只能丢掉，但按条计数（与待办 / 餐次的备注分开）。
    let source_entity_id = format!("v2:workout:{}", row.id);
    Ok(Some(AgendaItem {
        id: ids::entity_id(&source_entity_id, start)?,
        account_id: options.account_id,
        source_plugin: source_plugin.clone(),
        source_entity_id,
        series_id: None,
        // 标题只写名称：左栏每行自己渲染时长，标题里再写一次会变成“45 分钟 45 分钟”。
        title: fitness::normalized_name(&row.name).to_owned(),
        start_at_utc: start,
        end_at_utc: end,
        // v2 只存本地日期，没有 IANA 时区名；留空而不是编一个。
        time_zone: None,
        all_day,
        recurrence: None,
        // 一条 `workouts` 记录就是“确实发生过的一次训练”；v2 没有取消 / 进行中的概念。
        status: AgendaStatus::Confirmed,
        // 训练没有优先级概念；Normal 是“不要凭空造出重要性”的默认值。
        priority: Priority::Normal,
        action_route: Some(workout_type_route(&row.workout_type)),
        note: None,
        related_item_id: None,
        // 简单版没有逐组明细（明细挂在详细版的 `workout_sets` 上）：留 `None`，不造空数组。
        workout: None,
        location: None,
        attachments: Vec::new(),
        check_in: None,
        detail: None,
        sync_mode: None,
        revision: 0,
    }))
}

/// `duration_min` → 块长（分钟），恒 `>= 1`。
///
/// v2 的 `duration_min` 是 REAL（`session_finish` 传的是浮点分钟）。这里四舍五入到整分钟，
/// 与界面渲染的“45 分钟”一致；0 / 负数 / NULL / NaN 用 [`MIN_DURATION_MINUTES`]。
fn block_minutes(duration_min: Option<f64>) -> i64 {
    duration_min
        .filter(|value| value.is_finite())
        .map(|value| value.round())
        .filter(|value| *value > 0.0)
        .map_or(MIN_DURATION_MINUTES, |value| value as i64)
}

/// `type` → `action_route`：把 v2 的训练类型原样塞进一条伪路由，不丢信息。
fn workout_type_route(workout_type: &str) -> String {
    let workout_type = workout_type.trim();
    let workout_type = if workout_type.is_empty() {
        "unknown"
    } else {
        workout_type
    };
    let mut route = format!("v2://workout/{workout_type}");
    truncate_bytes(&mut route, ACTION_ROUTE_MAX_BYTES);
    route
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: i64, plan_name: &str, started_at: &str) -> fitness::SessionRow {
        fitness::SessionRow {
            id,
            plan_id: format!("plan-{id}"),
            plan_name: plan_name.to_owned(),
            status: "finished".to_owned(),
            started_at: Some(started_at.to_owned()),
            elapsed_sec: Some(2700.0),
        }
    }

    fn workout(id: i64, name: &str, date: &str, session_id: Option<i64>) -> WorkoutRow {
        WorkoutRow {
            id,
            name: name.to_owned(),
            workout_type: "strength".to_owned(),
            date: Some(date.to_owned()),
            start_min: Some(600),
            duration_min: Some(45.0),
            note: None,
            session_id,
        }
    }

    const SHANGHAI: i32 = 8 * 60;

    fn options() -> ImportOptions {
        ImportOptions {
            utc_offset_minutes: SHANGHAI,
            account_id: rein_domain::ids::AccountId::new(),
            dry_run: true,
        }
    }

    #[test]
    fn explicit_session_id_wins_over_date_and_name() {
        // 会话在 03-02 09:00（东八区），名字与两条记录都不同：只有 `session_id` 能连上。
        let sessions = vec![session(7, "胸推日", "2026-03-02T01:00:00+00:00")];
        let workouts = vec![
            workout(1, "手改过的名字", "2026-03-02", Some(7)),
            workout(2, "手改过的名字", "2026-03-02", None),
        ];
        let links = links(&workouts, &sessions, &options());
        assert_eq!(links, vec![Some(7), None]);
    }

    #[test]
    fn missing_session_id_falls_back_to_same_day_and_name() {
        let sessions = vec![
            session(3, " 胸推日 ", "2026-03-02T01:00:00+00:00"),
            session(5, "胸推日", "2026-03-02T10:00:00+00:00"),
        ];
        let workouts = vec![
            workout(1, "胸推日", "2026-03-02", None),
            // 不同日 → 不连；不同名 → 不连。
            workout(2, "胸推日", "2026-03-03", None),
            workout(3, "腿部训练", "2026-03-02", None),
        ];
        let links = links(&workouts, &sessions, &options());
        // 同一天同名有两条会话时取 id 最小的那条（确定性）。
        assert_eq!(links, vec![Some(3), None, None]);
    }

    #[test]
    fn a_dangling_session_id_falls_back_to_inference() {
        // `session_id` 指向一条被删掉的会话：不要因此丢掉这条记录，退回按日期 + 名字推断。
        let sessions = vec![session(4, "胸推日", "2026-03-02T01:00:00+00:00")];
        let workouts = vec![workout(1, "胸推日", "2026-03-02", Some(99))];
        assert_eq!(links(&workouts, &sessions, &options()), vec![Some(4)]);
    }

    #[test]
    fn inference_ignores_case_and_surrounding_spaces() {
        let sessions = vec![session(4, "  Upper A ", "2026-03-02T01:00:00+00:00")];
        let workouts = vec![workout(1, "upper a", "2026-03-02", None)];
        assert_eq!(links(&workouts, &sessions, &options()), vec![Some(4)]);
        // 不同的名字仍然不连。
        let workouts = vec![workout(1, "upper b", "2026-03-02", None)];
        assert_eq!(links(&workouts, &sessions, &options()), vec![None]);
        // 键就是“本地日期 + 小写名”。
        let date = timeconv::parse_date("2026-03-02").unwrap();
        assert_eq!(
            inference_key(date, "  Upper A "),
            ("2026-03-02".to_owned(), "upper a".to_owned())
        );
    }

    #[test]
    fn duplicates_require_a_session_that_produced_an_item() {
        let identity = fitness::SessionIdentity {
            id: 7,
            plan_name: "胸推日".to_owned(),
            local_date: timeconv::parse_date("2026-03-02"),
        };
        let identities = vec![identity];
        assert!(is_duplicate(Some(7), &identities));
        // 会话没产出条目（例如 `active` 被跳过）：简单版必须留下。
        assert!(!is_duplicate(Some(8), &identities));
        // 没连上任何会话：当然不是重复。
        assert!(!is_duplicate(None, &identities));
    }

    #[test]
    fn block_minutes_round_and_never_reach_zero() {
        assert_eq!(block_minutes(Some(45.0)), 45);
        assert_eq!(block_minutes(Some(45.4)), 45);
        assert_eq!(block_minutes(Some(45.6)), 46);
        // 0 / 负数 / NULL / NaN → 1 分钟（v3 要求 end > start）。
        for bad in [Some(0.0), Some(-5.0), None, Some(f64::NAN)] {
            assert_eq!(block_minutes(bad), MIN_DURATION_MINUTES, "{bad:?}");
        }
    }

    #[test]
    fn routes_are_short_and_typed() {
        assert_eq!(workout_type_route("strength"), "v2://workout/strength");
        assert_eq!(workout_type_route("  "), "v2://workout/unknown");
        let long = "t".repeat(1024);
        assert_eq!(workout_type_route(&long).len(), ACTION_ROUTE_MAX_BYTES);
    }

    /// 逐组明细的过滤规则：热身、有氧、没做完的组都不进容量。
    #[test]
    fn summaries_only_count_completed_strength_sets() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE workouts (id INTEGER PRIMARY KEY, name TEXT, type TEXT, date TEXT, \
               start_min INTEGER, duration_min REAL, note TEXT, session_id INTEGER, created_at TEXT);
             CREATE TABLE workout_sets (id INTEGER PRIMARY KEY, workout_id INTEGER NOT NULL,
               plan_id TEXT, exercise_key TEXT NOT NULL, exercise_name TEXT NOT NULL,
               set_no INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'strength', weight_kg REAL,
               reps INTEGER, sec INTEGER, warmup INTEGER NOT NULL DEFAULT 0,
               created_at TEXT NOT NULL);
             INSERT INTO workouts (id, name, type, date, duration_min, session_id, created_at)
               VALUES (1, '胸推日', 'strength', '2026-03-02', 45, 7, '2026-03-02T00:00:00Z');
             INSERT INTO workout_sets (workout_id, exercise_key, exercise_name, set_no, kind,
               weight_kg, reps, sec, warmup, created_at) VALUES
               (1, 'bench', '卧推', 1, 'strength', 40, 10, NULL, 1, '2026-03-02T00:00:00Z'),
               (1, 'bench', '卧推', 2, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00Z'),
               (1, 'bench', '卧推', 3, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00Z'),
               (1, 'row', '划船', 4, 'strength', NULL, 12, NULL, 0, '2026-03-02T00:00:00Z'),
               (1, 'run', '跑步', 5, 'cardio', NULL, NULL, 1200, 0, '2026-03-02T00:00:00Z'),
               (1, 'squat', '深蹲', 6, 'strength', 80, NULL, NULL, 0, '2026-03-02T00:00:00Z');
             INSERT INTO workout_sets (workout_id, exercise_key, exercise_name, set_no, kind,
               weight_kg, reps, warmup, created_at) VALUES
               (99, 'ghost', '幽灵', 1, 'strength', 100, 10, 0, '2026-03-02T00:00:00Z');",
        )
        .unwrap();

        let workouts = [workout(1, "胸推日", "2026-03-02", Some(7))];
        let links = [Some(7)];
        let owner: HashMap<i64, i64> = workouts
            .iter()
            .zip(&links)
            .filter_map(|(row, link)| link.map(|session| (row.id, session)))
            .collect();
        let sets = fitness::read_sets(&conn).unwrap();
        let summaries = summaries(&sets, &owner);
        let summary = summaries.get(&7).copied().unwrap();
        // 两个卧推正式组：60×8 ×2 = 960；划船自重算组不加容量；有氧与热身都不算。
        assert_eq!(summary.volume_kg, 960.0);
        assert_eq!(summary.sets, 3);
        // 动作：卧推 + 划船（深蹲 reps 缺失不算）。
        assert_eq!(summary.exercises, 2);
        // 折叠的明细行数含热身 / 有氧 / 没做完的组：6 行都属于这条 workouts 行。
        assert_eq!(summary.rows, 6);
    }

    /// 没有 `workout_sets` 表时：调用方按 `FitnessTables::sets=false` 传空明细，摘要为空
    /// （标题只写计划名），不会因为“读不到表”把整次迁移变成错误。
    #[test]
    fn missing_sets_table_degrades_to_empty_summaries() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE workouts (id INTEGER PRIMARY KEY, name TEXT, type TEXT, date TEXT, \
               start_min INTEGER, duration_min REAL, note TEXT, session_id INTEGER, created_at TEXT);",
        )
        .unwrap();
        // 缺表时直接读必须报错，而不是静默返回“这次训练没有组”——后者会让报告与界面
        // 都以为数据本身是空的。
        assert!(fitness::read_sets(&conn).is_err());
        // `plan` 在 `tables.sets == false` 时根本不调用 `read_sets`，等价于空明细。
        assert!(summaries(&[], &HashMap::from([(1, 7)])).is_empty());
    }

    #[test]
    fn plan_template_count_reads_the_table() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE workout_plans (id TEXT PRIMARY KEY, name TEXT NOT NULL, \
               created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
             INSERT INTO workout_plans (id, name, created_at, updated_at) VALUES
               ('a', '上肢 A', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
               ('b', '上肢 B', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'),
               ('c', '腿部', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');",
        )
        .unwrap();
        assert_eq!(plan_template_count(&conn).unwrap(), 3);
    }
}

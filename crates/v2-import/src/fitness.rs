//! `workout_sessions` → v3 的 [`AgendaItem`]（v2 的**详细版**训练记录）。
//!
//! ## v2 有两套健身表
//!
//! | 表 | 出现版本 | 含义 |
//! |---|---|---|
//! | `workouts` | 第一版 | **简单版**：名称 / 类型 / 日期 / 时长 / 热量 / 备注 → 见 [`crate::workout`] |
//! | `workout_sessions` | 迁移 0002 | **详细版**：一次训练会话（`active` / `finished` / `aborted`） |
//! | `workout_sets` | 迁移 0013 | 逐组明细（重量 × 次数），`workout_id` 指向 **`workouts.id`** |
//! | `workout_plans` | 迁移 0003 | 计划模板（“以后怎么做”），**不迁** |
//!
//! 本模块只负责详细版；简单版与两者之间的判重见 [`crate::workout`]。
//!
//! ## 映射
//!
//! | v2 | v3 | 说明 |
//! |---|---|---|
//! | `id` | `source_entity_id = "v2:workout_session:<id>"` | 去重键；与简单版的 `v2:workout:<id>` 是两个命名空间 |
//! | `plan_name` | `title` | `<计划名>`，空名补“训练” |
//! | 逐组明细 | `title` 的容量后缀 | ` · 4 个动作 16 组 6720kg`（容量 = Σ 重量 × 次数） |
//! | 逐组明细 | `workout` | 动作 → 组的结构化清单，点开即可照着再练 |
//! | `started_at` | `start_at_utc` | 带偏移的 RFC3339 与本地墙钟都接受（见 `timeconv`） |
//! | `elapsed_sec` | `end_at_utc` | `start + elapsed`；缺失 / 非正 → 30 分钟（0 长度区间会被 v3 拒绝） |
//! | `status='finished'` | `Confirmed` | 正常完成的训练 |
//! | `status='aborted'` | `Cancelled` | 中途放弃：留下记录，但从时间轴上消失（与 v2 一致） |
//! | `status='active'` | **跳过** + 计数 | 进行中的训练迁过来会变成一条“未来的日程”，那是错的 |
//! | `plan_id` | `action_route` | `v2://workout_plan/<plan_id>`，不丢信息 |
//!
//! ## 标题为什么带容量、不带时长
//!
//! 界面的左栏每行自己渲染「时间 + title + 时长 + 来源」，实测无障碍树里读出来是
//! `16:02 胸推日 45 分钟 45 分钟 · 健身`——title 里再写时长就会重复，读起来像 bug。
//! 所以 title 只放**界面渲染不出来的那一半**：计划名 + 训练容量。
//!
//! 容量 = `Σ(weight_kg × reps)`，只算 `kind='strength'` 且 `warmup=0` 的组（热身组不是训练量）。
//! 没有重量数据时（有氧只有秒数、或库里没有 `workout_sets`）标题只留计划名，**不写“0kg”**：
//! 那会被读成“这次训练没有重量”，而真实含义是“没有重量数据”。
//!
//! ## 逐组明细从哪来
//!
//! v2 的 `workout_sets.workout_id` 指向 **`workouts.id`**（`session_finish` 在同一事务里先
//! 写 `workouts` 汇总行、再写逐组明细），不是会话 id。所以“哪条简单记录属于哪次会话”只在
//! [`crate::workout::links`] 判断一次，结果以 `workout_id → 会话 id` 传进来；本模块据此把
//! 同一会话的组折叠成 [`WorkoutDetail`]。`workout_sets` 由本模块读取（[`read_sets`]），
//! 容量摘要与动作清单因此用的是同一批行、同一个排序。
//!
//! 同一动作名在**同一次会话**内合并成一个 [`WorkoutExercise`]（保持首次出现的顺序）；
//! 不同会话各自持有一份明细，不会因为动作同名而跨训练合并。
//!
//! ## 为什么 `active` 要跳过，而不是迁成 `Confirmed`
//!
//! v2 的 `workout_sessions` 一行既是“一次已完成的训练”，也是“当前正在进行的训练”
//! （`status='active'` 时 `ex_index` / `set_index` 指向休息到哪一组）。把后者迁成日程条目，
//! 用户第二天会在时间轴上看到一条**几小时前开始、还在“进行中”**的训练——它描述的是一次
//! 会话的快照，不是一段已经发生的时间。跳过并计数，用户能看出“有一点数据没过来”。
//!
//! ## 缺表
//!
//! 运动是 v2 后期才有的功能，且分两代（见 `crate::schema::FitnessTables`）。调用方
//! （[`crate::plan_import`]）先用 `schema::verify_optional` 判断，不可用时根本不会调用本模块；
//! `workout_sets` 缺失时 [`SetSummary`] 一律为空，标题退化成“只有计划名”，`workout` 是
//! `None`（不是空数组）。

use std::collections::HashMap;

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::PluginId;
use rein_domain::time::Timestamp;
use rein_domain::workout::{WorkoutDetail, WorkoutExercise, WorkoutSet};
use rusqlite::Connection;

use crate::agenda::truncate_bytes;
use crate::rows;
use crate::timeconv::{self, MILLIS_PER_MINUTE};
use crate::{ImportError, ImportOptions, ImportReport, ids};

const TABLE_SESSIONS: &str = "workout_sessions";
const TABLE_SETS: &str = "workout_sets";

/// 迁移来源插件：运动域固定 `rein.fitness`。
const SOURCE_PLUGIN: &str = "rein.fitness";

/// 逐组明细里动作标识为空时的占位（`exercise_key` / `exercise_name` 都是空串的脏行）。
pub(crate) const FALLBACK_EXERCISE: &str = "未命名动作";

/// `elapsed_sec` 缺失 / 非正时使用的时长（分钟）。
///
/// v3 的 `AgendaItem::validate` 要求 `end > start`：0 秒的训练是一条写不进库的条目，
/// 因此与“没记时长”一样按 30 分钟兜底。
const DEFAULT_DURATION_MINUTES: i64 = 30;

/// `plan_name` 为空时的占位（v3 拒绝空白标题）。
const FALLBACK_PLAN_NAME: &str = "训练";

/// `AgendaItem::validate` 允许的 `action_route` 上限（**字节**）。
const ACTION_ROUTE_MAX_BYTES: usize = 512;

/// 一条 v2 训练会话，原样读出来（未做任何映射）。
///
/// 单独拆出“读”这一步，是为了让 [`crate::workout`] 能在映射之前就知道“哪些会话存在、
/// 各自是哪一天”（判重与容量归属都要用），而不用把会话的解码逻辑抄第二遍。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SessionRow {
    pub(crate) id: i64,
    pub(crate) plan_id: String,
    pub(crate) plan_name: String,
    pub(crate) status: String,
    pub(crate) started_at: Option<String>,
    pub(crate) elapsed_sec: Option<f64>,
}

/// 读出全部会话行（按 `id` 升序，保证同一份库两次规划得到同一份计划）。
pub(crate) fn read_sessions(conn: &Connection) -> Result<Vec<SessionRow>, ImportError> {
    let rows = rows::fetch(
        conn,
        TABLE_SESSIONS,
        "SELECT id, plan_id, plan_name, status, started_at, elapsed_sec FROM workout_sessions \
         ORDER BY id",
        [],
    )?;
    let mut sessions = Vec::with_capacity(rows.len());
    for row in &rows {
        let Some(id) = row.integer(0, "id")? else {
            return Err(ImportError::decode(
                TABLE_SESSIONS,
                row.row,
                "主键 id 为 NULL",
            ));
        };
        sessions.push(SessionRow {
            id,
            plan_id: row.text(1, "plan_id")?.unwrap_or_default(),
            plan_name: row.text(2, "plan_name")?.unwrap_or_default(),
            status: row.text(3, "status")?.unwrap_or_default(),
            started_at: row.text(4, "started_at")?,
            elapsed_sec: row.real(5, "elapsed_sec")?,
        });
    }
    Ok(sessions)
}

/// `workout_sets` 的一行（只保留训练明细与容量摘要需要的列）。
///
/// 单独解码成结构体，是为了让「容量摘要」与「动作清单」用**同一批行**：
/// 两处各读一次 `workout_sets` 会在排序或脏行处理上慢慢分叉。
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SetRow {
    /// 指向 `workouts.id`；外键坏了才会是 `NULL`。
    pub(crate) workout_id: Option<i64>,
    /// 稳定动作标识（v2 用 UUID），空串表示脏行。
    pub(crate) exercise_key: String,
    /// 用户看到的动作名，空串表示脏行。
    pub(crate) exercise_name: String,
    /// `strength` / `cardio` …（容量只算 `strength`）。
    pub(crate) kind: String,
    /// 重量（kg）；`NULL` = 没记重量。
    pub(crate) weight_kg: Option<f64>,
    /// 次数；`NULL` = 有氧组或没记。
    pub(crate) reps: Option<i64>,
    /// 是否热身组。
    pub(crate) warmup: bool,
}

/// 读出全部逐组明细，按 `workout_id` 分组、组内按 `id` 升序。
///
/// 排序在 SQL 里做：动作清单要保持「第一次出现的顺序」，而调用方不应各自再排一次。
pub(crate) fn read_sets(conn: &Connection) -> Result<Vec<SetRow>, ImportError> {
    let rows = rows::fetch(
        conn,
        TABLE_SETS,
        "SELECT id, workout_id, exercise_key, exercise_name, kind, weight_kg, reps, warmup \
         FROM workout_sets ORDER BY workout_id, id",
        [],
    )?;
    let mut sets = Vec::with_capacity(rows.len());
    for row in &rows {
        sets.push(SetRow {
            workout_id: row.integer(1, "workout_id")?,
            exercise_key: row.text(2, "exercise_key")?.unwrap_or_default(),
            exercise_name: row.text(3, "exercise_name")?.unwrap_or_default(),
            kind: row.text(4, "kind")?.unwrap_or_default(),
            weight_kg: row.real(5, "weight_kg")?,
            reps: row.integer(6, "reps")?,
            warmup: row.integer(7, "warmup")?.unwrap_or(0) != 0,
        });
    }
    Ok(sets)
}

/// 逐组明细 → 每个会话的动作清单（`workout`）。
///
/// `owner` 是 `workouts.id → workout_sessions.id`，由 [`crate::workout::links`] 统一判断。
/// 没有归属的组跳过（会话被删、`workouts` 行日期不可解析…）：把明细挂到一条猜出来的日程上
/// 比留空更糟。
///
/// 同名动作在**同一会话**内合并，保持第一次出现的顺序；不同会话各有一份明细。
pub(crate) fn workout_details(
    sets: &[SetRow],
    owner: &HashMap<i64, i64>,
) -> HashMap<i64, WorkoutDetail> {
    let mut details: HashMap<i64, WorkoutDetail> = HashMap::new();
    if owner.is_empty() {
        return details;
    }
    for set in sets {
        let Some(workout_id) = set.workout_id else {
            continue;
        };
        let Some(&session_id) = owner.get(&workout_id) else {
            continue;
        };
        let name = exercise_display_name(set);
        let detail = details.entry(session_id).or_default();
        let index = match detail
            .exercises
            .iter()
            .position(|exercise| exercise.name == name)
        {
            Some(index) => index,
            None => {
                let index = detail.exercises.len();
                detail.exercises.push(WorkoutExercise {
                    name,
                    sets: Vec::new(),
                });
                index
            }
        };
        detail.exercises[index].sets.push(WorkoutSet {
            // 非有限值（脏 TEXT / NaN）按“没有重量数据”处理：`f64` 的 NaN 不适合进入领域值。
            weight_kg: set.weight_kg.filter(|weight| weight.is_finite()),
            // 负数 / 超出 u32 的脏数据映射成 `None`，而不是回绕成一个巨大的次数。
            reps: set.reps.and_then(|reps| u32::try_from(reps).ok()),
            warmup: set.warmup,
            // v2 的表里没有负重口径这一列（只有 `weight_kg`）。这里不猜：
            // 读的时候按动作名推断（哑铃→每只、杠铃→总重），推断逻辑只存在一处。
            load_basis: None,
            unilateral: None,
        });
    }
    details
}

/// 动作清单里显示的名称：优先 `exercise_name`，空则退回 `exercise_key`，都空用占位。
pub(crate) fn exercise_display_name(set: &SetRow) -> String {
    let name = set.exercise_name.trim();
    if !name.is_empty() {
        return name.to_owned();
    }
    let key = set.exercise_key.trim();
    if key.is_empty() {
        FALLBACK_EXERCISE.to_owned()
    } else {
        key.to_owned()
    }
}

/// 容量摘要里的动作标识：优先 `exercise_key`（跨课程 / 跨编辑稳定），空则退回名称。
///
/// 两者都空（脏行）时给一个占位：占位会让多个脏组合并成一个“动作”，但那比把每一行都算成
/// 独立动作、把“16 组”写成“16 个动作”更接近事实。
pub(crate) fn exercise_identity(set: &SetRow) -> String {
    let key = set.exercise_key.trim();
    if !key.is_empty() {
        return key.to_owned();
    }
    let name = set.exercise_name.trim();
    if name.is_empty() {
        FALLBACK_EXERCISE.to_owned()
    } else {
        name.to_owned()
    }
}

/// 一次训练的容量摘要（训练容量 = 组数 × 重量 × 次数）。
///
/// 由 [`crate::workout`] 从 `workout_sets` 算出来，按**会话 id** 索引后传进来。
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub(crate) struct SetSummary {
    /// 计入容量的动作数（按 `exercise_key` / 名称去重）。
    pub(crate) exercises: usize,
    /// 计入容量的正式组数（热身组不算）。
    pub(crate) sets: usize,
    /// 容量（kg）：`Σ(weight_kg × reps)`；没有重量数据时是 0。
    pub(crate) volume_kg: f64,
    /// 这次训练一共归入明细的逐组行数（含热身 / 有氧组）。
    ///
    /// 报告里的 `workout_sets_summarized` 累加它：这些行现在会进入
    /// `AgendaItem::workout`（动作 → 组），不再只剩标题里的一行摘要。
    pub(crate) rows: usize,
}

/// 一条**真正产出了日程条目**的会话。
///
/// [`crate::workout`] 用它判断“这条简单版 `workouts` 记录是不是同一次训练”。被跳过的会话
/// （`active` / 时间不可解析）**不**会出现在这里：没有详细版可保留时，简单版记录必须留下来。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionIdentity {
    /// v2 `workout_sessions.id`。
    pub(crate) id: i64,
    /// 归一化后的计划名（trim 过；空名是“训练”）。
    pub(crate) plan_name: String,
    /// `started_at` 在 `utc_offset_minutes` 下的本地日期；解析不出来时是 `None`。
    pub(crate) local_date: Option<time::Date>,
}

/// 详细版映射的产物。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SessionPlan {
    /// 会话 → 日程条目。
    pub(crate) agenda: Vec<AgendaItem>,
    /// 产出条目的会话身份（供简单版判重）。
    pub(crate) identities: Vec<SessionIdentity>,
    /// 这些条目一共折叠了多少行逐组明细。
    pub(crate) sets_summarized: usize,
}

/// 把会话行翻译成日程条目。
///
/// `summaries` 是“会话 id → 容量摘要”，`details` 是“会话 id → 动作清单”。两者缺失
/// （库里没有 `workout_sets`、或那次训练没有关联的 `workouts` 行）时标题只写计划名、
/// `workout` 留 `None`。
pub(crate) fn plan(
    sessions: Vec<SessionRow>,
    options: &ImportOptions,
    report: &mut ImportReport,
    summaries: &HashMap<i64, SetSummary>,
    details: &HashMap<i64, WorkoutDetail>,
) -> Result<SessionPlan, ImportError> {
    let source_plugin = PluginId::parse(SOURCE_PLUGIN)
        .map_err(|error| ImportError::decode(TABLE_SESSIONS, -1, error.to_string()))?;

    let mut agenda = Vec::with_capacity(sessions.len());
    let mut identities = Vec::with_capacity(sessions.len());
    let mut sets_summarized = 0_usize;

    for row in sessions {
        let status = row.status.trim();
        // 进行中的训练是“当前状态快照”，不是一段已经发生的时间（见模块文档）。
        if status.eq_ignore_ascii_case("active") {
            report.skipped_rows += 1;
            continue;
        }
        let Some(start) = row
            .started_at
            .as_deref()
            .and_then(|raw| timeconv::parse_any(raw, options.utc_offset_minutes))
        else {
            // 没有起点就没有区间可放：计数后跳过，而不是把整次迁移变成错误。
            report.skipped_rows += 1;
            continue;
        };

        let duration_millis = effective_duration_millis(row.elapsed_sec);
        let Some(end) = start
            .as_millis()
            .checked_add(duration_millis)
            .map(Timestamp::from_millis)
        else {
            report.skipped_rows += 1;
            continue;
        };

        // 除 `aborted` 之外一律按“确实发生过”处理：`finished` 是正常完成，未知状态值
        // （v2 之后的版本可能加了新的）宁可保留成 Confirmed，也不要静默丢掉一条训练记录。
        let status = if status.eq_ignore_ascii_case("aborted") {
            AgendaStatus::Cancelled
        } else {
            AgendaStatus::Confirmed
        };

        let plan_name = normalized_name(&row.plan_name);
        let summary = summaries.get(&row.id);
        if let Some(summary) = summary {
            sets_summarized = sets_summarized.saturating_add(summary.rows);
        }
        let source_entity_id = format!("v2:workout_session:{}", row.id);
        agenda.push(AgendaItem {
            id: ids::entity_id(&source_entity_id, start)?,
            account_id: options.account_id,
            source_plugin: source_plugin.clone(),
            source_entity_id,
            series_id: None,
            title: session_title(plan_name, summary),
            start_at_utc: start,
            end_at_utc: end,
            // v2 只存本地墙钟，没有 IANA 时区名；留空而不是编一个。
            time_zone: None,
            all_day: false,
            recurrence: None,
            status,
            // 训练没有优先级概念；Normal 是“不要凭空造出重要性”的默认值。
            priority: Priority::Normal,
            action_route: Some(workout_route(&row.plan_id)),
            note: None,
            related_item_id: None,
            // 组明细只在这条会话确实有关联的 `workouts` 行、且那行有组时才有；
            // 没有明细就是 `None`，不是空数组。
            workout: details.get(&row.id).cloned(),
            // 训练记录没有位置、附件与打卡（健身的完成事实在运动插件里）。
            location: None,
            attachments: Vec::new(),
            check_in: None,
            detail: None,
            sync_mode: None,
            revision: 0,
        });
        identities.push(SessionIdentity {
            id: row.id,
            plan_name: plan_name.to_owned(),
            local_date: timeconv::local_date_of(start, options.utc_offset_minutes),
        });
    }

    Ok(SessionPlan {
        agenda,
        identities,
        sets_summarized,
    })
}

/// 计划名归一化：去首尾空白，空名换成“训练”。
///
/// 简单版的 `workouts.name` 也走这一条（判重要求两边归一化规则完全一致；比较时再叠一层
/// 小写，见 `crate::workout` 的 `inference_key`）。
pub(crate) fn normalized_name(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        FALLBACK_PLAN_NAME
    } else {
        trimmed
    }
}

/// `elapsed_sec` → 区间毫秒数（恒 `>= 1`）。
///
/// - 缺失 / 非有限 / `<= 0` / 小到四舍五入为 0 毫秒 → 30 分钟兜底（0 长度区间会被
///   `AgendaItem::validate` 拒绝）；
/// - 其它情况保留真实长度（20 秒的训练在时间轴上就是 20 秒的块）。
pub(crate) fn effective_duration_millis(elapsed_sec: Option<f64>) -> i64 {
    let Some(seconds) = elapsed_sec.filter(|value| value.is_finite() && *value > 0.0) else {
        return DEFAULT_DURATION_MINUTES * MILLIS_PER_MINUTE;
    };
    let millis = (seconds * 1000.0).round();
    // `millis as i64` 对超出 i64 的浮点数饱和（Rust 的 `as` 转换不会 panic）。
    if millis >= 1.0 {
        millis as i64
    } else {
        DEFAULT_DURATION_MINUTES * MILLIS_PER_MINUTE
    }
}

/// 标题：`<计划名>`，有容量时追加 ` · 4 个动作 16 组 6720kg`。
///
/// 不带时长：左栏每行已经渲染了时长，标题里再写一次会读成“45 分钟 45 分钟”（见模块文档）。
fn session_title(plan_name: &str, summary: Option<&SetSummary>) -> String {
    match summary {
        Some(summary) if summary.volume_kg.is_finite() && summary.volume_kg > 0.0 => format!(
            "{plan_name} · {} 个动作 {} 组 {}kg",
            summary.exercises,
            summary.sets,
            format_volume(summary.volume_kg)
        ),
        // 有氧 / 只记了秒数 / 只有自重（重量 0）/ 库里没有逐组明细：只留计划名。
        _ => plan_name.to_owned(),
    }
}

/// 容量 → 标题里的数字：整千克不带小数点（`960kg`），否则保留一位小数（`402.5kg`）。
fn format_volume(volume_kg: f64) -> String {
    if !volume_kg.is_finite() {
        return "0".to_owned();
    }
    // 先圆到一位小数，避免浮点求和把 `960` 写成 `960.0000000000001`。
    let rounded = (volume_kg * 10.0).round() / 10.0;
    if rounded == rounded.trunc() {
        // 超大值用 `as i64` 会饱和，但那是几万吨级的脏数据，显示饱和值好过 panic。
        format!("{}", rounded as i64)
    } else {
        format!("{rounded}")
    }
}

/// `plan_id` → `action_route`。
///
/// 刻意用 `v2://workout_plan/` 而不是 `v2://workout/`：后者已经被**简单版** `workouts` 的
/// `type` 占用（见 [`crate::workout`]），两条路由撞在一起就分不清点开的是哪种记录。
fn workout_route(plan_id: &str) -> String {
    let plan_id = plan_id.trim();
    let plan_id = if plan_id.is_empty() {
        "unknown"
    } else {
        plan_id
    };
    let mut route = format!("v2://workout_plan/{plan_id}");
    truncate_bytes(&mut route, ACTION_ROUTE_MAX_BYTES);
    route
}

#[cfg(test)]
mod tests {
    use super::*;

    fn summary(exercises: usize, sets: usize, volume_kg: f64) -> SetSummary {
        SetSummary {
            exercises,
            sets,
            volume_kg,
            rows: sets,
        }
    }

    #[test]
    fn durations_are_kept_and_never_zero() {
        // 正常时长：45 分钟。
        assert_eq!(effective_duration_millis(Some(2700.0)), 2_700_000);
        // 不足一分钟也保留真实长度（标题里不写分钟数，所以不需要取整）。
        assert_eq!(effective_duration_millis(Some(20.0)), 20_000);
        // 0 / 负数 / NULL / NaN → 30 分钟兜底。
        for bad in [Some(0.0), Some(-5.0), None, Some(f64::NAN)] {
            assert_eq!(
                effective_duration_millis(bad),
                DEFAULT_DURATION_MINUTES * MILLIS_PER_MINUTE,
                "{bad:?}"
            );
        }
        // 小到四舍五入为 0 毫秒的正数也要兜底，否则区间长度为 0。
        assert_eq!(
            effective_duration_millis(Some(0.000_1)),
            DEFAULT_DURATION_MINUTES * MILLIS_PER_MINUTE
        );
    }

    #[test]
    fn titles_carry_the_volume_and_never_the_duration() {
        // 有容量：计划名 + 动作数 + 组数 + 容量。
        assert_eq!(
            session_title("胸推日", Some(&summary(4, 16, 6720.0))),
            "胸推日 · 4 个动作 16 组 6720kg"
        );
        // 一位小数保留，整千克不带 `.0`。
        assert_eq!(
            session_title("胸推日", Some(&summary(1, 1, 402.5))),
            "胸推日 · 1 个动作 1 组 402.5kg"
        );
        // 无容量：只有计划名（有氧 / 没有逐组明细 / 只有自重）。
        assert_eq!(session_title("晨跑", None), "晨跑");
        assert_eq!(session_title("晨跑", Some(&summary(1, 4, 0.0))), "晨跑");
        assert_eq!(
            session_title("晨跑", Some(&summary(1, 4, f64::NAN))),
            "晨跑"
        );
        // 标题里绝不能出现时长：左栏已经渲染了。
        assert!(!session_title("胸推日", Some(&summary(4, 16, 6720.0))).contains("分钟"));
    }

    fn set_row(
        workout_id: i64,
        name: &str,
        key: &str,
        weight: f64,
        reps: i64,
        warmup: bool,
    ) -> SetRow {
        SetRow {
            workout_id: Some(workout_id),
            exercise_key: key.to_owned(),
            exercise_name: name.to_owned(),
            kind: "strength".to_owned(),
            weight_kg: Some(weight),
            reps: Some(reps),
            warmup,
        }
    }

    #[test]
    fn details_merge_same_exercise_and_keep_first_seen_order() {
        let sets = vec![
            set_row(1, "卧推", "bench", 40.0, 10, true),
            set_row(1, "划船", "row", 50.0, 12, false),
            set_row(1, "卧推", "bench", 60.0, 8, false),
        ];
        let details = workout_details(&sets, &HashMap::from([(1, 7)]));
        let detail = details.get(&7).expect("会话 7 有明细");
        // 同名动作合并，顺序按第一次出现；后出现的“卧推”不会另起一个动作。
        assert_eq!(
            detail
                .exercises
                .iter()
                .map(|exercise| exercise.name.as_str())
                .collect::<Vec<_>>(),
            ["卧推", "划船"]
        );
        assert_eq!(detail.exercises[0].sets.len(), 2);
        assert!(detail.exercises[0].sets[0].warmup);
        assert_eq!(detail.exercises[0].sets[1].weight_kg, Some(60.0));

        // 没有归属（`workouts` 行不属于任何会话）的组不生成明细。
        assert!(workout_details(&sets, &HashMap::from([(2, 9)])).is_empty());
    }

    #[test]
    fn volumes_are_printed_without_float_noise() {
        assert_eq!(format_volume(960.0), "960");
        assert_eq!(format_volume(402.5), "402.5");
        // 浮点求和的典型噪声：0.1 + 0.2 + 0.3 不是 0.6。
        assert_eq!(format_volume(0.1 + 0.2 + 0.3), "0.6");
        assert_eq!(format_volume(1234.56), "1234.6");
        assert_eq!(format_volume(0.0), "0");
        assert_eq!(format_volume(f64::INFINITY), "0");
    }

    #[test]
    fn routes_are_short_and_do_not_collide_with_the_simple_table() {
        assert_eq!(workout_route("plan-1"), "v2://workout_plan/plan-1");
        assert_eq!(workout_route("  "), "v2://workout_plan/unknown");
        let long = "p".repeat(1024);
        assert_eq!(workout_route(&long).len(), ACTION_ROUTE_MAX_BYTES);
        // 简单版用 `v2://workout/<type>`；两者前缀不同。
        assert!(!workout_route("plan-1").starts_with("v2://workout/"));
    }

    #[test]
    fn names_are_trimmed_and_blank_names_get_a_placeholder() {
        assert_eq!(normalized_name("   "), FALLBACK_PLAN_NAME);
        assert_eq!(normalized_name(" 胸推日 "), "胸推日");
        // 空名与“训练”是同一个：判重时两边都归一化成占位。
        assert_eq!(normalized_name(""), FALLBACK_PLAN_NAME);
    }
}

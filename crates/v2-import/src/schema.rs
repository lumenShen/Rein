//! 打开 v2 库并校验结构。
//!
//! ## 为什么必须只读打开
//!
//! 迁移工具跑在用户的机器上，v2 的库是**原始数据**、且旧版应用可能还在用它（或用户只是想
//! 先看一眼计划）。一旦以读写模式打开，任何一句误加的 `UPDATE ... SET`、触发器副作用、
//! 甚至 `PRAGMA journal_mode` 都会改到用户的原始数据——而迁移工具没有任何回滚手段。
//! `SQLITE_OPEN_READ_ONLY` 把这条约束交给 SQLite 强制，而不是靠“我记得不要写”。
//!
//! ## 为什么先校验表与列
//!
//! 用户最容易犯的错是选错文件（v3 的库、别的 SQLite 文件、甚至一个空文件）。v3 的库也有
//! `events` / `agenda_items` 表，但**没有** `todos`。先查结构可以把“这不是 v2 的库”
//! 变成一条指名道姓的错误，而不是读到一半的 `no such table` 或 `no such column`。
//!
//! ## 必填表与可选表
//!
//! 四张核心表（`todos` / `ai_chats` / `ai_chat_messages` / `pomodoro_sessions`）缺一不可：
//! v2 从第一版起就有它们，缺了只能是选错了库。营养（`meal_logs` + `foods`）与运动
//! （`workouts` / `workout_sessions` / `workout_sets` / `workout_plans`）**不是**：它们是 v2
//! 后期才加的功能，用户从更老的版本升级上来的库本来就没有。因此这两组表按“可选域”处理——
//! 缺表只降级（跳过该域并在报告里说明），不让整次迁移失败（见 `Availability`）。
//!
//! 运动域比营养域更碎：v2 的运动功能有两代，`workouts`（第一版）与
//! `workout_sessions` + `workout_sets` + `workout_plans`（0002 / 0013 / 0003）可能只有一部分
//! 在库里。所以这里逐表探测，用 [`FitnessTables`] 告诉 `workout` 模块“这库能走哪条映射”。

use std::io;
use std::path::Path;

use rusqlite::{Connection, OpenFlags};

use crate::ImportError;

/// v2 里本工具读取的表与列。
///
/// 真实的 v2 库比这里宽得多（62 张表，`todos` 还有 `program_id` / `rec_rule` / `subtasks`…）。
/// 只要求**读到的那几列**存在：v2 的版本之间加过列，用户手上的库可能是旧一点的版本，
/// 多出来的列与本工具无关，缺了的列才是真的读不动。
const REQUIRED_TABLES: [(&str, &[&str]); 4] = [
    (
        "todos",
        &[
            "id",
            "title",
            "notes",
            "date",
            "start_min",
            "duration_min",
            "category",
            "priority",
            "status",
            "created_at",
        ],
    ),
    ("ai_chats", &["id", "title", "created_at", "updated_at"]),
    (
        "ai_chat_messages",
        &[
            "id",
            "chat_id",
            "seq",
            "role",
            "text",
            "image_base64",
            "payload",
            "created_at",
        ],
    ),
    (
        "pomodoro_sessions",
        &["id", "started_at", "ended_at", "focus_min", "completed"],
    ),
];

/// 可选域：一组表 + 一个给人看的域名。
///
/// 与 [`REQUIRED_TABLES`] 的区别只有一条：**缺表不是错误**。营养 / 运动是 v2 后期才有的
/// 功能，用户从更老的版本升级上来的库本来就没有这两组表；把“没有这个功能”当成“选错了库”
/// 会让整次迁移失败，也会把一次正常的导入变成一条假警报。
struct DomainTables {
    /// 报告里用的域名（“营养” / “运动”）。
    label: &'static str,
    /// (表名, 本工具真正读取的列)。
    tables: &'static [(&'static str, &'static [&'static str])],
}

/// 营养域：餐次记录 + 食物库。
///
/// 两张表必须同时在：`meal_logs.food_id` 外键指向 `foods`，只有餐次没有食物名的话标题里
/// 没有任何用户能认出来的东西（“早餐 · 未命名食物 150g”），不如明确跳过该域并在报告里说明。
/// 课程域：学期 + 课程 + 上课安排。
///
/// 三张表缺一不可：没有 `campus_semesters` 就不知道第 1 周从哪天开始，
/// 没有 `campus_courses` 就只有课程 ID（标题会是「课程 42」这种看不懂的东西）。
/// 缺任何一张就整体跳过并在报告里说明原因——比迁出一堆残缺条目好。
const CAMPUS_TABLES: DomainTables = DomainTables {
    label: "课程表",
    tables: &[
        ("campus_semesters", &["id", "start_date", "total_weeks"]),
        ("campus_courses", &["id", "course_name"]),
        (
            "campus_sessions",
            &[
                "id",
                "course_id",
                "semester_id",
                "weekday",
                "start_time",
                "end_time",
                "weeks",
            ],
        ),
    ],
};

const NUTRITION_TABLES: DomainTables = DomainTables {
    label: "营养",
    tables: &[
        (
            "meal_logs",
            &[
                "id",
                "food_id",
                "date",
                "meal_type",
                "grams",
                "note",
                "created_at",
            ],
        ),
        ("foods", &["id", "name"]),
    ],
};

/// 运动域：四张表、两代记录。
///
/// | 表 | 出现版本 | 本工具怎么用 |
/// |---|---|---|
/// | `workouts` | 第一版 | 老版“简单记录”（名称 / 日期 / 时长 / 热量 / 备注）→ 一条日程；也是课程结束后 `session_finish` 写下的汇总行 |
/// | `workout_sessions` | 迁移 0002 | “详细版”一次训练会话 → 一条日程 + 容量摘要 |
/// | `workout_sets` | 迁移 0013 | 逐组明细（重量 × 次数），挂在 `workouts.id` 上：容量与动作清单都从它来 |
/// | `workout_plans` | 迁移 0003 | 计划模板：**不迁**（它描述“以后怎么做”），只计数 |
///
/// 没有任何一张表是“必须”的：老库只有 `workouts`，新库四张都有，中间版本（0002–0006）是
/// “会话在、但 `workouts` 还没有 `session_id` 列”。因此**可用**的判定只有一条：
/// 至少有一张能产出日程的表（`workout_sessions` 或 `workouts`）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct FitnessTables {
    /// `workout_sessions` 表在、且本工具读取的列都齐。
    pub(crate) sessions: bool,
    /// `workout_sets` 表在、且逐组明细的列都齐（缺了只是少“容量 + 动作清单”这一层信息）。
    pub(crate) sets: bool,
    /// `workouts`（简单版）表在、且本工具读取的列都齐。
    pub(crate) simple: bool,
    /// `workout_plans` 表在（只为计数，不迁内容）。
    pub(crate) plans: bool,
    /// `workouts.session_id` 列在（v2 迁移 0007 加的）。
    ///
    /// 有它就能**精确**把“简单记录”挂到来源会话上，`workout_sets` 也能顺着它算进那次会话；
    /// 没有它（0007 之前的库）只能按“同一天 + 同一个计划名”推断（见 `workout` 模块）。
    pub(crate) session_link: bool,
}

impl FitnessTables {
    /// 运动域能不能迁：只要有一张能产出日程的表就行。
    pub(crate) fn is_available(&self) -> bool {
        self.sessions || self.simple
    }
}

/// `workout_sessions` 里本工具读取的列。
const SESSION_COLUMNS: &[&str] = &[
    "id",
    "plan_id",
    "plan_name",
    "status",
    "started_at",
    "elapsed_sec",
];

/// `workouts`（简单版）里本工具读取的列。`kcal` / `intensity` / `effort` / `hr_json` 不读：
/// 它们没有对应的 v3 字段，读进来也只能丢掉（见报告与文档的语义损失小节）。
const SIMPLE_COLUMNS: &[&str] = &[
    "id",
    "name",
    "type",
    "date",
    "start_min",
    "duration_min",
    "note",
];

/// `workout_sets` 里本工具读取的列。
///
/// `sec` 不读：有氧的时长已经由 `workout_sessions.elapsed_sec` 表达，逐组的秒数只是它的
/// 拆分，标题里放不下也不该放。
const SET_COLUMNS: &[&str] = &[
    "workout_id",
    "exercise_key",
    "exercise_name",
    "set_no",
    "kind",
    "weight_kg",
    "reps",
    "warmup",
];

/// 一个可选域能不能迁。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Availability {
    /// 表与列都齐，可以迁移（表里可能一行都没有）。
    Available,
    /// 缺表或缺列：跳过该域，原因写进报告。
    ///
    /// `String` 是给用户看的一句话（缺哪张表 / 哪一列），会被原样放进
    /// [`crate::ImportReport`]——**不是**错误，`plan_import` 照样返回 `Ok`。
    Unavailable(String),
}

impl Availability {
    pub(crate) fn is_available(&self) -> bool {
        matches!(self, Self::Available)
    }

    /// 不可用时的原因（原样进报告）；可用时是 `None`。
    pub(crate) fn reason(&self) -> Option<&str> {
        match self {
            Self::Available => None,
            Self::Unavailable(reason) => Some(reason),
        }
    }
}

/// 两个可选域的可用性 + 运动域的逐表细节。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OptionalDomains {
    pub(crate) nutrition: Availability,
    /// 运动域整体能不能迁（与 `fitness_tables.is_available()` 一致）。
    pub(crate) fitness: Availability,
    /// 运动域四张表 / `session_id` 列的逐项可用性：`workout` 模块据此决定走哪条映射。
    pub(crate) fitness_tables: FitnessTables,
    /// 课程表域（`campus_*` 三张表）。
    pub(crate) campus: Availability,
}

/// 校验可选域：缺表 / 缺列只降级，不报错。
pub(crate) fn verify_optional(conn: &Connection) -> Result<OptionalDomains, ImportError> {
    let (fitness_tables, fitness) = fitness_availability(conn)?;
    Ok(OptionalDomains {
        nutrition: availability(conn, &NUTRITION_TABLES)?,
        fitness,
        fitness_tables,
        campus: availability(conn, &CAMPUS_TABLES)?,
    })
}

/// 逐表探测运动域，并给出“能不能迁”的结论（不可用时附一句人话原因）。
fn fitness_availability(conn: &Connection) -> Result<(FitnessTables, Availability), ImportError> {
    let session_columns = column_names(conn, "workout_sessions")?;
    let workout_columns = column_names(conn, "workouts")?;
    let tables = FitnessTables {
        sessions: covers(&session_columns, SESSION_COLUMNS),
        sets: covers(&column_names(conn, "workout_sets")?, SET_COLUMNS),
        simple: covers(&workout_columns, SIMPLE_COLUMNS),
        plans: !column_names(conn, "workout_plans")?.is_empty(),
        session_link: workout_columns.iter().any(|name| name == "session_id"),
    };
    let availability = if tables.is_available() {
        Availability::Available
    } else {
        Availability::Unavailable(fitness_reason(&session_columns, &workout_columns))
    };
    Ok((tables, availability))
}

/// 列集合是否覆盖 `required`。表不存在时 `present` 是空列表 → 恒为 `false`。
fn covers(present: &[String], required: &[&str]) -> bool {
    required
        .iter()
        .all(|column| present.iter().any(|name| name == column))
}

/// 运动域整体不可用时的一句人话：缺哪张表、还是缺哪一列。
///
/// 只有“两张能产出日程的表都用不了”才会走到这里；能说清缺的列时优先说列（那才是用户
/// 手上的库与本工具版本不一致的证据），否则说明两张表都不在。
fn fitness_reason(session_columns: &[String], workout_columns: &[String]) -> String {
    for (table, present, required) in [
        ("workout_sessions", session_columns, SESSION_COLUMNS),
        ("workouts", workout_columns, SIMPLE_COLUMNS),
    ] {
        if present.is_empty() {
            continue;
        }
        if let Some(column) = required
            .iter()
            .find(|column| !present.iter().any(|name| name == **column))
        {
            return format!(
                "该库的运动数据结构与本工具支持的 v2 版本不同（表 `{table}` 缺少列 \
                 `{column}`）：已跳过运动域，不算错误。"
            );
        }
    }
    "该库没有运动数据（缺少表 `workout_sessions` 与 `workouts`）。老版本的 Rein v2 还没有\
     运动功能，缺表是正常的：已跳过运动域，不算错误。"
        .to_owned()
}

/// 检查一个域的全部表与列；缺什么就把“缺什么”写进返回值。
fn availability(conn: &Connection, domain: &DomainTables) -> Result<Availability, ImportError> {
    for (table, columns) in domain.tables {
        if !table_exists(conn, table)? {
            return Ok(Availability::Unavailable(format!(
                "该库没有{}数据（缺少表 `{table}`）。老版本的 Rein v2 还没有这个功能，\
                 缺表是正常的：已跳过{}域，不算错误。",
                domain.label, domain.label
            )));
        }
        let present = column_names(conn, table)?;
        for column in *columns {
            if !present.iter().any(|name| name == column) {
                return Ok(Availability::Unavailable(format!(
                    "该库的{}数据结构与本工具支持的 v2 版本不同（表 `{table}` 缺少列 \
                     `{column}`）：已跳过{}域，不算错误。",
                    domain.label, domain.label
                )));
            }
        }
    }
    Ok(Availability::Available)
}

/// 以只读模式打开 v2 库。
pub(crate) fn open_read_only(path: &Path) -> Result<Connection, ImportError> {
    // 先用 std 的 metadata 报错：文件不存在 / 是目录 时，io::Error 自带的 kind 比
    // rusqlite 的 "unable to open database file" 好判断得多。
    let metadata = std::fs::metadata(path).map_err(ImportError::Open)?;
    if !metadata.is_file() {
        return Err(ImportError::Open(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} 不是普通的数据库文件", path.display()),
        )));
    }
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| ImportError::Open(io::Error::other(error)))
}

/// 校验四张表与所需的列都在。
pub(crate) fn verify(conn: &Connection) -> Result<(), ImportError> {
    for (table, columns) in REQUIRED_TABLES {
        if !table_exists(conn, table)? {
            return Err(ImportError::schema(format!(
                "缺少表 `{table}`。Rein v2 的数据库应同时包含 todos / ai_chats / \
                 ai_chat_messages / pomodoro_sessions 四张表——请确认选中的是 \
                 「Rein v2」的库，而不是 v3 的库（v3 里是 events / agenda_items）或其它 \
                 SQLite 文件。"
            )));
        }
        let present = column_names(conn, table)?;
        for column in columns {
            if !present.iter().any(|name| name == column) {
                return Err(ImportError::schema(format!(
                    "表 `{table}` 缺少列 `{column}`（实际列：{}）。库结构比本工具支持的 v2 版本\
                     更旧或更“新”，也可能根本不是 Rein v2 的库。",
                    present.join(", ")
                )));
            }
        }
    }
    Ok(())
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, ImportError> {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?1",
            [table],
            |row| row.get(0),
        )
        .map_err(|error| {
            ImportError::schema(format!("无法读取库结构（sqlite_master）：{error}"))
        })?;
    Ok(count > 0)
}

/// `PRAGMA table_info(<table>)` 的列名。
///
/// 表名来自 [`REQUIRED_TABLES`] 常量而不是用户输入，因此拼进 PRAGMA 不存在注入问题
/// （SQLite 的 PRAGMA 本来也不接受绑定参数）。
fn column_names(conn: &Connection, table: &str) -> Result<Vec<String>, ImportError> {
    let mut statement = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|error| {
            ImportError::schema(format!(
                "无法读取 `{table}` 的表结构（PRAGMA 失败）：{error}"
            ))
        })?;
    let names = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| ImportError::schema(format!("无法读取 `{table}` 的列：{error}")))?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(|error| ImportError::schema(format!("无法读取 `{table}` 的列：{error}")))?;
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_with(script: &str) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(script).unwrap();
        conn
    }

    const TODOS: &str = "CREATE TABLE todos (id INTEGER PRIMARY KEY, title TEXT, notes TEXT, \
                         date TEXT, start_min INTEGER, duration_min INTEGER, category TEXT, \
                         priority INTEGER, status TEXT, created_at TEXT);";

    #[test]
    fn verify_names_the_missing_table() {
        let conn = memory_with("CREATE TABLE events (id INTEGER PRIMARY KEY);");
        let error = verify(&conn).unwrap_err();
        let text = error.to_string();
        assert!(matches!(error, ImportError::Schema(_)), "{text}");
        assert!(text.contains("todos"), "{text}");
    }

    #[test]
    fn verify_names_the_missing_column() {
        let conn = memory_with(&format!("{TODOS} CREATE TABLE ai_chats (id TEXT);"));
        let error = verify(&conn).unwrap_err();
        let text = error.to_string();
        assert!(text.contains("ai_chats"), "{text}");
        assert!(text.contains("title"), "{text}");
    }

    #[test]
    fn open_read_only_rejects_a_directory() {
        let error = open_read_only(&std::env::temp_dir()).unwrap_err();
        assert!(matches!(error, ImportError::Open(_)), "{error}");
    }

    const MEAL_LOGS: &str = "CREATE TABLE meal_logs (id INTEGER PRIMARY KEY, food_id INTEGER, \
                             date TEXT, meal_type TEXT, grams REAL, note TEXT, created_at TEXT);";

    const WORKOUTS: &str = "CREATE TABLE workout_sessions (id INTEGER PRIMARY KEY, plan_id TEXT, \
                            plan_name TEXT, status TEXT, started_at TEXT, elapsed_sec REAL);";

    /// 第一版的 `workouts`（简单版），刻意**没有** `session_id`（那是迁移 0007 才加的）。
    const SIMPLE_WORKOUTS: &str = "CREATE TABLE workouts (id INTEGER PRIMARY KEY, name TEXT, \
                                   type TEXT, date TEXT, start_min INTEGER, duration_min REAL, \
                                   note TEXT, created_at TEXT);";

    #[test]
    fn optional_domains_degrade_when_the_tables_are_missing() {
        // 老版本的 v2 库：只有核心表，没有营养 / 运动。降级而不是报错。
        let conn = memory_with(TODOS);
        let domains = verify_optional(&conn).unwrap();
        assert!(!domains.nutrition.is_available());
        assert!(!domains.fitness.is_available());
        let Availability::Unavailable(reason) = &domains.nutrition else {
            panic!("营养域应当不可用");
        };
        assert!(reason.contains("meal_logs"), "{reason}");
        assert!(reason.contains("营养"), "{reason}");
        let Availability::Unavailable(reason) = &domains.fitness else {
            panic!("运动域应当不可用");
        };
        assert!(reason.contains("workout_sessions"), "{reason}");
    }

    #[test]
    fn optional_domains_are_available_only_when_every_table_and_column_is_there() {
        // meal_logs 在、foods 不在：营养域仍然不可用（没有食物名）。
        let conn = memory_with(&format!("{MEAL_LOGS} {WORKOUTS}"));
        let domains = verify_optional(&conn).unwrap();
        assert!(!domains.nutrition.is_available());
        assert!(domains.fitness.is_available());

        // foods 只有 name 也能用：本工具只读 id / name，多出来的维生素列与它无关。
        let conn = memory_with(&format!(
            "{MEAL_LOGS} CREATE TABLE foods (id INTEGER PRIMARY KEY, name TEXT, vitamin_c_mg REAL); \
             {WORKOUTS}"
        ));
        let domains = verify_optional(&conn).unwrap();
        assert!(domains.nutrition.is_available());
        assert!(domains.fitness.is_available());
    }

    #[test]
    fn optional_domains_degrade_when_a_column_is_missing() {
        let conn = memory_with(&format!(
            "CREATE TABLE meal_logs (id INTEGER PRIMARY KEY, food_id INTEGER, date TEXT, \
             meal_type TEXT, note TEXT, created_at TEXT); \
             CREATE TABLE foods (id INTEGER PRIMARY KEY, name TEXT); {WORKOUTS}"
        ));
        let domains = verify_optional(&conn).unwrap();
        let Availability::Unavailable(reason) = &domains.nutrition else {
            panic!("缺 grams 列时营养域必须降级");
        };
        assert!(reason.contains("grams"), "{reason}");
    }

    /// 老库只有 `workouts`（没有会话 / 逐组明细 / 模板）：运动域仍然可用，只是各增强项为假。
    #[test]
    fn simple_workouts_alone_keep_the_fitness_domain_available() {
        let conn = memory_with(SIMPLE_WORKOUTS);
        let domains = verify_optional(&conn).unwrap();
        assert!(domains.fitness.is_available());
        assert_eq!(
            domains.fitness_tables,
            FitnessTables {
                sessions: false,
                sets: false,
                simple: true,
                plans: false,
                session_link: false,
            }
        );
    }

    /// 0007 之后的库 `workouts` 有 `session_id`：置上 `session_link`，供精确判重与容量归属。
    #[test]
    fn session_id_column_marks_the_simple_table_as_linkable() {
        let conn = memory_with(
            "CREATE TABLE workouts (id INTEGER PRIMARY KEY, name TEXT, type TEXT, date TEXT, \
             start_min INTEGER, duration_min REAL, note TEXT, \
             session_id INTEGER REFERENCES workout_sessions(id), created_at TEXT);",
        );
        let domains = verify_optional(&conn).unwrap();
        assert!(domains.fitness_tables.simple);
        assert!(domains.fitness_tables.session_link);
        assert!(!domains.fitness_tables.sessions);
    }

    /// 四张表齐全的现代库：逐项都为真。
    #[test]
    fn modern_fitness_tables_are_all_detected() {
        let conn = memory_with(&format!(
            "{WORKOUTS}
             CREATE TABLE workouts (id INTEGER PRIMARY KEY, name TEXT, type TEXT, date TEXT,
               start_min INTEGER, duration_min REAL, note TEXT, session_id INTEGER, created_at TEXT);
             CREATE TABLE workout_sets (id INTEGER PRIMARY KEY, workout_id INTEGER, plan_id TEXT,
               exercise_key TEXT, exercise_name TEXT, set_no INTEGER, kind TEXT, weight_kg REAL,
               reps INTEGER, sec INTEGER, warmup INTEGER, created_at TEXT);
             CREATE TABLE workout_plans (id TEXT PRIMARY KEY);"
        ));
        let domains = verify_optional(&conn).unwrap();
        assert_eq!(
            domains.fitness_tables,
            FitnessTables {
                sessions: true,
                sets: true,
                simple: true,
                plans: true,
                session_link: true,
            }
        );
    }

    /// 会话表在但缺列、且没有 `workouts`：仍然不可用，原因点名缺的列。
    #[test]
    fn broken_session_schema_names_the_missing_column() {
        let conn = memory_with(
            "CREATE TABLE workout_sessions (id INTEGER PRIMARY KEY, plan_id TEXT, plan_name TEXT, \
             status TEXT, started_at TEXT);",
        );
        let domains = verify_optional(&conn).unwrap();
        assert!(!domains.fitness.is_available());
        let Availability::Unavailable(reason) = &domains.fitness else {
            panic!("缺 elapsed_sec 列时必须降级");
        };
        assert!(reason.contains("workout_sessions"), "{reason}");
        assert!(reason.contains("elapsed_sec"), "{reason}");
        assert!(reason.contains("运动"), "{reason}");
    }
}

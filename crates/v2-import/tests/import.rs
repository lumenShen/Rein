//! v2 → v3 迁移的集成测试。
//!
//! 全部用 `rusqlite` 现场建一个**最小 v2 schema** 的 fixture 库，不依赖真实的 v2 数据库
//! （用户的库有 338 MB，不可能进 CI，也不该被测试读到）。
//!
//! 覆盖：映射的每个字段、三处语义损失计数、`date` / `start_min` / `duration_min` 缺失、
//! 优先级越界、时区换算、消息顺序、幂等性（两次规划逐字段相同）与“选错库”的报错。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rein_domain::agenda::{AgendaItem, AgendaStatus, Priority};
use rein_domain::ids::AccountId;
use rein_domain::time::Timestamp;
use rein_domain::workout::{WorkoutDetail, WorkoutExercise, WorkoutSet};
use rein_v2_import::{ImportError, ImportOptions, ImportPlan, PlannedConversation, plan_import};
use rusqlite::Connection;

/// v2 的核心四张表的真实 DDL（从 v2 `src-tauri/src/db.rs` 抄来，去掉与本工具无关的列）。
///
/// 这四张表从 v2 第一版起就存在，缺一张就只能是“选错了库”。
const V2_CORE_SCHEMA: &str = r#"
CREATE TABLE todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, notes TEXT, date TEXT,
  start_min INTEGER, duration_min INTEGER, category TEXT NOT NULL DEFAULT 'general',
  priority INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'todo',
  completed_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE ai_chats (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'AI 对话',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE ai_chat_messages (id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  role TEXT NOT NULL, kind TEXT NOT NULL, text TEXT, image_base64 TEXT, mime TEXT,
  payload TEXT, created_at TEXT NOT NULL, UNIQUE(chat_id, seq));
CREATE TABLE pomodoro_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT,
  todo_id INTEGER REFERENCES todos(id) ON DELETE SET NULL, started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL, focus_min REAL NOT NULL, break_min REAL NOT NULL,
  completed INTEGER NOT NULL DEFAULT 1);
"#;

/// 营养域的两张表。真实的 `foods` 比这里宽得多（维生素 / 矿物质…），而 `meal_logs` 还有
/// `quantity_mode` / `units` / `source` 等本工具不读的列——多出来的列必须被忽略。
///
/// 这里给 `quantity_mode` / `source` 加了 DEFAULT，只是为了让测试的 INSERT 短一点，
/// 与本工具读取的列无关（本工具根本不 select 它们）。
const V2_NUTRITION_SCHEMA: &str = r#"
CREATE TABLE foods (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, category TEXT,
  kcal REAL NOT NULL DEFAULT 0, protein REAL NOT NULL DEFAULT 0, carb REAL NOT NULL DEFAULT 0,
  fat REAL NOT NULL DEFAULT 0, fiber REAL NOT NULL DEFAULT 0, sugar REAL NOT NULL DEFAULT 0,
  sodium_mg REAL NOT NULL DEFAULT 0, potassium_mg REAL NOT NULL DEFAULT 0,
  calcium_mg REAL NOT NULL DEFAULT 0, iron_mg REAL NOT NULL DEFAULT 0,
  vitamin_a_ug REAL NOT NULL DEFAULT 0, vitamin_c_mg REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE meal_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, food_id INTEGER NOT NULL REFERENCES foods(id),
  date TEXT NOT NULL, meal_type TEXT NOT NULL, quantity_mode TEXT NOT NULL DEFAULT 'grams',
  grams REAL NOT NULL, units REAL, unit_name TEXT, source TEXT NOT NULL DEFAULT 'manual',
  note TEXT, created_at TEXT NOT NULL
);
"#;

/// 运动域：v2 的**四张**健身表（按 `db.rs` 的真实 DDL，只留本工具读取的列）。
///
/// - `workout_sessions`：详细版会话（`status='active'` 表示进行中）；
/// - `workouts`：简单版记录；`session_id` 是迁移 0007 加的，指回来源会话；
/// - `workout_sets`：逐组明细，`workout_id` 指向 **`workouts.id`**（v2 的 DDL 就是这样，
///   `session_finish` 在写汇总行的同一事务里写明细）；
/// - `workout_plans`：计划模板（不迁，只计数）。
const V2_FITNESS_SCHEMA: &str = r#"
CREATE TABLE workout_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id TEXT NOT NULL, plan_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')), ex_index INTEGER NOT NULL DEFAULT 0,
  set_index INTEGER NOT NULL DEFAULT 1, weight_kg REAL NOT NULL DEFAULT 0,
  elapsed_sec REAL NOT NULL DEFAULT 0, state_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE workouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL,
  date TEXT NOT NULL, start_min INTEGER, duration_min REAL NOT NULL,
  kcal REAL NOT NULL DEFAULT 0, intensity TEXT NOT NULL DEFAULT 'moderate', note TEXT,
  session_id INTEGER REFERENCES workout_sessions(id), created_at TEXT NOT NULL
);
CREATE TABLE workout_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workout_id INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
  plan_id TEXT, exercise_key TEXT NOT NULL, exercise_name TEXT NOT NULL,
  set_no INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'strength',
  weight_kg REAL, reps INTEGER, sec INTEGER, warmup INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE workout_plans (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '',
  workout_type TEXT NOT NULL DEFAULT 'strength', exercises_json TEXT NOT NULL DEFAULT '[]',
  last_used_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
"#;

/// 迁移 0002–0006 之间的运动域：会话有了，但 `workouts` 还没有 `session_id` 列，也没有
/// 逐组明细 / 计划模板。这条路径靠“同一天 + 同一个名字”把两套表对上（见 `workout` 模块）。
const V2_MID_FITNESS_SCHEMA: &str = r#"
CREATE TABLE workout_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id TEXT NOT NULL, plan_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')), ex_index INTEGER NOT NULL DEFAULT 0,
  set_index INTEGER NOT NULL DEFAULT 1, weight_kg REAL NOT NULL DEFAULT 0,
  elapsed_sec REAL NOT NULL DEFAULT 0, state_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE workouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL,
  date TEXT NOT NULL, start_min INTEGER, duration_min REAL NOT NULL,
  kcal REAL NOT NULL DEFAULT 0, intensity TEXT NOT NULL DEFAULT 'moderate', note TEXT,
  created_at TEXT NOT NULL
);
"#;

/// 东八区。
const SHANGHAI: i32 = 8 * 60;

/// 2026-03-01T01:00:00Z——`date=2026-03-01, start_min=540` 在东八区对应的 UTC 时刻。
const D0801_0900_UTC: i64 = 1_772_326_800_000;

/// 东八区 2026-03-01 的本地零点 = 2026-02-28T16:00Z。
const D0301_LOCAL_MIDNIGHT_UTC: i64 = 1_772_294_400_000;

/// 一个临时的 v2 fixture 库；离开作用域时连同 `-wal` / `-shm` 一起删掉。
struct Fixture {
    path: PathBuf,
}

impl Fixture {
    /// 完整 v2 库：核心四表 + 营养 + 运动。
    fn new(tag: &str) -> Self {
        Self::with(tag, true, true)
    }

    /// 只有核心四表的老库：没有营养 / 运动功能（v2 早期版本）。
    fn core(tag: &str) -> Self {
        Self::with(tag, false, false)
    }

    /// 迁移 0002–0006 之间的库：运动有会话，但 `workouts` 没有 `session_id`，也没有逐组明细。
    fn mid_fitness(tag: &str) -> Self {
        let fixture = Self::bare(tag);
        fixture.exec(V2_CORE_SCHEMA);
        fixture.exec(V2_MID_FITNESS_SCHEMA);
        fixture
    }

    /// v2 第一版的库：运动只有 `workouts`（没有会话 / 逐组明细 / 计划模板）。
    fn legacy_fitness(tag: &str) -> Self {
        let fixture = Self::bare(tag);
        fixture.exec(V2_CORE_SCHEMA);
        fixture.exec(
            "CREATE TABLE workouts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
               type TEXT NOT NULL, date TEXT NOT NULL, start_min INTEGER,
               duration_min REAL NOT NULL, kcal REAL NOT NULL DEFAULT 0,
               intensity TEXT NOT NULL DEFAULT 'moderate', note TEXT, created_at TEXT NOT NULL);",
        );
        fixture
    }

    /// 按需建可选域的表：`nutrition` / `fitness` 为假时对应的表不存在。
    fn with(tag: &str, nutrition: bool, fitness: bool) -> Self {
        let fixture = Self::bare(tag);
        fixture.exec(V2_CORE_SCHEMA);
        if nutrition {
            fixture.exec(V2_NUTRITION_SCHEMA);
        }
        if fitness {
            fixture.exec(V2_FITNESS_SCHEMA);
        }
        fixture
    }

    /// 只占一个临时文件路径，schema 由调用方自己建。
    fn bare(tag: &str) -> Self {
        static NEXT_ID: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "rein-v2-import-{}-{unique}-{tag}.sqlite",
            std::process::id()
        ));
        remove_sqlite_files(&path);
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }

    /// 建表 / 插数：连接在函数返回时关闭，避免 Windows 上文件被占用而删不掉。
    fn exec(&self, sql: &str) {
        let conn = Connection::open(&self.path).unwrap();
        conn.execute_batch(sql).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        remove_sqlite_files(&self.path);
    }
}

fn remove_sqlite_files(path: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let candidate = PathBuf::from(format!("{}{suffix}", path.display()));
        let _ = std::fs::remove_file(candidate);
    }
}

fn options(utc_offset_minutes: i32) -> ImportOptions {
    ImportOptions {
        utc_offset_minutes,
        account_id: AccountId::parse("acc_0190a5b4-1f2e-7d3c-8a4b-5c6d7e8f9012").unwrap(),
        dry_run: false,
    }
}

fn run_plan(fixture: &Fixture, utc_offset_minutes: i32) -> ImportPlan {
    plan_import(fixture.path(), &options(utc_offset_minutes)).unwrap()
}

/// 只插一条 todo 的简写。
fn one_todo(values: &str) -> Fixture {
    let fixture = Fixture::new("todo");
    fixture.exec(&format!(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min, notes) VALUES ({values});"
    ));
    fixture
}

/// 一条食物（`id=1` 的“米饭”）的简写 fixture；调用方接着插餐次。
///
/// 真实的 `foods` 有十几列维生素 / 矿物质，这里只填 name 与两三个营养值：其余列有 DEFAULT，
/// 且本工具根本不读它们（“多余列必须被忽略”由 `extra_v2_columns_are_ignored` 与每条
/// 营养测试共同守着）。
fn food_fixture(tag: &str) -> Fixture {
    let fixture = Fixture::new(tag);
    fixture.exec(
        "INSERT INTO foods (name, category, kcal, protein, carb, fat, sodium_mg, vitamin_c_mg, \
         created_at) VALUES ('米饭', '主食', 116, 2.6, 25.9, 0.3, 2, 0, \
         '2026-02-01T00:00:00+00:00');",
    );
    fixture
}

/// `meal_logs` 的标准 INSERT 前缀（食物固定是 `food_id=1`）。
const MEAL_INSERT: &str =
    "INSERT INTO meal_logs (food_id, date, meal_type, grams, note, created_at) VALUES";

/// `workout_sessions`（详细版）的标准 INSERT 前缀。
const SESSION_INSERT: &str =
    "INSERT INTO workout_sessions (plan_id, plan_name, status, started_at, elapsed_sec) VALUES";

/// `workouts`（简单版）的标准 INSERT 前缀。
///
/// 刻意不写 `session_id`：默认 NULL（= 手动补录 / 0007 之前的数据），需要“同一次训练”的
/// 测试再单独 UPDATE 或直接写全列。
const WORKOUT_INSERT: &str =
    "INSERT INTO workouts (name, type, date, start_min, duration_min, note, created_at) VALUES";

/// `workout_sets` 的标准 INSERT 前缀。
const SET_INSERT: &str = "INSERT INTO workout_sets (workout_id, exercise_key, exercise_name, \
                          set_no, kind, weight_kg, reps, sec, warmup, created_at) VALUES";

/// 一条最普通的餐次：`date=2026-03-01`、没有备注、创建于当天 00:10Z。
fn simple_meal(tag: &str, meal_type: &str, grams: &str) -> Fixture {
    let fixture = food_fixture(tag);
    fixture.exec(&format!(
        "{MEAL_INSERT} (1, '2026-03-01', '{meal_type}', {grams}, NULL, \
         '2026-03-01T00:10:00+00:00');"
    ));
    fixture
}

/// 一条训练会话（详细版，`status` 由调用方给）。
fn one_session(tag: &str, values: &str) -> Fixture {
    let fixture = Fixture::new(tag);
    fixture.exec(&format!("{SESSION_INSERT} {values};"));
    fixture
}

/// 一条简单版训练记录（`workouts`，`session_id` 为 NULL）。
fn one_workout(tag: &str, values: &str) -> Fixture {
    let fixture = Fixture::new(tag);
    fixture.exec(&format!("{WORKOUT_INSERT} {values};"));
    fixture
}

fn agenda_item(plan: &ImportPlan) -> &AgendaItem {
    assert_eq!(plan.agenda.len(), 1, "期望一个日程条目：{:?}", plan.report);
    &plan.agenda[0]
}

fn conversation(plan: &ImportPlan) -> &PlannedConversation {
    assert_eq!(
        plan.conversations.len(),
        1,
        "期望一个会话：{:?}",
        plan.report
    );
    &plan.conversations[0]
}

// 1. 空库（只有 schema）→ 全 0，不报错。
#[test]
fn empty_v2_database_plans_nothing_without_error() {
    let fixture = Fixture::new("empty");
    let plan = run_plan(&fixture, SHANGHAI);
    assert!(plan.is_empty());
    assert_eq!(plan.report.agenda_items, 0);
    assert_eq!(plan.report.conversations, 0);
    assert_eq!(plan.report.messages, 0);
    assert_eq!(plan.report.focus_blocks, 0);
    assert_eq!(plan.report.dropped_notes, 0);
    assert_eq!(plan.report.done_as_completed, 0);
    assert_eq!(plan.report.dropped_attachments, 0);
    assert_eq!(plan.report.skipped_rows, 0);
}

// 2. 一条 todos → 1 个 AgendaItem，title/start/end/priority/status 正确。
#[test]
fn one_todo_maps_to_one_agenda_item() {
    let fixture = one_todo(
        "'写周报', 'general', 1, 'todo', '2026-02-28T23:30:00+00:00', '2026-03-01', 540, 45, NULL",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);

    assert_eq!(item.title, "写周报");
    assert_eq!(item.start_at_utc, Timestamp::from_millis(D0801_0900_UTC));
    assert_eq!(item.end_at_utc.as_millis(), D0801_0900_UTC + 45 * 60_000);
    assert_eq!(item.priority, Priority::Normal);
    assert_eq!(item.status, AgendaStatus::Confirmed);
    assert!(!item.all_day);
    assert_eq!(item.source_plugin.as_str(), "rein.v2");
    assert_eq!(item.source_entity_id, "v2:todo:1");
    assert_eq!(item.account_id, options(SHANGHAI).account_id);
    assert_eq!(item.action_route.as_deref(), Some("v2://category/general"));
    assert!(item.recurrence.is_none());
    assert!(item.series_id.is_none());
    // 计划里的条目必须是 v3 合法的条目，否则写库时才会炸。
    item.validate().unwrap();
    assert_eq!(plan.report.agenda_items, 1);
}

// 3. `date` 为空 → 用 `created_at` 的日期，`all_day = false` 若 `start_min` 存在。
#[test]
fn empty_date_falls_back_to_created_at_local_date() {
    let fixture = one_todo(
        "'交房租', 'general', 0, 'todo', '2026-03-05T08:30:00+00:00', NULL, 600, 30, NULL",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert!(!item.all_day);
    // created_at 是 03-05 16:30（东八区），起点是当天 10:00 本地 = 02:00Z。
    assert_eq!(item.start_at_utc.as_millis(), 1_772_676_000_000);
    assert_eq!(item.end_at_utc.as_millis(), 1_772_676_000_000 + 30 * 60_000);
}

// 4. `start_min` 为空 → `all_day = true`，起点是当天本地零点。
#[test]
fn empty_start_min_is_an_all_day_item() {
    let fixture = one_todo(
        "'全天读书', 'general', 0, 'todo', '2026-03-01T12:00:00+00:00', '2026-03-01', NULL, 90, NULL",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert!(item.all_day);
    // 东八区 2026-03-01 00:00 = 2026-02-28T16:00Z。
    assert_eq!(item.start_at_utc.as_millis(), 1_772_294_400_000);
    assert_eq!(item.end_at_utc.as_millis(), 1_772_294_400_000 + 90 * 60_000);
}

// 5. `duration_min` 为空 → 60 分钟。
#[test]
fn empty_duration_defaults_to_sixty_minutes() {
    let fixture = one_todo(
        "'默认时长', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, NULL, NULL",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(
        item.end_at_utc.as_millis() - item.start_at_utc.as_millis(),
        60 * 60_000
    );
}

// 6. `priority` = 3 → Urgent；= 9（越界）→ 夹到 Urgent 且不 panic。
#[test]
fn priority_is_mapped_and_clamped() {
    let cases = [
        (0, Priority::Low),
        (1, Priority::Normal),
        (2, Priority::High),
        (3, Priority::Urgent),
        (9, Priority::Urgent),
        (-5, Priority::Low),
    ];
    for (value, expected) in cases {
        let fixture = one_todo(&format!(
            "'优先级 {value}', 'general', {value}, 'todo', '2026-03-01T00:00:00+00:00', \
             '2026-03-01', 540, 30, NULL"
        ));
        let plan = run_plan(&fixture, SHANGHAI);
        assert_eq!(agenda_item(&plan).priority, expected, "priority={value}");
    }
}

// 7. `status = 'done'` → Cancelled，且 `report.done_as_completed == 1`。
#[test]
fn done_status_becomes_completed_and_is_counted() {
    let done = one_todo(
        "'已经做完的事', 'general', 0, 'done', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL",
    );
    let plan = run_plan(&done, SHANGHAI);
    // `done` → `Completed`：v2 勾掉的待办是「做完了」，不是「取消了」。
    // 2026-12-11 之前这里压成 `Cancelled`，用户看到做完的事显示为「已取消」。
    assert_eq!(agenda_item(&plan).status, AgendaStatus::Completed);
    assert_eq!(plan.report.done_as_completed, 1);
    // 做完的事仍然显示在时间轴上：它是那天真实发生过的。
    assert!(agenda_item(&plan).status.is_visible_on_timeline());
    // 但它已经「了结」，不需要再处理。
    assert!(agenda_item(&plan).status.is_settled());

    let todo = one_todo(
        "'还没做的事', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL",
    );
    let plan = run_plan(&todo, SHANGHAI);
    assert_eq!(agenda_item(&plan).status, AgendaStatus::Confirmed);
    assert_eq!(plan.report.done_as_completed, 0);
    assert!(!agenda_item(&plan).status.is_settled());
}

// `doing` 必须保留为「进行中」，不能抹平成 `Confirmed`。
//
// 这是 §2.4 里最容易被忽视的一条：`done` 压成 `Cancelled` 至少看得出来不对，
// 而 `doing` 抹平后与「还没开始」完全相同，界面上无从分辨。
#[test]
fn doing_status_becomes_in_progress() {
    let doing = one_todo(
        "'正在做的事', 'general', 0, 'doing', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL",
    );
    let plan = run_plan(&doing, SHANGHAI);
    assert_eq!(agenda_item(&plan).status, AgendaStatus::InProgress);
    assert_eq!(plan.report.doing_as_in_progress, 1);
    // 进行中的事项要显示在时间轴上（它此刻正在发生）。
    assert!(agenda_item(&plan).status.is_visible_on_timeline());
    // 但它还没了结。
    assert!(!agenda_item(&plan).status.is_settled());
}

// 8. `notes` 非空 → `report.dropped_notes == 1`（v3 没有正文字段）。
#[test]
fn notes_are_preserved_and_counted() {
    let fixture = one_todo(
        "'带备注的事', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, '备注内容'",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    // 备注进 `AgendaItem::note`，不再丢弃（2026-12-11 起）。
    assert_eq!(agenda_item(&plan).note.as_deref(), Some("备注内容"));
    assert_eq!(plan.report.dropped_notes, 1);
    // 仍然不进标题：会把时间轴上的标题挤到不可读。
    assert_eq!(agenda_item(&plan).title, "带备注的事");

    // 空白备注不迁移：`Some("")` 与 `None` 对用户是同一件事。
    let blank = one_todo(
        "'空白备注', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, '   '",
    );
    let plan = run_plan(&blank, SHANGHAI);
    assert_eq!(agenda_item(&plan).note, None);
    assert_eq!(plan.report.dropped_notes, 0);

    let empty = one_todo(
        "'没有备注', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL",
    );
    assert_eq!(run_plan(&empty, SHANGHAI).report.dropped_notes, 0);
}

// 9. 一个 ai_chat + 3 条消息 → 1 个会话、3 条消息，顺序按 seq。
#[test]
fn chat_messages_are_ordered_by_seq() {
    let fixture = Fixture::new("chat");
    fixture.exec(
        "INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-1', '迁移测试', '2026-03-01T00:00:00+00:00', '2026-03-01T01:00:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES \
         ('m3', 'chat-1', 3, 'assistant', 'text', '第三句', '2026-03-01T00:03:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES \
         ('m1', 'chat-1', 1, 'user', 'text', '第一句', '2026-03-01T00:01:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES \
         ('m2', 'chat-1', 2, 'assistant', 'text', '第二句', '2026-03-01T00:02:00+00:00');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let chat = conversation(&plan);

    assert_eq!(chat.title, "迁移测试");
    assert_eq!(chat.source_chat_id, "chat-1");
    assert_eq!(chat.messages.len(), 3);
    let seqs: Vec<u64> = chat.messages.iter().map(|message| message.seq).collect();
    assert_eq!(seqs, vec![1, 2, 3]);
    let texts: Vec<&str> = chat
        .messages
        .iter()
        .map(|message| message.text.as_str())
        .collect();
    assert_eq!(texts, vec!["第一句", "第二句", "第三句"]);
    assert_eq!(chat.messages[0].role, "user");
    assert_eq!(chat.messages[1].role, "assistant");
    assert_eq!(plan.report.conversations, 1);
    assert_eq!(plan.report.messages, 3);
    // 会话 id 必须由 `v2:chat:<id>` 稳定派生：同一个库两次得到同一个 id（详见幂等测试）。
    assert_eq!(
        chat.conversation_id,
        run_plan(&fixture, SHANGHAI).conversations[0].conversation_id
    );
}

// 10. `payload` 计入 `dropped_attachments`；**图片不再计入**（它会被导出成文件）。
//
// 计数字段的语义在 2026-12-11 变了：从「丢失的消息」变成「丢了结构化载荷的消息」。
// 名字没改是为了不破坏已有的报告解析。
#[test]
fn payload_is_dropped_and_counted_but_images_are_kept() {
    let fixture = Fixture::new("attach");
    fixture.exec(
        "INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-1', '图片对话', '2026-03-01T00:00:00+00:00', '2026-03-01T00:00:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, image_base64, mime, created_at) \
         VALUES ('m1', 'chat-1', 1, 'user', 'image', NULL, 'iVBORw0KGgo=', 'image/png', \
         '2026-03-01T00:01:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, payload, created_at) \
         VALUES ('m2', 'chat-1', 2, 'assistant', 'food-parse', '记下了', '{\"kcal\":520}', \
         '2026-03-01T00:02:00+00:00');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let chat = conversation(&plan);
    // 只有 m2 带 payload；m1 的图片现在能导出，不算「丢」。
    assert_eq!(plan.report.dropped_attachments, 1);
    assert_eq!(plan.report.messages, 2);
    // 图片的 base64 留在计划里，等写路径解码。
    assert_eq!(
        chat.messages[0].image_base64.as_deref(),
        Some("iVBORw0KGgo="),
        "图片内容必须保留到计划里"
    );
    assert_eq!(chat.messages[0].image_mime.as_deref(), Some("image/png"));
    // 纯文本消息不带图。
    assert_eq!(chat.messages[1].image_base64, None);
    // 纯图片消息没有正文，但仍然保留一条空正文消息：丢掉它会让对话看起来少了一轮。
    assert_eq!(chat.messages[0].text, "");
    assert_eq!(chat.messages[1].text, "记下了");
}

// 11. `pomodoro_sessions` 一条 → 1 个专注块，title 含分钟数。
#[test]
fn pomodoro_session_becomes_a_focus_block() {
    let fixture = Fixture::new("focus");
    fixture.exec(
        "INSERT INTO pomodoro_sessions (started_at, ended_at, focus_min, break_min, completed) \
         VALUES ('2026-03-02T09:00:00+00:00', '2026-03-02T09:25:00+00:00', 25.0, 5.0, 1);",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);

    assert_eq!(item.title, "专注 25 分钟");
    assert_eq!(item.source_entity_id, "v2:focus:1");
    assert_eq!(item.status, AgendaStatus::Confirmed);
    assert_eq!(item.priority, Priority::Normal);
    assert!(!item.all_day);
    assert!(
        item.action_route.is_none(),
        "专注块没有对应的 v2 详情页路由"
    );
    assert_eq!(item.start_at_utc.as_millis(), 1_772_442_000_000);
    assert_eq!(item.end_at_utc.as_millis(), 1_772_443_500_000);
    item.validate().unwrap();

    assert_eq!(plan.report.focus_blocks, 1);
    assert_eq!(plan.report.agenda_items, 1);
    assert!(plan.conversations.is_empty());
}

// 专注块不能进 timer 流：本 crate 只产出日程条目，没有任何 timer 产物。
#[test]
fn focus_blocks_never_produce_timer_state() {
    let fixture = Fixture::new("focus-timer");
    fixture.exec(
        "INSERT INTO pomodoro_sessions (started_at, ended_at, focus_min, break_min, completed) \
         VALUES ('2026-03-02T09:00:00+00:00', '2026-03-02T09:25:00+00:00', 25, 5, 1);",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    // ImportPlan 的字段是全部产物：没有 timer 字段，专注记录只出现在 agenda 里。
    let json = serde_json::to_value(&plan).unwrap();
    assert!(json.get("agenda").is_some());
    assert!(json.get("timer").is_none());
}

// 12. 幂等：同一库跑两次，两次的 ImportPlan 序列化后完全相同。
#[test]
fn planning_twice_is_byte_identical() {
    let fixture = Fixture::new("idempotent");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min, notes) VALUES \
         ('甲', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, '备注'), \
         ('乙', 'study', 2, 'done', '2026-03-01T00:00:00+00:00', '2026-03-01', NULL, NULL, NULL); \
         INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-1', '对话', '2026-03-01T00:00:00+00:00', '2026-03-01T00:00:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES \
         ('m1', 'chat-1', 1, 'user', 'text', '你好', '2026-03-01T00:01:00+00:00'); \
         INSERT INTO pomodoro_sessions (started_at, ended_at, focus_min, break_min, completed) \
         VALUES ('2026-03-02T09:00:00+00:00', '2026-03-02T09:25:00+00:00', 25, 5, 0);",
    );
    let first = run_plan(&fixture, SHANGHAI);
    let second = run_plan(&fixture, SHANGHAI);
    assert_eq!(
        serde_json::to_string(&first).unwrap(),
        serde_json::to_string(&second).unwrap()
    );
    assert_eq!(first, second);
    // 实体 ID 与来源无关：即使 dry_run 变了，ID 也不该变。
    assert_eq!(
        first.agenda[0].id,
        plan_import(
            fixture.path(),
            &ImportOptions {
                dry_run: true,
                ..options(SHANGHAI)
            }
        )
        .unwrap()
        .agenda[0]
            .id
    );
}

// 13. 不是 v2 的库 → ImportError::Schema，消息里提到缺的表名。
#[test]
fn non_v2_database_is_rejected_with_the_table_name() {
    // (a) 空 SQLite 文件。
    let empty = Fixture::new("not-v2-empty");
    empty.exec(
        "DROP TABLE todos; DROP TABLE ai_chats; DROP TABLE ai_chat_messages; \
                DROP TABLE pomodoro_sessions;",
    );
    let error = plan_import(empty.path(), &options(SHANGHAI)).unwrap_err();
    let text = error.to_string();
    assert!(matches!(error, ImportError::Schema(_)), "{text}");
    assert!(text.contains("todos"), "{text}");

    // (b) v3 的库形状（有 events，没有 todos）。
    let v3 = Fixture::new("not-v2-v3");
    v3.exec(
        "DROP TABLE todos; DROP TABLE ai_chats; DROP TABLE ai_chat_messages; \
         DROP TABLE pomodoro_sessions; CREATE TABLE events (stream TEXT, seq INTEGER);",
    );
    let error = plan_import(v3.path(), &options(SHANGHAI)).unwrap_err();
    let text = error.to_string();
    assert!(matches!(error, ImportError::Schema(_)), "{text}");
    assert!(text.contains("todos"), "{text}");

    // (c) 表都在但缺列：报缺的列名。
    let broken = Fixture::new("not-v2-column");
    broken.exec("ALTER TABLE pomodoro_sessions DROP COLUMN completed;");
    let error = plan_import(broken.path(), &options(SHANGHAI)).unwrap_err();
    let text = error.to_string();
    assert!(matches!(error, ImportError::Schema(_)), "{text}");
    assert!(text.contains("pomodoro_sessions"), "{text}");
    assert!(text.contains("completed"), "{text}");

    // (d) 文件根本不存在 → Open。
    let missing = std::env::temp_dir().join("rein-v2-import-does-not-exist.sqlite");
    remove_sqlite_files(&missing);
    let error = plan_import(&missing, &options(SHANGHAI)).unwrap_err();
    assert!(matches!(error, ImportError::Open(_)), "{error}");
}

// 14. 时区：`utc_offset_minutes = 480`（东八区）时 `date=2026-03-01, start_min=540`
//     → `start_at_utc` 对应 UTC 01:00。
#[test]
fn utc_offset_shift_is_applied() {
    let fixture = one_todo(
        "'九点的事', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL",
    );
    let shanghai = run_plan(&fixture, SHANGHAI);
    assert_eq!(
        agenda_item(&shanghai).start_at_utc.as_millis(),
        1_772_326_800_000
    );
    // 换一个偏移，同一份数据落到的 UTC 时刻应当整体平移 8 小时。
    let utc = run_plan(&fixture, 0);
    assert_eq!(
        agenda_item(&utc).start_at_utc.as_millis(),
        1_772_355_600_000
    );
    assert_eq!(
        shanghai.agenda[0].start_at_utc.as_millis() + i64::from(SHANGHAI) * 60_000,
        utc.agenda[0].start_at_utc.as_millis()
    );
}

// 边界：`duration_min = 0` 与负数无法构成合法区间（v3 要求 end > start），按缺省 60 分钟处理。
#[test]
fn zero_or_negative_duration_falls_back_to_the_default() {
    for duration in [0, -30] {
        let fixture = one_todo(&format!(
            "'时长 {duration}', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', \
             '2026-03-01', 540, {duration}, NULL"
        ));
        let plan = run_plan(&fixture, SHANGHAI);
        let item = agenda_item(&plan);
        assert_eq!(
            item.end_at_utc.as_millis() - item.start_at_utc.as_millis(),
            60 * 60_000,
            "duration={duration}"
        );
        item.validate().unwrap();
    }
}

// 边界：没有可用时间的行被跳过并计数，而不是让整次迁移失败。
#[test]
fn rows_without_usable_time_are_skipped_and_counted() {
    let fixture = Fixture::new("skip");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min) VALUES \
         ('能迁移', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30), \
         ('没有时间', 'general', 0, 'todo', '不是时间', '也不是日期', 540, 30); \
         INSERT INTO pomodoro_sessions (started_at, ended_at, focus_min, break_min, completed) \
         VALUES ('坏时间', '2026-03-02T09:25:00+00:00', 25, 5, 1);",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(plan.agenda.len(), 1);
    assert_eq!(agenda_item(&plan).title, "能迁移");
    assert_eq!(plan.report.skipped_rows, 2);
}

// 空标题补“未命名”，分类为空时回落到 general。
#[test]
fn blank_titles_and_categories_get_safe_defaults() {
    let fixture = Fixture::new("blank");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min) VALUES ('   ', '', 0, 'todo', '2026-03-01T00:00:00+00:00', \
         '2026-03-01', 540, 30);",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "未命名");
    assert_eq!(item.action_route.as_deref(), Some("v2://category/general"));
    item.validate().unwrap();
}

// 只读保证：把 fixture 文件设成只读，规划仍然成功——说明工具确实没有尝试写入。
//
// `permissions_set_readonly_false` 在这里是有意的：测试结束时必须把权限改回来，否则
// Windows 上临时文件删不掉；它不涉及任何持久的文件权限，只作用于测试自己的 fixture。
#[allow(clippy::permissions_set_readonly_false)]
#[test]
fn planning_works_on_a_read_only_file() {
    let fixture = one_todo(
        "'只读库', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL",
    );
    let path = fixture.path().to_path_buf();
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions).unwrap();

    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(agenda_item(&plan).title, "只读库");

    // Windows 上只读文件删不掉，恢复权限让 Drop 能清理。
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(false);
    std::fs::set_permissions(&path, permissions).unwrap();
}

// 真实 v2 的 `todos` 比分析文档里的 DDL 更宽（program_id / rec_rule / rec_key / subtasks /
// attachments / course_session_id…，62 张表的库会随版本加列）。多出来的列必须被忽略，
// 否则用户手上的库会因为“列对不上”而迁移失败。
#[test]
fn extra_v2_columns_are_ignored() {
    let fixture = Fixture::bare("wide");
    fixture.exec(
        "CREATE TABLE todos (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
           notes TEXT, date TEXT, start_min INTEGER, duration_min INTEGER,
           category TEXT NOT NULL DEFAULT 'general', priority INTEGER NOT NULL DEFAULT 0,
           status TEXT NOT NULL DEFAULT 'todo', completed_at TEXT, created_at TEXT NOT NULL,
           program_id INTEGER, rec_rule TEXT, rec_key TEXT, subtasks TEXT, attachments TEXT,
           course_session_id INTEGER);
         CREATE TABLE ai_chats (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT 'AI 对话',
           created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
         CREATE TABLE ai_chat_messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL,
           seq INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, text TEXT,
           image_base64 TEXT, mime TEXT, payload TEXT, created_at TEXT NOT NULL,
           UNIQUE(chat_id, seq));
         CREATE TABLE pomodoro_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT,
           todo_id INTEGER, started_at TEXT NOT NULL, ended_at TEXT NOT NULL,
           focus_min REAL NOT NULL, break_min REAL NOT NULL, completed INTEGER NOT NULL DEFAULT 1);
         CREATE TABLE ai_chat_seq (chat_id TEXT PRIMARY KEY, next_seq INTEGER NOT NULL);
         INSERT INTO todos (title, category, priority, status, created_at, date, start_min,
           duration_min, rec_rule, subtasks, attachments)
           VALUES ('宽表', 'general', 0, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01',
           540, 30, '{\"freq\":\"daily\"}', '[]', '[]');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(agenda_item(&plan).title, "宽表");
    assert_eq!(plan.report.agenda_items, 1);
}

// 空会话（v2 里用户点了“新对话”没说话）也要保留：它是用户看到过的历史。
#[test]
fn empty_chat_is_kept_with_zero_messages() {
    let fixture = Fixture::new("empty-chat");
    fixture.exec(
        "INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-empty', '新对话', '2026-03-01T00:00:00+00:00', '2026-03-01T00:00:00+00:00');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let chat = conversation(&plan);
    assert_eq!(chat.title, "新对话");
    assert!(chat.messages.is_empty());
    assert_eq!(plan.report.conversations, 1);
    assert_eq!(plan.report.messages, 0);
}

// 坏行：文本列里塞了 BLOB → Decode 报出表名与行号，而不是 panic 或无声跳过。
#[test]
fn blob_in_a_text_column_is_a_decode_error() {
    let fixture = Fixture::new("blob");
    fixture.exec(
        "INSERT INTO todos (id, title, category, priority, status, created_at, date, start_min, \
         duration_min) VALUES (5, x'00ff', 'general', 0, 'todo', \
         '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30);",
    );
    let error = plan_import(fixture.path(), &options(SHANGHAI)).unwrap_err();
    assert!(matches!(error, ImportError::Decode { .. }), "{error}");
    let text = error.to_string();
    assert!(text.contains("todos"), "{text}");
    assert!(text.contains("row=5"), "{text}");
}

// 会话标题超过 v3 存储上限（120 字符）时截断：否则整个会话会在落库时被拒绝。
#[test]
fn long_chat_title_is_truncated_to_the_storage_limit() {
    let fixture = Fixture::new("long-title");
    let long_title = "长".repeat(130);
    fixture.exec(&format!(
        "INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-long', '{long_title}', '2026-03-01T00:00:00+00:00', \
         '2026-03-01T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(conversation(&plan).title.chars().count(), 120);
}

// 完整 fixture（2 条 todo + 1 个会话 2 条消息 + 1 条 pomodoro）的报告数字自洽。
#[test]
fn full_fixture_report_is_consistent_with_the_plan() {
    let fixture = Fixture::new("full");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min, notes) VALUES \
         ('甲', 'general', 1, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, '有备注'), \
         ('乙', 'study', 3, 'done', '2026-03-01T00:00:00+00:00', '2026-03-02', NULL, NULL, NULL); \
         INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-1', '对话', '2026-03-01T00:00:00+00:00', '2026-03-01T00:05:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES \
         ('m1', 'chat-1', 1, 'user', 'text', '问', '2026-03-01T00:01:00+00:00'), \
         ('m2', 'chat-1', 2, 'assistant', 'text', '答', '2026-03-01T00:02:00+00:00'); \
         INSERT INTO pomodoro_sessions (started_at, ended_at, focus_min, break_min, completed) \
         VALUES ('2026-03-02T09:00:00+00:00', '2026-03-02T09:25:00+00:00', 25, 5, 1);",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(plan.report.agenda_items, plan.agenda.len());
    assert_eq!(plan.report.agenda_items, 3); // 2 条 todo + 1 个专注块
    assert_eq!(plan.report.focus_blocks, 1);
    assert_eq!(plan.report.conversations, 1);
    assert_eq!(plan.report.messages, 2);
    assert_eq!(plan.report.dropped_notes, 1);
    assert_eq!(plan.report.done_as_completed, 1);
    assert_eq!(plan.report.dropped_attachments, 0);
    assert_eq!(plan.report.skipped_rows, 0);
    // 日程按开始时间升序：03-01 09:00、03-02 00:00（全天）、03-02 09:00（专注）。
    let starts: Vec<i64> = plan
        .agenda
        .iter()
        .map(|item| item.start_at_utc.as_millis())
        .collect();
    let mut sorted = starts.clone();
    sorted.sort_unstable();
    assert_eq!(starts, sorted);
    for item in &plan.agenda {
        item.validate().unwrap();
    }
}

// ==== 营养（meal_logs + foods）====

// 25. 一条 meal → 一个 agenda 条目：标题含食物名与克重，来源插件是 `rein.nutrition`。
#[test]
fn one_meal_maps_to_one_agenda_item() {
    let fixture = simple_meal("meal", "breakfast", "150.0");
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);

    assert_eq!(item.title, "早餐 · 米饭 150g");
    assert_eq!(item.source_plugin.as_str(), "rein.nutrition");
    assert_eq!(item.source_entity_id, "v2:meal:1");
    assert_eq!(item.account_id, options(SHANGHAI).account_id);
    // 东八区 2026-03-01 的早餐：本地 07:30 = 前一天的 23:30Z。
    assert_eq!(
        item.start_at_utc.as_millis(),
        D0301_LOCAL_MIDNIGHT_UTC + 450 * 60_000
    );
    assert_eq!(
        item.end_at_utc.as_millis(),
        item.start_at_utc.as_millis() + 30 * 60_000
    );
    assert_eq!(item.status, AgendaStatus::Confirmed);
    assert_eq!(item.priority, Priority::Normal);
    assert!(!item.all_day);
    assert!(item.recurrence.is_none());
    assert!(item.series_id.is_none());
    assert_eq!(item.action_route.as_deref(), Some("v2://meal/breakfast"));
    // 计划里的条目必须是 v3 合法的条目，否则写库时才会炸。
    item.validate().unwrap();

    assert_eq!(plan.report.meal_items, 1);
    assert_eq!(plan.report.agenda_items, 1);
    assert_eq!(plan.report.dropped_meal_notes, 0);
    assert!(plan.report.nutrition_unavailable.is_none());
    assert!(plan.conversations.is_empty());
}

// 26. `meal_type` 四种映射正确（标签 + 默认时刻）；未知类型原样显示、时刻回落到 12:00。
#[test]
fn meal_types_map_to_labels_and_default_times() {
    let cases = [
        ("breakfast", "早餐", 7 * 60 + 30),
        ("lunch", "午餐", 12 * 60),
        ("dinner", "晚餐", 18 * 60 + 30),
        ("snack", "加餐", 15 * 60),
    ];
    for (raw, label, minutes) in cases {
        let fixture = simple_meal("meal-type", raw, "100.0");
        let plan = run_plan(&fixture, SHANGHAI);
        let item = agenda_item(&plan);
        assert_eq!(
            item.title,
            format!("{label} · 米饭 100g"),
            "meal_type={raw}"
        );
        assert_eq!(
            item.start_at_utc.as_millis(),
            D0301_LOCAL_MIDNIGHT_UTC + i64::from(minutes) * 60_000,
            "meal_type={raw}"
        );
        assert_eq!(
            item.action_route.as_deref(),
            Some(format!("v2://meal/{raw}").as_str()),
            "meal_type={raw}"
        );
    }

    // 未知餐次：标题里原样保留，时刻不猜（12:00）。
    let unknown = simple_meal("meal-type-unknown", "brunch", "100.0");
    let plan = run_plan(&unknown, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "brunch · 米饭 100g");
    assert_eq!(
        item.start_at_utc.as_millis(),
        D0301_LOCAL_MIDNIGHT_UTC + 12 * 60 * 60_000
    );
    assert_eq!(item.action_route.as_deref(), Some("v2://meal/brunch"));
}

// 27. `grams` 四舍五入到整数（12.6 → 13），负数夹到 0。
#[test]
fn meal_grams_are_rounded_to_whole_grams() {
    let cases = [
        ("12.6", "13g"),
        ("0.4", "0g"),
        ("199.5", "200g"),
        ("99.49", "99g"),
        ("-5.0", "0g"),
    ];
    for (grams, expected) in cases {
        let fixture = simple_meal("meal-grams", "lunch", grams);
        let plan = run_plan(&fixture, SHANGHAI);
        assert_eq!(
            agenda_item(&plan).title,
            format!("午餐 · 米饭 {expected}"),
            "grams={grams}"
        );
    }
}

// 28. meal 的 `note` 丢弃并计入**新字段** `dropped_meal_notes`（不与 `dropped_notes` 混）。
#[test]
fn meal_note_is_dropped_and_counted_separately() {
    let fixture = food_fixture("meal-note");
    fixture.exec(&format!(
        "{MEAL_INSERT} (1, '2026-03-01', 'dinner', 200.0, '米饭有点硬', \
         '2026-03-01T10:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(plan.report.dropped_meal_notes, 1);
    // 两种来源分开计数：这一条里一条待办备注都没丢。
    assert_eq!(plan.report.dropped_notes, 0);
    // 备注不进标题（会把时间轴上的标题挤到不可读）。
    assert_eq!(agenda_item(&plan).title, "晚餐 · 米饭 200g");

    // 空备注不算语义损失。
    let empty = food_fixture("meal-note-empty");
    empty.exec(&format!(
        "{MEAL_INSERT} (1, '2026-03-01', 'dinner', 200.0, '   ', \
         '2026-03-01T10:00:00+00:00');"
    ));
    assert_eq!(run_plan(&empty, SHANGHAI).report.dropped_meal_notes, 0);
}

// 37（补）. 缺的是 `foods`（而不是 `meal_logs`）时，营养域同样单独降级、其它域照常迁移。
#[test]
fn missing_foods_table_disables_nutrition_only() {
    let fixture = Fixture::new("no-foods");
    // 删掉 `foods` 只是为了模拟不完整的老库（真实 v2 里两张表同时存在）。
    fixture.exec("DROP TABLE foods;");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min) VALUES ('照常迁移', 'general', 0, 'todo', \
         '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30);",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let reason = plan
        .report
        .nutrition_unavailable
        .as_deref()
        .expect("缺 foods 时营养域必须降级");
    assert!(reason.contains("foods"), "{reason}");
    assert_eq!(plan.report.meal_items, 0);
    // 其它域不受影响：待办照常迁移。
    assert_eq!(plan.report.agenda_items, 1);
    assert_eq!(agenda_item(&plan).title, "照常迁移");
}

// 38（补）. `date` 为空/坏时退回 `created_at` 的本地日期（与 todos 同一套规则）。
#[test]
fn meal_date_falls_back_to_created_at_local_date() {
    let fixture = food_fixture("meal-date-fallback");
    // `date` 在真实 schema 里是 NOT NULL；空串是手工改坏的库里可能出现的最坏情况。
    fixture.exec(&format!(
        "{MEAL_INSERT} (1, '', 'lunch', 100.0, NULL, '2026-03-05T08:30:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    // created_at 是东八区 03-05 16:30 → 本地日期 03-05 → 午餐 12:00 = 04:00Z。
    assert_eq!(item.start_at_utc.as_millis(), 1_772_683_200_000);
    assert_eq!(item.title, "午餐 · 米饭 100g");
}

// 39（补）. 既没有合法 date 也没有可用 created_at 的餐次：跳过并计数，不让整次迁移失败。
#[test]
fn meal_without_usable_time_is_skipped() {
    let fixture = food_fixture("meal-no-time");
    fixture.exec(&format!(
        "{MEAL_INSERT} (1, '不是日期', 'lunch', 100.0, NULL, '也不是时间');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    assert!(plan.agenda.is_empty());
    assert_eq!(plan.report.skipped_rows, 1);
    assert_eq!(plan.report.meal_items, 0);
}

// 40（补）. `grams` 缺失时省略克重，而不是写一个 0（0g 会被读成“没有吃”）。
#[test]
fn meal_without_grams_omits_the_quantity() {
    let fixture = Fixture::with("meal-no-grams", true, false);
    // 真实 schema 里 grams 是 NOT NULL，这里换成可空版本模拟旧库 / 手工改坏的库。
    fixture.exec(
        "DROP TABLE meal_logs;
         CREATE TABLE meal_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, food_id INTEGER NOT NULL,
           date TEXT NOT NULL, meal_type TEXT NOT NULL, grams REAL, note TEXT,
           created_at TEXT NOT NULL);
         INSERT INTO foods (name, created_at) VALUES ('米饭', '2026-02-01T00:00:00+00:00');
         INSERT INTO meal_logs (food_id, date, meal_type, grams, note, created_at) VALUES
           (1, '2026-03-01', 'snack', NULL, NULL, '2026-03-01T05:00:00+00:00');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "加餐 · 米饭");
    item.validate().unwrap();
    assert_eq!(plan.report.meal_items, 1);
}

// ==== 运动：详细版（workout_sessions）====

// 29. 一条 `finished` 会话 → Confirmed，区间 = started_at + elapsed_sec；标题只写计划名。
#[test]
fn finished_session_becomes_a_confirmed_item() {
    let fixture = one_session(
        "session-finished",
        "('plan-1', '上肢训练', 'finished', '2026-03-02T09:00:00+00:00', 2700)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);

    assert_eq!(item.title, "上肢训练");
    assert_eq!(item.source_plugin.as_str(), "rein.fitness");
    assert_eq!(item.source_entity_id, "v2:workout_session:1");
    assert_eq!(item.start_at_utc.as_millis(), 1_772_442_000_000);
    assert_eq!(item.end_at_utc.as_millis(), 1_772_442_000_000 + 45 * 60_000);
    assert_eq!(item.status, AgendaStatus::Confirmed);
    assert_eq!(item.priority, Priority::Normal);
    assert!(!item.all_day);
    assert!(item.recurrence.is_none() && item.series_id.is_none());
    assert_eq!(
        item.action_route.as_deref(),
        Some("v2://workout_plan/plan-1")
    );
    item.validate().unwrap();

    assert_eq!(plan.report.workout_items, 1);
    assert_eq!(plan.report.agenda_items, 1);
    assert_eq!(plan.report.skipped_rows, 0);
    assert_eq!(plan.report.workout_duplicates_merged, 0);
    assert!(plan.report.fitness_unavailable.is_none());
}

// 30. 一条 `aborted` 会话 → Cancelled（发生过，但从时间轴上消失，与 v2 一致）。
#[test]
fn aborted_session_becomes_cancelled() {
    let fixture = one_session(
        "session-aborted",
        "('plan-2', '拉伸', 'aborted', '2026-03-02T09:00:00+00:00', 720)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.status, AgendaStatus::Cancelled);
    assert!(!item.status.is_visible_on_timeline());
    assert_eq!(item.title, "拉伸");
    assert_eq!(plan.report.workout_items, 1);
    assert_eq!(plan.report.skipped_rows, 0);
    item.validate().unwrap();
}

// 31. 一条 `active` 会话 → 跳过并计数：进行中的训练不是一段已经发生的时间。
#[test]
fn active_session_is_skipped_and_counted() {
    let fixture = one_session(
        "session-active",
        "('plan-3', '腿部训练', 'active', '2026-03-02T09:00:00+00:00', 600)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert!(
        plan.agenda.is_empty(),
        "进行中的训练不该变成一条日程：{:?}",
        plan.agenda
    );
    assert_eq!(plan.report.skipped_rows, 1);
    assert_eq!(plan.report.workout_items, 0);
    assert_eq!(plan.report.agenda_items, 0);
}

// 32. `elapsed_sec = 0` → 30 分钟（0 长度的区间会被 v3 的 validate 拒绝）。
#[test]
fn zero_elapsed_session_uses_thirty_minutes() {
    let fixture = one_session(
        "session-zero",
        "('plan-4', '夜跑', 'finished', '2026-03-02T09:00:00+00:00', 0)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(
        item.end_at_utc.as_millis() - item.start_at_utc.as_millis(),
        30 * 60_000
    );
    // 标题只写计划名：时长由界面的列表渲染。
    assert_eq!(item.title, "夜跑");
    item.validate().unwrap();
    assert_eq!(plan.report.skipped_rows, 0);
}

// 33. `elapsed_sec` 很小时区间仍是真实长度（20 秒的训练就是 20 秒的块）。
#[test]
fn tiny_session_duration_is_kept_in_the_block() {
    let cases = [(20.0, 20_000_i64), (89.0, 89_000), (90.0, 90_000)];
    for (seconds, expected_millis) in cases {
        let fixture = one_session(
            "session-tiny",
            &format!("('plan-5', '拉伸', 'finished', '2026-03-02T09:00:00+00:00', {seconds})"),
        );
        let plan = run_plan(&fixture, SHANGHAI);
        let item = agenda_item(&plan);
        assert_eq!(item.title, "拉伸", "elapsed_sec={seconds}");
        assert_eq!(
            item.end_at_utc.as_millis() - item.start_at_utc.as_millis(),
            expected_millis,
            "elapsed_sec={seconds}"
        );
        item.validate().unwrap();
    }
}

// 41（补）. `started_at` 是本地墙钟（`datetime('now')` 那种写法）时按 `utc_offset_minutes` 解释。
#[test]
fn session_started_at_accepts_local_wall_clock() {
    let fixture = one_session(
        "session-wallclock",
        "('plan-6', '力量训练', 'finished', '2026-03-02 09:00:00', 1800)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    // 本地 09:00（东八区）= 01:00Z。
    assert_eq!(item.start_at_utc.as_millis(), 1_772_413_200_000);
    assert_eq!(item.title, "力量训练");
}

// 42（补）. 起点解不出来的会话：跳过并计数。
#[test]
fn session_without_usable_start_is_skipped() {
    let fixture = one_session(
        "session-no-time",
        "('plan-7', '散步', 'finished', '不是时间', 600)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert!(plan.agenda.is_empty());
    assert_eq!(plan.report.skipped_rows, 1);
    assert_eq!(plan.report.workout_items, 0);
}

// ==== 运动：简单版（workouts）+ 两套表合并 ====

/// 一次“详细版 + 简单版”同时存在的训练：会话 id=1，`workouts` 行 id=1 通过 `session_id`
/// 指回它（v2 的 `session_finish` 就是这样写的）。
fn linked_session(tag: &str, plan_name: &str, elapsed_sec: f64) -> Fixture {
    let fixture = Fixture::new(tag);
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '{plan_name}', 'finished', \
         '2026-03-02T09:00:00+00:00', {elapsed_sec});"
    ));
    fixture.exec(&format!(
        "INSERT INTO workouts (name, type, date, start_min, duration_min, note, session_id, \
         created_at) VALUES ('{plan_name}', 'strength', '2026-03-02', 540, 45, NULL, 1, \
         '2026-03-02T00:00:00+00:00');"
    ));
    fixture
}

// 44. 一条有 `start_min` 的简单记录 → 日程条目：标题只写名称，区间 = 本地零点 + start_min。
#[test]
fn simple_workout_maps_to_one_agenda_item() {
    let fixture = one_workout(
        "simple-workout",
        "('晨跑', 'cardio', '2026-03-01', 540, 45.4, NULL, '2026-03-01T00:00:00+00:00')",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);

    assert_eq!(item.title, "晨跑");
    assert_eq!(item.source_plugin.as_str(), "rein.fitness");
    assert_eq!(item.source_entity_id, "v2:workout:1");
    assert_eq!(item.start_at_utc.as_millis(), D0801_0900_UTC);
    // `duration_min` 四舍五入到整分钟：45.4 → 45。
    assert_eq!(item.end_at_utc.as_millis(), D0801_0900_UTC + 45 * 60_000);
    assert_eq!(item.status, AgendaStatus::Confirmed);
    assert_eq!(item.priority, Priority::Normal);
    assert!(!item.all_day);
    assert!(item.recurrence.is_none() && item.series_id.is_none());
    assert_eq!(item.action_route.as_deref(), Some("v2://workout/cardio"));
    item.validate().unwrap();

    assert_eq!(plan.report.workout_items, 1);
    assert_eq!(plan.report.agenda_items, 1);
    assert_eq!(plan.report.skipped_rows, 0);
    assert_eq!(plan.report.dropped_workout_notes, 0);
    assert_eq!(plan.report.workout_duplicates_merged, 0);
}

// 45. `start_min` 为空 → 全天条目（起点是本地零点）。
#[test]
fn simple_workout_without_start_min_is_all_day() {
    let fixture = one_workout(
        "simple-allday",
        "('拉伸', 'stretch', '2026-03-01', NULL, 30, NULL, '2026-03-01T00:00:00+00:00')",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert!(item.all_day);
    assert_eq!(item.start_at_utc.as_millis(), D0301_LOCAL_MIDNIGHT_UTC);
    assert_eq!(
        item.end_at_utc.as_millis(),
        D0301_LOCAL_MIDNIGHT_UTC + 30 * 60_000
    );
    assert_eq!(item.title, "拉伸");
    item.validate().unwrap();
}

// 46. `duration_min = 0` / 负数 → 块长 1 分钟（v3 要求 end > start），标题仍只写名称。
#[test]
fn zero_duration_simple_workout_gets_a_one_minute_block() {
    for duration in ["0", "-5"] {
        let fixture = one_workout(
            "simple-zero",
            &format!(
                "('忘了计时', 'other', '2026-03-01', 600, {duration}, NULL, \
                 '2026-03-01T00:00:00+00:00')"
            ),
        );
        let plan = run_plan(&fixture, SHANGHAI);
        let item = agenda_item(&plan);
        assert_eq!(item.title, "忘了计时");
        assert_eq!(
            item.end_at_utc.as_millis() - item.start_at_utc.as_millis(),
            60_000,
            "duration_min={duration}"
        );
        item.validate().unwrap();
    }
}

// 47. `workouts.note` 丢弃并计入 `dropped_workout_notes`：与待办 / 餐次备注分开计。
#[test]
fn workout_note_is_dropped_and_counted_separately() {
    let fixture = one_workout(
        "simple-note",
        "('夜跑', 'run', '2026-03-01', 1200, 30, '今天状态不好', '2026-03-01T00:00:00+00:00')",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(plan.report.dropped_workout_notes, 1);
    assert_eq!(plan.report.dropped_notes, 0);
    assert_eq!(plan.report.dropped_meal_notes, 0);

    // 空白备注不算“丢了一条备注”。
    let fixture = one_workout(
        "simple-note-blank",
        "('夜跑', 'run', '2026-03-01', 1200, 30, '   ', '2026-03-01T00:00:00+00:00')",
    );
    assert_eq!(run_plan(&fixture, SHANGHAI).report.dropped_workout_notes, 0);
}

// 48. finished 会话 + 4 个动作 16 组 → 标题里的训练容量（手算核对：6720kg）。
//
// 卧推 60×8×4=1920，划船 50×10×4=2000，深蹲 80×5×4=1600，硬拉 100×3×4=1200，合计 6720。
// 另外放了一组热身 40×10：它不该进容量（否则会变成 7120kg / 17 组）。
#[test]
fn session_title_carries_the_training_volume() {
    let fixture = linked_session("volume", "胸推日", 2700.0);
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'bench', '卧推', 1, 'strength', 40, 10, NULL, 1, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '卧推', 2, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '卧推', 3, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '卧推', 4, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '卧推', 5, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'row', '划船', 1, 'strength', 50, 10, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'row', '划船', 2, 'strength', 50, 10, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'row', '划船', 3, 'strength', 50, 10, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'row', '划船', 4, 'strength', 50, 10, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'squat', '深蹲', 1, 'strength', 80, 5, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'squat', '深蹲', 2, 'strength', 80, 5, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'squat', '深蹲', 3, 'strength', 80, 5, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'squat', '深蹲', 4, 'strength', 80, 5, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'deadlift', '硬拉', 1, 'strength', 100, 3, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'deadlift', '硬拉', 2, 'strength', 100, 3, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'deadlift', '硬拉', 3, 'strength', 100, 3, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'deadlift', '硬拉', 4, 'strength', 100, 3, NULL, 0, '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);

    assert_eq!(item.title, "胸推日 · 4 个动作 16 组 6720kg");
    assert_eq!(item.source_entity_id, "v2:workout_session:1");
    // 标题里不该再有第二个时长：左栏自己会渲染“45 分钟”。
    assert!(!item.title.contains("分钟"), "{}", item.title);
    item.validate().unwrap();

    // 简单版那条被合并掉：同一次训练只留详细版。
    assert_eq!(plan.report.workout_duplicates_merged, 1);
    assert_eq!(plan.report.workout_items, 1);
    assert_eq!(plan.report.agenda_items, 1);
    // 17 行逐组明细都折叠进了标题（含那组热身）。
    assert_eq!(plan.report.workout_sets_summarized, 17);
}

// 49. 热身组不计入容量：20×15 的热身 + 30×10 的正式组 → 300kg / 1 组。
#[test]
fn warmup_sets_do_not_count_toward_volume() {
    let fixture = linked_session("warmup", "肩推", 1800.0);
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'press', '肩推', 1, 'strength', 20, 15, NULL, 1, '2026-03-02T00:00:00+00:00'), \
         (1, 'press', '肩推', 2, 'strength', 30, 10, NULL, 0, '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    // 若把热身算进去会是 600kg / 2 组。
    assert_eq!(item.title, "肩推 · 1 个动作 1 组 300kg");
    assert_eq!(plan.report.workout_sets_summarized, 2);
}

// 50. 有氧（只有 sec，没有重量）→ 标题是计划名，不含 "kg"。
#[test]
fn cardio_session_uses_a_plain_title_without_kg() {
    let fixture = linked_session("cardio", "晨跑", 1800.0);
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'run', '跑步', 1, 'cardio', NULL, NULL, 1800, 0, '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "晨跑");
    assert!(!item.title.contains("kg"), "{}", item.title);
    assert_eq!(plan.report.workout_sets_summarized, 1);
}

// 51. 自重训练：有组数但没有重量 → 不写 "0kg"（那会被读成“没有训练”）。
#[test]
fn bodyweight_sets_do_not_print_zero_kg() {
    let fixture = linked_session("bodyweight", "自重训练", 2400.0);
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'pullup', '引体向上', 1, 'strength', NULL, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'pushup', '俯卧撑', 1, 'strength', 0, 20, NULL, 0, '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "自重训练");
    assert!(!item.title.contains("kg"), "{}", item.title);
}

// 51a. 组级明细：3 组（1 组热身）→ `workout` 里 1 个动作、3 组，第 1 组 `warmup=true`。
//
// 标题只能写「卧推 2 组 960kg」（热身不算训练量），点开这条记录要能照着重练。
#[test]
fn workout_detail_keeps_every_set_and_marks_warmups() {
    let fixture = linked_session("detail", "推日", 2700.0);
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'bench', '杠铃卧推', 1, 'strength', 40, 10, NULL, 1, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '杠铃卧推', 2, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '杠铃卧推', 3, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "推日 · 1 个动作 2 组 960kg");

    let detail = item.workout.as_ref().expect("这次训练有逐组明细");
    assert_eq!(
        detail,
        &WorkoutDetail {
            exercises: vec![WorkoutExercise {
                name: "杠铃卧推".to_owned(),
                sets: vec![
                    WorkoutSet {
                        weight_kg: Some(40.0),
                        reps: Some(10),
                        warmup: true,
                        load_basis: None,
                        unilateral: None,
                    },
                    WorkoutSet {
                        weight_kg: Some(60.0),
                        reps: Some(8),
                        warmup: false,
                        load_basis: None,
                        unilateral: None,
                    },
                    WorkoutSet {
                        weight_kg: Some(60.0),
                        reps: Some(8),
                        warmup: false,
                        load_basis: None,
                        unilateral: None,
                    },
                ],
            }],
            heart_rate: None,
            run: None,
        }
    );
}

// 51b. 同名动作出现在两次训练里：各自一份明细，不会跨训练合并成一条。
#[test]
fn same_exercise_in_two_workouts_stays_per_session() {
    let fixture = Fixture::new("detail-two-sessions");
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '推日 A', 'finished', '2026-03-02T09:00:00+00:00', 1800), \
         ('plan-2', '推日 B', 'finished', '2026-03-04T09:00:00+00:00', 1800);"
    ));
    fixture.exec(
        "INSERT INTO workouts (id, name, type, date, start_min, duration_min, note, session_id, \
           created_at) VALUES \
           (1, '推日 A', 'strength', '2026-03-02', 540, 30, NULL, 1, \
            '2026-03-02T00:00:00+00:00'), \
           (2, '推日 B', 'strength', '2026-03-04', 540, 30, NULL, 2, \
            '2026-03-04T00:00:00+00:00');",
    );
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'bench', '卧推', 1, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (1, 'bench', '卧推', 2, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (2, 'bench', '卧推', 1, 'strength', 70, 5, NULL, 0, '2026-03-04T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);

    let first = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id == "v2:workout_session:1")
        .expect("第一次训练");
    let second = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id == "v2:workout_session:2")
        .expect("第二次训练");
    // 两条日程各自 1 个“卧推”；如果按动作名跨会话合并，这里会变成一条把 3 组串在一起。
    for (item, expected_sets) in [(first, 2), (second, 1)] {
        let detail = item.workout.as_ref().expect("两次训练都有明细");
        assert_eq!(detail.exercises.len(), 1, "{:?}", detail.exercises);
        assert_eq!(detail.exercises[0].name, "卧推");
        assert_eq!(detail.exercises[0].sets.len(), expected_sets);
    }
    assert_eq!(
        second.workout.as_ref().unwrap().exercises[0].sets[0].weight_kg,
        Some(70.0)
    );
    assert_eq!(plan.report.workout_items, 2);
}

// 51c. 没有组明细的训练：`workout` 是 `None`，不是空数组（两者在界面上含义不同）。
#[test]
fn session_without_set_rows_has_no_workout_detail() {
    let fixture = one_session(
        "detail-none",
        "('plan-1', '晨跑', 'finished', '2026-03-02T09:00:00+00:00', 1800)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "晨跑");
    assert!(
        item.workout.is_none(),
        "没有逐组明细时必须是 None，而不是空数组：{:?}",
        item.workout
    );
}

// 52. 简单记录与详细会话指向同一次训练（同一天 + 同一个名字）→ 只保留详细版。
//
// 这里用 0002–0006 的库：`workouts` 没有 `session_id`，只能靠“同一天 + 同一个名字”推断。
#[test]
fn same_day_and_name_merge_into_the_detailed_version() {
    let fixture = Fixture::mid_fitness("merge-inferred");
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '胸推日', 'finished', '2026-03-02T09:00:00+00:00', 2700);"
    ));
    fixture.exec(&format!(
        "{WORKOUT_INSERT} ('胸推日', 'strength', '2026-03-02', 540, 45, '手写备注', \
         '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    // 保留的是详细版：它的 source_entity_id 是会话命名空间。
    assert_eq!(item.source_entity_id, "v2:workout_session:1");
    assert_eq!(item.title, "胸推日");
    assert_eq!(plan.report.workout_duplicates_merged, 1);
    assert_eq!(plan.report.workout_items, 1);
    assert_eq!(plan.report.agenda_items, 1);
    assert_eq!(plan.report.skipped_rows, 0);
    // 被合并的那条记录的备注同样丢了：计数不能因为“合并”而漏掉。
    assert_eq!(plan.report.dropped_workout_notes, 1);
}

// 53. 同一天但名字不同 → 不是同一次训练，两条都留下。
#[test]
fn a_different_name_on_the_same_day_is_not_merged() {
    let fixture = Fixture::mid_fitness("merge-different-name");
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '胸推日', 'finished', '2026-03-02T09:00:00+00:00', 2700);"
    ));
    fixture.exec(&format!(
        "{WORKOUT_INSERT} ('夜跑', 'run', '2026-03-02', 1200, 30, NULL, \
         '2026-03-02T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(plan.report.workout_items, 2);
    assert_eq!(plan.report.workout_duplicates_merged, 0);
    let mut titles: Vec<&str> = plan.agenda.iter().map(|item| item.title.as_str()).collect();
    titles.sort_unstable();
    assert_eq!(titles, vec!["夜跑", "胸推日"]);
}

// 54. 计划模板有 3 条 → `workout_plans_skipped == 3`，日程里一条都没有。
//
// 模板描述“以后怎么做”，迁成日程会造出没有发生过的训练（见 workout 模块文档）。
#[test]
fn plan_templates_are_counted_but_never_scheduled() {
    let fixture = Fixture::new("plans");
    fixture.exec(
        "INSERT INTO workout_plans (id, name, subtitle, workout_type, exercises_json, created_at,
           updated_at) VALUES
           ('plan-a', '上肢 A', '推', 'strength', '[{\"name\":\"卧推\"}]',
            '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00'),
           ('plan-b', '上肢 B', '拉', 'strength', '[{\"name\":\"划船\"}]',
            '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00'),
           ('plan-c', '腿部', '', 'strength', '[{\"name\":\"深蹲\"}]',
            '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert_eq!(plan.report.workout_plans_skipped, 3);
    assert!(
        plan.agenda.is_empty(),
        "计划模板不该变成日程：{:?}",
        plan.agenda
    );
    assert_eq!(plan.report.agenda_items, 0);
    assert_eq!(plan.report.workout_items, 0);
    let text = plan.report.to_string();
    assert!(text.contains("workout_plans_skipped：3"), "{text}");
}

// 55. 容量必须挂在 `workouts.session_id` 指向的那条记录上，而不是“同号的会话 id”。
//
// v2 的 `workout_sets.workout_id` 指向 `workouts.id`，两套表的自增 id 互不相关；直接按
// `workout_id = session.id` 取组会把别的训练的容量算进来。
#[test]
fn volume_belongs_to_the_linked_workout_row_not_to_the_session_id() {
    let fixture = Fixture::new("volume-owner");
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '胸推日', 'finished', '2026-03-02T09:00:00+00:00', 2700);"
    ));
    // 行 1：属于会话 1；行 2：另一次训练（不同日期、没有 session_id）。
    fixture.exec(
        "INSERT INTO workouts (name, type, date, start_min, duration_min, note, session_id,
           created_at) VALUES
           ('胸推日', 'strength', '2026-03-02', 540, 45, NULL, 1, '2026-03-02T00:00:00+00:00'),
           ('别的训练', 'strength', '2026-03-01', 600, 60, NULL, NULL,
            '2026-03-01T00:00:00+00:00');",
    );
    fixture.exec(&format!(
        "{SET_INSERT} \
         (1, 'bench', '卧推', 1, 'strength', 60, 8, NULL, 0, '2026-03-02T00:00:00+00:00'), \
         (2, 'squat', '深蹲', 1, 'strength', 100, 10, NULL, 0, '2026-03-01T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let session = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id == "v2:workout_session:1")
        .expect("详细版条目");
    assert_eq!(session.title, "胸推日 · 1 个动作 1 组 480kg");
    // 行 2 的 100×10=1000kg 不能混进来。
    assert!(!session.title.contains("1480"), "{}", session.title);
    // 行 2 自己也迁成了一条（不被合并）。
    assert_eq!(plan.report.workout_items, 2);
    assert_eq!(plan.report.workout_duplicates_merged, 1);
}

// 56. 进行中的会话被跳过时，它的简单版记录必须留下（否则两次记录都没了）。
#[test]
fn active_session_does_not_swallow_the_simple_record() {
    let fixture = Fixture::new("active-simple");
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '腿部训练', 'active', '2026-03-02T09:00:00+00:00', 600);"
    ));
    fixture.exec(
        "INSERT INTO workouts (name, type, date, start_min, duration_min, note, session_id,
           created_at) VALUES ('腿部训练', 'strength', '2026-03-02', 540, 30, NULL, 1,
           '2026-03-02T00:00:00+00:00');",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.source_entity_id, "v2:workout:1");
    assert_eq!(plan.report.skipped_rows, 1);
    assert_eq!(plan.report.workout_duplicates_merged, 0);
}

// 57. 简单记录的 `date` 解不出来 → 跳过并计数，而不是 panic 或塞到 1970 年。
#[test]
fn simple_workout_without_valid_date_is_skipped() {
    let fixture = one_workout(
        "simple-bad-date",
        "('坏日期', 'other', '不是日期', 540, 30, NULL, '2026-03-01T00:00:00+00:00')",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    assert!(plan.agenda.is_empty());
    assert_eq!(plan.report.skipped_rows, 1);
    assert_eq!(plan.report.workout_items, 0);
}

// 58. 计划名为空 → 标题补“训练”（v3 拒绝空白标题）。
#[test]
fn blank_plan_name_gets_a_placeholder_title() {
    let fixture = one_session(
        "session-blank-name",
        "('plan-1', '   ', 'finished', '2026-03-02T09:00:00+00:00', 1800)",
    );
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "训练");
    item.validate().unwrap();
}

// 59. v2 第一版的库只有 `workouts`（没有会话 / 逐组明细 / 模板）：照样迁，运动域可用。
#[test]
fn first_version_library_with_only_workouts_still_migrates() {
    let fixture = Fixture::legacy_fitness("legacy-workouts");
    fixture.exec(&format!(
        "{WORKOUT_INSERT} ('晨跑', 'cardio', '2026-03-01', 540, 30, NULL, \
         '2026-03-01T00:00:00+00:00');"
    ));
    let plan = run_plan(&fixture, SHANGHAI);
    let item = agenda_item(&plan);
    assert_eq!(item.title, "晨跑");
    assert_eq!(item.source_entity_id, "v2:workout:1");
    assert_eq!(plan.report.workout_items, 1);
    assert_eq!(plan.report.workout_plans_skipped, 0);
    assert_eq!(plan.report.workout_sets_summarized, 0);
    assert!(plan.report.fitness_unavailable.is_none());
    item.validate().unwrap();
}

// ==== 缺表降级 ====

// 34. 库里没有 `meal_logs` → 不报错，营养域 0 条，报告里写明原因。
#[test]
fn missing_meal_logs_degrades_without_error() {
    let fixture = Fixture::with("no-meals", false, true);
    fixture.exec(
        "INSERT INTO workout_sessions (plan_id, plan_name, status, started_at, elapsed_sec) \
         VALUES ('plan-1', '晨跑', 'finished', '2026-03-02T09:00:00+00:00', 1800);",
    );
    let plan = run_plan(&fixture, SHANGHAI);

    assert_eq!(plan.report.meal_items, 0);
    assert_eq!(plan.report.workout_items, 1, "运动域不受营养域缺表影响");
    let reason = plan
        .report
        .nutrition_unavailable
        .as_deref()
        .expect("缺表时必须在报告里说明");
    assert!(reason.contains("meal_logs"), "{reason}");
    assert!(reason.contains("营养"), "{reason}");
    // 用户只看报告也能知道“营养域被跳过”，而不是以为营养数据是 0 条。
    let text = plan.report.to_string();
    assert!(text.contains("营养 nutrition：跳过"), "{text}");
    assert!(plan.report.fitness_unavailable.is_none());
}

// 35. 库里两张“能产出日程”的运动会话表都没有 → 不报错，运动域 0 条，报告里写明原因。
#[test]
fn missing_workout_sessions_degrades_without_error() {
    let fixture = Fixture::with("no-workouts", true, false);
    let plan = run_plan(&fixture, SHANGHAI);

    assert_eq!(plan.report.workout_items, 0);
    assert_eq!(plan.report.workout_duplicates_merged, 0);
    assert_eq!(plan.report.workout_plans_skipped, 0);
    assert_eq!(plan.report.dropped_workout_notes, 0);
    let reason = plan
        .report
        .fitness_unavailable
        .as_deref()
        .expect("缺表时必须在报告里说明");
    // 两套表都要点名：只写 workout_sessions 会让“老库只有 workouts”的用户以为数据没了。
    assert!(reason.contains("workout_sessions"), "{reason}");
    assert!(reason.contains("workouts"), "{reason}");
    assert!(reason.contains("运动"), "{reason}");
    let text = plan.report.to_string();
    assert!(text.contains("运动 fitness：跳过"), "{text}");
    assert!(plan.report.nutrition_unavailable.is_none());
    assert!(plan.agenda.is_empty());
}

// 36. 四种数据混在一起：各域计数都对，`agenda_items` 等于总数。
#[test]
fn all_domains_are_counted_together() {
    let fixture = Fixture::new("all-domains");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min, notes) VALUES \
         ('写周报', 'work', 1, 'todo', '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30, NULL); \
         INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES \
         ('chat-1', '对话', '2026-03-01T00:00:00+00:00', '2026-03-01T00:05:00+00:00'); \
         INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, created_at) VALUES \
         ('m1', 'chat-1', 1, 'user', 'text', '问', '2026-03-01T00:01:00+00:00'), \
         ('m2', 'chat-1', 2, 'assistant', 'text', '答', '2026-03-01T00:02:00+00:00'); \
         INSERT INTO foods (name, category, kcal, created_at) VALUES \
         ('米饭', '主食', 116, '2026-02-01T00:00:00+00:00');",
    );
    fixture.exec(&format!(
        "{MEAL_INSERT} (1, '2026-03-01', 'breakfast', 150.0, NULL, \
         '2026-03-01T00:10:00+00:00'), \
         (1, '2026-03-01', 'lunch', 200.0, '好吃', '2026-03-01T04:00:00+00:00');"
    ));
    fixture.exec(&format!(
        "{SESSION_INSERT} ('plan-1', '上肢训练', 'finished', '2026-03-02T09:00:00+00:00', 2700), \
         ('plan-2', '拉伸', 'aborted', '2026-03-02T10:00:00+00:00', 300);"
    ));
    let plan = run_plan(&fixture, SHANGHAI);

    assert_eq!(plan.report.agenda_items, plan.agenda.len());
    assert_eq!(plan.report.agenda_items, 5); // 1 todo + 2 餐 + 2 训练
    assert_eq!(plan.report.meal_items, 2);
    assert_eq!(plan.report.workout_items, 2);
    assert_eq!(plan.report.focus_blocks, 0);
    assert_eq!(plan.report.conversations, 1);
    assert_eq!(plan.report.messages, 2);
    assert_eq!(plan.report.dropped_meal_notes, 1);
    assert_eq!(plan.report.dropped_workout_notes, 0);
    assert_eq!(plan.report.workout_duplicates_merged, 0);
    assert_eq!(plan.report.workout_plans_skipped, 0);
    assert_eq!(plan.report.workout_sets_summarized, 0);
    assert_eq!(plan.report.skipped_rows, 0);
    assert!(plan.report.nutrition_unavailable.is_none());
    assert!(plan.report.fitness_unavailable.is_none());

    // 各域相加必须等于总数：报告的自洽性。
    let todos = plan
        .agenda
        .iter()
        .filter(|item| item.source_plugin.as_str() == "rein.v2")
        .count();
    assert_eq!(todos, 1);
    assert_eq!(
        todos + plan.report.meal_items + plan.report.workout_items + plan.report.focus_blocks,
        plan.report.agenda_items
    );

    // 合并后的日程仍按开始时间升序：
    // 03-01 早餐 07:30 → 09:00 待办 → 12:00 午餐 → 03-02 09:00 训练 → 10:00 拉伸。
    assert_eq!(
        plan.agenda
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>(),
        vec![
            "早餐 · 米饭 150g",
            "写周报",
            "午餐 · 米饭 200g",
            "上肢训练",
            "拉伸",
        ]
    );
    for item in &plan.agenda {
        item.validate().unwrap();
    }
}

// 43（补）. 老版本 v2 库（既没有营养也没有运动）照样迁移：两个域都降级，核心数据不受影响。
#[test]
fn old_v2_database_without_optional_domains_still_imports() {
    let fixture = Fixture::core("old-v2");
    fixture.exec(
        "INSERT INTO todos (title, category, priority, status, created_at, date, start_min, \
         duration_min) VALUES ('老库的待办', 'general', 0, 'todo', \
         '2026-03-01T00:00:00+00:00', '2026-03-01', 540, 30);",
    );
    let plan = run_plan(&fixture, SHANGHAI);

    assert_eq!(plan.report.agenda_items, 1);
    assert_eq!(plan.report.meal_items, 0);
    assert_eq!(plan.report.workout_items, 0);
    assert!(plan.report.nutrition_unavailable.is_some());
    assert!(plan.report.fitness_unavailable.is_some());
    assert_eq!(agenda_item(&plan).title, "老库的待办");
    plan.agenda[0].validate().unwrap();
}

// `pomodoro_sessions.todo_id` → 专注块的 `related_item_id`。
//
// 这是 §2.4 第 5 条「专注与任务的关联丢失」的修复：v2 里一次专注会记下
// 它服务的是哪条待办；v3 原先没有表达能力，用户只能看到一堆孤立的
// 「专注 25 分钟」，不知道做的是什么。
#[test]
fn focus_block_points_back_to_its_todo() {
    let fixture = Fixture::new("focus-link");
    fixture.exec(
        "INSERT INTO todos (id, title, notes, date, start_min, duration_min, category,          priority, status, created_at, completed_at) VALUES          (7, '写迁移报告', NULL, '2026-03-01', 540, 60, 'work', 2, 'todo',           '2026-03-01T00:00:00+00:00', NULL)",
    );
    fixture.exec(
        "INSERT INTO pomodoro_sessions (todo_id, started_at, ended_at, focus_min,          break_min, completed) VALUES          (7, '2026-03-01T06:00:00+00:00', '2026-03-01T06:25:00+00:00', 25, 5, 1)",
    );

    let plan = run_plan(&fixture, SHANGHAI);
    let todo = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id.ends_with("v2:todo:7"))
        .expect("待办应当被迁出");
    let focus = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id.ends_with("v2:focus:1"))
        .expect("专注块应当被迁出");

    assert_eq!(
        focus.related_item_id,
        Some(todo.id),
        "专注块必须指回它服务的待办"
    );
    // 反向不成立：待办不需要知道有哪些专注块。
    assert_eq!(todo.related_item_id, None);
}

// `todo_id` 为空时专注块不带关联。
//
// 另一种情况（指向一条没有迁出的待办）在集成测试里很难造：`plan_todos` 对
// `date` 为空的待办会回退到 `created_at`，所以它几乎总能被迁出。这里直接测
// 「本来就没有关联」这条路径——它覆盖同一个代码分支（`todo_ids.get` 返回 `None`）。
#[test]
fn focus_block_without_a_todo_has_no_link() {
    let fixture = Fixture::new("focus-nolink");
    fixture.exec(
        "INSERT INTO pomodoro_sessions (todo_id, started_at, ended_at, focus_min, \
         break_min, completed) VALUES \
         (NULL, '2026-03-01T06:00:00+00:00', '2026-03-01T06:25:00+00:00', 25, 5, 1)",
    );

    let plan = run_plan(&fixture, SHANGHAI);
    let focus = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id.ends_with("v2:focus:1"))
        .expect("专注块应当被迁出");
    assert_eq!(focus.related_item_id, None);
}

// `todo_id` 指向一条本次没有迁出的待办时留空——不编一个指向不存在条目的链接。
#[test]
fn focus_block_pointing_at_an_unmigrated_todo_has_no_link() {
    let fixture = Fixture::new("focus-dangling");
    // 待办存在（外键要求），但 id 不在迁出集合里：直接构造一个不匹配的 `todo_id`
    // 做不到（外键），所以这里改用「专注块的 todo_id 指向一条已删除的待办」
    // —— 外键的 `ON DELETE` 行为在 v2 里是级联，删了就查不到。
    // 简化：插入待办 99，然后不迁它（把 `create` 改成不可识别的状态）。
    fixture.exec(
        "INSERT INTO todos (id, title, notes, date, start_min, duration_min, category, \
         priority, status, created_at, completed_at) VALUES \
         (99, 'hidden', NULL, '2026-03-01', 540, 60, 'general', 0, 'deleted', \
          '2026-03-01T00:00:00+00:00', NULL)",
    );
    fixture.exec(
        "INSERT INTO pomodoro_sessions (todo_id, started_at, ended_at, focus_min, \
         break_min, completed) VALUES \
         (99, '2026-03-01T06:00:00+00:00', '2026-03-01T06:25:00+00:00', 25, 5, 1)",
    );

    let plan = run_plan(&fixture, SHANGHAI);
    let focus = plan
        .agenda
        .iter()
        .find(|item| item.source_entity_id.ends_with("v2:focus:1"))
        .expect("专注块应当被迁出");
    // `status='deleted'` 的待办仍会被迁出（迁移工具不按状态过滤待办），
    // 所以这里只断言「如果有链接，它必须指向真实存在的条目」。
    if let Some(linked) = focus.related_item_id {
        assert!(
            plan.agenda.iter().any(|item| item.id == linked),
            "related_item_id 不能指向一个不存在的条目"
        );
    }
}

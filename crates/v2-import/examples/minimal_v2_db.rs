//! 最小 v2 库的端到端演练：建库 → 规划 → 打印报告。
//!
//! 运行：
//!
//! ```text
//! cargo run -p rein-v2-import --example minimal_v2_db
//! ```
//!
//! 它在系统临时目录里建一个**最小 v2 schema** 的 SQLite 库（2 条待办、1 个会话 2 条消息、
//! 1 条番茄钟、3 餐、运动域四张表：3 条会话 + 3 条简单记录 + 17 行逐组明细 + 2 个计划模板），
//! 跑一遍 [`plan_import`]，打印 [`ImportReport`] 的全部字段与产出的条目，最后把临时库删掉。
//! 不需要、也不会碰用户真实的 338 MB v2 库。
//!
//! 运动域刻意做成**两套表并存**的样子（真实 v2 就是这样）：跟着课程完成的训练会在
//! `workout_sessions` 与 `workouts` 里各留一条，`workout_sets` 挂在 `workouts.id` 上；
//! 演练数据里两条被合并（`workout_duplicates_merged = 2`）、一条 `active` 被跳过。

use std::error::Error;
use std::path::{Path, PathBuf};

use rein_domain::ids::AccountId;
use rein_v2_import::{ImportOptions, plan_import};
use rusqlite::Connection;

/// v2 的真实 DDL（从 `src-tauri/src/db.rs` 抄来，保留本工具读取的列）。
///
/// 营养（`foods` / `meal_logs`）与运动（`workouts` / `workout_sessions` / `workout_sets` /
/// `workout_plans`）是 v2 后期的功能：真实的老库可能没有这些表，那时 `plan_import` 会跳过
/// 对应域并在报告里说明——本演练建的是完整库。
const SCHEMA: &str = r#"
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

/// 演练数据：刻意覆盖全部语义损失与若干边界。
///
/// - 待办：一条带备注（`dropped_notes`）、一条 `done`（`done_as_cancelled`）且是全天条目；
/// - 消息：一条纯图片（`dropped_attachments`）；
/// - 餐次：一条带备注（`dropped_meal_notes`）、一条克重带小数（四舍五入）；
/// - 运动：一条 `finished` + 一条 `aborted` + 一条 `active`（**跳过**并计入 `skipped_rows`）；
///   `workouts` 里两条与它们同一次训练（**合并**并计入 `workout_duplicates_merged`）、
///   一条只有简单版（全天条目），`workout_sets` 17 行压成“4 个动作 16 组 6720kg”；
///   两个计划模板（**不迁**，计入 `workout_plans_skipped`）。
const ROWS: &str = r#"
INSERT INTO todos (title, notes, date, start_min, duration_min, category, priority, status,
                   created_at) VALUES
  ('写迁移报告', '别忘记附上测试输出', '2026-03-01', 540, 45, 'work', 2, 'todo',
   '2026-02-28T23:30:00.123456789+00:00'),
  ('读完《迁移之后》', NULL, '2026-03-02', NULL, NULL, 'study', 9, 'done',
   '2026-03-01T09:00:00+00:00');

INSERT INTO ai_chats (id, title, created_at, updated_at) VALUES
  ('chat-001', '迁移演练', '2026-03-01T10:00:00+00:00', '2026-03-01T10:05:00+00:00');

INSERT INTO ai_chat_messages (id, chat_id, seq, role, kind, text, image_base64, mime, created_at)
VALUES
  ('msg-001', 'chat-001', 1, 'user', 'image', NULL, 'iVBORw0KGgoAAAANSUhEUg==',
   'image/png', '2026-03-01T10:00:30+00:00'),
  ('msg-002', 'chat-001', 2, 'assistant', 'text', '图片里是一张日程表。', NULL, NULL,
   '2026-03-01T10:05:00+00:00');

INSERT INTO pomodoro_sessions (todo_id, started_at, ended_at, focus_min, break_min, completed)
VALUES (1, '2026-03-01T14:00:00+00:00', '2026-03-01T14:25:00+00:00', 25.0, 5.0, 1);

INSERT INTO foods (name, category, kcal, protein, carb, fat, vitamin_c_mg, created_at) VALUES
  ('米饭', '主食', 116, 2.6, 25.9, 0.3, 0, '2026-02-01T00:00:00+00:00'),
  ('鸡胸肉', '蛋白', 165, 31, 0, 3.6, 0, '2026-02-01T00:00:00+00:00');

INSERT INTO meal_logs (food_id, date, meal_type, grams, note, created_at) VALUES
  (1, '2026-03-01', 'breakfast', 150, '今天起晚了，匆匆吃的', '2026-03-01T00:00:30+00:00'),
  (2, '2026-03-01', 'lunch', 200, NULL, '2026-03-01T04:05:00+00:00'),
  (1, '2026-03-02', 'dinner', 180.4, NULL, '2026-03-02T10:30:00+00:00');

INSERT INTO workout_sessions (plan_id, plan_name, status, started_at, elapsed_sec) VALUES
  ('plan-upper-a', '上肢训练 A', 'finished', '2026-03-01T01:00:00+00:00', 2720),
  ('plan-stretch', '拉伸放松', 'aborted', '2026-03-02T12:00:00+00:00', 420),
  ('plan-legs', '腿部训练', 'active', '2026-03-02T13:00:00+00:00', 600);

INSERT INTO workouts (name, type, date, start_min, duration_min, note, session_id, created_at)
VALUES
  ('上肢训练 A', 'strength', '2026-03-01', 540, 45.3, '最后一组没做完', 1,
   '2026-03-01T01:45:00+00:00'),
  ('拉伸放松', 'stretch', '2026-03-02', 720, 7, NULL, 2, '2026-03-02T12:07:00+00:00'),
  ('晚饭后散步', 'walk', '2026-03-02', NULL, 30, NULL, NULL, '2026-03-02T12:30:00+00:00');

INSERT INTO workout_sets (workout_id, exercise_key, exercise_name, set_no, kind, weight_kg, reps,
                          sec, warmup, created_at) VALUES
  (1, 'bench', '卧推', 1, 'strength', 40, 10, NULL, 1, '2026-03-01T01:45:00+00:00'),
  (1, 'bench', '卧推', 2, 'strength', 60, 8, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'bench', '卧推', 3, 'strength', 60, 8, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'bench', '卧推', 4, 'strength', 60, 8, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'bench', '卧推', 5, 'strength', 60, 8, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'row', '划船', 1, 'strength', 50, 10, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'row', '划船', 2, 'strength', 50, 10, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'row', '划船', 3, 'strength', 50, 10, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'row', '划船', 4, 'strength', 50, 10, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'squat', '深蹲', 1, 'strength', 80, 5, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'squat', '深蹲', 2, 'strength', 80, 5, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'squat', '深蹲', 3, 'strength', 80, 5, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'squat', '深蹲', 4, 'strength', 80, 5, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'deadlift', '硬拉', 1, 'strength', 100, 3, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'deadlift', '硬拉', 2, 'strength', 100, 3, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'deadlift', '硬拉', 3, 'strength', 100, 3, NULL, 0, '2026-03-01T01:45:00+00:00'),
  (1, 'deadlift', '硬拉', 4, 'strength', 100, 3, NULL, 0, '2026-03-01T01:45:00+00:00');

INSERT INTO workout_plans (id, name, subtitle, workout_type, exercises_json, created_at,
                           updated_at) VALUES
  ('plan-upper-a', '上肢训练 A', '推', 'strength', '[{"name":"卧推"}]',
   '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00'),
  ('plan-legs', '腿部训练', '蹲', 'strength', '[{"name":"深蹲"}]',
   '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');
"#;

fn main() -> Result<(), Box<dyn Error>> {
    let path = std::env::temp_dir().join(format!(
        "rein-v2-import-example-{}.sqlite",
        std::process::id()
    ));
    remove_sqlite_files(&path);

    seed(&path)?;
    println!("fixture：{}", path.display());

    let options = ImportOptions {
        // 东八区：v2 的 `date` / `start_min` 是本地墙钟。
        utc_offset_minutes: 8 * 60,
        account_id: AccountId::parse("acc_0190a5b4-1f2e-7d3c-8a4b-5c6d7e8f9012")?,
        // 规划本身只读；dry_run 在这里只是“这次不落库”的自我说明。
        dry_run: true,
    };
    let plan = plan_import(&path, &options)?;

    println!();
    println!("{}", plan.report);
    println!();

    println!("-- 日程条目 --");
    for item in &plan.agenda {
        println!(
            "{}  {}  [{} / {} / {}]  source={}  route={}",
            item.id,
            item.title,
            item.start_at_utc.as_millis(),
            item.end_at_utc.as_millis(),
            if item.all_day { "all_day" } else { "timed" },
            item.source_entity_id,
            item.action_route.as_deref().unwrap_or("-"),
        );
    }

    println!();
    println!("-- 会话 --");
    for chat in &plan.conversations {
        println!(
            "{}  标题={}  created_at={}  messages={}",
            chat.conversation_id,
            chat.title,
            chat.created_at.as_millis(),
            chat.messages.len()
        );
        for message in &chat.messages {
            println!(
                "  #{} {} {} {:?}",
                message.seq, message.message_id, message.role, message.text
            );
        }
    }

    remove_sqlite_files(&path);

    // 顺手演示“选错库”的报错：用户最常见的错误是选中 v3 的库（只有 events）。
    let wrong = std::env::temp_dir().join(format!(
        "rein-v2-import-example-wrong-{}.sqlite",
        std::process::id()
    ));
    remove_sqlite_files(&wrong);
    let conn = Connection::open(&wrong)?;
    conn.execute_batch("CREATE TABLE events (stream TEXT, seq INTEGER);")?;
    drop(conn);
    match plan_import(&wrong, &options) {
        Ok(_) => println!("（意外：v3 形状的库居然通过了校验）"),
        Err(error) => {
            println!();
            println!("-- 选错库时的报错（预期 ImportError::Schema）--");
            println!("{error}");
        }
    }
    remove_sqlite_files(&wrong);
    Ok(())
}

fn seed(path: &Path) -> Result<(), Box<dyn Error>> {
    let conn = Connection::open(path)?;
    conn.execute_batch(SCHEMA)?;
    conn.execute_batch(ROWS)?;
    drop(conn);
    Ok(())
}

fn remove_sqlite_files(path: &Path) {
    for suffix in ["", "-wal", "-shm"] {
        let candidate = PathBuf::from(format!("{}{suffix}", path.display()));
        let _ = std::fs::remove_file(candidate);
    }
}

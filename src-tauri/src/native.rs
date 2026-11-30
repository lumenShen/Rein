use std::path::Path;
use std::sync::Arc;

use chrono::Utc;

use crate::error::{ReinError, Result};
use crate::modules::nutrition::commands::daily_summary_on;
use crate::modules::nutrition::models::DailySummary;
use crate::modules::nutrition::{ensure_found, load_profile};
use crate::modules::todo::commands::{
    create_todo_on, get_todo_on, list_todos_on, sync_recurrences_on, update_todo_on,
};
use crate::state::AppState;

pub use crate::modules::todo::models::Todo;

mod ai;
mod campus;
mod home;
mod ledger;
mod settings;
mod sports;

#[derive(Debug)]
pub struct TodaySnapshot {
    pub date: String,
    pub nickname: String,
    pub summary: DailySummary,
    pub todos: Vec<Todo>,
}

#[derive(Clone)]
pub struct NativeStore {
    pub(crate) state: Arc<AppState>,
}

impl NativeStore {
    pub fn open_at(dir: &Path) -> Result<Self> {
        Ok(Self {
            state: Arc::new(AppState::new(crate::db::init_in(dir)?)),
        })
    }

    pub fn query_json(
        &self,
        sql: &str,
        params: &[serde_json::Value],
    ) -> Result<Vec<serde_json::Map<String, serde_json::Value>>> {
        let conn = self.state.db.lock();
        let mut statement = conn.prepare(sql)?;
        let columns = statement
            .column_names()
            .into_iter()
            .map(|column| column.to_string())
            .collect::<Vec<_>>();
        let values = params.iter().map(json_to_sql).collect::<Vec<_>>();
        let mut rows = statement.query(rusqlite::params_from_iter(values))?;
        let mut result = Vec::new();
        while let Some(row) = rows.next()? {
            let mut item = serde_json::Map::new();
            for (index, column) in columns.iter().enumerate() {
                let value = match row.get_ref(index)? {
                    rusqlite::types::ValueRef::Null => serde_json::Value::Null,
                    rusqlite::types::ValueRef::Integer(value) => value.into(),
                    rusqlite::types::ValueRef::Real(value) => serde_json::Number::from_f64(value)
                        .map(serde_json::Value::Number)
                        .unwrap_or(serde_json::Value::Null),
                    rusqlite::types::ValueRef::Text(bytes) => {
                        serde_json::Value::String(String::from_utf8_lossy(bytes).into_owned())
                    }
                    rusqlite::types::ValueRef::Blob(bytes) => serde_json::Value::Array(
                        bytes
                            .iter()
                            .map(|byte| serde_json::Value::from(*byte))
                            .collect(),
                    ),
                };
                item.insert(column.clone(), value);
            }
            result.push(item);
        }
        Ok(result)
    }

    pub fn execute_json(&self, sql: &str, params: &[serde_json::Value]) -> Result<usize> {
        let conn = self.state.db.lock();
        let values = params.iter().map(json_to_sql).collect::<Vec<_>>();
        Ok(conn.execute(sql, rusqlite::params_from_iter(values))?)
    }

    pub fn route_data(&self, path: &str, date: &str) -> Result<serde_json::Value> {
        match path {
            "/" | "/nutrition" | "/nutrition/adjust" | "/nutrition/foods"
            | "/nutrition/recipes" | "/todos" | "/program" | "/program/wrapup" => {
                home::load(&self.state, date)
            }
            "/sports"
            | "/sports/settings"
            | "/sports/settings/run"
            | "/sports/settings/course"
            | "/sports/plans"
            | "/sports/plans/detail"
            | "/sports/plans/edit"
            | "/sports/exercises"
            | "/sports/records"
            | "/focus"
            | "/record"
            | "/session/run" => sports::load(&self.state, date),
            "/ai"
            | "/ai/models"
            | "/ai/knowledge"
            | "/ai/files"
            | "/ai/knowledge/files"
            | "/ai/files/space"
            | "/ai/files/space/large"
            | "/voice-layouts"
            | "/me"
            | "/me/folder"
            | "/me/program" => ai::load(&self.state, date),
            "/ledger" => ledger::load(&self.state, date),
            "/campus/schedule"
            | "/campus/settings"
            | "/campus/program"
            | "/campus/course-select"
            | "/campus/grab-tasks" => campus::load(&self.state, date),
            "/settings"
            | "/settings/apps"
            | "/settings/apps/external"
            | "/settings/appearance"
            | "/settings/features"
            | "/settings/float"
            | "/settings/sync"
            | "/settings/health"
            | "/settings/update"
            | "/settings/perf" => settings::load(&self.state, date),
            _ => Ok(serde_json::json!({})),
        }
    }

    pub fn today(&self, date: &str) -> Result<TodaySnapshot> {
        let conn = self.state.db.lock();
        sync_recurrences_on(&conn, date)?;
        crate::modules::campus::commands::auto_complete_past_courses(&conn)?;
        let profile = ensure_found(load_profile(&conn))?;
        Ok(TodaySnapshot {
            date: date.to_string(),
            nickname: profile.nickname,
            summary: daily_summary_on(&conn, date)?,
            todos: list_todos_on(&conn, date, date)?,
        })
    }

    /// 桌面壳层与右侧信息栏所需的轻量聚合快照：功能开关、外观设置、专注/记账/运动/方案摘要。
    pub fn shell_state(&self, date: &str) -> Result<serde_json::Value> {
        settings::shell_state(&self.state, date)
    }

    pub fn native_home_view(&self) -> Result<String> {
        let conn = self.state.db.lock();
        Ok(crate::db::meta_get(&conn, "rein.homeView.v1")
            .filter(|view| matches!(view.as_str(), "bento" | "spine"))
            .unwrap_or_else(|| "bento".into()))
    }

    pub fn native_set_home_view(&self, view: &str) -> Result<()> {
        if !matches!(view, "bento" | "spine") {
            return Err(ReinError::Message("未知的首页视图".into()));
        }
        let conn = self.state.db.lock();
        crate::db::meta_set(&conn, "rein.homeView.v1", view)
    }

    pub fn settings_set_theme(&self, theme: String) -> Result<()> {
        settings::set_theme(&self.state, &theme)
    }

    pub fn create_todo(&self, title: String, date: String) -> Result<Todo> {
        let title = title.trim();
        if title.is_empty() {
            return Err(ReinError::coded("invalid_title", "待办标题不能为空"));
        }
        let conn = self.state.db.lock();
        create_todo_on(
            &conn,
            title.to_string(),
            None,
            Some(date),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
        )
    }

    pub fn set_todo_done(&self, id: i64, done: bool) -> Result<Todo> {
        let conn = self.state.db.lock();
        let mut todo = get_todo_on(&conn, id)?
            .ok_or_else(|| ReinError::coded("todo_not_found", "待办不存在或已被删除"))?;
        if todo.course_session_id.is_some() {
            return Err(ReinError::coded(
                "todo_read_only",
                "课表派生的待办由系统自动完成",
            ));
        }
        todo.status = if done { "done" } else { "todo" }.to_string();
        todo.completed_at = done.then(|| Utc::now().to_rfc3339());
        update_todo_on(&conn, &todo)
    }
}

fn json_to_sql(value: &serde_json::Value) -> rusqlite::types::Value {
    match value {
        serde_json::Value::Null => rusqlite::types::Value::Null,
        serde_json::Value::Bool(value) => rusqlite::types::Value::Integer(i64::from(*value)),
        serde_json::Value::Number(value) => value
            .as_i64()
            .map(rusqlite::types::Value::Integer)
            .or_else(|| value.as_f64().map(rusqlite::types::Value::Real))
            .unwrap_or(rusqlite::types::Value::Null),
        serde_json::Value::String(value) => rusqlite::types::Value::Text(value.clone()),
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => {
            rusqlite::types::Value::Text(value.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Local;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIR: AtomicU64 = AtomicU64::new(0);

    fn temp_data_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rein-native-test-{}-{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn every_native_route_can_load_its_domain_snapshot() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
        let paths = [
            "/",
            "/sports",
            "/sports/settings",
            "/sports/settings/run",
            "/sports/settings/course",
            "/ai",
            "/ai/models",
            "/ai/knowledge",
            "/ai/files",
            "/ai/knowledge/files",
            "/ai/files/space",
            "/ai/files/space/large",
            "/me",
            "/me/folder",
            "/me/program",
            "/settings",
            "/settings/apps",
            "/settings/apps/external",
            "/settings/appearance",
            "/settings/features",
            "/settings/float",
            "/settings/sync",
            "/settings/health",
            "/settings/update",
            "/settings/perf",
            "/focus",
            "/todos",
            "/nutrition",
            "/nutrition/adjust",
            "/nutrition/foods",
            "/nutrition/recipes",
            "/program",
            "/program/wrapup",
            "/ledger",
            "/sports/plans",
            "/sports/plans/detail",
            "/sports/plans/edit",
            "/sports/exercises",
            "/sports/records",
            "/campus/schedule",
            "/campus/settings",
            "/campus/program",
            "/campus/course-select",
            "/campus/grab-tasks",
            "/record",
            "/voice-layouts",
            "/session/run",
        ];
        for path in paths {
            store
                .route_data(path, &date)
                .unwrap_or_else(|error| panic!("route {path} failed to load: {error}"));
        }
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn json_query_helpers_bind_parameters() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        store
            .execute_json(
                "CREATE TEMP TABLE native_probe (id INTEGER, name TEXT)",
                &[],
            )
            .unwrap();
        store
            .execute_json(
                "INSERT INTO native_probe (id, name) VALUES (?1, ?2)",
                &[serde_json::json!(7), serde_json::json!("GPUI")],
            )
            .unwrap();
        let rows = store
            .query_json(
                "SELECT id, name FROM native_probe WHERE id = ?1",
                &[serde_json::json!(7)],
            )
            .unwrap();
        assert_eq!(rows[0]["id"], serde_json::json!(7));
        assert_eq!(rows[0]["name"], serde_json::json!("GPUI"));
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_domain_snapshot_and_persists_todo_completion() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
        let todo = store
            .create_todo("验证 GPUI 原生待办".into(), date.clone())
            .unwrap();
        let invalid = store.create_todo("   ".into(), date.clone()).unwrap_err();
        assert_eq!(invalid.code(), "invalid_title");
        let missing = store.set_todo_done(i64::MAX, true).unwrap_err();
        assert_eq!(missing.code(), "todo_not_found");

        let snapshot = store.today(&date).unwrap();
        assert_eq!(snapshot.date, date);
        assert!(snapshot.todos.iter().any(|item| item.id == todo.id));
        assert!(snapshot.summary.targets.kcal > 0.0);

        let completed = store.set_todo_done(todo.id, true).unwrap();
        assert_eq!(completed.status, "done");
        assert!(completed.completed_at.is_some());

        let reopened_store = NativeStore::open_at(&dir).unwrap();
        let reopened = reopened_store.today(&date).unwrap();
        assert_eq!(
            reopened
                .todos
                .iter()
                .find(|item| item.id == todo.id)
                .unwrap()
                .status,
            "done"
        );
        let restored = reopened_store.set_todo_done(todo.id, false).unwrap();
        assert_eq!(restored.status, "todo");
        assert!(restored.completed_at.is_none());

        drop(reopened_store);
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn native_todo_detail_updates_notes_category_priority_and_subtasks() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
        let todo = store.create_todo("补充待办详情".into(), date.clone()).unwrap();
        store
            .update_todo_detail(
                todo.id,
                serde_json::json!({
                    "title": "已编辑的待办",
                    "notes": "带备注",
                    "category": "study",
                    "priority": 3,
                    "subtasks": [{ "title": "第一步", "done": false }],
                    "recRule": { "freq": "weekly", "weekdays": [1, 3], "intervalDays": 0, "endDate": null }
                }),
            )
            .unwrap();
        let snapshot = store.today(&date).unwrap();
        let saved = snapshot.todos.iter().find(|item| item.id == todo.id).unwrap();
        assert_eq!(saved.title, "已编辑的待办");
        assert_eq!(saved.notes.as_deref(), Some("带备注"));
        assert_eq!(saved.category, "study");
        assert_eq!(saved.priority, 3);
        assert_eq!(saved.subtasks.as_ref().unwrap()[0].title, "第一步");
        assert_eq!(saved.rec_rule.as_ref().unwrap().freq, "weekly");
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shell_state_and_theme_preference_persist() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();
        store.settings_set_theme("dark".into()).unwrap();
        let state = store.shell_state(&date).unwrap();
        assert_eq!(state["appearance"]["theme"], serde_json::json!("dark"));
        assert_eq!(state["homeView"], serde_json::json!("bento"));
        assert!(state["enabledFeatures"].is_array());
        assert!(state["recentLedger"].is_array());
        assert!(state["recentWorkouts"].is_array());
        store.native_set_home_view("spine").unwrap();
        assert_eq!(store.native_home_view().unwrap(), "spine");
        assert_eq!(store.shell_state(&date).unwrap()["homeView"], serde_json::json!("spine"));
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn native_ai_send_without_model_uses_safe_local_fallback() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = "2026-11-30".to_string();
        let result = store
            .native_send("帮我记一条笔记：原生 AI 回退测试", "", &date)
            .await
            .unwrap();
        assert!(result["message"]["text"].as_str().unwrap().contains("已创建"));
        let chat_id = result["chatId"].as_str().unwrap();
        assert_eq!(store.native_chat(chat_id).unwrap()["messages"].as_array().unwrap().len(), 2);
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn native_ai_send_runs_tools_and_persists_the_reply() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut content_length = 0usize;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.is_empty() {
                        break;
                    }
                    if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        content_length = value.trim().parse().unwrap();
                    }
                    if line == "\r\n" {
                        break;
                    }
                }
                let mut body = vec![0; content_length];
                reader.read_exact(&mut body).unwrap();
                let request = String::from_utf8_lossy(&body);
                let is_tool_result = request.contains("\"role\":\"tool\"");
                let chunks = if is_tool_result {
                    vec![
                        serde_json::json!({ "choices": [{ "index": 0, "delta": { "role": "assistant", "content": "今日摄入 901 大卡，蛋白质 26 / 80 g。" }, "finish_reason": null }] }),
                        serde_json::json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }], "usage": { "prompt_tokens": 120, "completion_tokens": 32, "total_tokens": 152 } }),
                    ]
                } else {
                    vec![
                        serde_json::json!({ "choices": [{ "index": 0, "delta": { "role": "assistant", "tool_calls": [{ "index": 0, "id": "call-native-summary", "type": "function", "function": { "name": "get_daily_summary", "arguments": "{\"date\":\"2026-11-30\"}" } }] }, "finish_reason": null }] }),
                        serde_json::json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "tool_calls" }], "usage": { "prompt_tokens": 80, "completion_tokens": 12, "total_tokens": 92 } }),
                    ]
                };
                let mut response = String::from("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n");
                for chunk in chunks {
                    response.push_str(&format!("data: {chunk}\n\n"));
                }
                response.push_str("data: [DONE]\n\n");
                stream.try_clone().unwrap().write_all(response.as_bytes()).unwrap();
            }
        });

        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = "2026-11-30".to_string();
        store
            .execute_json(
                "INSERT INTO ai_models (name, provider, base_url, api_key, model_id, is_default, created_at, updated_at)
                 VALUES ('Mock Native', 'openai-compatible', ?1, 'test-only', 'mock-model', 1, ?2, ?2)",
                &[serde_json::json!(format!("http://{address}/v1")), serde_json::json!(date)],
            )
            .unwrap();
        let result = store.native_send("今天吃了什么？", "", &date).await.unwrap();
        assert!(result["message"]["text"].as_str().unwrap().contains("901"));
        let chat_id = result["chatId"].as_str().unwrap();
        let chat = store.native_chat(chat_id).unwrap();
        assert_eq!(chat["messages"].as_array().unwrap().len(), 2);
        let usage = store
            .query_json("SELECT prompt_tokens, completion_tokens FROM ai_usage", &[])
            .unwrap();
        assert_eq!(usage.len(), 1);
        assert_eq!(usage[0]["prompt_tokens"], serde_json::json!(200));
        assert_eq!(usage[0]["completion_tokens"], serde_json::json!(44));
        server.join().unwrap();
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn native_profile_save_persists_training_constraints() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let profile = store
            .native_profile_save(serde_json::json!({
                "nickname": "原生用户",
                "sex": "female",
                "birthday": "1996-04-18",
                "heightCm": 168.0,
                "weightKg": 58.5,
                "targetWeightKg": 56.0,
                "trainingDaysPerWeek": 4,
                "preferredTimeSlots": ["morning", "evening"],
                "equipment": "home",
                "experience": "intermediate",
                "dietRestrictions": ["花生", "乳糖"]
            }))
            .unwrap();
        assert_eq!(profile["sex"], serde_json::json!("female"));
        assert_eq!(profile["birthday"], serde_json::json!("1996-04-18"));
        assert_eq!(profile["trainingDaysPerWeek"], serde_json::json!(4));
        assert_eq!(profile["preferredTimeSlots"], serde_json::json!(["morning", "evening"]));
        assert_eq!(profile["equipment"], serde_json::json!("home"));
        assert_eq!(profile["experience"], serde_json::json!("intermediate"));
        assert_eq!(profile["dietRestrictions"], serde_json::json!(["花生", "乳糖"]));
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn native_ai_tools_use_the_real_domain_layer() {
        let dir = temp_data_dir();
        let store = NativeStore::open_at(&dir).unwrap();
        let date = Local::now().date_naive().format("%Y-%m-%d").to_string();

        let summary = store
            .native_ai_tool("get_daily_summary", &serde_json::json!({}), &date)
            .unwrap();
        assert!(summary["intake"].is_object());

        let todo = store
            .native_ai_tool(
                "create_todo",
                &serde_json::json!({ "title": "AI 创建的待办", "date": date }),
                &date,
            )
            .unwrap();
        assert_eq!(todo["title"], serde_json::json!("AI 创建的待办"));

        let ledger = store
            .native_ai_tool(
                "create_ledger_entry",
                &serde_json::json!({ "kind": "expense", "category": "餐饮", "amount": 12.5, "date": date }),
                &date,
            )
            .unwrap();
        assert!(ledger["entries"].as_array().is_some_and(|items| !items.is_empty()));

        let foods = store
            .native_ai_tool(
                "search_food",
                &serde_json::json!({ "query": "米饭", "limit": 5 }),
                &date,
            )
            .unwrap();
        assert!(foods.as_array().is_some_and(|items| !items.is_empty()));
        let food_id = foods[0]["id"].as_i64().unwrap();
        let meal = store
            .native_ai_tool(
                "log_meal",
                &serde_json::json!({ "foodId": food_id, "grams": 100.0, "mealType": "lunch", "date": date }),
                &date,
            )
            .unwrap();
        assert_eq!(meal["ok"], serde_json::json!(true));

        assert!(store.native_ai_tool("unknown_tool", &serde_json::json!({}), &date).is_err());
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

use std::path::Path;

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

#[derive(Debug)]
pub struct TodaySnapshot {
    pub date: String,
    pub nickname: String,
    pub summary: DailySummary,
    pub todos: Vec<Todo>,
}

pub struct NativeStore {
    state: AppState,
}

impl NativeStore {
    pub fn open_at(dir: &Path) -> Result<Self> {
        Ok(Self {
            state: AppState::new(crate::db::init_in(dir)?),
        })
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
}

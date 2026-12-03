use chrono::{Datelike, Duration, Local, NaiveDate};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

use crate::error::{ReinError, Result};
use crate::modules::exercise::commands::{create_workout_on, delete_workout_on};
use crate::modules::exercise::{workout_from_row, WORKOUT_COLS};
use crate::modules::exercise_lib::resolve::{resolve_plan_exercises, NameIndex};
use crate::modules::exercise_lib::{
    exercise_from_row as exercise_record_from_row, EXERCISE_SELECT,
};
use crate::modules::pomodoro::commands::save_pomodoro_session_on;
use crate::modules::pomodoro::models::PomodoroSessionInput;
use crate::modules::session::commands::{
    session_abort_on, session_active_on, session_finish_on, session_snapshot_on, session_start_on,
};
use crate::modules::session::models::FinishInput;
use crate::modules::todo::commands::{list_all_todos_on, list_todos_on, sync_recurrences_on};
use crate::state::AppState;

use super::NativeStore;

fn parse_date(raw: &str) -> NaiveDate {
    NaiveDate::parse_from_str(raw, "%Y-%m-%d").unwrap_or_else(|_| Local::now().date_naive())
}

fn string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn optional_string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|item| !item.is_empty())
}

fn integer(value: &Value, key: &str, default: i64) -> i64 {
    value.get(key).and_then(Value::as_i64).unwrap_or(default)
}

fn optional_integer(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

fn number(value: &Value, key: &str, default: f64) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or(default)
}

fn optional_number(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

fn strings(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn preference(conn: &rusqlite::Connection, key: &str, default: i64) -> i64 {
    crate::db::meta_get(conn, key)
        .and_then(|raw| raw.parse::<i64>().ok())
        .unwrap_or(default)
}

pub(crate) fn load(state: &AppState, date: &str) -> Result<Value> {
    let conn = state.db.lock();
    sync_recurrences_on(&conn, date)?;

    let day = parse_date(date);
    let monday_offset = day.weekday().num_days_from_monday() as i64;
    let week_start = day - Duration::days(monday_offset);
    let week_end = week_start + Duration::days(6);
    let week_start = week_start.format("%Y-%m-%d").to_string();
    let week_end = week_end.format("%Y-%m-%d").to_string();
    let recent_start = (day - Duration::days(6)).format("%Y-%m-%d").to_string();

    let week_workouts =
        crate::modules::exercise::commands::list_workouts_on(&conn, &week_start, &week_end)?;
    let mut workout_stmt = conn.prepare(&format!(
        "SELECT {} FROM workouts ORDER BY date DESC, (start_min IS NULL), start_min, id DESC",
        WORKOUT_COLS
    ))?;
    let all_workouts = workout_stmt
        .query_map([], workout_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let plans = crate::modules::plan::commands::list_workout_plans_on(&conn)?;
    let mut exercise_stmt = conn.prepare(&format!(
        "{EXERCISE_SELECT} ORDER BY e.favorite DESC, (u.last_date IS NULL), u.last_date DESC, e.name"
    ))?;
    let exercises = exercise_stmt
        .query_map([], exercise_record_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut set_stmt = conn.prepare(
        "SELECT s.workout_id, w.date, s.plan_id, s.exercise_key, s.exercise_name, s.exercise_id, \
                s.set_no, s.kind, s.weight_kg, s.reps, s.sec, s.warmup \
         FROM workout_sets s JOIN workouts w ON w.id = s.workout_id \
         ORDER BY w.date DESC, s.workout_id DESC, s.id DESC LIMIT 10000",
    )?;
    let workout_sets = set_stmt
        .query_map([], |row| {
            Ok(json!({
                "workoutId": row.get::<_, i64>(0)?,
                "date": row.get::<_, String>(1)?,
                "planId": row.get::<_, Option<String>>(2)?,
                "exerciseKey": row.get::<_, String>(3)?,
                "exerciseName": row.get::<_, String>(4)?,
                "exerciseId": row.get::<_, Option<String>>(5)?,
                "setNo": row.get::<_, i64>(6)?,
                "kind": row.get::<_, String>(7)?,
                "weightKg": row.get::<_, Option<f64>>(8)?,
                "reps": row.get::<_, Option<i64>>(9)?,
                "sec": row.get::<_, Option<i64>>(10)?,
                "warmup": row.get::<_, i64>(11)? != 0,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut session_stmt = conn.prepare(
        "SELECT s.id, s.plan_id, s.plan_name, s.status, s.started_at, s.updated_at, \
                s.ex_index, s.set_index, s.weight_kg, s.elapsed_sec, s.state_json, w.id \
         FROM workout_sessions s LEFT JOIN workouts w ON w.session_id = s.id \
         ORDER BY s.id DESC LIMIT 1000",
    )?;
    let sessions = session_stmt
        .query_map([], |row| {
            let raw: String = row.get(10)?;
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "planId": row.get::<_, String>(1)?,
                "planName": row.get::<_, String>(2)?,
                "status": row.get::<_, String>(3)?,
                "startedAt": row.get::<_, String>(4)?,
                "updatedAt": row.get::<_, String>(5)?,
                "exIndex": row.get::<_, i64>(6)?,
                "setIndex": row.get::<_, i64>(7)?,
                "weightKg": row.get::<_, f64>(8)?,
                "elapsedSec": row.get::<_, f64>(9)?,
                "state": serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
                "workoutId": row.get::<_, Option<i64>>(11)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let active_session = session_active_on(&conn)?;
    let day_todos = list_todos_on(&conn, date, date)?;
    let all_todos = list_all_todos_on(&conn)?;
    let pomodoro_recent =
        crate::modules::pomodoro::commands::list_pomodoro_sessions_on(&conn, &recent_start, date)?;
    let pomodoro_today = pomodoro_recent
        .iter()
        .filter(|session| session.started_at.starts_with(date))
        .cloned()
        .collect::<Vec<_>>();
    let seed = crate::modules::seed::plan_seed_status(&conn)?;
    let weight_kg: f64 = conn
        .query_row("SELECT weight_kg FROM profile WHERE id = 1", [], |row| {
            row.get::<_, Option<f64>>(0)
        })
        .optional()?
        .flatten()
        .unwrap_or(70.0);

    Ok(json!({
        "date": date,
        "weekStart": week_start,
        "weekEnd": week_end,
        "weekWorkouts": week_workouts,
        "allWorkouts": all_workouts,
        "workoutSets": workout_sets,
        "sessions": sessions,
        "activeSession": active_session,
        "plans": plans,
        "exercises": exercises,
        "dayTodos": day_todos,
        "allTodos": all_todos,
        "pomodoroToday": pomodoro_today,
        "pomodoroRecent": pomodoro_recent,
        "seed": seed,
        "weightKg": weight_kg,
        "prefs": {
            "prepSec": preference(&conn, "rein.native.sports.prepSec", 5).clamp(1, 30),
            "autoPauseOn": preference(&conn, "rein.native.run.autoPauseOn", 1) != 0,
            "autoPausePaceSec": preference(&conn, "rein.native.run.autoPausePaceSec", 600).clamp(300, 1200),
        },
        "capabilities": {
            "gps": false,
            "recording": false,
            "nativeForeground": false,
        },
    }))
}

impl NativeStore {
    pub fn sports_set_pref(&self, key: &str, value: i64) -> Result<()> {
        let conn = self.state.db.lock();
        crate::db::meta_set(&conn, key, &value.to_string())
    }

    pub fn sports_save_plan(&self, plan: Value) -> Result<Value> {
        let id = string(&plan, "id");
        let name = string(&plan, "name").trim().to_string();
        if id.is_empty() {
            return Err(ReinError::Message("课程标识不能为空".into()));
        }
        if name.is_empty() || name.chars().count() > 20 {
            return Err(ReinError::Message("课程名称应为 1–20 个字".into()));
        }
        let subtitle = string(&plan, "subtitle").trim().to_string();
        if subtitle.chars().count() > 30 {
            return Err(ReinError::Message("副标题不能超过 30 个字".into()));
        }
        let workout_type = {
            let value = string(&plan, "workoutType");
            if value.is_empty() {
                "strength".into()
            } else {
                value
            }
        };
        let raw_exercises = plan.get("exercises").cloned().unwrap_or_else(|| json!([]));
        if !raw_exercises.is_array() {
            return Err(ReinError::Message("课程动作格式无效".into()));
        }

        let conn = self.state.db.lock();
        let mut index = NameIndex::load(&conn)?;
        let (exercises, _) = resolve_plan_exercises(&conn, &mut index, &raw_exercises)?;
        if exercises.as_array().map_or(true, |items| items.is_empty()) {
            return Err(ReinError::Message("至少添加一个动作".into()));
        }
        conn.execute(
            "INSERT INTO workout_plans \
             (id, name, subtitle, workout_type, exercises_json, equipment, est_duration_min, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, datetime('now'), datetime('now')) \
             ON CONFLICT(id) DO UPDATE SET \
               name = excluded.name, subtitle = excluded.subtitle, workout_type = excluded.workout_type, \
               exercises_json = excluded.exercises_json, \
               equipment = COALESCE(excluded.equipment, workout_plans.equipment), \
               est_duration_min = COALESCE(excluded.est_duration_min, workout_plans.est_duration_min), \
               updated_at = datetime('now')",
            params![
                id,
                name,
                subtitle,
                workout_type,
                exercises.to_string(),
                optional_string(&plan, "equipment"),
                optional_integer(&plan, "estDurationMin"),
            ],
        )?;
        let saved = crate::modules::plan::plan_by_id(&conn, &id)?;
        Ok(serde_json::to_value(saved)?)
    }

    pub fn sports_delete_plan(&self, id: &str) -> Result<()> {
        let conn = self.state.db.lock();
        conn.execute("DELETE FROM workout_plans WHERE id = ?1", [id])?;
        Ok(())
    }

    pub fn sports_apply_seed(&self, action: &str) -> Result<Value> {
        let conn = self.state.db.lock();
        match action {
            "migrate" => {
                crate::modules::seed::plan_seed_migrate(&conn)?;
                crate::modules::exercise_lib::resolve::backfill_exercise_refs(&conn)?;
            }
            "override" => {
                crate::modules::seed::plan_seed_override(&conn)?;
                crate::modules::exercise_lib::resolve::backfill_exercise_refs(&conn)?;
            }
            "keep" => crate::modules::seed::plan_seed_keep(&conn)?,
            _ => return Err(ReinError::Message("未知的课程更新方式".into())),
        }
        Ok(serde_json::to_value(
            crate::modules::seed::plan_seed_status(&conn)?,
        )?)
    }

    pub fn sports_save_exercise(&self, exercise: Value) -> Result<Value> {
        let name = string(&exercise, "name").trim().to_string();
        if name.is_empty() || name.chars().count() > 20 {
            return Err(ReinError::Message("动作名称应为 1–20 个字".into()));
        }
        let kind = {
            let value = string(&exercise, "kind");
            if value.is_empty() {
                "strength".into()
            } else {
                value
            }
        };
        if !["strength", "timed", "cardio"].contains(&kind.as_str()) {
            return Err(ReinError::Message("未知的动作类型".into()));
        }
        let category = {
            let value = string(&exercise, "category");
            if value.is_empty() {
                "other".into()
            } else {
                value
            }
        };
        if ![
            "push", "pull", "legs", "core", "cardio", "mobility", "other",
        ]
        .contains(&category.as_str())
        {
            return Err(ReinError::Message("未知的动作分类".into()));
        }
        let equipment = optional_string(&exercise, "equipment");
        if equipment.as_deref().is_some_and(|value| {
            ![
                "barbell",
                "dumbbell",
                "machine",
                "cable",
                "bodyweight",
                "band",
                "cardio",
                "other",
            ]
            .contains(&value)
        }) {
            return Err(ReinError::Message("未知的器材".into()));
        }

        let conn = self.state.db.lock();
        let supplied_id = optional_string(&exercise, "id").unwrap_or_default();
        let id = if supplied_id.is_empty() {
            format!("custom-{}", uuid::Uuid::new_v4())
        } else {
            supplied_id
        };
        let existing: Option<i64> = conn
            .query_row(
                "SELECT is_custom FROM exercises WHERE id = ?1",
                [&id],
                |row| row.get(0),
            )
            .optional()?;
        if existing == Some(0) {
            return Err(ReinError::Message(
                "内置动作不可编辑：可以隐藏它，或另建一个自建动作".into(),
            ));
        }
        let duplicate: Option<String> = conn
            .query_row(
                "SELECT id FROM exercises WHERE id <> ?1 AND \
                 (name = ?2 OR EXISTS (SELECT 1 FROM json_each(exercises.aliases) WHERE value = ?2)) LIMIT 1",
                params![id, name],
                |row| row.get(0),
            )
            .optional()?;
        if duplicate.is_some() {
            return Err(ReinError::Message(format!("已有同名动作「{name}」")));
        }

        let aliases = serde_json::to_string(&strings(&exercise, "aliases"))?;
        let steps_value = exercise.get("steps").cloned().unwrap_or_else(|| json!([]));
        let steps = crate::modules::exercise_lib::steps::sanitize_steps_value(&steps_value);
        let steps = serde_json::to_string(&steps)?;
        let muscles = crate::modules::exercise_lib::muscles::sanitize_muscles(
            exercise.get("muscles").unwrap_or(&Value::Null),
        );
        let default_sets = integer(&exercise, "defaultSets", 3).max(1);
        let default_reps = optional_integer(&exercise, "defaultReps").filter(|value| *value > 0);
        let default_weight_kg =
            optional_number(&exercise, "defaultWeightKg").filter(|value| *value >= 0.0);
        let default_target_sec =
            optional_integer(&exercise, "defaultTargetSec").filter(|value| *value > 0);
        let default_duration_min =
            optional_integer(&exercise, "defaultDurationMin").filter(|value| *value > 0);
        let default_rest_sec = integer(&exercise, "defaultRestSec", 90).max(0);
        let weight_step = number(&exercise, "weightStep", 2.5).max(0.0);

        conn.execute(
            "INSERT INTO exercises \
             (id, name, aliases, kind, category, equipment, muscles, tips, steps, default_sets, default_reps, \
              default_weight_kg, default_target_sec, default_duration_min, default_rest_sec, weight_step, \
              is_custom, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 1, \
                     datetime('now'), datetime('now')) \
             ON CONFLICT(id) DO UPDATE SET \
               name = excluded.name, aliases = excluded.aliases, kind = excluded.kind, \
               category = excluded.category, equipment = excluded.equipment, muscles = excluded.muscles, \
               tips = excluded.tips, steps = excluded.steps, default_sets = excluded.default_sets, \
               default_reps = excluded.default_reps, default_weight_kg = excluded.default_weight_kg, \
               default_target_sec = excluded.default_target_sec, default_duration_min = excluded.default_duration_min, \
               default_rest_sec = excluded.default_rest_sec, weight_step = excluded.weight_step, \
               updated_at = datetime('now') WHERE exercises.is_custom = 1",
            params![
                id,
                name,
                aliases,
                kind,
                category,
                equipment,
                muscles.to_string(),
                string(&exercise, "tips").trim(),
                steps,
                default_sets,
                default_reps,
                default_weight_kg,
                default_target_sec,
                default_duration_min,
                default_rest_sec,
                weight_step,
            ],
        )?;
        let sql = format!("{EXERCISE_SELECT} WHERE e.id = ?1");
        let saved = conn.query_row(&sql, [id], exercise_record_from_row)?;
        Ok(serde_json::to_value(saved)?)
    }

    pub fn sports_delete_exercise(&self, id: &str) -> Result<()> {
        let conn = self.state.db.lock();
        let is_custom: Option<i64> = conn
            .query_row(
                "SELECT is_custom FROM exercises WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()?;
        match is_custom {
            Some(0) => conn.execute(
                "UPDATE exercises SET hidden = 1, updated_at = datetime('now') WHERE id = ?1",
                [id],
            )?,
            Some(_) => conn.execute("DELETE FROM exercises WHERE id = ?1", [id])?,
            None => return Err(ReinError::Message("动作不存在".into())),
        };
        Ok(())
    }

    pub fn sports_restore_exercise(&self, id: &str) -> Result<()> {
        let conn = self.state.db.lock();
        conn.execute(
            "UPDATE exercises SET hidden = 0, updated_at = datetime('now') WHERE id = ?1",
            [id],
        )?;
        Ok(())
    }

    pub fn sports_set_exercise_favorite(&self, id: &str, favorite: bool) -> Result<()> {
        let conn = self.state.db.lock();
        conn.execute(
            "UPDATE exercises SET favorite = ?2, updated_at = datetime('now') WHERE id = ?1",
            params![id, i64::from(favorite)],
        )?;
        Ok(())
    }

    pub fn sports_create_todo(
        &self,
        title: String,
        date: String,
        category: String,
    ) -> Result<Value> {
        let title = title.trim().to_string();
        if title.is_empty() {
            return Err(ReinError::Message("待办标题不能为空".into()));
        }
        let conn = self.state.db.lock();
        let todo = crate::modules::todo::commands::create_todo_on(
            &conn,
            title,
            None,
            Some(date),
            None,
            None,
            Some(category),
            None,
            None,
            None,
            None,
        )?;
        Ok(serde_json::to_value(todo)?)
    }

    pub fn sports_create_workout(&self, workout: Value) -> Result<Value> {
        let name = string(&workout, "name").trim().to_string();
        if name.is_empty() {
            return Err(ReinError::Message("运动名称不能为空".into()));
        }
        let workout_type = string(&workout, "type");
        let date = string(&workout, "date");
        let duration_min = number(&workout, "durationMin", 0.0);
        let kcal = number(&workout, "kcal", 0.0);
        if !duration_min.is_finite() || duration_min <= 0.0 || duration_min > 1440.0 {
            return Err(ReinError::Message("时长应在 0–1440 分钟之间".into()));
        }
        if !kcal.is_finite() || !(0.0..=10000.0).contains(&kcal) {
            return Err(ReinError::Message("消耗应在 0–10000 大卡之间".into()));
        }
        let effort = optional_integer(&workout, "effort").filter(|value| (1..=5).contains(value));
        let intensity = optional_string(&workout, "intensity").unwrap_or_else(|| match effort {
            Some(1..=2) => "low".into(),
            Some(3) => "moderate".into(),
            Some(4..=5) => "high".into(),
            _ => "moderate".into(),
        });
        let conn = self.state.db.lock();
        let saved = create_workout_on(
            &conn,
            name,
            workout_type,
            date,
            optional_integer(&workout, "startMin"),
            duration_min,
            Some(intensity),
            effort,
            kcal,
            optional_string(&workout, "note"),
        )?;
        Ok(serde_json::to_value(saved)?)
    }

    pub fn sports_delete_workout(&self, id: i64) -> Result<()> {
        let conn = self.state.db.lock();
        delete_workout_on(&conn, id)?;
        Ok(())
    }

    pub fn sports_start_session(
        &self,
        plan_id: String,
        plan_name: String,
        started_at: String,
        state: Value,
    ) -> Result<i64> {
        let conn = self.state.db.lock();
        Ok(session_start_on(&conn, plan_id, plan_name, started_at, state)?.id)
    }

    pub fn sports_snapshot_session(
        &self,
        id: i64,
        ex_index: i64,
        set_index: i64,
        weight_kg: f64,
        state: Value,
    ) -> Result<()> {
        let conn = self.state.db.lock();
        session_snapshot_on(&conn, id, ex_index, set_index, weight_kg, state)
    }

    pub fn sports_abort_session(&self, id: i64) -> Result<()> {
        let conn = self.state.db.lock();
        session_abort_on(&conn, id)
    }

    pub fn sports_finish_session(&self, input: Value) -> Result<Value> {
        let input: FinishInput = serde_json::from_value(input)?;
        let mut conn = self.state.db.lock();
        let workout = session_finish_on(&mut conn, input)?;
        Ok(serde_json::to_value(workout)?)
    }

    pub fn sports_save_pomodoro(&self, session: Value) -> Result<()> {
        let session: PomodoroSessionInput = serde_json::from_value(session)?;
        let conn = self.state.db.lock();
        save_pomodoro_session_on(&conn, &session)?;
        Ok(())
    }
}

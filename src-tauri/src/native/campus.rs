use std::sync::Mutex;

use chrono::{Local, NaiveDate};
use rusqlite::Connection;
use serde_json::{json, Value};

use crate::error::{ReinError, Result};
use crate::modules::campus::adapters::base::{AnyAdapter, CampusAdapter};
use crate::modules::campus::adapters::provider;
use crate::modules::campus::course_select::CourseSelectClient;
use crate::modules::campus::grab::{self, GrabHub};
use crate::modules::campus::http::{CookieJar, Session};
use crate::modules::campus::models::{
    CourseSelectStatus, GrabSettings, GrabTargetInput, LessonQuery, RemoteSemester, GRAB_CANCELLED,
    GRAB_PAUSED, GRAB_WAITING,
};
use crate::modules::campus::{commands, holiday, rescue};
use crate::state::AppState;

static PENDING_LOGIN: Mutex<Option<(String, CookieJar)>> = Mutex::new(None);

#[derive(Debug)]
struct AccountCredentials {
    id: i64,
    base_url: String,
    login_name: String,
    password: Option<String>,
    cookies: Option<String>,
    student_id: Option<String>,
}

fn account_credentials(conn: &Connection) -> Result<Option<AccountCredentials>> {
    let mut statement = conn.prepare(
        "SELECT id, base_url, login_name, password, cookies, student_id \
         FROM campus_accounts WHERE active = 1 ORDER BY updated_at DESC LIMIT 1",
    )?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    Ok(Some(AccountCredentials {
        id: row.get(0)?,
        base_url: row.get(1)?,
        login_name: row.get(2)?,
        password: row.get(3)?,
        cookies: row.get(4)?,
        student_id: row.get(5)?,
    }))
}

fn account_json(conn: &Connection) -> Result<Value> {
    let sql = "SELECT id, system_kind, base_url, login_name, password, cookies, session_at, \
               student_id, student_code, student_name, department, major, adminclass, grade, \
               total_credits, save_password, active, last_sync_at, created_at, updated_at \
               FROM campus_accounts WHERE active = 1 ORDER BY updated_at DESC LIMIT 1";
    let mut statement = conn.prepare(sql)?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Ok(Value::Null);
    };
    let password: Option<String> = row.get(4)?;
    let cookies: Option<String> = row.get(5)?;
    Ok(json!({
        "id": row.get::<_, i64>(0)?,
        "systemKind": row.get::<_, String>(1)?,
        "baseUrl": row.get::<_, String>(2)?,
        "loginName": row.get::<_, String>(3)?,
        "hasPassword": password.as_deref().is_some_and(|value| !value.is_empty()),
        "loggedIn": CookieJar::from_json(cookies.as_deref()).has_session_ticket(),
        "sessionAt": row.get::<_, Option<String>>(6)?,
        "studentId": row.get::<_, Option<String>>(7)?,
        "studentCode": row.get::<_, Option<String>>(8)?,
        "studentName": row.get::<_, Option<String>>(9)?,
        "department": row.get::<_, Option<String>>(10)?,
        "major": row.get::<_, Option<String>>(11)?,
        "adminclass": row.get::<_, Option<String>>(12)?,
        "grade": row.get::<_, Option<String>>(13)?,
        "totalCredits": row.get::<_, Option<f64>>(14)?,
        "savePassword": row.get::<_, i64>(15)? != 0,
        "active": row.get::<_, i64>(16)? != 0,
        "lastSyncAt": row.get::<_, Option<String>>(17)?,
        "createdAt": row.get::<_, String>(18)?,
        "updatedAt": row.get::<_, String>(19)?,
    }))
}

fn semesters_json(conn: &Connection, account_id: Option<i64>) -> Result<Value> {
    let Some(account_id) = account_id else {
        return Ok(json!([]));
    };
    let mut statement = conn.prepare(
        "SELECT id, account_id, remote_id, code, name, school_year, season, start_date, end_date, \
                week_start_on_sunday, total_weeks, current_week, is_current \
         FROM campus_semesters WHERE account_id = ?1 ORDER BY start_date DESC",
    )?;
    let rows = statement.query_map([account_id], |row| {
        Ok(json!({
            "id": row.get::<_, i64>(0)?,
            "accountId": row.get::<_, i64>(1)?,
            "remoteId": row.get::<_, i64>(2)?,
            "code": row.get::<_, Option<String>>(3)?,
            "name": row.get::<_, Option<String>>(4)?,
            "schoolYear": row.get::<_, Option<String>>(5)?,
            "season": row.get::<_, Option<String>>(6)?,
            "startDate": row.get::<_, String>(7)?,
            "endDate": row.get::<_, String>(8)?,
            "weekStartOnSunday": row.get::<_, i64>(9)? != 0,
            "totalWeeks": row.get::<_, i64>(10)?,
            "currentWeek": row.get::<_, Option<i64>>(11)?,
            "isCurrent": row.get::<_, i64>(12)? != 0,
        }))
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}

fn current_semester_range(conn: &Connection) -> Result<Option<(String, String)>> {
    Ok(conn
        .query_row(
            "SELECT start_date, end_date FROM campus_semesters WHERE is_current = 1 \
             ORDER BY start_date DESC LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok())
}

fn cached_value(conn: &Connection, key: &str) -> Value {
    crate::db::meta_get(conn, key)
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null)
}

/// 课表域快照。所有读取均来自 SQLite / 领域缓存，不打开教务网络连接。
pub(crate) fn load(state: &AppState, date: &str) -> Result<Value> {
    let conn = state.db.lock();
    let account = account_json(&conn)?;
    let account_id = account.get("id").and_then(Value::as_i64);
    let semesters = semesters_json(&conn, account_id)?;
    let range =
        current_semester_range(&conn)?.unwrap_or_else(|| (date.to_string(), date.to_string()));
    let schedule = serde_json::to_value(commands::campus_schedule_on(
        &conn,
        None,
        Some(range.0),
        Some(range.1),
    )?)?;
    let holiday_config = holiday::HolidayConfig::load(&conn);
    let holiday_years = current_semester_range(&conn)?
        .map(|(start, end)| holiday::years_of(&start, &end))
        .unwrap_or_default();
    let plan = holiday::plan_from_cache(&conn, &holiday_years, &holiday_config);
    let holiday_view = json!({
        "enabled": holiday_config.enabled,
        "overrides": holiday_config.overrides,
        "makeups": plan.makeups(),
        "years": holiday_years,
    });
    let audit = rescue::recent(&conn, 500)?;
    let mut hub = GrabHub::default();
    let enabled = crate::db::meta_get(&conn, grab::ENABLED_KEY).as_deref() == Some("1");
    hub.set_enabled_flag(enabled);
    let grab_state = grab::snapshot(&conn, &hub)?;
    let program = account_id
        .map(|id| cached_value(&conn, &format!("campus_program:{id}")))
        .unwrap_or(Value::Null);
    let systems = provider::list_info()
        .into_iter()
        .map(|system| {
            json!({
                "kind": system.kind,
                "name": system.name,
                "shortName": system.short_name,
                "vendor": system.vendor,
                "defaultBaseUrl": system.default_base_url,
                "baseUrlHint": system.base_url_hint,
                "loginStrategy": system.login_strategy,
                "bizTypeId": system.biz_type_id,
                "mayRequireCaptcha": system.may_require_captcha,
                "capabilities": {
                    "courseDetail": system.capabilities.course_detail,
                    "program": system.capabilities.program,
                    "lessonSearch": system.capabilities.lesson_search,
                    "courseSelect": system.capabilities.course_select,
                },
            })
        })
        .collect::<Vec<_>>();
    let select_status = cached_value(&conn, "native.course_select_status");
    let select_turn =
        crate::db::meta_get(&conn, "native.course_select_turn").filter(|value| !value.is_empty());
    let lessons = cached_value(&conn, "native.course_select_lessons");
    let lesson_search = cached_value(&conn, "native.lesson_search");
    Ok(json!({
        "date": date,
        "systems": systems,
        "account": account,
        "semesters": semesters,
        "schedule": schedule,
        "holiday": holiday_view,
        "audit": audit,
        "grab": grab_state,
        "grabSettings": grab::load_settings(&conn)?,
        "program": program,
        "selectStatus": select_status,
        "selectTurn": select_turn,
        "lessons": lessons,
        "lessonSearch": lesson_search,
    }))
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn require_credentials(conn: &Connection) -> Result<AccountCredentials> {
    account_credentials(conn)?.ok_or_else(|| {
        ReinError::Message("还没有绑定教务系统账号，请先在「课表配置」里登录".into())
    })
}

fn semester_name(remote: &RemoteSemester) -> String {
    if let Some(name) = remote
        .name_en
        .as_deref()
        .filter(|name| !name.trim().is_empty())
    {
        return name.to_string();
    }
    match (remote.school_year.as_deref(), remote.season.as_deref()) {
        (Some(year), Some(season)) => format!("{year} {season}"),
        (Some(year), None) => year.to_string(),
        (None, Some(season)) => season.to_string(),
        (None, None) => format!("学期 {}", remote.id),
    }
}

fn semester_bounds(remote: &RemoteSemester) -> Option<(NaiveDate, NaiveDate)> {
    let start = NaiveDate::parse_from_str(remote.start_date.as_deref()?, "%Y-%m-%d").ok()?;
    let end = remote
        .end_date
        .as_deref()
        .and_then(|raw| NaiveDate::parse_from_str(raw, "%Y-%m-%d").ok())
        .unwrap_or_else(|| start + chrono::Duration::weeks(20));
    Some((start, end))
}

impl crate::native::NativeStore {
    pub fn campus_captcha(
        &self,
        system_kind: String,
        base_url: String,
        login_name: String,
    ) -> Result<Value> {
        let spec = provider::spec(&system_kind)
            .ok_or_else(|| ReinError::Message(format!("未知的学校系统：{system_kind}")))?;
        let key = format!("{}|{}", base_url.trim(), login_name.trim());
        let mut session = Session::new(base_url.trim(), CookieJar::default());
        let mut adapter = AnyAdapter::new(spec, &mut session);
        adapter.warm_login_session()?;
        let image = adapter.fetch_captcha()?;
        let pending_key = key.clone();
        let jar = session.jar().clone();
        *PENDING_LOGIN.lock().unwrap() = Some((pending_key, jar));
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(image.as_bytes())
            .map_err(|error| ReinError::Message(format!("验证码图片读取失败：{error}")))?;
        let dir = native_data_dir()?;
        std::fs::create_dir_all(&dir)?;
        let path = dir.join("campus_captcha.jpg");
        std::fs::write(&path, bytes)?;
        Ok(json!({ "path": path.to_string_lossy(), "key": key }))
    }

    pub fn campus_login(
        &self,
        system_kind: String,
        base_url: String,
        login_name: String,
        password: String,
        captcha: String,
        save_password: bool,
    ) -> Result<Value> {
        let spec = provider::spec(&system_kind)
            .ok_or_else(|| ReinError::Message(format!("未知的学校系统：{system_kind}")))?;
        let base = base_url.trim().trim_end_matches('/').to_string();
        let login_name = login_name.trim().to_string();
        if login_name.is_empty() {
            return Err(ReinError::Message("学号不能为空".into()));
        }
        let key = format!("{base}|{login_name}");
        let plain = {
            let conn = self.state.db.lock();
            let existing: Option<String> = conn
                .query_row(
                    "SELECT password FROM campus_accounts WHERE base_url = ?1 AND login_name = ?2",
                    rusqlite::params![base, login_name],
                    |row| row.get::<_, Option<String>>(0),
                )
                .ok()
                .flatten()
                .filter(|value| !value.is_empty());
            if password.is_empty() {
                existing.ok_or_else(|| {
                    ReinError::Message("请输入密码（该账号没有保存密码，无法自动重登）".into())
                })?
            } else {
                password
            }
        };
        let jar = {
            let mut slot = PENDING_LOGIN.lock().unwrap();
            match slot.as_ref() {
                Some((pending_key, jar)) if pending_key == &key => {
                    let jar = jar.clone();
                    *slot = None;
                    jar
                }
                _ => CookieJar::default(),
            }
        };
        let mut session = Session::new(&base, jar);
        let outcome = {
            let mut adapter = AnyAdapter::new(spec, &mut session);
            adapter.login(&login_name, &plain, &captcha)?
        };
        if !outcome.ok {
            return Ok(serde_json::to_value(outcome)?);
        }
        let now = now_iso();
        let conn = self.state.db.lock();
        conn.execute(
            "INSERT INTO campus_accounts \
             (system_kind, base_url, login_name, password, cookies, session_at, save_password, active, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?6, ?6) \
             ON CONFLICT(base_url, login_name) DO UPDATE SET system_kind = excluded.system_kind, \
               password = excluded.password, cookies = excluded.cookies, session_at = excluded.session_at, \
               save_password = excluded.save_password, active = 1, updated_at = excluded.updated_at",
            rusqlite::params![spec.kind, base, login_name, save_password.then_some(plain), session.jar().to_json(), now, save_password],
        )?;
        conn.execute(
            "UPDATE campus_accounts SET active = 0 WHERE base_url <> ?1 OR login_name <> ?2",
            rusqlite::params![base, login_name],
        )?;
        drop(conn);
        self.route_data(
            "/campus/settings",
            &Local::now().date_naive().format("%Y-%m-%d").to_string(),
        )
    }

    pub fn campus_sync(&self, date: String) -> Result<Value> {
        let (account, wanted_remote) = {
            let conn = self.state.db.lock();
            let account = require_credentials(&conn)?;
            let wanted = conn
                .query_row(
                    "SELECT remote_id FROM campus_semesters WHERE account_id = ?1 AND is_current = 1 LIMIT 1",
                    [account.id],
                    |row| row.get::<_, i64>(0),
                )
                .ok();
            (account, wanted)
        };
        let spec = provider::spec(
            &self
                .state
                .db
                .lock()
                .query_row(
                    "SELECT system_kind FROM campus_accounts WHERE id = ?1",
                    [account.id],
                    |row| row.get::<_, String>(0),
                )
                .map_err(|_| ReinError::Message("教务账号不存在".into()))?,
        )
        .ok_or_else(|| ReinError::Message("未知的学校系统".into()))?;
        let mut session = Session::new(
            &account.base_url,
            CookieJar::from_json(account.cookies.as_deref()),
        );
        let mut adapter = AnyAdapter::new(spec, &mut session);
        let page = adapter.fetch_page_vars(wanted_remote)?;
        let remote = page
            .semesters
            .iter()
            .find(|semester| Some(semester.id) == wanted_remote)
            .or_else(|| page.semesters.first())
            .cloned()
            .ok_or_else(|| ReinError::Message("教务没有返回学期".into()))?;
        let snapshot = adapter.fetch_timetable(remote.id)?;
        let cookies = session.jar().clone();
        let now = now_iso();
        let mut conn = self.state.db.lock();
        let transaction = conn.transaction()?;
        for semester in &page.semesters {
            let Some((start, end)) = semester_bounds(semester) else {
                continue;
            };
            transaction.execute(
                "INSERT INTO campus_semesters \
                 (account_id, remote_id, code, name, school_year, season, start_date, end_date, week_start_on_sunday, total_weeks, current_week, is_current) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) \
                 ON CONFLICT(account_id, remote_id) DO UPDATE SET code = excluded.code, name = excluded.name, \
                   school_year = excluded.school_year, season = excluded.season, start_date = excluded.start_date, \
                   end_date = excluded.end_date, week_start_on_sunday = excluded.week_start_on_sunday, \
                   total_weeks = excluded.total_weeks, current_week = excluded.current_week, is_current = excluded.is_current",
                rusqlite::params![
                    account.id, semester.id, semester.code, semester_name(semester), semester.school_year,
                    semester.season, start.format("%Y-%m-%d").to_string(), end.format("%Y-%m-%d").to_string(),
                    semester.week_start_on_sunday.unwrap_or(false),
                    ((end - start).num_days() / 7 + 1).max(1),
                    Local::now().date_naive().signed_duration_since(start).num_days() / 7 + 1,
                    semester.id == remote.id,
                ],
            )?;
        }
        let semester_id: i64 = transaction.query_row(
            "SELECT id FROM campus_semesters WHERE account_id = ?1 AND remote_id = ?2",
            rusqlite::params![account.id, remote.id],
            |row| row.get(0),
        )?;
        transaction.execute(
            "DELETE FROM campus_sessions WHERE account_id = ?1 AND semester_id = ?2",
            rusqlite::params![account.id, semester_id],
        )?;
        let mut course_ids = std::collections::HashMap::new();
        for activity in &snapshot.activities {
            let Some(lesson_id) = activity.lesson_id else {
                continue;
            };
            let course_id = if let Some(course_id) = course_ids.get(&lesson_id) {
                *course_id
            } else {
                transaction.execute(
                    "INSERT INTO campus_courses \
                     (account_id, semester_id, remote_lesson_id, course_code, course_name, lesson_code, lesson_name, teachers, credits, course_type, color) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
                     ON CONFLICT(account_id, semester_id, remote_lesson_id) DO UPDATE SET course_code = excluded.course_code, \
                       course_name = excluded.course_name, lesson_code = excluded.lesson_code, lesson_name = excluded.lesson_name, \
                       teachers = excluded.teachers, credits = excluded.credits, course_type = excluded.course_type, color = excluded.color",
                    rusqlite::params![
                        account.id, semester_id, lesson_id, activity.course_code,
                        activity.course_name.clone().unwrap_or_else(|| "未命名课程".into()),
                        activity.lesson_code, activity.lesson_name,
                        serde_json::to_string(&activity.teachers)?, activity.credits,
                        activity.course_type.as_ref().and_then(|kind| kind.name_zh.clone()), activity.bgc,
                    ],
                )?;
                let id = transaction.query_row(
                    "SELECT id FROM campus_courses WHERE account_id = ?1 AND semester_id = ?2 AND remote_lesson_id = ?3",
                    rusqlite::params![account.id, semester_id, lesson_id],
                    |row| row.get::<_, i64>(0),
                )?;
                course_ids.insert(lesson_id, id);
                id
            };
            let Some(weekday) = activity.weekday else {
                continue;
            };
            let weeks_key = serde_json::to_string(&activity.week_indexes)?;
            transaction.execute(
                "INSERT INTO campus_sessions \
                 (account_id, semester_id, course_id, weekday, start_unit, end_unit, start_time, end_time, weeks, weeks_key, weeks_str, room, building, campus, teachers) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15) \
                 ON CONFLICT(account_id, semester_id, course_id, weekday, start_unit, start_time, weeks_key) DO UPDATE SET \
                   end_unit = excluded.end_unit, end_time = excluded.end_time, weeks = excluded.weeks, weeks_str = excluded.weeks_str, \
                   room = excluded.room, building = excluded.building, campus = excluded.campus, teachers = excluded.teachers",
                rusqlite::params![
                    account.id, semester_id, course_id, weekday, activity.start_unit.unwrap_or(0), activity.end_unit.unwrap_or(0),
                    activity.start_time.clone().unwrap_or_default(), activity.end_time.clone().unwrap_or_default(),
                    weeks_key, weeks_key, activity.weeks_str, activity.room, activity.building, activity.campus,
                    serde_json::to_string(&activity.teachers)?,
                ],
            )?;
        }
        transaction.execute(
            "UPDATE campus_accounts SET cookies = ?1, session_at = ?2, student_id = ?3, student_code = ?4, \
             student_name = ?5, department = ?6, major = ?7, adminclass = ?8, grade = ?9, total_credits = ?10, \
             last_sync_at = ?2, updated_at = ?2 WHERE id = ?11",
            rusqlite::params![
                cookies.to_json(), now, snapshot.student_id, snapshot.student_code, snapshot.student_name,
                snapshot.department, snapshot.major, snapshot.adminclass, snapshot.grade, snapshot.total_credits, account.id,
            ],
        )?;
        crate::db::meta_del(&transaction, commands::SESSIONS_NEED_RESYNC)?;
        transaction.commit()?;
        drop(conn);
        self.route_data("/campus/schedule", &date)
    }

    pub fn campus_refresh_program(&self, date: String) -> Result<Value> {
        let account = {
            let conn = self.state.db.lock();
            require_credentials(&conn)?
        };
        let student_id = account
            .student_id
            .clone()
            .ok_or_else(|| ReinError::Message("缺少学生标识，请先同步一次课表".into()))?;
        let system_kind: String = self
            .state
            .db
            .lock()
            .query_row(
                "SELECT system_kind FROM campus_accounts WHERE id = ?1",
                [account.id],
                |row| row.get(0),
            )
            .map_err(|_| ReinError::Message("教务账号不存在".into()))?;
        let spec = provider::spec(&system_kind)
            .ok_or_else(|| ReinError::Message("未知的学校系统".into()))?;
        let mut session = Session::new(
            &account.base_url,
            CookieJar::from_json(account.cookies.as_deref()),
        );
        let raw = {
            let mut adapter = AnyAdapter::new(spec, &mut session);
            adapter.fetch_program_info(&student_id)?
        };
        let conn = self.state.db.lock();
        crate::db::meta_set(
            &conn,
            &format!("campus_program:{}", account.id),
            &serde_json::to_string(&raw)?,
        )?;
        drop(conn);
        self.route_data("/campus/program", &date)
    }

    pub fn campus_refresh_select(
        &self,
        date: String,
        turn_id: Option<String>,
        keyword: String,
    ) -> Result<Value> {
        let account = {
            let conn = self.state.db.lock();
            require_credentials(&conn)?
        };
        let student_id = account
            .student_id
            .as_deref()
            .and_then(|value| value.parse::<i64>().ok())
            .ok_or_else(|| ReinError::Message("缺少学生标识，请先同步一次课表".into()))?;
        let mut session = Session::new(
            &account.base_url,
            CookieJar::from_json(account.cookies.as_deref()),
        );
        let client = CourseSelectClient::acquire(&account.base_url, session.jar().clone())?;
        let server_time = client.server_time().unwrap_or_default();
        let turns = client.open_turns(student_id)?;
        let status = CourseSelectStatus {
            ready: true,
            reason: None,
            server_time: (!server_time.is_empty()).then_some(server_time),
            student_id: Some(student_id),
            student_code: None,
            student_name: None,
            turns: turns.clone(),
            entry_url: Some(client.entry_url()),
            production: provider::is_production_base(&account.base_url),
        };
        let selected_turn = turn_id
            .as_deref()
            .and_then(|id| turns.iter().find(|turn| matcher_id(&turn.id) == id))
            .or_else(|| turns.iter().find(|turn| turn.allow_enter))
            .or_else(|| turns.first());
        let mut lessons = Vec::new();
        if let Some(turn) = selected_turn {
            let id = matcher_id(&turn.id);
            let keyword = keyword.trim().to_string();
            let query = if keyword.is_empty() {
                LessonQuery::default()
            } else {
                LessonQuery {
                    course_name_or_code: Some(keyword.clone()),
                    lesson_name_or_code: Some(keyword.clone()),
                    teacher_name_or_code: Some(keyword.clone()),
                    sort_field: Some("lessonAssoc".into()),
                    sort_type: Some("ASC".into()),
                    ..Default::default()
                }
            };
            lessons = client.query_lesson(student_id, &id, &query)?;
            if !keyword.is_empty() && lessons.is_empty() {
                lessons = client.query_lesson(student_id, &id, &LessonQuery::default())?;
            }
            let _ = session;
        }
        let conn = self.state.db.lock();
        crate::db::meta_set(
            &conn,
            "native.course_select_status",
            &serde_json::to_string(&status)?,
        )?;
        crate::db::meta_set(
            &conn,
            "native.course_select_lessons",
            &serde_json::to_string(&lessons)?,
        )?;
        crate::db::meta_set(
            &conn,
            "native.course_select_turn",
            &selected_turn
                .map(|turn| matcher_id(&turn.id))
                .unwrap_or_default(),
        )?;
        drop(conn);
        self.route_data("/campus/course-select", &date)
    }

    pub fn campus_set_semester(&self, semester_id: i64, date: String) -> Result<Value> {
        let mut conn = self.state.db.lock();
        let account_id: i64 = conn.query_row(
            "SELECT id FROM campus_accounts WHERE active = 1",
            [],
            |row| row.get(0),
        )?;
        let transaction = conn.transaction()?;
        let exists: bool = transaction
            .query_row(
                "SELECT 1 FROM campus_semesters WHERE account_id = ?1 AND id = ?2",
                rusqlite::params![account_id, semester_id],
                |_| Ok(true),
            )
            .is_ok();
        if !exists {
            return Err(ReinError::Message("学期不存在，请先同步课表".into()));
        }
        transaction.execute(
            "UPDATE campus_semesters SET is_current = 0 WHERE account_id = ?1",
            [account_id],
        )?;
        transaction.execute(
            "UPDATE campus_semesters SET is_current = 1 WHERE id = ?1",
            [semester_id],
        )?;
        transaction.commit()?;
        drop(conn);
        self.route_data("/campus/settings", &date)
    }

    pub fn campus_set_holiday(
        &self,
        enabled: bool,
        overrides: String,
        date: String,
    ) -> Result<Value> {
        let parsed = serde_json::from_str::<std::collections::BTreeMap<String, i64>>(&overrides)
            .map_err(|_| ReinError::Message("调休覆盖数据格式不正确".into()))?;
        let config = holiday::HolidayConfig {
            enabled,
            overrides: parsed,
        };
        let conn = self.state.db.lock();
        config.save(&conn)?;
        drop(conn);
        self.route_data("/campus/settings", &date)
    }

    pub fn campus_logout(&self, date: String) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute("UPDATE campus_accounts SET cookies = NULL, session_at = NULL, updated_at = ?1 WHERE active = 1", [now_iso()])?;
        drop(conn);
        self.route_data("/campus/settings", &date)
    }

    pub fn campus_delete_account(&self, date: String) -> Result<Value> {
        let conn = self.state.db.lock();
        conn.execute("DELETE FROM todos WHERE course_session_id IN (SELECT id FROM campus_sessions WHERE account_id = (SELECT id FROM campus_accounts WHERE active = 1))", [])?;
        conn.execute("DELETE FROM campus_accounts WHERE active = 1", [])?;
        drop(conn);
        self.route_data("/campus/settings", &date)
    }

    pub fn campus_grab_action(&self, id: i64, action: String, date: String) -> Result<Value> {
        let conn = self.state.db.lock();
        match action.as_str() {
            "remove" => {
                grab::delete_task(&conn, id)?;
            }
            "pause" => {
                grab::set_status(&conn, id, GRAB_PAUSED)?;
            }
            "cancel" => {
                grab::set_status(&conn, id, GRAB_CANCELLED)?;
            }
            "retry" => {
                grab::set_status(&conn, id, GRAB_WAITING)?;
                conn.execute(
                    "UPDATE campus_grab_tasks SET next_at = ?1, finished_at = NULL WHERE id = ?2",
                    rusqlite::params![chrono::Utc::now().timestamp_millis(), id],
                )?;
            }
            _ => return Err(ReinError::Message("未知的抢课任务操作".into())),
        }
        drop(conn);
        self.route_data("/campus/grab-tasks", &date)
    }

    pub fn campus_grab_bulk(&self, action: String, date: String) -> Result<Value> {
        let conn = self.state.db.lock();
        let account_id: Option<i64> = conn
            .query_row(
                "SELECT id FROM campus_accounts WHERE active = 1",
                [],
                |row| row.get(0),
            )
            .ok();
        if let Some(account_id) = account_id {
            match action.as_str() {
                "pause" => conn.execute("UPDATE campus_grab_tasks SET status = 'paused' WHERE account_id = ?1 AND status IN ('waiting','running')", [account_id])?,
                "resume" => conn.execute("UPDATE campus_grab_tasks SET status = 'waiting', next_at = ?1 WHERE account_id = ?2 AND status = 'paused'", rusqlite::params![chrono::Utc::now().timestamp_millis(), account_id])?,
                "clear" => grab::clear_finished(&conn, account_id)?,
                _ => return Err(ReinError::Message("未知的批量操作".into())),
            };
        }
        drop(conn);
        self.route_data("/campus/grab-tasks", &date)
    }

    pub fn campus_grab_enqueue(
        &self,
        date: String,
        turn_id: String,
        target: Value,
        mode: String,
        window_wall: Option<String>,
        window_end_wall: Option<String>,
    ) -> Result<Value> {
        let target = serde_json::from_value::<GrabTargetInput>(target)
            .map_err(|error| ReinError::Message(format!("抢课目标格式不正确：{error}")))?;
        let conn = self.state.db.lock();
        let account_id: i64 = conn.query_row(
            "SELECT id FROM campus_accounts WHERE active = 1",
            [],
            |row| row.get(0),
        )?;
        grab::insert_task(
            &conn,
            account_id,
            &turn_id,
            None,
            &target,
            if mode == "direct" {
                "direct"
            } else {
                "predicate"
            },
            window_wall.as_deref(),
            window_end_wall.as_deref(),
        )?;
        drop(conn);
        self.route_data("/campus/course-select", &date)
    }

    pub fn campus_grab_enqueue_many(
        &self,
        date: String,
        turn_id: String,
        targets: Vec<Value>,
        mode: String,
    ) -> Result<Value> {
        if targets.is_empty() {
            return Err(ReinError::Message("请先选择至少一个教学班".into()));
        }
        let mut conn = self.state.db.lock();
        let account_id: i64 = conn.query_row(
            "SELECT id FROM campus_accounts WHERE active = 1",
            [],
            |row| row.get(0),
        )?;
        let tx = conn.transaction()?;
        for target in targets {
            let target = serde_json::from_value::<GrabTargetInput>(target)
                .map_err(|error| ReinError::Message(format!("抢课目标格式不正确：{error}")))?;
            grab::insert_task(
                &tx,
                account_id,
                &turn_id,
                None,
                &target,
                if mode == "direct" { "direct" } else { "predicate" },
                None,
                None,
            )?;
        }
        tx.commit()?;
        drop(conn);
        self.route_data("/campus/course-select", &date)
    }

    pub fn campus_grab_intent(
        &self,
        date: String,
        action: String,
        id: i64,
        query: String,
        turn_id: Option<String>,
        spread: bool,
    ) -> Result<Value> {
        let conn = self.state.db.lock();
        let account_id: i64 = conn.query_row(
            "SELECT id FROM campus_accounts WHERE active = 1",
            [],
            |row| row.get(0),
        )?;
        match action.as_str() {
            "add" => {
                grab::insert_intent(
                    &conn,
                    account_id,
                    turn_id.as_deref(),
                    None,
                    query.trim(),
                    "predicate",
                    spread,
                )?;
            }
            "remove" => {
                grab::delete_intent(&conn, id)?;
            }
            "now" => {
                grab::reset_intent(&conn, id)?;
            }
            _ => return Err(ReinError::Message("未知的抢课计划操作".into())),
        }
        drop(conn);
        self.route_data("/campus/course-select", &date)
    }

    pub fn campus_save_grab_settings(&self, settings: Value, date: String) -> Result<Value> {
        let settings = serde_json::from_value::<GrabSettings>(settings)
            .map_err(|error| ReinError::Message(format!("抢课节奏格式不正确：{error}")))?;
        let conn = self.state.db.lock();
        grab::save_settings(&conn, &settings)?;
        drop(conn);
        self.route_data("/campus/course-select", &date)
    }
}

fn matcher_id(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        Value::Number(value) => value.to_string(),
        _ => String::new(),
    }
}

fn native_data_dir() -> Result<std::path::PathBuf> {
    if let Some(raw) = std::env::var_os("REIN_DATA_DIR") {
        let raw = raw.to_string_lossy();
        let raw = raw.trim();
        if !raw.is_empty() {
            let path = std::path::PathBuf::from(raw);
            return Ok(if path.is_absolute() {
                path
            } else {
                std::env::current_dir()?.join(path)
            });
        }
    }
    let root = std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .map(std::path::PathBuf::from)
        .ok_or_else(|| ReinError::Message("无法定位应用数据目录".into()))?;
    Ok(root.join("com.gozaoo.rein"))
}

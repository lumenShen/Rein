use std::collections::HashMap;
use std::path::Path;

use rusqlite::Connection;
use serde_json::{json, Value};

use crate::error::{ReinError, Result};
use crate::modules::connected_apps::models::{
    ConnectedAppStatus, NativeAppStatus, NativePermission, NativeRoot, NativeStateFile,
};
use crate::modules::connected_apps::state;
use crate::modules::gateway::models::BindMode;
use crate::modules::gateway::store as gateway;
use crate::modules::healthsync::models::SyncStatus as HealthStatus;
use crate::modules::sync::models::{SyncPeerInfo, SyncSettings, SyncSettingsPatch, SyncStatus};
use crate::modules::sync::{self, identity};
use crate::modules::update;
use crate::state::AppState;

const FEATURES: &[(&str, &str, &str, Option<&str>, bool)] = &[
    ("nutrition", "营养", "记饮食、食物库与营养全览", None, true),
    ("ledger", "记账", "流水、预算与月度结余", None, true),
    ("focus", "专注", "番茄计时常驻 · 专注记录", None, true),
    ("voice", "语音", "实时转写与 AI 纪要", None, true),
    ("record", "录音", "录音台 · 附加到待办", None, true),
    ("sync", "设备", "设备间端到端加密同步", None, true),
    ("sports", "运动", "训练课程、跑步模式与运动记录", None, true),
    ("campus", "课表", "教务课表同步与时间线投影", None, true),
    (
        "campus-grab",
        "抢课",
        "自动选课 · 窗口监听 · 任务队列",
        Some("campus"),
        false,
    ),
    (
        "program",
        "健康方案",
        "三档方案基线、日程展开与复盘调参",
        None,
        true,
    ),
];

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
        row.get(0)
    })
    .unwrap_or(0)
}

fn sync_status(conn: &Connection) -> Result<SyncStatus> {
    let me = identity::ensure(conn)?;
    let mut statement = conn.prepare(
        "SELECT device, name, x25519_pub, last_seen, path, last_seq_sent, last_seq_ack \
         FROM sync_peers ORDER BY last_seen DESC",
    )?;
    let peers = statement
        .query_map([], |row| {
            let device: String = row.get(0)?;
            let public: String = row.get(2)?;
            let decoded = identity::decode_public(&public);
            Ok(SyncPeerInfo {
                short: identity::short(&device),
                fingerprint: decoded
                    .map(|key| identity::fingerprint(&key))
                    .unwrap_or_default(),
                device,
                name: row.get(1)?,
                path: row.get(4)?,
                last_seen: row.get(3)?,
                seq_sent: row.get(5)?,
                seq_ack: row.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let group_id = crate::db::meta_get(conn, "group_id").filter(|value| !value.is_empty());
    Ok(SyncStatus {
        device_short: identity::short(&me.device_id),
        fingerprint: identity::fingerprint(&me.public),
        device_id: me.device_id,
        device_name: me.name,
        in_group: group_id.is_some() || !peers.is_empty(),
        group_id,
        peers,
        objects: count(conn, "sync_objects"),
        tombstones: conn
            .query_row(
                "SELECT COUNT(*) FROM sync_objects WHERE deleted = 1",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0),
        log_len: count(conn, "sync_log"),
        pending: sync::pending_count(),
        stale_tables: sync::engine::stale_tables(conn).unwrap_or(-1),
        conflicts: count(conn, "sync_conflicts"),
        last_at: crate::db::meta_get(conn, "last_at").and_then(|value| value.parse().ok()),
        last_path: crate::db::meta_get(conn, "last_path").filter(|value| !value.is_empty()),
        last_up: crate::db::meta_get(conn, "last_up")
            .and_then(|value| value.parse().ok())
            .unwrap_or(0),
        last_down: crate::db::meta_get(conn, "last_down")
            .and_then(|value| value.parse().ok())
            .unwrap_or(0),
    })
}

fn desktop_native_state(conn: &Connection) -> NativeStateFile {
    let mut native = NativeStateFile::default();
    let home = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from);
    for spec in state::APP_SPECS
        .iter()
        .filter(|spec| spec.platform == state::current_platform())
    {
        let mut status = NativeAppStatus {
            supported: Some(true),
            available: Some(true),
            detail: None,
            ..Default::default()
        };
        if spec.id == "win-terminal" || spec.id == "mac-terminal" || spec.id == "linux-terminal" {
            status.permissions.push(NativePermission {
                key: "shell".into(),
                granted: true,
            });
        } else if spec.id == "win-local" {
            let roots = crate::db::meta_get(conn, "connected_apps.local_roots")
                .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
                .unwrap_or_default();
            for (index, root) in roots.iter().enumerate() {
                status.roots.push(NativeRoot {
                    id: index.to_string(),
                    label: root.clone(),
                    path: Some(root.clone()),
                    writable: true,
                });
            }
            status.permissions.push(NativePermission {
                key: "folder_read".into(),
                granted: !roots.is_empty(),
            });
        } else if spec.requires_root {
            let folder = match spec.id {
                "win-desktop" | "mac-desktop" | "linux-desktop" => "Desktop",
                "win-documents" | "linux-documents" => "Documents",
                "win-downloads" => "Downloads",
                _ => "",
            };
            if let (Some(home), false) = (home.as_ref(), folder.is_empty()) {
                let path = home.join(folder);
                if path.is_dir() {
                    status.roots.push(NativeRoot {
                        id: folder.to_lowercase(),
                        label: folder.into(),
                        path: Some(path.to_string_lossy().into_owned()),
                        writable: true,
                    });
                }
            }
            status.permissions.push(NativePermission {
                key: "folder_read".into(),
                granted: true,
            });
        }
        native.apps.insert(spec.id.to_string(), status);
    }
    native
}

fn connected_statuses(conn: &Connection) -> Vec<ConnectedAppStatus> {
    let enabled = crate::modules::connected_apps::store::enabled_map(conn);
    let ai = crate::modules::connected_apps::store::ai_map(conn);
    let write = crate::modules::connected_apps::store::write_map(conn);
    let native = desktop_native_state(conn);
    state::build_statuses(Some(&native), &enabled, &ai, &write)
}

fn gateway_status(conn: &Connection) -> Value {
    let clients = gateway::list_clients(conn).unwrap_or_default();
    let clients = clients
        .into_iter()
        .filter(|client| client.is_authorized())
        .map(|client| {
            json!({
                "clientId": client.client_id,
                "name": client.name,
                "grant": if client.token_hash.is_some() { "always" } else { "session" },
                "scopes": client.scopes.to_strings(),
                "lastSeen": client.last_seen_at,
                "online": false,
                "ip": client.last_ip,
            })
        })
        .collect::<Vec<_>>();
    let blocked = gateway::list_blocked_origins(conn, 100).unwrap_or_default();
    json!({
        "enabled": gateway::get_enabled(conn),
        "bindMode": gateway::get_bind_mode(conn).as_str(),
        "port": gateway::get_port(conn),
        "pairToken": gateway::get_pair_token(conn),
        "pendingCount": 0,
        "clients": clients,
        "blocked": blocked,
        "allowedOrigins": gateway::get_allowed_origins(conn),
        "blockedOrigins": gateway::list_blocked_origins(conn, 100).unwrap_or_default(),
        "audit": gateway::list_audit(conn, 20).unwrap_or_default(),
    })
}

fn health_status(conn: &Connection) -> HealthStatus {
    HealthStatus {
        supported: false,
        availability: "unavailable".into(),
        read_granted: false,
        write_granted: false,
        granted_categories: HashMap::new(),
        push_enabled: crate::db::meta_get(conn, "health_sync.push_enabled").as_deref() == Some("1"),
        last_sync_at: crate::db::meta_get(conn, "health_sync.last_sync_at"),
        imported_count: conn
            .query_row(
                "SELECT COUNT(*) FROM workouts WHERE source = 'health_connect'",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0),
        exported_count: conn
            .query_row(
                "SELECT COUNT(*) FROM workouts WHERE source = 'local' AND external_id IS NOT NULL",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0),
        auto_window_start: conn
            .query_row(
                "SELECT MIN(date) FROM workouts WHERE source = 'health_connect'",
                [],
                |row| row.get(0),
            )
            .ok()
            .flatten(),
    }
}

fn clear_groups(
    scope: &str,
) -> &'static [(
    &'static str,
    &'static [&'static str],
    &'static [&'static str],
)] {
    match scope {
        "cache" => &[
            ("更新安装包缓存", &[], &["updates"]),
            ("嵌入模型文件（需要时重新下载）", &[], &["models"]),
        ],
        "ai" => &[
            ("AI 聊天会话", &["ai_chats", "ai_chat_messages"], &[]),
            ("AI 长期记忆", &["kb_memories", "kb_memory_diffs"], &[]),
            ("AI 用量统计", &["ai_usage"], &[]),
            ("语音纪要与录音", &["voice_memos"], &["voice_sessions"]),
        ],
        "business" => &[
            (
                "饮食记录与食物库",
                &["meal_logs", "foods", "food_units"],
                &[],
            ),
            (
                "训练记录与逐组数据",
                &["workouts", "workout_sets", "workout_sessions"],
                &[],
            ),
            ("训练课程", &["workout_plans"], &[]),
            ("动作库", &["exercises", "exercise_guides"], &[]),
            ("待办", &["todos"], &[]),
            (
                "记账流水与预算",
                &["ledger_entries", "ledger_settings"],
                &[],
            ),
            (
                "身体指标与目标参数",
                &["body_metrics", "profile", "calc_params"],
                &[],
            ),
            (
                "第三方健康数据镜像",
                &["health_metrics", "health_sync_tombstones"],
                &[],
            ),
            (
                "健康方案、菜单与采购勾选",
                &[
                    "programs",
                    "program_meals",
                    "recipe_prefs",
                    "shopping_checks",
                ],
                &[],
            ),
            ("番茄钟记录", &["pomodoro_sessions"], &[]),
            (
                "校园课表、抢课任务与选课记录",
                &[
                    "campus_accounts",
                    "campus_semesters",
                    "campus_courses",
                    "campus_sessions",
                    "campus_period_slots",
                    "campus_grab_tasks",
                    "campus_grab_intents",
                    "campus_ai_actions",
                ],
                &[],
            ),
        ],
        _ => &[
            (
                "全部业务数据",
                &[
                    "meal_logs",
                    "foods",
                    "food_units",
                    "workouts",
                    "workout_sets",
                    "workout_sessions",
                    "workout_plans",
                    "exercises",
                    "exercise_guides",
                    "todos",
                    "ledger_entries",
                    "ledger_settings",
                    "body_metrics",
                    "profile",
                    "calc_params",
                    "health_metrics",
                    "health_sync_tombstones",
                    "programs",
                    "program_meals",
                    "recipe_prefs",
                    "shopping_checks",
                    "pomodoro_sessions",
                    "campus_accounts",
                    "campus_semesters",
                    "campus_courses",
                    "campus_sessions",
                    "campus_period_slots",
                    "campus_grab_tasks",
                    "campus_grab_intents",
                    "campus_ai_actions",
                ],
                &[],
            ),
            (
                "AI 聊天、长期记忆与语音纪要",
                &[
                    "ai_chats",
                    "ai_chat_messages",
                    "kb_memories",
                    "kb_memory_diffs",
                    "ai_usage",
                    "voice_memos",
                ],
                &["voice_sessions"],
            ),
            (
                "AI 配置",
                &["ai_models", "ai_providers", "ai_provider_models"],
                &[],
            ),
            ("外部访问", &["ext_clients", "ext_audit"], &[]),
            (
                "知识库",
                &[
                    "kb_files",
                    "kb_assets",
                    "kb_docs",
                    "kb_chunks",
                    "kb_vectors",
                    "kb_dirty",
                    "kb_settings",
                ],
                &["workspace"],
            ),
            (
                "多设备同步",
                &[
                    "sync_meta",
                    "sync_objects",
                    "sync_map",
                    "sync_log",
                    "sync_peers",
                    "sync_conflicts",
                    "sync_blobs",
                ],
                &[],
            ),
            ("应用设置", &["app_meta"], &[]),
            ("缓存与救援脚本", &[], &["updates", "models", "rescue"]),
        ],
    }
}

fn dir_bytes(path: &Path) -> u64 {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return 0;
    };
    if metadata.is_file() {
        return metadata.len();
    }
    let mut total = 0;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            total += dir_bytes(&entry.path());
        }
    }
    total
}

fn clear_preview(conn: &Connection, scope: &str, dir: &Path) -> Value {
    let items = clear_groups(scope).iter().map(|(label, tables, dirs)| {
        let rows = tables.iter().map(|table| count(conn, table)).sum::<i64>();
        let bytes = dirs.iter().map(|name| dir_bytes(&dir.join(name))).sum::<u64>();
        json!({ "label": label, "count": if tables.is_empty() { Value::Null } else { json!(rows) }, "bytes": if dirs.is_empty() { Value::Null } else { json!(bytes) } })
    }).collect::<Vec<_>>();
    json!({ "scope": scope, "items": items, "restartsApp": scope != "cache" })
}

/// 设置域快照：真实 SQLite 偏好、连接状态、同步身份与更新缓存。
pub(crate) fn load(state: &AppState, _date: &str) -> Result<Value> {
    let conn = state.db.lock();
    let stored_modules = gateway::stored_modules(&conn);
    let features = FEATURES.iter().map(|(id, name, desc, parent, default_enabled)| {
        let enabled = stored_modules.as_ref().map(|modules| modules.iter().any(|module| module == id)).unwrap_or(*default_enabled);
        json!({ "id": id, "name": name, "desc": desc, "parent": parent, "defaultEnabled": default_enabled, "enabled": enabled })
    }).collect::<Vec<_>>();
    let enabled_count = features
        .iter()
        .filter(|feature| feature["enabled"].as_bool() == Some(true))
        .count();
    let sync = sync_status(&conn)?;
    let sync_settings = SyncSettings::load(&conn);
    let update_settings = update::load_settings(&conn);
    let update_check = crate::db::meta_get(&conn, "native.update_check")
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or(Value::Null);
    let online = crate::db::meta_get(&conn, "native.online_status")
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or(Value::Null);
    let dir = native_data_dir();
    let clear = dir
        .as_ref()
        .map(|dir| {
            ["cache", "ai", "business", "factory"]
                .into_iter()
                .map(|scope| clear_preview(&conn, scope, dir))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let float_enabled = crate::db::meta_get(&conn, "native.global_float").as_deref() != Some("0");
    Ok(json!({
        "platform": state::current_platform(),
        "currentVersion": env!("CARGO_PKG_VERSION"),
        "features": features,
        "featureEnabled": enabled_count,
        "featureTotal": FEATURES.len(),
        "appearance": {
            "perf": crate::db::meta_get(&conn, "native.appearance.perf").unwrap_or_else(|| "high".into()),
            "motion": crate::db::meta_get(&conn, "native.appearance.motion").unwrap_or_else(|| "default".into()),
            "theme": crate::db::meta_get(&conn, "native.appearance.theme").unwrap_or_else(|| "system".into()),
        },
        "float": { "enabled": float_enabled, "supported": true, "permitted": true, "visible": false },
        "connectedApps": connected_statuses(&conn),
        "gateway": gateway_status(&conn),
        "sync": sync,
        "syncSettings": sync_settings,
        "health": health_status(&conn),
        "update": {
            "currentVersion": env!("CARGO_PKG_VERSION"),
            "platform": update::platform_key(),
            "installSupported": update::install_supported(),
            "installHint": update::install_platform_hint(),
            "settings": update_settings,
            "check": update_check,
            "download": update::DownloadState::default(),
            "readyToInstall": false,
        },
        "online": online,
        "clear": clear,
    }))
}

pub(crate) fn set_theme(state: &AppState, theme: &str) -> Result<()> {
    if !matches!(theme, "system" | "light" | "dark") {
        return Err(ReinError::Message("未知的主题模式".into()));
    }
    let conn = state.db.lock();
    crate::db::meta_set(&conn, "native.appearance.theme", theme)?;
    Ok(())
}

pub(crate) fn shell_state(state: &AppState, date: &str) -> Result<Value> {
    use chrono::{Datelike, Duration, Local, NaiveDate};

    let conn = state.db.lock();
    let stored_modules = gateway::stored_modules(&conn);
    let raw_enabled: std::collections::HashSet<&str> = FEATURES
        .iter()
        .filter(|(id, _, _, _, default_enabled)| {
            stored_modules
                .as_ref()
                .map(|modules| modules.iter().any(|module| module == id))
                .unwrap_or(*default_enabled)
        })
        .map(|(id, _, _, _, _)| *id)
        .collect();
    let enabled_features: Vec<&str> = FEATURES
        .iter()
        .filter(|(id, _, _, parent, _)| {
            raw_enabled.contains(*id) && parent.map_or(true, |p| raw_enabled.contains(p))
        })
        .map(|(id, _, _, _, _)| *id)
        .collect();

    let perf = crate::db::meta_get(&conn, "native.appearance.perf").unwrap_or_else(|| "high".into());
    let motion =
        crate::db::meta_get(&conn, "native.appearance.motion").unwrap_or_else(|| "default".into());
    let theme =
        crate::db::meta_get(&conn, "native.appearance.theme").unwrap_or_else(|| "system".into());
    let home_view = crate::db::meta_get(&conn, "rein.homeView.v1")
        .filter(|view| matches!(view.as_str(), "bento" | "spine"))
        .unwrap_or_else(|| "bento".into());

    let day = NaiveDate::parse_from_str(date, "%Y-%m-%d")
        .unwrap_or_else(|_| Local::now().date_naive());
    let month_prefix = format!("{:04}-{:02}", day.year(), day.month());

    let (today_focus_min, today_focus_count): (i64, i64) = conn
        .query_row(
            "SELECT COALESCE(CAST(ROUND(SUM(duration_sec) / 60.0) AS INTEGER), 0), COUNT(*) \
             FROM pomodoro_sessions WHERE substr(started_at, 1, 10) = ?1",
            [date],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap_or((0, 0));

    let today_expense_cents: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(amount_cents), 0) FROM ledger_entries \
             WHERE date = ?1 AND kind = 'expense'",
            [date],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let month_expense_cents: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(amount_cents), 0) FROM ledger_entries \
             WHERE substr(date, 1, 7) = ?1 AND kind = 'expense'",
            [&month_prefix],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let month_income_cents: i64 = conn
        .query_row(
            "SELECT COALESCE(SUM(amount_cents), 0) FROM ledger_entries \
             WHERE substr(date, 1, 7) = ?1 AND kind = 'income'",
            [&month_prefix],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let mut recent_ledger = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, kind, category, amount_cents, note, date FROM ledger_entries \
         WHERE substr(date, 1, 7) = ?1 ORDER BY date DESC, id DESC LIMIT 3",
    ) {
        if let Ok(rows) = stmt.query_map([&month_prefix], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "kind": row.get::<_, String>(1)?,
                "category": row.get::<_, String>(2)?,
                "amountCents": row.get::<_, i64>(3)?,
                "note": row.get::<_, Option<String>>(4)?.unwrap_or_default(),
                "date": row.get::<_, String>(5)?,
            }))
        }) {
            for row in rows.flatten() {
                recent_ledger.push(row);
            }
        }
    }

    let monday = day - Duration::days(day.weekday().num_days_from_monday() as i64);
    let sunday = monday + Duration::days(6);
    let week_start = monday.format("%Y-%m-%d").to_string();
    let week_end = sunday.format("%Y-%m-%d").to_string();
    let (week_workout_minutes, week_workout_kcal, week_workout_count): (i64, i64, i64) = conn
        .query_row(
            "SELECT COALESCE(CAST(ROUND(SUM(duration_min)) AS INTEGER), 0), \
                    COALESCE(CAST(ROUND(SUM(kcal)) AS INTEGER), 0), \
                    COUNT(*) \
             FROM workouts WHERE date BETWEEN ?1 AND ?2",
            rusqlite::params![&week_start, &week_end],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap_or((0, 0, 0));
    let mut recent_workouts = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, name, workout_type, duration_min, source, date FROM workouts \
         ORDER BY date DESC, id DESC LIMIT 3",
    ) {
        if let Ok(rows) = stmt.query_map([], |row| {
            Ok(json!({
                "id": row.get::<_, i64>(0)?,
                "name": row.get::<_, String>(1)?,
                "workoutType": row.get::<_, String>(2)?,
                "durationMin": row.get::<_, f64>(3)?.round() as i64,
                "source": row.get::<_, Option<String>>(4)?.unwrap_or_else(|| "manual".into()),
                "date": row.get::<_, String>(5)?,
            }))
        }) {
            for row in rows.flatten() {
                recent_workouts.push(row);
            }
        }
    }

    let active_program: Value = conn
        .query_row(
            "SELECT id, start_date, weeks, blob_json FROM programs \
             WHERE status = 'active' ORDER BY id DESC LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .ok()
        .map(|(id, start_date, weeks, blob_json)| {
            let start = NaiveDate::parse_from_str(&start_date, "%Y-%m-%d").unwrap_or(day);
            let diff = (day - start).num_days();
            let weeks = weeks.max(1);
            let ended = diff >= weeks * 7;
            let upcoming = diff < 0;
            let week = if upcoming {
                1
            } else {
                ((diff / 7) + 1).clamp(1, weeks)
            };
            let blob = serde_json::from_str::<Value>(&blob_json).unwrap_or(Value::Null);
            let today_course = blob["days"]
                .as_array()
                .and_then(|days| days.iter().find(|item| item["date"].as_str() == Some(date)))
                .and_then(|item| {
                    if item["rest"].as_bool() == Some(true) {
                        Some("今天休息".to_string())
                    } else {
                        item["courseName"]
                            .as_str()
                            .map(|name| format!("今天 {name}"))
                    }
                });
            let today_label = if ended {
                "本期已结束".to_string()
            } else if upcoming {
                format!("{} 开跑", start_date.get(5..).unwrap_or(&start_date))
            } else {
                today_course.unwrap_or_else(|| "今天休息".to_string())
            };
            json!({
                "id": id,
                "heading": format!("第 {week} 周 / {weeks}"),
                "today": today_label,
                "ended": ended,
                "reviewDue": !upcoming && !ended && diff >= 6,
            })
        })
        .unwrap_or(Value::Null);

    Ok(json!({
        "enabledFeatures": enabled_features,
        "homeView": home_view,
        "appearance": {
            "perf": perf,
            "motion": motion,
            "theme": theme,
        },
        "todayFocusMin": today_focus_min,
        "todayFocusCount": today_focus_count,
        "todayExpenseCents": today_expense_cents,
        "monthExpenseCents": month_expense_cents,
        "monthIncomeCents": month_income_cents,
        "recentLedger": recent_ledger,
        "weekWorkoutMinutes": week_workout_minutes,
        "weekWorkoutKcal": week_workout_kcal,
        "weekWorkoutCount": week_workout_count,
        "recentWorkouts": recent_workouts,
        "activeProgram": active_program,
    }))
}

type UpdateCandidate = (String, String, String, Option<String>, Option<u64>, bool);

impl crate::native::NativeStore {
    pub fn settings_set_feature(&self, id: String, enabled: bool, date: String) -> Result<Value> {
        if !FEATURES.iter().any(|(feature, _, _, _, _)| feature == &id) {
            return Err(ReinError::Message("未知的功能模块".into()));
        }
        let conn = self.state.db.lock();
        let mut modules = gateway::stored_modules(&conn).unwrap_or_else(|| {
            FEATURES
                .iter()
                .filter(|(_, _, _, _, default)| *default)
                .map(|(id, _, _, _, _)| id.to_string())
                .collect()
        });
        if enabled && !modules.iter().any(|module| module == &id) {
            modules.push(id.clone());
        }
        if !enabled {
            modules.retain(|module| module != &id);
        }
        gateway::set_enabled_modules(&conn, &modules)?;
        if id == "campus-grab" {
            crate::db::meta_set(
                &conn,
                crate::modules::campus::grab::ENABLED_KEY,
                if enabled { "1" } else { "0" },
            )?;
        }
        drop(conn);
        self.route_data("/settings/features", &date)
    }

    pub fn settings_set_appearance(
        &self,
        perf: String,
        motion: String,
        date: String,
    ) -> Result<Value> {
        if !matches!(perf.as_str(), "low" | "high" | "ultra" | "extreme")
            || !matches!(motion.as_str(), "off" | "default" | "rich")
        {
            return Err(ReinError::Message("未知的外观档位".into()));
        }
        let conn = self.state.db.lock();
        crate::db::meta_set(&conn, "native.appearance.perf", &perf)?;
        crate::db::meta_set(&conn, "native.appearance.motion", &motion)?;
        drop(conn);
        self.route_data("/settings/appearance", &date)
    }

    pub fn settings_set_float(&self, enabled: bool, date: String) -> Result<Value> {
        let conn = self.state.db.lock();
        crate::db::meta_set(
            &conn,
            "native.global_float",
            if enabled { "1" } else { "0" },
        )?;
        drop(conn);
        self.route_data("/settings/float", &date)
    }

    pub fn settings_set_connected(
        &self,
        id: String,
        enabled: bool,
        ai: bool,
        write: bool,
        date: String,
    ) -> Result<Value> {
        let conn = self.state.db.lock();
        crate::modules::connected_apps::store::apply_patch(
            &conn,
            &id,
            &crate::modules::connected_apps::models::ConnectedAppPatch {
                enabled: Some(enabled),
                ai_enabled: Some(ai),
                write_allowed: Some(write),
                roots: None,
            },
            None,
        )?;
        drop(conn);
        self.route_data("/settings/apps", &date)
    }

    pub fn settings_gateway(
        &self,
        date: String,
        enabled: Option<bool>,
        bind_mode: Option<String>,
        port: Option<u16>,
        origins: Option<Vec<String>>,
        revoke: Option<String>,
    ) -> Result<Value> {
        let conn = self.state.db.lock();
        if let Some(enabled) = enabled {
            gateway::set_enabled(&conn, enabled)?;
        }
        if let Some(mode) = bind_mode {
            let mode = BindMode::parse(&mode)
                .ok_or_else(|| ReinError::Message("未知的绑定模式".into()))?;
            gateway::set_bind_mode(&conn, mode)?;
        }
        if let Some(port) = port {
            gateway::set_port(&conn, Some(port))?;
        }
        if let Some(origins) = origins {
            gateway::set_allowed_origins(&conn, &origins)?;
        }
        if let Some(client) = revoke {
            gateway::revoke_client(&conn, &client)?;
        }
        drop(conn);
        self.route_data("/settings/apps/external", &date)
    }

    pub fn settings_sync_settings(
        &self,
        auto: bool,
        interval_min: i64,
        device_name: Option<String>,
        date: String,
    ) -> Result<Value> {
        let conn = self.state.db.lock();
        SyncSettings::apply(
            &conn,
            SyncSettingsPatch {
                auto: Some(auto),
                interval_min: Some(interval_min),
                ..Default::default()
            },
        )?;
        if let Some(name) = device_name {
            identity::set_name(&conn, &name)?;
        }
        drop(conn);
        self.route_data("/settings/sync", &date)
    }

    pub fn settings_update_patch(&self, patch: Value, date: String) -> Result<Value> {
        let conn = self.state.db.lock();
        let mut settings = update::load_settings(&conn);
        if let Some(value) = patch.get("autoCheck").and_then(Value::as_bool) {
            settings.auto_check = value;
        }
        if let Some(value) = patch.get("checkIntervalHours").and_then(Value::as_i64) {
            settings.check_interval_hours = value.clamp(1, 168);
        }
        if let Some(value) = patch.get("channel").and_then(Value::as_str) {
            settings.channel = value.to_string();
        }
        if let Some(value) = patch.get("allowHttp").and_then(Value::as_bool) {
            settings.allow_http = value;
        }
        if let Some(value) = patch.get("silentInstall").and_then(Value::as_bool) {
            settings.silent_install = value;
        }
        if let Some(value) = patch.get("ignoredVersion").and_then(Value::as_str) {
            settings.ignored_version = (!value.is_empty()).then(|| value.to_string());
        }
        if let Some(sources) = patch.get("sources").and_then(Value::as_array) {
            settings.sources = serde_json::from_value(Value::Array(sources.clone()))?;
        }
        update::save_settings(&conn, &settings)?;
        drop(conn);
        self.route_data("/settings/update", &date)
    }

    pub fn settings_check_update(&self, date: String) -> Result<Value> {
        let settings = {
            let conn = self.state.db.lock();
            update::load_settings(&conn)
        };
        let current = env!("CARGO_PKG_VERSION").to_string();
        let platform = update::platform_key();
        let mut reports = Vec::new();
        let mut best: Option<UpdateCandidate> = None;
        for source in settings.active_sources() {
            let started = std::time::Instant::now();
            let result = fetch_manifest(&source.url, settings.allow_http);
            match result {
                Ok(manifest) => {
                    let version = manifest.get("version").and_then(Value::as_str).unwrap_or("").to_string();
                    let entry = manifest.get("platforms").and_then(|platforms| platforms.get(&platform));
                    let size = entry.and_then(|entry| entry.get("size")).and_then(Value::as_u64);
                    let signed = manifest.get("signature").is_some() || entry.and_then(|entry| entry.get("signature")).is_some();
                    let newer = version_newer(&version, &current);
                    if newer && best.as_ref().map_or(true, |(best, _, _, _, _, _)| version_newer(&version, best)) {
                        best = Some((version.clone(), source.name.clone(), source.id.clone(), manifest.get("notes").and_then(Value::as_str).map(str::to_string), size, manifest.get("mandatory").and_then(Value::as_bool).unwrap_or(false)));
                    }
                    reports.push(json!({ "id": source.id, "name": source.name, "kind": source.kind, "url": source.url, "ok": true, "version": version, "manifestSigned": signed, "error": null, "elapsedMs": started.elapsed().as_millis() }));
                }
                Err(error) => reports.push(json!({ "id": source.id, "name": source.name, "kind": source.kind, "url": source.url, "ok": false, "version": null, "manifestSigned": false, "error": error, "elapsedMs": started.elapsed().as_millis() })),
            }
        }
        let check = json!({
            "checkedAt": chrono::Utc::now().to_rfc3339(),
            "currentVersion": current,
            "platform": platform,
            "available": best.is_some(),
            "latestVersion": best.as_ref().map(|entry| entry.0.clone()),
            "notes": best.as_ref().and_then(|entry| entry.3.clone()),
            "publishedAt": null,
            "sizeBytes": best.as_ref().and_then(|entry| entry.4),
            "sourceId": best.as_ref().map(|entry| entry.2.clone()),
            "sourceName": best.as_ref().map(|entry| entry.1.clone()),
            "sources": reports,
            "mandatory": best.as_ref().map(|entry| entry.5).unwrap_or(false),
            "installSupported": update::install_supported(),
            "installHint": update::install_platform_hint(),
            "ignored": false,
            "downgradeBlocked": false,
        });
        let conn = self.state.db.lock();
        crate::db::meta_set(
            &conn,
            "native.update_check",
            &serde_json::to_string(&check)?,
        )?;
        drop(conn);
        self.route_data("/settings/update", &date)
    }

    pub fn settings_probe_online(&self, date: String) -> Result<Value> {
        let base = update::DEFAULT_SERVICE_BASE.trim_end_matches('/');
        let started = std::time::Instant::now();
        let agent = ureq::AgentBuilder::new()
            .timeout(std::time::Duration::from_secs(8))
            .build();
        let result = agent
            .get(&format!("{base}/health"))
            .set("Accept", "application/json")
            .call();
        let status = match result {
            Ok(response) => {
                let value: Value =
                    serde_json::from_str(&response.into_string().unwrap_or_default())
                        .unwrap_or(Value::Null);
                json!({ "baseUrl": base, "reachable": true, "currentRelease": value.get("channels").and_then(|channels| channels.as_array()).and_then(|channels| channels.iter().find(|channel| channel.get("channel").and_then(Value::as_str) == Some("stable"))).and_then(|channel| channel.get("current")).cloned().unwrap_or(Value::Null), "ai": value.get("ai"), "error": null, "elapsedMs": started.elapsed().as_millis() })
            }
            Err(error) => {
                json!({ "baseUrl": base, "reachable": false, "currentRelease": null, "ai": null, "error": error.to_string(), "elapsedMs": started.elapsed().as_millis() })
            }
        };
        let conn = self.state.db.lock();
        crate::db::meta_set(
            &conn,
            "native.online_status",
            &serde_json::to_string(&status)?,
        )?;
        drop(conn);
        self.route_data("/settings/update", &date)
    }

    pub fn settings_sync_run(&self) -> Result<Value> {
        let dir = native_data_dir()?;
        let conn = rusqlite::Connection::open(dir.join("rein.db"))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let me = identity::ensure(&conn)?;
        let store = sync::blobs::BlobStore::new(&dir);
        let (stats, errors) = sync::runner::run_all(&conn, &store, &me)?;
        Ok(json!({ "stats": stats, "errors": errors }))
    }

    pub fn settings_pair_start(&self) -> Result<Value> {
        use base64::Engine as _;
        let conn = self.state.db.lock();
        let me = identity::ensure(&conn)?;
        let base = sync::runner::server_base(&conn);
        if base.is_empty() {
            return Err(ReinError::Message(
                "还没配在线服务地址（设置 → 在线服务，与更新、模型网关共用同一台）".into(),
            ));
        }
        let value = post_json(
            &format!("{base}/api/v1/sync/pair"),
            &json!({ "device": me.device_id, "pub": base64::engine::general_purpose::STANDARD.encode(me.public) }),
        )?;
        let code = value
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if code.is_empty() {
            return Err(ReinError::Message(format!("服务没有给出同步码：{value}")));
        }
        crate::db::meta_set(&conn, "pair_code", &code)?;
        Ok(
            json!({ "code": code, "expiresAt": value.get("expiresAt").and_then(Value::as_i64).unwrap_or(0) }),
        )
    }

    pub fn settings_pair_poll(&self) -> Result<Value> {
        let conn = self.state.db.lock();
        let me = identity::ensure(&conn)?;
        let code = crate::db::meta_get(&conn, "pair_code").unwrap_or_default();
        if code.is_empty() {
            return Ok(json!({ "pending": false, "peer": null, "room": null }));
        }
        let base = sync::runner::server_base(&conn);
        let value = get_json(&format!("{base}/api/v1/sync/pair/{code}"))?;
        let device = value
            .get("peer")
            .and_then(|peer| peer.get("device"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let public = value
            .get("peer")
            .and_then(|peer| peer.get("pub"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let room = value.get("room").and_then(Value::as_str).unwrap_or("");
        if device.is_empty() || public.is_empty() || room.is_empty() {
            return Ok(json!({ "pending": true, "peer": null, "room": null }));
        }
        let paired = sync::runner::accept_pairing(&conn, &me, device, public, &code, room)?;
        crate::db::meta_set(&conn, "pair_code", "")?;
        Ok(
            json!({ "pending": false, "peer": { "device": paired.device, "name": paired.name, "short": identity::short(&paired.device) }, "room": room }),
        )
    }

    pub fn settings_pair_claim(&self, code: String) -> Result<Value> {
        use base64::Engine as _;
        let code = code.trim().to_uppercase();
        if code.len() < 6 {
            return Err(ReinError::Message("同步码不对（应是 8 位字母数字）".into()));
        }
        let conn = self.state.db.lock();
        let me = identity::ensure(&conn)?;
        let base = sync::runner::server_base(&conn);
        let room = sync::runner::new_room();
        let value = post_json(
            &format!("{base}/api/v1/sync/pair/{code}"),
            &json!({ "device": me.device_id, "pub": base64::engine::general_purpose::STANDARD.encode(me.public), "room": room }),
        )?;
        let device = value
            .get("peer")
            .and_then(|peer| peer.get("device"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let public = value
            .get("peer")
            .and_then(|peer| peer.get("pub"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if device.is_empty() || public.is_empty() {
            return Err(ReinError::Message(format!("服务没有给出对端：{value}")));
        }
        let paired = sync::runner::accept_pairing(&conn, &me, device, public, &code, &room)?;
        Ok(
            json!({ "pending": false, "peer": { "device": paired.device, "name": paired.name, "short": identity::short(&paired.device) }, "room": room }),
        )
    }

    pub fn settings_clear_data(&self, scope: String, date: String) -> Result<Value> {
        if !matches!(scope.as_str(), "cache" | "ai" | "business" | "factory") {
            return Err(ReinError::Message("未知的清除档位".into()));
        }
        let dir = native_data_dir()?;
        {
            let mut conn = self.state.db.lock();
            let transaction = conn.transaction()?;
            transaction.execute_batch("PRAGMA defer_foreign_keys = ON")?;
            for (_, tables, _) in clear_groups(&scope) {
                for table in *tables {
                    let exists: bool = transaction
                        .query_row(
                            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                            [table],
                            |_| Ok(true),
                        )
                        .is_ok();
                    if exists {
                        transaction.execute(&format!("DELETE FROM {table}"), [])?;
                    }
                }
            }
            transaction.commit()?;
        }
        for (_, _, dirs) in clear_groups(&scope) {
            for name in *dirs {
                let path = dir.join(name);
                if path.is_dir() {
                    let _ = std::fs::remove_dir_all(path);
                } else if path.is_file() {
                    let _ = std::fs::remove_file(path);
                }
            }
        }
        self.route_data("/settings", &date)
    }
}

fn post_json(url: &str, body: &Value) -> Result<Value> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(6))
        .timeout(std::time::Duration::from_secs(20))
        .build();
    let response = agent
        .post(url)
        .set("content-type", "application/json")
        .send_string(&body.to_string())
        .map_err(|error| ReinError::Message(format!("连不上在线服务：{error}")))?;
    serde_json::from_str(&response.into_string().unwrap_or_default())
        .map_err(|error| ReinError::Message(format!("服务回执看不懂：{error}")))
}

fn get_json(url: &str) -> Result<Value> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(6))
        .timeout(std::time::Duration::from_secs(20))
        .build();
    let response = agent
        .get(url)
        .call()
        .map_err(|error| ReinError::Message(format!("连不上在线服务：{error}")))?;
    serde_json::from_str(&response.into_string().unwrap_or_default())
        .map_err(|error| ReinError::Message(format!("服务回执看不懂：{error}")))
}

fn fetch_manifest(url: &str, allow_http: bool) -> std::result::Result<Value, String> {
    if url.starts_with("http://") && !allow_http {
        return Err("该源使用明文 http，已在设置里关闭 http 源".into());
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(15))
        .build();
    let response = agent
        .get(url)
        .set("Accept", "application/json")
        .call()
        .map_err(|error| error.to_string())?;
    let mut text = String::new();
    let reader = response.into_reader();
    let mut reader = std::io::Read::take(reader, 2 * 1024 * 1024);
    std::io::Read::read_to_string(&mut reader, &mut text).map_err(|error| error.to_string())?;
    serde_json::from_str(&text).map_err(|error| format!("清单格式错误：{error}"))
}

fn version_newer(candidate: &str, current: &str) -> bool {
    match (
        semver::Version::parse(candidate.trim_start_matches('v')),
        semver::Version::parse(current.trim_start_matches('v')),
    ) {
        (Ok(candidate), Ok(current)) => candidate > current,
        _ => candidate.trim_start_matches('v') > current.trim_start_matches('v'),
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

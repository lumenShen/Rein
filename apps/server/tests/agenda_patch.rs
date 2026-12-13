//! `POST /v1/agenda` 的 **PATCH 语义**。
//!
//! 2026-12-11 之前这个端点是整体替换：请求里没给的字段会被重置成缺省值。
//! 后果很隐蔽而且不报错：
//!
//! - 改标题 → `note` 变成 `null`（备注被清空）；
//! - 改标题 / 切状态 / 延后 → `source_plugin` 重置成 `rein.timetable`，
//!   界面上的「来源」从 `rein.v2` 变成「课表」。
//!
//! 这四个用例锁定的就是「没给的字段保留旧值」。
//!
//! **只用 SQLite 后端**：内存后端没有投影表，`Backend::agenda_item` 返回 `None`，
//! 写路径退化成整体替换（见 `backend.rs` 的注释）。这是已知的不对等，
//! 内存后端只用于开发与测试，所以这些用例必须跑在 SQLite 上才能验证真实行为。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_server::store_config::ServerStoreConfig;
use rein_server::{AppState, AuthState, WriteRateLimit, app};
use serde_json::{Value, json};
use tower::ServiceExt;

const BASE_MS: i64 = 1_700_000_000_000;
const HOUR_MS: i64 = 3_600_000;

struct TempDir(std::path::PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "rein-patch-{tag}-{}-{}",
            std::process::id(),
            BASE_MS
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("创建临时目录");
        Self(path)
    }

    fn db(&self) -> std::path::PathBuf {
        self.0.join("store.db")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sqlite_state(dir: &TempDir) -> Arc<AppState> {
    let config = ServerStoreConfig::Sqlite { path: dir.db() };
    let backend = config.open_backend().expect("打开并迁移 SQLite 后端");
    Arc::new(AppState::with_backend(
        AuthState::insecure_dev(),
        WriteRateLimit::standard(),
        backend,
    ))
}

async fn call(state: &Arc<AppState>, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let account = "acc_01a25fe3-aee5-75d9-b28d-8231cd6bd813";
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-rein-account", account)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app(Arc::clone(state)).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, parsed)
}

/// 建一条带备注、来源 `rein.v2`、状态 `in_progress` 的日程。
async fn seed(state: &Arc<AppState>) -> String {
    let (status, body) = call(
        state,
        "POST",
        "/v1/agenda",
        json!({
            "title": "原始标题",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
            "status": "in_progress",
            "source_plugin": "rein.v2",
            "note": "记得带护腕",
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    body["item_id"].as_str().unwrap().to_owned()
}

async fn fetch(state: &Arc<AppState>, item_id: &str) -> Value {
    let (status, body) = call(state, "GET", "/v1/agenda", Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    body["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["item_id"] == item_id)
        .cloned()
        .expect("条目应当存在")
}

#[tokio::test]
async fn changing_the_title_keeps_the_note() {
    let dir = TempDir::new("note");
    let state = sqlite_state(&dir);
    let item_id = seed(&state).await;

    let (status, body) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "item_id": item_id,
            "title": "改过的标题",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");

    let item = fetch(&state, &item_id).await;
    assert_eq!(item["title"], "改过的标题");
    // 关键断言：没传 note，备注必须还在。
    assert_eq!(item["note"], "记得带护腕", "改标题不能清空备注：{item}");
}

#[tokio::test]
async fn changing_the_title_keeps_the_workout_detail() {
    let dir = TempDir::new("workout");
    let state = sqlite_state(&dir);
    let (status, body) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "title": "推日",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
            "workout": {
                "exercises": [{
                    "name": "杠铃卧推",
                    "sets": [
                        {"weight_kg": 40.0, "reps": 10, "warmup": true},
                        {"weight_kg": 60.0, "reps": 8, "warmup": false}
                    ]
                }]
            },
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let item_id = body["item_id"].as_str().unwrap().to_owned();

    // 只改标题、不带 workout：动作清单必须原样保留。
    let (status, body) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "item_id": item_id,
            "title": "推日（改）",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");

    let item = fetch(&state, &item_id).await;
    assert_eq!(item["title"], "推日（改）");
    let exercises = item["workout"]["exercises"]
        .as_array()
        .unwrap_or_else(|| panic!("workout 丢了：{item}"));
    assert_eq!(exercises.len(), 1);
    assert_eq!(exercises[0]["name"], "杠铃卧推");
    assert_eq!(exercises[0]["sets"].as_array().map(Vec::len), Some(2));
    assert_eq!(exercises[0]["sets"][0]["warmup"], true);
}

#[tokio::test]
async fn changing_the_title_keeps_the_source_plugin() {
    let dir = TempDir::new("source");
    let state = sqlite_state(&dir);
    let item_id = seed(&state).await;

    let (status, _) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "item_id": item_id,
            "title": "只改标题",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let item = fetch(&state, &item_id).await;
    // 关键断言：来源不能被重置成缺省的 `rein.timetable`。
    assert_eq!(
        item["source_plugin"], "rein.v2",
        "改标题不能把来源改成缺省值：{item}"
    );
}

#[tokio::test]
async fn omitting_status_keeps_the_previous_one() {
    let dir = TempDir::new("status");
    let state = sqlite_state(&dir);
    let item_id = seed(&state).await;

    // 只改备注，不传 status。
    let (status, _) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "item_id": item_id,
            "note": "新的备注",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let item = fetch(&state, &item_id).await;
    assert_eq!(item["note"], "新的备注");
    assert_eq!(
        item["status"], "in_progress",
        "没传 status 时不能退回 confirmed：{item}"
    );
    assert_eq!(item["title"], "原始标题", "没传 title 时要保留：{item}");
}

#[tokio::test]
async fn explicitly_provided_fields_still_win() {
    let dir = TempDir::new("explicit");
    let state = sqlite_state(&dir);
    let item_id = seed(&state).await;

    // 显式传 status 与 note，两者都必须生效（PATCH 不能把显式值也当成「没给」）。
    let (status, _) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "item_id": item_id,
            "status": "completed",
            "note": "做完了",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let item = fetch(&state, &item_id).await;
    assert_eq!(item["status"], "completed");
    assert_eq!(item["note"], "做完了");
    // 没传的字段仍然保留。
    assert_eq!(item["title"], "原始标题");
    assert_eq!(item["source_plugin"], "rein.v2");
}

#[tokio::test]
async fn clearing_the_note_is_possible() {
    let dir = TempDir::new("clear");
    let state = sqlite_state(&dir);
    let item_id = seed(&state).await;

    // 显式传 `null` 才清空——这是「没给」与「给了空值」的区别。
    let (status, _) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "item_id": item_id,
            "note": Value::Null,
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);

    let item = fetch(&state, &item_id).await;
    assert!(item["note"].is_null(), "显式传 null 应当清空备注：{item}");
    // 但其他字段不受影响。
    assert_eq!(item["title"], "原始标题");
    assert_eq!(item["source_plugin"], "rein.v2");
}

#[tokio::test]
async fn only_sending_the_title_changes_nothing_else() {
    let dir = TempDir::new("minimal");
    let state = sqlite_state(&dir);
    let item_id = seed(&state).await;

    // 最小的 PATCH：只有 `item_id` 和 `title`。时间、状态、来源、备注全部省略。
    let (status, body) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({ "item_id": item_id, "title": "只改了名字" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");

    let item = fetch(&state, &item_id).await;
    assert_eq!(item["title"], "只改了名字");
    assert_eq!(item["start_at_utc"], BASE_MS, "省略的时间要保留");
    assert_eq!(item["end_at_utc"], BASE_MS + HOUR_MS);
    assert_eq!(item["status"], "in_progress");
    assert_eq!(item["source_plugin"], "rein.v2");
    assert_eq!(item["note"], "记得带护腕");
}

/// 详情插槽同样是 PATCH 字段：改标题不能把位置 / 附件 / 打卡 / 插件字段清空。
///
/// 这条用例必须跑在 SQLite 后端：内存后端没有投影表，读不到旧值，会退化成整体替换
/// （见文件头注释）。
#[tokio::test]
async fn changing_the_title_keeps_the_detail_slots() {
    let dir = TempDir::new("slots");
    let state = sqlite_state(&dir);
    let (status, body) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({
            "title": "程序设计基础",
            "start_at_utc": BASE_MS,
            "end_at_utc": BASE_MS + HOUR_MS,
            "source_plugin": "v2.campus",
            "source_entity_id": "v2:campus:42:7",
            "series_id": "v2:campus:42",
            "location": "三教 304",
            "attachments": [{
                "id": "handout",
                "name": "讲义.pdf",
                "mime": "application/pdf",
                "size_bytes": 2048,
                "uri": "https://example.com/handout.pdf"
            }],
            "check_in": { "count": 1, "need": 3, "last_completed_at": BASE_MS },
            "detail": {
                "summary": "学期第 7 周",
                "fields": [{ "key": "teacher", "label": "教师", "value": "王老师" }],
                "links": [{ "label": "在课表里打开", "route": "/timetable/course/42" }]
            }
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    let item_id = body["item_id"].as_str().unwrap().to_owned();

    let (status, body) = call(
        &state,
        "POST",
        "/v1/agenda",
        json!({ "item_id": item_id, "title": "程序设计基础（调课）" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");

    let item = fetch(&state, &item_id).await;
    assert_eq!(item["title"], "程序设计基础（调课）");
    assert_eq!(item["location"], "三教 304", "位置被清空了：{item}");
    assert_eq!(item["attachments"][0]["id"], "handout");
    assert_eq!(item["attachments"][0]["size_bytes"], 2048);
    assert_eq!(item["check_in"]["count"], 1);
    assert_eq!(item["check_in"]["need"], 3);
    assert_eq!(item["detail"]["summary"], "学期第 7 周");
    assert_eq!(item["detail"]["fields"][0]["value"], "王老师");
    assert_eq!(item["detail"]["links"][0]["route"], "/timetable/course/42");
    // 系列标识也属于「没给就保留」的字段：丢了它，下一次投影会变成单次条目。
    assert_eq!(item["series_id"], "v2:campus:42");
    // 生效归属：课表投影是 `shared`。
    assert_eq!(item["sync_mode"], "shared");
}

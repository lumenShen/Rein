//! 投影表在 HTTP 端点上的行为测试：读路径走投影、投影不可信时回退、写路径用投影算
//! revision，以及两种后端的结果一致。
//!
//! 这些用例锁定的是「投影是派生视图」这份契约：
//!
//! - 投影完整时，`GET /v1/agenda` / `GET /v1/timer` 与折叠路径给出**同一个**结果，只是
//!   响应的内部诊断字段 `source` 不同（`projection` / `fold`）；
//! - 投影落后（删除最新条目、最后一条事件是坏载荷）时，读端点回退折叠，**不丢条目**；
//! - 写端点用投影算出的 revision 与折叠算出的完全一致（连续两次 upsert → 1、2）；
//! - 内存后端没有投影表，行为与 SQLite 后端逐字段相同。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, EntityId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::{AGENDA_ITEM_UPSERTED, TIMER_CHANGED};
use rein_protocol::{EventEnvelope, EventKind};
use rein_server::store_config::ServerStoreConfig;
use rein_server::{AppState, AuthState, Backend, WriteRateLimit, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 固定的基准时间（UTC 毫秒），避免测试依赖运行机器的时钟。
const BASE_MS: i64 = 1_700_000_000_000;
const HOUR_MS: i64 = 3_600_000;

/// 测试用临时目录；`Drop` 时整棵删除（SQLite 的 `-wal` / `-shm` 也一并清掉）。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = format!(
            "rein-projection-routes-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&path).expect("创建临时目录");
        Self { path }
    }

    fn db(&self) -> PathBuf {
        self.path.join("store.db")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // 清理失败不影响断言结论；临时目录留给系统回收。
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// 用 SQLite 后端构造共享状态（等价于 `REIN_SERVER_STORE=sqlite:<dir>/store.db` 的启动路径）。
fn sqlite_state(dir: &TempDir) -> Arc<AppState> {
    sqlite_state_with_limit(dir, WriteRateLimit::standard())
}

fn sqlite_state_with_limit(dir: &TempDir, write_limit: WriteRateLimit) -> Arc<AppState> {
    let config = ServerStoreConfig::Sqlite { path: dir.db() };
    let backend = config.open_backend().expect("打开并迁移 SQLite 后端");
    Arc::new(AppState::with_backend(
        AuthState::insecure_dev(),
        write_limit,
        backend,
    ))
}

/// 发一次请求并解析 JSON 响应；`body` 为 `Value::Null` 时发送空请求体。
async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
    headers: &[(&str, &str)],
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if !body.is_null() {
        builder = builder.header("content-type", "application/json");
    }
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let body = if body.is_null() {
        Body::empty()
    } else {
        Body::from(body.to_string())
    };
    let response = app(Arc::clone(state))
        .oneshot(builder.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    (status, parsed)
}

async fn get_agenda(state: &Arc<AppState>, account: AccountId) -> (StatusCode, Value) {
    call(state, "GET", "/v1/agenda", Some(account), &[], Value::Null).await
}

async fn get_timer(state: &Arc<AppState>, account: AccountId) -> (StatusCode, Value) {
    call(state, "GET", "/v1/timer", Some(account), &[], Value::Null).await
}

async fn post_agenda(
    state: &Arc<AppState>,
    account: AccountId,
    body: Value,
) -> (StatusCode, Value) {
    call(state, "POST", "/v1/agenda", Some(account), &[], body).await
}

async fn post_timer(state: &Arc<AppState>, account: AccountId, body: Value) -> (StatusCode, Value) {
    call(state, "POST", "/v1/timer", Some(account), &[], body).await
}

/// 一条日程的请求体（`item_id` 显式给出，方便两种后端写出同一份数据）。
fn agenda_body(item_id: EntityId, title: &str, hour: i64) -> Value {
    json!({
        "item_id": item_id.to_string(),
        "title": title,
        "start_at_utc": BASE_MS + hour * HOUR_MS,
        "end_at_utc": BASE_MS + (hour + 1) * HOUR_MS,
        "source_plugin": "rein.timetable",
    })
}

/// 直接往某条流追加一条事件（绕过写端点，模拟其它设备/插件写入）。
fn append_raw(
    state: &Arc<AppState>,
    account: AccountId,
    stream: &StreamId,
    kind: &str,
    payload: Value,
) -> u64 {
    state.with_backend_mut(|backend| {
        let seq = Sequencer::next_seq(backend, account, stream).expect("分配序号");
        let event = EventEnvelope::new(
            account,
            stream.clone(),
            seq,
            EventKind::parse(kind).expect("测试使用的事件种类必须合法"),
            Timestamp::system_now(),
            payload,
        );
        EventSink::append(backend, &event).expect("写入事件");
        seq
    })
}

fn items_of(body: &Value) -> &Vec<Value> {
    body["items"].as_array().expect("items 必须是数组")
}

/// 10) 投影完整时，`GET /v1/agenda` 与折叠路径给出同一份条目。
#[tokio::test]
async fn agenda_projection_snapshot_matches_fold() {
    let dir = TempDir::new();
    let sqlite = sqlite_state(&dir);
    let memory = shared_state();
    let account = AccountId::new();
    let first = EntityId::new();
    let second = EntityId::new();

    for state in [&sqlite, &memory] {
        let (status, body) = post_agenda(state, account, agenda_body(first, "早课", 0)).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        let (status, body) = post_agenda(state, account, agenda_body(second, "晚课", 8)).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
    }

    let (status, projected) = get_agenda(&sqlite, account).await;
    assert_eq!(status, StatusCode::OK, "{projected}");
    assert_eq!(
        projected["source"], "projection",
        "SQLite 后端在投影追平高水位时必须走投影: {projected}"
    );
    assert_eq!(projected["cursor"], 2);
    assert_eq!(projected["corrupt_events"], 0);

    let (status, folded) = get_agenda(&memory, account).await;
    assert_eq!(status, StatusCode::OK, "{folded}");
    assert_eq!(
        folded["source"], "fold",
        "内存后端没有投影表，必须诚实走折叠: {folded}"
    );

    assert_eq!(
        items_of(&projected),
        items_of(&folded),
        "投影与折叠必须给出同一份条目（同序、同字段）"
    );
    assert_eq!(projected["cursor"], folded["cursor"]);
    assert_eq!(projected["has_more"], folded["has_more"]);
}

/// 11a) 投影缺失（删除最新条目后高水位落后）→ 回退折叠，且**不丢**其它条目。
#[tokio::test]
async fn agenda_read_falls_back_after_delete_without_losing_items() {
    let dir = TempDir::new();
    let state = sqlite_state(&dir);
    let account = AccountId::new();
    let kept = EntityId::new();
    let doomed = EntityId::new();
    post_agenda(&state, account, agenda_body(kept, "保留", 0)).await;
    post_agenda(&state, account, agenda_body(doomed, "删掉", 8)).await;

    let (status, body) = call(
        &state,
        "DELETE",
        &format!("/v1/agenda/{doomed}"),
        Some(account),
        &[],
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, body) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // v4 之前这里断言 `source == "fold"`：删除把投影行删掉，`MAX(seq)` 再也追不上
    // 流高水位，于是删完之后**永久**走折叠（正确但 O(事件数)）。`projection_state`
    // 水位表修掉了它——删除也推进水位，所以这里应当仍然是投影。
    assert_eq!(
        body["source"], "projection",
        "删除之后投影必须仍然可用，否则删完就永久变慢: {body}"
    );
    let items = items_of(&body);
    assert_eq!(items.len(), 1, "走投影也不能丢条目: {body}");
    assert_eq!(items[0]["item_id"], kept.to_string());
    assert_eq!(body["cursor"], 3);
}

/// 11b) 最后一条事件是坏载荷 → 投影跳过它但**推进水位**，读仍走投影；
/// `corrupt_events` 必须仍然如实计数（新语义）。
///
/// 这条用例守护的是「投影路径不能把损坏静默归零」：投影不折叠，拿不到折叠时的计数，
/// 所以计数来自 `projection_state.agenda_corrupt`。曾经这里被硬编码成 0，
/// 等于告诉调用方「快照完整」，而实际上少了一条。
#[tokio::test]
async fn agenda_read_counts_corrupt_tail_event_on_projection() {
    let dir = TempDir::new();
    let state = sqlite_state(&dir);
    let account = AccountId::new();
    let item = EntityId::new();
    post_agenda(&state, account, agenda_body(item, "好条目", 0)).await;
    // 写入口不会产生这种载荷，但插件直写/历史数据可能有；投影更新会在解码处跳过。
    append_raw(
        &state,
        account,
        &StreamId::agenda(account),
        AGENDA_ITEM_UPSERTED,
        json!({ "title": "缺少 id 与账号" }),
    );

    let (status, body) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["source"], "projection",
        "坏载荷被跳过、水位前进，投影仍然可信: {body}"
    );
    let items = items_of(&body);
    assert_eq!(items.len(), 1, "坏事件不该让好条目消失: {body}");
    assert_eq!(items[0]["item_id"], item.to_string());
    assert_eq!(
        body["corrupt_events"], 1,
        "走投影时也要如实计数，不能归零: {body}"
    );
    assert_eq!(body["cursor"], 2);
}

/// 12) 番茄钟读路径：空流 → 投影 idle；写入后 → 投影；最后一条是坏载荷 → 回退折叠。
#[tokio::test]
async fn timer_read_uses_projection_and_falls_back() {
    let dir = TempDir::new();
    let state = sqlite_state(&dir);
    let account = AccountId::new();

    // 空流：投影是空的（高水位 0 == 流高水位 0），可以直接回答 idle。
    let (status, body) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "projection", "{body}");
    assert_eq!(body["status"], "idle");
    assert_eq!(body["revision"], 0);
    assert_eq!(body["cursor"], 0);

    // 写一条 start：投影与流高水位一致。
    let (status, body) = post_timer(&state, account, json!({ "command": "start" })).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["revision"], 1);
    let (status, body) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "projection", "{body}");
    assert_eq!(body["revision"], 1);
    assert_eq!(body["status"], "running");
    assert_eq!(body["cursor"], 1);

    // 最后一条事件是坏载荷：投影跳过它 → 高水位落后 → 回退折叠（并计数）。
    append_raw(
        &state,
        account,
        &StreamId::timer(),
        TIMER_CHANGED,
        json!({ "status": "running" }),
    );
    let (status, body) = get_timer(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "fold", "{body}");
    assert_eq!(body["corrupt_events"], 1, "{body}");
    assert_eq!(
        body["revision"], 1,
        "坏事件不改变当前状态（折叠跳过它）: {body}"
    );
    assert_eq!(body["cursor"], 2);
}

/// 13) 写端点用投影算 revision：同一 `item_id` 连续两次 upsert → 1、2（再写 → 3）。
#[tokio::test]
async fn write_endpoint_computes_revision_from_projection() {
    let dir = TempDir::new();
    let state = sqlite_state(&dir);
    let account = AccountId::new();
    let item = EntityId::new();

    for expected in 1..=3u64 {
        let (status, body) = post_agenda(
            &state,
            account,
            agenda_body(item, &format!("第 {expected} 版"), 0),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        assert_eq!(
            body["revision"], expected,
            "revision 必须按投影递增: {body}"
        );
        assert_eq!(body["seq"], expected);
    }

    let (status, body) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["source"], "projection", "{body}");
    let items = items_of(&body);
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["revision"], 3);
    assert_eq!(items[0]["title"], "第 3 版");
}

/// 14) 性能：1000 条历史下的单次写不随历史线性增长。
///
/// # 这条断言为什么是「宽松但可判定」的
///
/// 绝对毫秒阈值会随机器负载波动，而「100 条 vs 1000 条历史的**比值**」在投影生效时应当
/// 接近 1（两条路径都只做一次主键查询 + 一次事务），在退回折叠时会随历史线性增长。
///
/// 实测（本机 debug 构建）：投影生效时 100 条 2.1ms / 1000 条 2.2ms（比值约 1.06）；
/// 把投影强制关掉（退回折叠）时 100 条 7.5ms / 1000 条 63ms（比值约 8.4）。因此阈值取
/// 「4 倍 + 5ms」：给调度与 WAL checkpoint 抖动留足余量，同时 63ms ≫ 7.5×4+5=35ms，
/// 仍能稳定区分「线性重放」。数字同时打印出来，失败时能直接看到两边的真实耗时。
#[tokio::test]
async fn writes_do_not_replay_growing_history() {
    async fn average_write(history: usize) -> Duration {
        let dir = TempDir::new();
        let state = sqlite_state_with_limit(&dir, WriteRateLimit::new(1_000, 5_000));
        let account = AccountId::new();
        for index in 0..history {
            let item = EntityId::new();
            append_raw(
                &state,
                account,
                &StreamId::agenda(account),
                AGENDA_ITEM_UPSERTED,
                serde_json::to_value(rein_domain::agenda::AgendaItem {
                    note: None,
                    related_item_id: None,
                    workout: None,
                    location: None,
                    attachments: Vec::new(),
                    check_in: None,
                    detail: None,
                    sync_mode: None,
                    id: item,
                    account_id: account,
                    source_plugin: rein_domain::ids::PluginId::parse("rein.timetable").unwrap(),
                    source_entity_id: format!("course-{index}"),
                    series_id: None,
                    title: format!("历史 {index}"),
                    start_at_utc: Timestamp::from_millis(BASE_MS),
                    end_at_utc: Timestamp::from_millis(BASE_MS + HOUR_MS),
                    time_zone: None,
                    all_day: false,
                    recurrence: None,
                    status: rein_domain::agenda::AgendaStatus::Confirmed,
                    priority: rein_domain::agenda::Priority::Normal,
                    action_route: None,
                    revision: 1,
                })
                .unwrap(),
            );
        }

        const SAMPLES: u64 = 20;
        // 预热：第一次写会顺带建立语句缓存与页缓存，不该算进比较。
        let warm = EntityId::new();
        post_agenda(&state, account, agenda_body(warm, "预热", 0)).await;

        let started = Instant::now();
        for index in 0..SAMPLES {
            let item = EntityId::new();
            let (status, body) = post_agenda(
                &state,
                account,
                agenda_body(item, &format!("样本 {index}"), 1),
            )
            .await;
            assert_eq!(status, StatusCode::CREATED, "{body}");
        }
        started.elapsed() / u32::try_from(SAMPLES).unwrap_or(1)
    }

    let small = average_write(100).await;
    let large = average_write(1_000).await;
    println!("单次日程写：100 条历史 {small:?}，1000 条历史 {large:?}");
    assert!(
        large <= small * 4 + Duration::from_millis(5),
        "1000 条历史下的写延迟不该随历史线性增长（100 条 {small:?} vs 1000 条 {large:?}）"
    );
}

/// 15) 用真实回填路径重建投影后，读端点不再折叠（`source: "projection"`）。
///
/// 回填与「v2 升级到 v3」走的是同一段代码（`ServerStore::rebuild_projections` 删表重填），
/// 因此这条用例同时覆盖「回填后的投影足以回答快照」与「重建后写路径继续用投影」。
#[tokio::test]
async fn rebuilt_projection_serves_snapshots_without_folding() {
    let dir = TempDir::new();
    let state = sqlite_state(&dir);
    let account = AccountId::new();
    let updated = EntityId::new();
    let other = EntityId::new();
    post_agenda(&state, account, agenda_body(updated, "第一版", 0)).await;
    post_agenda(&state, account, agenda_body(updated, "第二版", 0)).await;
    post_agenda(&state, account, agenda_body(other, "另一条", 8)).await;

    let report = state.with_backend_mut(|backend| match backend {
        Backend::Sqlite(store) => store.rebuild_projections().expect("重建投影"),
        Backend::Memory(_) => panic!("SQLite 用例不该拿到内存后端"),
    });
    assert_eq!(report.applied, 3, "三条 upsert 都要回填");
    assert_eq!(report.skipped, 0);

    let (status, body) = get_agenda(&state, account).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body["source"], "projection",
        "回填后的投影必须足以回答快照: {body}"
    );
    let items = items_of(&body);
    assert_eq!(items.len(), 2);
    let revised = items
        .iter()
        .find(|item| item["item_id"] == updated.to_string())
        .expect("被更新过的条目必须还在");
    assert_eq!(
        revised["revision"], 2,
        "回填必须保留最后一次写入的 revision"
    );

    // 重建之后写路径仍按投影算 revision（→ 3）。
    let (status, body) = post_agenda(&state, account, agenda_body(updated, "第三版", 0)).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["revision"], 3);
}

/// 16) 两种后端行为一致：同样的写入序列给出同样的条目、revision 与 cursor。
#[tokio::test]
async fn memory_and_sqlite_backends_agree() {
    let dir = TempDir::new();
    let sqlite = sqlite_state(&dir);
    let memory = shared_state();
    let account = AccountId::new();
    let item = EntityId::new();
    let other = EntityId::new();

    let mut revisions = Vec::new();
    for state in [&sqlite, &memory] {
        let mut seen = Vec::new();
        for (title, hour) in [("第一版", 0), ("第二版", 0)] {
            let (status, body) = post_agenda(state, account, agenda_body(item, title, hour)).await;
            assert_eq!(status, StatusCode::CREATED, "{body}");
            seen.push(body["revision"].clone());
        }
        let (status, body) = post_agenda(state, account, agenda_body(other, "另一条", 8)).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        seen.push(body["revision"].clone());
        revisions.push(seen.clone());

        let (status, body) = post_timer(state, account, json!({ "command": "start" })).await;
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    assert_eq!(
        revisions[0],
        vec![json!(1), json!(2), json!(1)],
        "SQLite 的 revision 序列"
    );
    assert_eq!(
        revisions[0], revisions[1],
        "两种后端算出的 revision 必须一致"
    );

    let (_, sqlite_agenda) = get_agenda(&sqlite, account).await;
    let (_, memory_agenda) = get_agenda(&memory, account).await;
    assert_eq!(sqlite_agenda["source"], "projection");
    assert_eq!(memory_agenda["source"], "fold");
    assert_eq!(items_of(&sqlite_agenda), items_of(&memory_agenda));
    assert_eq!(sqlite_agenda["cursor"], memory_agenda["cursor"]);

    let (_, sqlite_timer) = get_timer(&sqlite, account).await;
    let (_, memory_timer) = get_timer(&memory, account).await;
    for field in ["revision", "status", "mode", "cursor", "corrupt_events"] {
        assert_eq!(
            sqlite_timer[field], memory_timer[field],
            "番茄钟的 {field} 在两种后端下必须一致: sqlite={sqlite_timer} memory={memory_timer}"
        );
    }
}

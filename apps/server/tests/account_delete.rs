//! `DELETE /v1/account`（账号数据删除）的行为测试。
//!
//! 这些用例锁定的是「不可逆删除」的契约，重点不在“删得快”，而在**不误删**与**可审计**：
//!
//! - 缺 `confirm`、`confirm` 与请求账号不一致、`confirm` 重复 → 400 `CONFIRMATION_REQUIRED`，
//!   数据一个字节都不动；
//! - 确认正确 → 200 + 各表计数，随后 `GET /v1/agenda`、`GET /v1/conversations`、
//!   `GET /v1/export` 都读空，`GET /v1/timer` 回到 idle（不是 500）；
//! - 同一个 `idempotency-key` 重发 → `already_deleted: true`，计数不重复；
//! - 删 A 不影响 B；设备行**不删**（下次登录重新绑定）；
//! - 成功的删除留下 `warn!` 审计（账号 + 各表行数 + `auth_mode`），但**不含**任何标题/正文；
//! - SQLite 模式下删除落盘：换一个 `AppState` 重新打开同一个库，数据仍然不在。
//!
//! 删除途中失败的“整体回滚”用例在 `crates/server-store/tests/account_delete.rs`：那里可以用
//! `rusqlite` 触发器制造一个**稳定**的失败点，而 `apps/server` 的依赖表不允许直接使用
//! `rusqlite`（`scripts/check-layering.mjs`），硬造一个靠时序的失败点只会得到不稳定测试。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, ConversationId, DeviceId, StreamId};
use rein_domain::time::Timestamp;
use rein_identity::{DeviceRecord, Platform};
use rein_protocol::{EventEnvelope, EventKind};
use rein_server::auth::AuthState;
use rein_server::logging;
use rein_server::{AppState, ServerStoreConfig, WriteRateLimit, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use serde_json::{Value, json};
use tower::ServiceExt;
use tracing_subscriber::EnvFilter;

/// 一次请求的原始结果（保留文本响应体：导出是 NDJSON，不是单个 JSON 文档）。
struct RawResponse {
    status: StatusCode,
    body: String,
}

/// 每个用例独立的临时目录，`Drop` 时清理。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "rein-server-account-delete-{tag}-{}-{unique}",
            std::process::id()
        ));
        // 上一次异常退出可能留下同名目录（pid 复用）：先删再建，保证用例从空目录开始。
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("创建临时目录");
        Self { path }
    }

    fn db(&self) -> PathBuf {
        self.path.join("store.db")
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // 清理失败不影响断言结论；`Drop` 里不能 panic。
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// 用 SQLite 后端构造共享状态（等价于 `REIN_SERVER_STORE=sqlite:<dir>/store.db` 的启动路径）。
fn sqlite_state(dir: &TempDir) -> Arc<AppState> {
    let config = ServerStoreConfig::Sqlite { path: dir.db() };
    let backend = config.open_backend().expect("打开并迁移 SQLite 后端");
    Arc::new(AppState::with_backend(
        AuthState::insecure_dev(),
        WriteRateLimit::standard(),
        backend,
    ))
}

/// 发一次请求；`body` 为 `Value::Null` 时发送空请求体。
async fn call(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: Option<AccountId>,
    headers: &[(&str, &str)],
    body: Value,
) -> RawResponse {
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
        .oneshot(builder.body(body).expect("请求体合法"))
        .await
        .expect("路由不应 panic");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("读取响应体")
        .to_bytes();
    RawResponse {
        status,
        body: String::from_utf8(bytes.to_vec()).expect("响应体必须是 UTF-8"),
    }
}

/// `DELETE /v1/account`，返回状态码与解析后的 JSON（空体为 `Null`）。
async fn delete(
    state: &Arc<AppState>,
    account: AccountId,
    query: Option<&str>,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let uri = match query {
        Some(query) => format!("/v1/account?{query}"),
        None => "/v1/account".to_owned(),
    };
    let response = call(state, "DELETE", &uri, Some(account), headers, Value::Null).await;
    let parsed = if response.body.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&response.body)
            .unwrap_or_else(|error| panic!("响应体必须是 JSON（{}）: {:?}", error, response.body))
    };
    (response.status, parsed)
}

/// 用账号自己的 id 做二次确认（正常路径）。
async fn delete_confirmed(
    state: &Arc<AppState>,
    account: AccountId,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let query = format!("confirm={account}");
    delete(state, account, Some(&query), headers).await
}

/// `GET` 一个 JSON 端点。
async fn get_json(state: &Arc<AppState>, uri: &str, account: AccountId) -> (StatusCode, Value) {
    let response = call(state, "GET", uri, Some(account), &[], Value::Null).await;
    let parsed = if response.body.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&response.body).expect("响应体必须是 JSON")
    };
    (response.status, parsed)
}

/// `GET /v1/export` 的原始文本。
async fn export(state: &Arc<AppState>, account: AccountId) -> RawResponse {
    call(state, "GET", "/v1/export", Some(account), &[], Value::Null).await
}

/// 通过 HTTP 写一条日程（真实写路径）。
async fn post_agenda(state: &Arc<AppState>, account: AccountId, title: &str) -> Value {
    let response = call(
        state,
        "POST",
        "/v1/agenda",
        Some(account),
        &[],
        json!({
            "title": title,
            "start_at_utc": 1_700_000_000_000_i64,
            "end_at_utc": 1_700_003_600_000_i64,
        }),
    )
    .await;
    assert_eq!(response.status, StatusCode::CREATED, "{}", response.body);
    serde_json::from_str(&response.body).expect("日程响应必须是 JSON")
}

/// 通过 HTTP 建一个会话。
async fn create_conversation(
    state: &Arc<AppState>,
    account: AccountId,
    title: &str,
) -> ConversationId {
    let response = call(
        state,
        "POST",
        "/v1/conversations",
        Some(account),
        &[],
        json!({ "title": title }),
    )
    .await;
    assert_eq!(response.status, StatusCode::CREATED, "{}", response.body);
    let body: Value = serde_json::from_str(&response.body).expect("会话响应必须是 JSON");
    ConversationId::parse(
        body["conversation_id"]
            .as_str()
            .expect("必须回显 conversation_id"),
    )
    .expect("会话 ID 必须可解析")
}

/// 通过 HTTP 发一条消息。
async fn post_message(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    text: &str,
) {
    let response = call(
        state,
        "POST",
        &format!("/v1/conversations/{conversation}/messages"),
        Some(account),
        &[],
        json!({ "text": text }),
    )
    .await;
    assert_eq!(response.status, StatusCode::CREATED, "{}", response.body);
}

/// 通过 HTTP 启动番茄钟。
async fn post_timer_start(state: &Arc<AppState>, account: AccountId) {
    let response = call(
        state,
        "POST",
        "/v1/timer",
        Some(account),
        &[],
        json!({ "command": "start" }),
    )
    .await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
}

/// 把 NDJSON 解析成行。
fn ndjson(body: &str) -> Vec<Value> {
    body.lines()
        .map(|line| {
            serde_json::from_str::<Value>(line)
                .unwrap_or_else(|error| panic!("不是合法的 JSON 行: {line:?}（{error}）"))
        })
        .collect()
}

/// 一个账号的标准种子：一条日程、一个会话（两条消息）、一个运行中的番茄钟。
///
/// 返回会话 id，供断言“该会话的事件也没了”。
async fn seed_sample(state: &Arc<AppState>, account: AccountId) -> ConversationId {
    post_agenda(state, account, "保留我").await;
    let conversation = create_conversation(state, account, "要不要删").await;
    post_message(state, account, conversation, "第一条消息").await;
    post_message(state, account, conversation, "第二条消息").await;
    post_timer_start(state, account).await;
    conversation
}

/// 断言该账号读出来是空的（日程、会话、导出），但端点本身必须是 200，不是 500。
async fn assert_account_reads_empty(state: &Arc<AppState>, account: AccountId) {
    let (status, agenda) = get_json(state, "/v1/agenda", account).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "删除后 GET /v1/agenda 不能 500: {agenda}"
    );
    assert!(
        agenda["items"].as_array().is_some_and(Vec::is_empty),
        "删除后日程必须为空: {agenda}"
    );
    assert_eq!(agenda["cursor"], 0);

    let (status, conversations) = get_json(state, "/v1/conversations", account).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "删除后会话列表不能 500: {conversations}"
    );
    assert!(
        conversations["conversations"]
            .as_array()
            .is_some_and(Vec::is_empty),
        "删除后会话列表必须为空: {conversations}"
    );

    let exported = export(state, account).await;
    assert_eq!(exported.status, StatusCode::OK, "{}", exported.body);
    let lines = ndjson(&exported.body);
    assert_eq!(
        lines.len(),
        2,
        "删除后导出必须只剩 header + footer: {lines:?}"
    );
    assert_eq!(lines[0]["kind"], "header");
    assert_eq!(lines[1]["kind"], "footer");
    assert_eq!(lines[1]["events"], 0, "删除后不得再导出任何事件");
    assert_eq!(
        lines[0]["streams"], 2,
        "agenda + timer 是固定流，空账号也出现在 header 里"
    );
}

// ---------------------------------------------------------------------------
// 1) 缺 confirm → 400，数据仍在
// ---------------------------------------------------------------------------

/// 没有 `?confirm=` 时删除必须被拒绝，且**不删任何东西**：这是不可逆操作的唯一人工闸门。
#[tokio::test]
async fn missing_confirm_is_rejected_and_keeps_data() {
    let state = shared_state();
    let account = AccountId::new();
    seed_sample(&state, account).await;

    let (status, body) = delete(&state, account, None, &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "CONFIRMATION_REQUIRED");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| message.contains("?confirm=<你的账号 id> 才能删除")),
        "400 必须告诉调用方正确做法: {body}"
    );

    // 数据一个字节都不能少：日程、会话、导出都还在。
    let (status, agenda) = get_json(&state, "/v1/agenda", account).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(agenda["items"].as_array().map(Vec::len), Some(1));
    assert_eq!(agenda["items"][0]["title"], "保留我");

    let (status, conversations) = get_json(&state, "/v1/conversations", account).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        conversations["conversations"].as_array().map(Vec::len),
        Some(1)
    );

    let exported = export(&state, account).await;
    assert!(
        exported.body.contains("保留我") && exported.body.contains("第一条消息"),
        "被拒绝的删除不得动数据: {}",
        exported.body
    );
}

// ---------------------------------------------------------------------------
// 2) confirm 与账号不一致 / 有歧义 → 400，数据仍在
// ---------------------------------------------------------------------------

/// `confirm` 必须逐字等于请求账号：别人的 id、带空格的 id、重复的 confirm、百分号编码都不是它。
#[tokio::test]
async fn mismatched_confirm_is_rejected_and_keeps_data() {
    let state = shared_state();
    let account = AccountId::new();
    let other = AccountId::new();
    seed_sample(&state, account).await;

    let candidates = [
        format!("confirm={other}"),
        format!("confirm={account}%20"),
        format!("confirm={account}&confirm={other}"),
        format!("confirm={}", account.to_string().replace('_', "%5F")),
    ];
    for query in &candidates {
        let (status, body) = delete(&state, account, Some(query), &[]).await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "confirm={query} 不应被接受: {body}"
        );
        assert_eq!(body["error"], "CONFIRMATION_REQUIRED");
    }

    let (status, agenda) = get_json(&state, "/v1/agenda", account).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(agenda["items"].as_array().map(Vec::len), Some(1));
    let exported = export(&state, account).await;
    assert!(exported.body.contains("保留我"));
}

// ---------------------------------------------------------------------------
// 3) 正常删除：计数正确，随后三个读端点都空
// ---------------------------------------------------------------------------

/// 内存后端：日程 1 条事件、番茄钟 1 条、会话 2 条消息 → `events: 4, streams: 3,
/// conversations: 1`。`agenda_items` 为 0 是“内存后端没有投影表”，不是没删（日程读空是证明）。
#[tokio::test]
async fn confirmed_delete_returns_counts_and_empties_reads() {
    let state = shared_state();
    let account = AccountId::new();
    seed_sample(&state, account).await;

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["deleted"], true);
    assert_eq!(body["events"], 4, "日程 1 + 番茄钟 1 + 消息 2: {body}");
    assert_eq!(body["streams"], 3, "agenda + timer + 一个会话: {body}");
    assert_eq!(body["conversations"], 1, "会话归属表 1 行: {body}");
    assert_eq!(
        body["agenda_items"], 0,
        "内存后端没有投影表，agenda_items 恒为 0（日程事件本身已删）: {body}"
    );
    assert!(
        body.get("already_deleted").is_none(),
        "首次成功不应该带 already_deleted: {body}"
    );

    assert_account_reads_empty(&state, account).await;
}

// ---------------------------------------------------------------------------
// 4) 删除后 GET /v1/timer 回到 idle（不是 500）
// ---------------------------------------------------------------------------

/// 番茄钟的状态完全由 `timer:main` 流折叠而来：事件删光之后，正确的答案就是“从未使用过”
/// 的 idle，而不是 404/500。空流返回 idle 是 `GET /v1/timer` 既有契约。
#[tokio::test]
async fn timer_returns_idle_after_delete() {
    let state = shared_state();
    let account = AccountId::new();
    post_timer_start(&state, account).await;

    let (status, before) = get_json(&state, "/v1/timer", account).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(before["status"], "running");

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, after) = get_json(&state, "/v1/timer", account).await;
    assert_eq!(status, StatusCode::OK, "删除后番茄钟端点不能 500: {after}");
    assert_eq!(after["status"], "idle", "{after}");
    assert_eq!(after["revision"], 0, "空流 revision 必须是 0: {after}");
    assert_eq!(after["cursor"], 0, "空流 cursor 必须是 0: {after}");
    assert_eq!(after["remaining_ms"], Value::Null);
}

// ---------------------------------------------------------------------------
// 5) 幂等键重发：already_deleted + 首次计数，不重复计数
// ---------------------------------------------------------------------------

/// 同一个 `idempotency-key` 的重发是“回执”，不是“再删一次”：状态码 200、计数与首次相同、
/// `already_deleted: true`。这样客户端的网络重试既不会报错，也不会让监控看到两次删除。
#[tokio::test]
async fn idempotent_replay_returns_first_counts_once() {
    let state = shared_state();
    let account = AccountId::new();
    seed_sample(&state, account).await;

    let headers = [("idempotency-key", "delete-account-once")];
    let (status, first) = delete_confirmed(&state, account, &headers).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["events"], 4);
    assert!(first.get("already_deleted").is_none());

    let (status, replay) = delete_confirmed(&state, account, &headers).await;
    assert_eq!(status, StatusCode::OK, "{replay}");
    assert_eq!(replay["already_deleted"], true);
    assert_eq!(
        replay["events"], first["events"],
        "重放必须返回首次计数，而不是 0: {replay}"
    );
    assert_eq!(replay["streams"], first["streams"]);
    assert_eq!(replay["conversations"], first["conversations"]);

    assert_account_reads_empty(&state, account).await;
}

/// 没有幂等键的重复删除仍然安全：200 + 全 0 计数（资源级幂等），且不再声称删掉了东西。
#[tokio::test]
async fn delete_without_key_twice_reports_zero_counts() {
    let state = shared_state();
    let account = AccountId::new();
    seed_sample(&state, account).await;

    let (status, first) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["events"], 4);

    let (status, second) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{second}");
    assert_eq!(second["events"], 0);
    assert_eq!(second["streams"], 0);
    assert_eq!(second["conversations"], 0);
    assert_eq!(second["agenda_items"], 0);
    assert!(second.get("already_deleted").is_none());
}

// ---------------------------------------------------------------------------
// 6) 删 A 不影响 B
// ---------------------------------------------------------------------------

/// 账号隔离是删除的底线：删除必须带 `account_id` 条件，别人的事件、会话、投影一行都不能动。
#[tokio::test]
async fn deleting_one_account_leaves_other_accounts_intact() {
    let state = shared_state();
    let doomed = AccountId::new();
    let kept = AccountId::new();
    let doomed_conversation = seed_sample(&state, doomed).await;
    let kept_conversation = seed_sample(&state, kept).await;

    let (status, body) = delete_confirmed(&state, doomed, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // B 的三个读端点都必须是原来那份数据。
    let (status, agenda) = get_json(&state, "/v1/agenda", kept).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(agenda["items"].as_array().map(Vec::len), Some(1));
    assert_eq!(agenda["items"][0]["title"], "保留我");

    let (status, conversations) = get_json(&state, "/v1/conversations", kept).await;
    assert_eq!(status, StatusCode::OK);
    let rows = conversations["conversations"]
        .as_array()
        .expect("conversations 必须是数组");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["conversation_id"], kept_conversation.to_string());

    let (status, timer) = get_json(&state, "/v1/timer", kept).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(timer["status"], "running");

    let exported = export(&state, kept).await;
    assert_eq!(exported.status, StatusCode::OK);
    assert!(
        exported.body.contains("保留我") && exported.body.contains("第一条消息"),
        "A 的删除不得影响 B 的导出: {}",
        exported.body
    );
    // A 的会话 id 不应出现在 B 的列表里（反之亦然）。
    assert!(
        !conversations["conversations"]
            .to_string()
            .contains(&doomed_conversation.to_string())
    );
}

// ---------------------------------------------------------------------------
// 7) SQLite：计数含投影表；删除落盘（重开库仍为空）
// ---------------------------------------------------------------------------

/// SQLite 后端删除时 `agenda_items` 是 `agenda_projection` 的真实行数（内存后端没有这张表）。
/// 删除后换一个 `AppState` 重新打开同一个库：日程、会话、导出仍然为空——证明删除真的落盘，
/// 而不是“只清了进程内缓存”。
#[tokio::test]
async fn sqlite_delete_clears_projections_and_persists_across_reopen() {
    let dir = TempDir::new("sqlite");
    let account = AccountId::new();
    let state = sqlite_state(&dir);
    seed_sample(&state, account).await;

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["events"], 4);
    assert_eq!(body["streams"], 3);
    assert_eq!(body["conversations"], 1);
    assert_eq!(
        body["agenda_items"], 1,
        "SQLite 后端删掉的日程投影行数必须如实返回: {body}"
    );

    assert_account_reads_empty(&state, account).await;
    let (status, timer) = get_json(&state, "/v1/timer", account).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(timer["status"], "idle");

    // 丢掉整个 AppState（等价于进程退出），再打开同一个文件。
    drop(state);
    let restarted = sqlite_state(&dir);
    assert_account_reads_empty(&restarted, account).await;
    let (status, timer) = get_json(&restarted, "/v1/timer", account).await;
    assert_eq!(status, StatusCode::OK, "重启后番茄钟端点不能 500: {timer}");
    assert_eq!(timer["status"], "idle");

    // 重启后再次删除仍然幂等：计数全 0（回执是进程内的，见模块文档）。
    let (status, again) = delete_confirmed(&restarted, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again["events"], 0);
    assert_eq!(again["agenda_items"], 0);
}

// ---------------------------------------------------------------------------
// 7b) 删除后再导出 → events: 0（流高水位与投影都被清掉）
// ---------------------------------------------------------------------------

/// 导出走的是 `last_seq` + `replay_page`：只要 `streams` 或 `events` 有任何残留，footer 的
/// `events` 就不会是 0。这里先写 250 条事件（超过一页），删除后再导出——只剩 header+footer，
/// 证明“删除确实清了流”，而不是只清了某一张读视图。
#[tokio::test]
async fn export_after_delete_has_zero_events() {
    let dir = TempDir::new("export-after-delete");
    let state = sqlite_state(&dir);
    let account = AccountId::new();
    post_agenda(&state, account, "待删日程").await;
    let conversation = create_conversation(&state, account, "待删会话").await;
    let stream = StreamId::conversation(conversation);

    // 直接走端口写入 250 条：HTTP 逐条写会撞限流，而这里要的是“事件量够大”。
    let last = state.with_backend_mut(|backend| {
        let mut last = 0;
        for index in 1..=250u64 {
            let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
            let event = EventEnvelope::new(
                account,
                stream.clone(),
                seq,
                EventKind::parse("message.created").expect("合法事件种类"),
                Timestamp::system_now(),
                json!({ "text": format!("第 {index} 条") }),
            );
            EventSink::append(backend, &event).expect("写入事件");
            last = seq;
        }
        last
    });
    assert_eq!(last, 250);

    let before = export(&state, account).await;
    assert_eq!(before.status, StatusCode::OK);
    let before_lines = ndjson(&before.body);
    assert_eq!(
        before_lines.last().expect("必须有 footer")["events"],
        251,
        "删除前：日程 1 + 消息 250"
    );

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["events"], 251);
    assert_eq!(body["agenda_items"], 1);

    let after = export(&state, account).await;
    assert_eq!(after.status, StatusCode::OK);
    let lines = ndjson(&after.body);
    assert_eq!(
        lines.len(),
        2,
        "删除后导出必须只剩 header + footer（不能残留 250 条事件）: {}",
        after.body
    );
    assert_eq!(lines[1]["kind"], "footer");
    assert_eq!(lines[1]["events"], 0);
}

// ---------------------------------------------------------------------------
// 8) 审计：warn + 行数 + auth_mode，且不含标题/正文
// ---------------------------------------------------------------------------

/// 把日志字节攒进共享缓冲的 `io::Write`。
#[derive(Clone)]
struct CaptureSink(Arc<Mutex<Vec<u8>>>);

impl io::Write for CaptureSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let mut sink = self.0.lock().expect("捕获缓冲锁不可中毒");
        sink.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// 审计捕获缓冲（全局订阅者只能安装一次，所有用例共享同一个 sink）。
///
/// 为什么不用 `tracing::subscriber::with_default`：本文件的用例是并行跑的，而
/// `with_default` 的作用域是**线程**——被测请求可能在其他线程上完成（而且其它用例的
/// 注册/注销会改写全局 interest 缓存）。改用一次性的全局订阅者 + 静态缓冲，读回后按
/// `account` 过滤，才不会出现“单独跑能过、一起跑抓不到”的假绿。
static AUDIT_CAPTURE: OnceLock<Arc<Mutex<Vec<u8>>>> = OnceLock::new();

/// 安装（或复用）全局 JSON 日志订阅者，返回共享缓冲。
fn install_audit_capture() -> Arc<Mutex<Vec<u8>>> {
    let buffer = AUDIT_CAPTURE
        .get_or_init(|| Arc::new(Mutex::new(Vec::new())))
        .clone();
    let sink = CaptureSink(buffer.clone());
    let subscriber = logging::json_subscriber(move || sink.clone(), EnvFilter::new("warn"));
    // 全局默认只能安装一次；失败只可能是“本进程里已经装过”（同一份静态缓冲）。
    let _ = tracing::subscriber::set_global_default(subscriber);
    buffer
}

/// 成功的删除必须留下结构化审计行：能回答“谁、从哪来、删了多少”，**不能**抄走用户内容。
///
/// 用 JSON 订阅者捕获 `warn!`（与 `tests/devices.rs` / `tests/health.rs` 同一手法），
/// 逐字段断言行数；再对整份日志做一次“不含标题/正文”的反向断言——审计管道会长期保留
/// 这些行，删除端点自己不能成为泄漏渠道。
#[tokio::test]
async fn successful_delete_emits_audit_log_without_business_content() {
    let state = shared_state();
    let account = AccountId::new();
    let buffer = install_audit_capture();

    post_agenda(&state, account, "审计里不该出现的标题").await;
    let conversation = create_conversation(&state, account, "审计里不该出现的会话").await;
    post_message(&state, account, conversation, "审计里不该出现的正文").await;
    post_timer_start(&state, account).await;

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let raw = String::from_utf8(buffer.lock().expect("捕获缓冲锁不可中毒").clone())
        .expect("日志必须是 UTF-8");

    let audit = raw
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|line| {
            line["audit"] == true
                && line["account"] == account.to_string()
                && line["message"]
                    .as_str()
                    .is_some_and(|message| message.contains("账号数据已删除"))
        })
        .unwrap_or_else(|| panic!("必须有一条“账号数据已删除”的审计行: {raw:?}"));

    assert_eq!(audit["level"], "WARN");
    assert_eq!(audit["auth_mode"], "insecure-dev");
    assert_eq!(audit["events"], 3, "日程 1 + 消息 1 + 番茄钟 1: {audit}");
    assert_eq!(audit["streams"], 3, "agenda + timer + 会话流: {audit}");
    assert_eq!(audit["conversations"], 1);
    assert_eq!(audit["agenda_items"], 0, "内存后端没有投影表: {audit}");
    assert_eq!(
        audit["idempotency"], 3,
        "三条命令各有一条幂等记录（其中含正文），必须与事件一起删除: {audit}"
    );

    // 反向断言：审计日志（与本次请求的全部日志）里不能出现任何标题/正文/会话 id。
    for forbidden in [
        "审计里不该出现的标题",
        "审计里不该出现的会话",
        "审计里不该出现的正文",
        "第一条消息",
    ] {
        assert!(
            !raw.contains(forbidden),
            "审计日志泄漏了业务内容 {forbidden:?}: {raw}"
        );
    }
}

// ---------------------------------------------------------------------------
// 9) 设备行保留：删账号不等于删设备
// ---------------------------------------------------------------------------

/// 设备与账号是两张表的关系。删账号只删业务数据；设备行仍在，下次登录重新绑定。
/// 这条用例把“不顺手删设备”这个边界钉住，避免将来有人“顺手清理孤儿”时没人发现。
#[tokio::test]
async fn devices_survive_account_delete() {
    let account = AccountId::new();
    let device = DeviceId::new();
    let auth = AuthState::insecure_dev();
    auth.register_device(
        DeviceRecord::new(
            device,
            account,
            Platform::Windows,
            "测试设备",
            "0.1.0",
            1,
            Vec::<String>::new(),
            Timestamp::system_now(),
        )
        .expect("测试设备字段合法"),
    )
    .expect("注册测试设备");
    let state = Arc::new(AppState::with_auth(auth));
    seed_sample(&state, account).await;

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, devices) = get_json(&state, "/v1/devices", account).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "设备端点不能因为删除而 500: {devices}"
    );
    let rows = devices["devices"]
        .as_array()
        .unwrap_or_else(|| panic!("devices 必须是数组: {devices}"));
    assert_eq!(rows.len(), 1, "设备行必须保留（本批次不删设备）: {devices}");
    assert_eq!(rows[0]["device_id"], device.to_string());
}

// ---------------------------------------------------------------------------
// 10) confirm 里写别人的账号：仍然只删“我”的账号（账号来自认证层）
// ---------------------------------------------------------------------------

/// `confirm` 的比对对象永远是 `AccountAuth` 解出的账号，而不是“confirm 里的那个账号”。
/// 即使调用方在 `confirm` 里写别人的 id，也只会被 400 拒绝；别人的数据完全不可触达。
#[tokio::test]
async fn confirming_another_account_never_touches_it() {
    // 账号来源本身（票据/开发头）已由 `tests/devices.rs` 与握手测试覆盖；这里验证的是
    // 同一个不变式：`confirm` 只是重述认证层给出的账号，不能替换它。
    let state = shared_state();
    let account = AccountId::new();
    let other = AccountId::new();
    seed_sample(&state, account).await;
    post_agenda(&state, other, "别人的日程").await;

    let query = format!("confirm={other}");
    let (status, body) = delete(&state, account, Some(&query), &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "CONFIRMATION_REQUIRED");

    // 两个账号的数据都还在。
    let exported = export(&state, other).await;
    assert!(exported.body.contains("别人的日程"));
    let (status, agenda) = get_json(&state, "/v1/agenda", account).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(agenda["items"].as_array().map(Vec::len), Some(1));
}

// ---------------------------------------------------------------------------
// 11) 空账号删除：200 + 全 0，不报错
// ---------------------------------------------------------------------------

/// 一个从未写过数据的账号删除是正常操作（新用户“清空我的账号”），不是 404。
#[tokio::test]
async fn deleting_an_empty_account_succeeds_with_zero_counts() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = delete_confirmed(&state, account, &[]).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["deleted"], true);
    assert_eq!(body["events"], 0);
    assert_eq!(body["streams"], 0);
    assert_eq!(body["conversations"], 0);
    assert_eq!(body["agenda_items"], 0);
}

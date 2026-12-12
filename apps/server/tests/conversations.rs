//! `GET /v1/conversations`（会话列表）与 `POST /v1/conversations` 落库的行为测试。
//!
//! 这些用例覆盖“NSH 壳的会话侧栏能不能显示真实会话”这条链路：
//!
//! - 建会话后立刻能在列表里看到（**空会话也必须出现**——它不在事件表里，只能靠索引）；
//! - 发一条消息后该会话排到最前（`updated_at` 前进）；幂等重发的消息**不**推进；
//! - 别人的账号看不到我的会话（列表、消息写入两条路径都不可见）；
//! - `limit` 截断与 `has_more`、空账号返回 `[]` 而不是 404；
//! - SQLite 后端重启后列表仍在（索引与事件一起落盘，v2 迁移真的执行过）。
//!
//! 默认后端是内存，但侧栏在 `REIN_SERVER_STORE=sqlite:<path>` 下才会真正持久化；
//! 最后一组用例用同一个数据库文件重启一次进程，断言两份实现给出同一份列表。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, ConversationId};
use rein_server::backend::CONVERSATION_PREVIEW_CHARS;
use rein_server::store_config::ServerStoreConfig;
use rein_server::{AppState, AuthState, WriteRateLimit, app, shared_state};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 发送一次请求并解析 JSON 响应。
///
/// `account` 为 `None` 时不带 `x-rein-account`（用于断言“没有账号就没有列表”）；
/// `body` 为 `Value::Null` 时发送空请求体（GET）。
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

/// 建一个会话（`title` 为 `None` 时不带标题字段）。
async fn create_conversation(
    state: &Arc<AppState>,
    account: AccountId,
    title: Option<&str>,
) -> ConversationId {
    let body = match title {
        Some(title) => json!({ "title": title }),
        None => json!({}),
    };
    let (status, response) =
        call(state, "POST", "/v1/conversations", Some(account), &[], body).await;
    assert_eq!(status, StatusCode::CREATED, "建会话必须成功: {response}");
    let raw = response["conversation_id"]
        .as_str()
        .expect("响应必须带 conversation_id");
    ConversationId::parse(raw).expect("返回的会话 ID 必须可解析")
}

/// 读会话列表；`query` 为空串时不带 `?`。
async fn get_conversations(
    state: &Arc<AppState>,
    account: AccountId,
    query: &str,
) -> (StatusCode, Value) {
    let uri = if query.is_empty() {
        "/v1/conversations".to_owned()
    } else {
        format!("/v1/conversations?{query}")
    };
    call(state, "GET", &uri, Some(account), &[], Value::Null).await
}

/// 发一条消息（可带 `idempotency-key`）。
async fn post_text(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    text: &str,
    idempotency_key: Option<&str>,
) -> (StatusCode, Value) {
    let mut headers = Vec::new();
    if let Some(key) = idempotency_key {
        headers.push(("idempotency-key", key));
    }
    call(
        state,
        "POST",
        &format!("/v1/conversations/{conversation}/messages"),
        Some(account),
        &headers,
        json!({ "text": text }),
    )
    .await
}

/// 列表里某个会话的那一行。
fn row_for(body: &Value, conversation: ConversationId) -> Value {
    let wanted = conversation.to_string();
    body["conversations"]
        .as_array()
        .expect("conversations 必须是数组")
        .iter()
        .find(|row| row["conversation_id"].as_str() == Some(wanted.as_str()))
        .cloned()
        .unwrap_or_else(|| panic!("列表里没有会话 {wanted}: {body}"))
}

/// 列表里第一个会话的 ID。
fn first_conversation(body: &Value) -> ConversationId {
    let raw = body["conversations"][0]["conversation_id"]
        .as_str()
        .expect("列表为空时不能调用");
    ConversationId::parse(raw).expect("列表里的会话 ID 必须可解析")
}

// ---------------------------------------------------------------------------
// SQLite 后端：与生产装配同一条路径（`ServerStoreConfig::Sqlite` → `migrate`）
// ---------------------------------------------------------------------------

/// 测试用临时目录；`Drop` 时整棵删除（`-wal` / `-shm` 一并清掉）。
struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let unique = format!(
            "rein-conv-list-{tag}-{}-{}",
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
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

/// 用 SQLite 后端构造共享状态（等价于 `REIN_SERVER_STORE=sqlite:<dir>/store.db`）。
fn sqlite_state(dir: &TempDir) -> Arc<AppState> {
    let config = ServerStoreConfig::Sqlite { path: dir.db() };
    let backend = config.open_backend().expect("打开并迁移 SQLite 后端");
    Arc::new(AppState::with_backend(
        AuthState::insecure_dev(),
        WriteRateLimit::standard(),
        backend,
    ))
}

#[tokio::test]
async fn created_conversation_appears_in_the_list_with_its_title() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_conversations(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "空账号必须 200: {body}");
    assert_eq!(body["conversations"], json!([]));
    assert_eq!(body["has_more"], false);

    let conversation = create_conversation(&state, account, Some("AI 对话")).await;

    let (status, body) = get_conversations(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "列表必须成功: {body}");
    assert_eq!(body["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(body["has_more"], false, "只有一条时不应声称还有更多");

    let row = row_for(&body, conversation);
    assert_eq!(row["title"].as_str(), Some("AI 对话"));
    assert!(
        row["created_at"].is_i64(),
        "created_at 必须是 UTC 毫秒整数: {row}"
    );
    assert!(
        row["updated_at"].is_i64(),
        "updated_at 必须是 UTC 毫秒整数: {row}"
    );
    assert!(
        row.get("last_message_preview").is_none(),
        "没有消息时不得返回预览字段（空字符串会伪装成一条消息）: {row}"
    );
}

#[tokio::test]
async fn new_message_moves_the_conversation_to_the_front_with_a_preview() {
    let state = shared_state();
    let account = AccountId::new();

    let older = create_conversation(&state, account, Some("较早的会话")).await;
    let newer = create_conversation(&state, account, Some("较晚的会话")).await;

    // 建会话的时间可能落在同一毫秒：先确认一下初始顺序不是断言的前提，
    // 真正要断言的是“发消息之后”。
    let (_, before) = get_conversations(&state, account, "").await;
    let older_updated_before = row_for(&before, older)["updated_at"].as_i64().unwrap();

    let (status, response) = post_text(&state, account, older, "你好，这是一条消息", None).await;
    assert_eq!(status, StatusCode::CREATED, "发消息必须成功: {response}");

    let (status, after) = get_conversations(&state, account, "").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        first_conversation(&after),
        older,
        "刚发过消息的会话必须排到最前: {after}"
    );
    assert!(
        row_for(&after, newer)["updated_at"].as_i64().unwrap()
            < row_for(&after, older)["updated_at"].as_i64().unwrap(),
        "消息 Accepted 必须推进该会话的 updated_at"
    );
    assert!(
        row_for(&after, older)["updated_at"].as_i64().unwrap() > older_updated_before,
        "updated_at 必须严格前进"
    );
    assert_eq!(
        row_for(&after, older)["last_message_preview"].as_str(),
        Some("你好，这是一条消息")
    );
}

#[tokio::test]
async fn message_preview_is_truncated_and_not_faked() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account, None).await;

    // 恰好 40 个字符：不截断、不补省略号。
    let exact: String = "甲".repeat(CONVERSATION_PREVIEW_CHARS);
    let (status, _) = post_text(&state, account, conversation, &exact, None).await;
    assert_eq!(status, StatusCode::CREATED);

    let (_, body) = get_conversations(&state, account, "").await;
    assert_eq!(
        row_for(&body, conversation)["last_message_preview"].as_str(),
        Some(exact.as_str()),
        "40 个字符以内必须原样返回"
    );

    // 超过 40 个字符：截到 40 个字符并补 `…`。
    let long = "乙".repeat(CONVERSATION_PREVIEW_CHARS + 5);
    let (status, _) = post_text(&state, account, conversation, &long, None).await;
    assert_eq!(status, StatusCode::CREATED);

    let (_, body) = get_conversations(&state, account, "").await;
    let preview = row_for(&body, conversation)["last_message_preview"]
        .as_str()
        .expect("有消息就必须有预览")
        .to_owned();
    assert_eq!(
        preview.chars().count(),
        CONVERSATION_PREVIEW_CHARS + 1,
        "预览必须截到 40 个字符再加一个省略号，实际: {preview}"
    );
    assert!(preview.ends_with('…'), "被截断的预览必须以省略号结尾");
    assert!(
        preview.starts_with(&"乙".repeat(CONVERSATION_PREVIEW_CHARS)),
        "预览必须是正文的前 40 个字符"
    );
}

#[tokio::test]
async fn duplicate_message_does_not_advance_updated_at() {
    let state = shared_state();
    let account = AccountId::new();
    let key = rein_domain::ids::OpId::new().to_string();

    create_conversation(&state, account, Some("第一个")).await;
    let second = create_conversation(&state, account, Some("第二个")).await;

    let (status, ack) = post_text(&state, account, second, "只发一次", Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "首次发送必须成功: {ack}");
    let (_, before) = get_conversations(&state, account, "").await;
    let updated_before = row_for(&before, second)["updated_at"].as_i64().unwrap();
    assert_eq!(
        first_conversation(&before),
        second,
        "首次发送后该会话应在最前"
    );

    // 同一个 idempotency-key、同一正文：服务端必须回 Duplicate，且时间不变。
    let (status, ack) = post_text(&state, account, second, "只发一次", Some(&key)).await;
    assert_eq!(status, StatusCode::CREATED, "幂等重放仍回 201: {ack}");

    let (_, after) = get_conversations(&state, account, "").await;
    assert_eq!(
        row_for(&after, second)["updated_at"].as_i64().unwrap(),
        updated_before,
        "幂等重放不是新活动，不得推进 updated_at（否则重试会把会话顶到最前）"
    );
    assert_eq!(first_conversation(&after), second, "顺序不应因重放而改变");
}

#[tokio::test]
async fn other_accounts_cannot_see_or_write_the_conversation() {
    let state = shared_state();
    let owner = AccountId::new();
    let other = AccountId::new();

    let conversation = create_conversation(&state, owner, Some("私密会话")).await;

    let (status, body) = get_conversations(&state, other, "").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body["conversations"],
        json!([]),
        "别人的列表里不能出现我的会话: {body}"
    );

    // 写入路径同样不可见：越权请求必须 403，且不能改变我的列表。
    let (status, response) = post_text(&state, other, conversation, "偷看", None).await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "越权写入必须 403: {response}"
    );
    assert_eq!(response["error"], "ACCOUNT_MISMATCH");

    let (_, mine) = get_conversations(&state, owner, "").await;
    assert_eq!(mine["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(
        row_for(&mine, conversation)["title"].as_str(),
        Some("私密会话")
    );
}

#[tokio::test]
async fn limit_truncates_and_has_more_is_reported() {
    let state = shared_state();
    let account = AccountId::new();
    for index in 0..3 {
        create_conversation(&state, account, Some(&format!("会话 {index}"))).await;
    }

    let (status, all) = get_conversations(&state, account, "").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(all["conversations"].as_array().unwrap().len(), 3);
    assert_eq!(all["has_more"], false);

    let (status, page) = get_conversations(&state, account, "limit=2").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page["conversations"].as_array().unwrap().len(), 2);
    assert_eq!(page["has_more"], true, "取满一页时必须提示可能还有");

    let (status, page) = get_conversations(&state, account, "limit=1").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(page["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(page["has_more"], true);

    // `0` 与“非法值”都是宽松参数：`0` 取上限、非法值用默认（这里是 200，全部返回）。
    let (_, capped) = get_conversations(&state, account, "limit=0").await;
    assert_eq!(capped["conversations"].as_array().unwrap().len(), 3);
    assert_eq!(capped["has_more"], false);

    let (_, fallback) = get_conversations(&state, account, "limit=abc").await;
    assert_eq!(fallback["conversations"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn empty_account_returns_an_empty_list_not_404() {
    let state = shared_state();
    let account = AccountId::new();

    let (status, body) = get_conversations(&state, account, "").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "没有会话是正常状态，不是 404: {body}"
    );
    assert_eq!(body["conversations"], json!([]));
    assert_eq!(body["has_more"], false);

    // 缺账号头：没有账号就没有列表，必须 400（不能默认成某个账号）。
    let (status, body) = call(&state, "GET", "/v1/conversations", None, &[], Value::Null).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "缺账号必须 400: {body}");
    assert_eq!(body["error"], "PROTOCOL_INVALID_FRAME");
}

#[tokio::test]
async fn sqlite_backend_keeps_the_conversation_list_after_restart() {
    let dir = TempDir::new("sqlite");
    let account = AccountId::new();
    let conversation;

    {
        let state = sqlite_state(&dir);
        conversation = create_conversation(&state, account, Some("重启后仍在")).await;
        let (status, response) = post_text(&state, account, conversation, "落盘的消息", None).await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "SQLite 写入必须成功: {response}"
        );
        let (status, body) = get_conversations(&state, account, "").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            row_for(&body, conversation)["title"].as_str(),
            Some("重启后仍在")
        );
    }

    // 丢掉整个 `Arc<AppState>`（连接、命令服务、内存状态全部丢弃），只留数据库文件。
    let state = sqlite_state(&dir);
    let (status, body) = get_conversations(&state, account, "").await;
    assert_eq!(status, StatusCode::OK, "重启后列表必须还能读: {body}");
    assert_eq!(
        body["conversations"].as_array().unwrap().len(),
        1,
        "索引必须跟着 SQLite 落盘: {body}"
    );
    let row = row_for(&body, conversation);
    assert_eq!(row["title"].as_str(), Some("重启后仍在"));
    assert_eq!(
        row["last_message_preview"].as_str(),
        Some("落盘的消息"),
        "预览从事件表里重建，重启不依赖进程内状态"
    );
}

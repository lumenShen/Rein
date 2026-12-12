//! `GET /v1/export`（账号数据导出）的行为测试。
//!
//! 这些用例锁定的是「账号能取回自己的数据，且取回的是一份**可验证完整**的备份」这份契约：
//!
//! - 空账号也输出 header + footer（`events: 0`），而不是 404/空体；
//! - 三类流（`agenda:<acc>`、`timer:main`、`conv:<id>`）都被遍历，`payload` 原样输出；
//! - 别人的账号的数据**绝不出现**，也不能用查询参数把账号换成别人的；
//! - 历史被裁剪时整份导出 409 `RESYNC_REQUIRED` 并指明是哪条流——绝不返回缺头的备份；
//! - 超过一页（200 条）的流被分页读完，`footer.events` 反映实际导出的条数；
//! - `Content-Type` 是 `application/x-ndjson`，且每一行都是合法 JSON。
//!
//! 事件通过真实写入口（`POST /v1/agenda`、`POST /v1/conversations/.../messages`、
//! `POST /v1/timer`）产生；分页与裁剪用例用 `Sequencer` + `EventSink` / `trim_stream`
//! 直接构造边界数据（与 `tests/agenda.rs`、`tests/messages.rs` 同一套做法）。
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use std::sync::Arc;

use axum::body::Body;
use axum::http::header::CONTENT_TYPE;
use axum::http::{HeaderMap, Request, StatusCode};
use http_body_util::BodyExt;
use rein_domain::ids::{AccountId, ConversationId, StreamId};
use rein_domain::time::Timestamp;
use rein_protocol::event::{AGENDA_ITEM_DELETED, AGENDA_ITEM_UPSERTED, MESSAGE_CREATED};
use rein_protocol::{EventEnvelope, EventKind};
use rein_server::{AppState, app, shared_state};
use rein_server_core::{EventSink, Sequencer};
use rein_server_sync::RetentionPolicy;
use serde_json::{Value, json};
use tower::ServiceExt;

/// 一次 `GET /v1/export` 的原始结果（保留 body 文本，因为 NDJSON 不是单个 JSON 文档）。
struct ExportBody {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

/// 发一次请求，拿回状态、响应头与文本响应体。
async fn call_text(state: &Arc<AppState>, uri: &str, account: Option<AccountId>) -> ExportBody {
    let mut builder = Request::builder().method("GET").uri(uri);
    if let Some(account) = account {
        builder = builder.header("x-rein-account", account.to_string());
    }
    let response = app(Arc::clone(state))
        .oneshot(builder.body(Body::empty()).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = String::from_utf8(bytes.to_vec()).expect("导出的响应体必须是 UTF-8");
    ExportBody {
        status,
        headers,
        body,
    }
}

/// 导出某账号（不带任何查询参数）。
async fn export(state: &Arc<AppState>, account: AccountId) -> ExportBody {
    call_text(state, "/v1/export", Some(account)).await
}

/// 发一次 JSON 请求并断言状态码，返回解析后的响应体。
async fn call_json(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    account: AccountId,
    body: Value,
    expected: StatusCode,
) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("x-rein-account", account.to_string())
        // 只有带请求体的写端点需要 content-type；GET 路径不会走这个 helper。
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app(Arc::clone(state)).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap()
    };
    assert_eq!(status, expected, "{method} {uri} 状态码不符: {parsed}");
    parsed
}

/// 建一个会话。
async fn create_conversation(
    state: &Arc<AppState>,
    account: AccountId,
    title: &str,
) -> ConversationId {
    let body = call_json(
        state,
        "POST",
        "/v1/conversations",
        account,
        json!({ "title": title }),
        StatusCode::CREATED,
    )
    .await;
    ConversationId::parse(
        body["conversation_id"]
            .as_str()
            .expect("必须带 conversation_id"),
    )
    .expect("响应里的会话 ID 必须可解析")
}

/// 通过 HTTP 发一条消息（真实写路径：`CommandService` 分配 `seq`）。
async fn post_message(
    state: &Arc<AppState>,
    account: AccountId,
    conversation: ConversationId,
    text: &str,
) -> Value {
    call_json(
        state,
        "POST",
        &format!("/v1/conversations/{conversation}/messages"),
        account,
        json!({ "text": text }),
        StatusCode::CREATED,
    )
    .await
}

/// 通过 HTTP 写一条日程（真实写路径）。
async fn post_agenda(state: &Arc<AppState>, account: AccountId, title: &str) -> Value {
    call_json(
        state,
        "POST",
        "/v1/agenda",
        account,
        json!({
            "title": title,
            "start_at_utc": 1_700_000_000_000_i64,
            "end_at_utc": 1_700_003_600_000_i64,
        }),
        StatusCode::CREATED,
    )
    .await
}

/// 通过 HTTP 启动番茄钟（写一条 `timer.changed`）。
async fn post_timer_start(state: &Arc<AppState>, account: AccountId) {
    call_json(
        state,
        "POST",
        "/v1/timer",
        account,
        json!({ "command": "start" }),
        StatusCode::OK,
    )
    .await;
}

/// 直接向某条流追加 `count` 条事件（构造分页/裁剪用例，返回分配到的最后一个 `seq`）。
fn append_events(
    state: &Arc<AppState>,
    account: AccountId,
    stream: &StreamId,
    kind: &str,
    count: usize,
) -> u64 {
    state.with_backend_mut(|backend| {
        let mut last = 0;
        for index in 1..=count {
            let seq = Sequencer::next_seq(backend, account, stream).expect("分配序号");
            let event = EventEnvelope::new(
                account,
                stream.clone(),
                seq,
                EventKind::parse(kind).expect("测试使用的事件种类必须合法"),
                Timestamp::system_now(),
                json!({ "text": format!("第 {index} 条"), "index": index }),
            );
            EventSink::append(backend, &event).expect("写入事件");
            last = seq;
        }
        last
    })
}

/// 把 NDJSON 文本解析成行，并断言每一行都是合法 JSON、且以换行结束。
fn ndjson(body: &str) -> Vec<Value> {
    assert!(!body.is_empty(), "导出响应体不能为空");
    assert!(
        body.ends_with('\n'),
        "NDJSON 每行都必须以换行结束（末行也不例外）: {body:?}"
    );
    body.lines()
        .map(|line| {
            serde_json::from_str::<Value>(line)
                .unwrap_or_else(|error| panic!("不是合法的 JSON 行: {line:?}（{error}）"))
        })
        .collect()
}

/// 所有 `kind == "event"` 的行。
fn event_rows(lines: &[Value]) -> Vec<&Value> {
    lines
        .iter()
        .filter(|line| line["kind"] == "event")
        .collect()
}

/// 某条流上的事件行。
fn rows_on_stream<'a>(lines: &'a [Value], stream: &StreamId) -> Vec<&'a Value> {
    let wanted = stream.to_string();
    event_rows(lines)
        .into_iter()
        .filter(|row| row["stream_id"].as_str() == Some(wanted.as_str()))
        .collect()
}

/// 断言导出成功，返回解析后的行。
fn ok_lines(exported: &ExportBody) -> Vec<Value> {
    assert_eq!(
        exported.status,
        StatusCode::OK,
        "导出必须成功: {}",
        exported.body
    );
    ndjson(&exported.body)
}

// ---------------------------------------------------------------------------
// 1) 空账号：只有 header + footer
// ---------------------------------------------------------------------------

/// 空账号没有任何事件，但导出必须仍然是一份**完整**的 NDJSON（header + footer），
/// 而不是 404、空体或只有 header 的残段。
#[tokio::test]
async fn empty_account_exports_header_and_footer_only() {
    let state = shared_state();
    let account = AccountId::new();

    let exported = export(&state, account).await;
    let lines = ok_lines(&exported);

    assert_eq!(lines.len(), 2, "空账号必须只有 header + footer: {lines:?}");
    assert_eq!(lines[0]["kind"], "header");
    assert_eq!(lines[0]["streams"], 2, "agenda + timer 两条固定流");
    assert_eq!(lines[1]["kind"], "footer");
    assert_eq!(lines[1]["events"], 0);
    assert_eq!(lines[1]["cursor"], 0);
    assert!(
        event_rows(&lines).is_empty(),
        "空账号不得出现任何 event 行: {lines:?}"
    );
}

// ---------------------------------------------------------------------------
// 2) 一条日程事件：stream_id 与 payload 原样
// ---------------------------------------------------------------------------

/// 导出的是**原始事件**，不是折叠后的投影：日期条目以 `agenda.item_upserted` 出现，
/// `payload` 与写入时的一致（标题、起止时间都在）。
#[tokio::test]
async fn agenda_event_is_exported_verbatim() {
    let state = shared_state();
    let account = AccountId::new();

    let created = post_agenda(&state, account, "周会").await;
    let item_id = created["item_id"].as_str().expect("必须回显 item_id");
    let seq = created["seq"].as_u64().expect("必须回显 seq");

    let lines = ok_lines(&export(&state, account).await);
    let agenda = StreamId::agenda(account);
    let rows = rows_on_stream(&lines, &agenda);

    assert_eq!(rows.len(), 1, "只写了一条日程: {rows:?}");
    let row = rows[0];
    assert_eq!(row["kind"], "event");
    assert_eq!(row["seq"], seq);
    assert_eq!(row["type"], AGENDA_ITEM_UPSERTED);
    assert!(
        row["server_ts"].as_i64().is_some_and(|ts| ts > 0),
        "server_ts 必须是正数毫秒时间戳: {row}"
    );
    // payload 是原始事件载荷：与写入口落库的那一份逐字段一致（不是折叠后的 items 视图）。
    assert_eq!(row["payload"]["title"], "周会");
    assert_eq!(row["payload"]["start_at_utc"], 1_700_000_000_000_i64);
    assert_eq!(row["payload"]["end_at_utc"], 1_700_003_600_000_i64);
    assert!(
        row["payload"]["id"]
            .as_str()
            .is_some_and(|id| item_id.contains(id)),
        "载荷里的 id 必须是该条目（领域 serde 用裸 UUID）: {row}"
    );
}

// ---------------------------------------------------------------------------
// 3) 一条消息：出现在它自己的 conv: 流里
// ---------------------------------------------------------------------------

/// 消息属于 `conv:<id>` 流；导出必须带上会话的原始事件（正文在 `payload.text`）。
#[tokio::test]
async fn message_appears_on_its_conversation_stream() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account, "AI 对话").await;
    let ack = post_message(&state, account, conversation, "你好，导出我").await;

    let lines = ok_lines(&export(&state, account).await);
    let rows = rows_on_stream(&lines, &StreamId::conversation(conversation));

    assert_eq!(rows.len(), 1, "一个会话一条消息: {rows:?}");
    assert_eq!(rows[0]["type"], MESSAGE_CREATED);
    assert_eq!(rows[0]["seq"], ack["seq"]);
    assert_eq!(rows[0]["payload"]["text"], "你好，导出我");
}

// ---------------------------------------------------------------------------
// 4) timer.changed：出现在 timer:main
// ---------------------------------------------------------------------------

/// 番茄钟的唯一流是固定的 `timer:main`，导出必须覆盖它。
#[tokio::test]
async fn timer_change_appears_on_timer_stream() {
    let state = shared_state();
    let account = AccountId::new();
    post_timer_start(&state, account).await;

    let lines = ok_lines(&export(&state, account).await);
    let rows = rows_on_stream(&lines, &StreamId::timer());

    assert!(!rows.is_empty(), "启动番茄钟必须写出一条事件: {lines:?}");
    assert_eq!(rows[0]["type"], "timer.changed");
    assert_eq!(rows[0]["seq"], 1, "第一条事件从 seq = 1 开始");
}

// ---------------------------------------------------------------------------
// 5) 多个会话：每个会话的事件都在
// ---------------------------------------------------------------------------

/// 会话 id 来自会话索引（`list_conversations`），因此**每个**会话都要被遍历到，
/// 而不是只导第一个。空会话（没有消息）也算一条流，但不产生 event 行。
#[tokio::test]
async fn every_conversation_is_exported() {
    let state = shared_state();
    let account = AccountId::new();

    let first = create_conversation(&state, account, "第一").await;
    let second = create_conversation(&state, account, "第二").await;
    let empty = create_conversation(&state, account, "空的").await;
    post_message(&state, account, first, "A").await;
    post_message(&state, account, second, "B").await;

    let lines = ok_lines(&export(&state, account).await);
    assert_eq!(
        lines[0]["streams"], 5,
        "agenda + timer + 3 个会话（含空会话）: {lines:?}"
    );

    assert_eq!(
        rows_on_stream(&lines, &StreamId::conversation(first)).len(),
        1
    );
    assert_eq!(
        rows_on_stream(&lines, &StreamId::conversation(second)).len(),
        1
    );
    assert!(
        rows_on_stream(&lines, &StreamId::conversation(empty)).is_empty(),
        "空会话不产生事件，但仍然是导出覆盖的流"
    );
    assert_eq!(event_rows(&lines).len(), 2);
}

// ---------------------------------------------------------------------------
// 6) 别人的数据不出现
// ---------------------------------------------------------------------------

/// 账号隔离是导出的底线：另一个账号的流 id 与载荷都不能出现在这份导出里。
#[tokio::test]
async fn other_accounts_data_never_appears() {
    let state = shared_state();
    let mine = AccountId::new();
    let other = AccountId::new();

    post_agenda(&state, mine, "我的日程").await;
    let my_conversation = create_conversation(&state, mine, "我的会话").await;
    post_message(&state, mine, my_conversation, "我的消息").await;

    post_agenda(&state, other, "别人的日程").await;
    let other_conversation = create_conversation(&state, other, "别人的会话").await;
    post_message(&state, other, other_conversation, "别人的消息").await;

    let exported = export(&state, mine).await;
    let lines = ok_lines(&exported);

    // 流 id 层面：别人的 agenda 流与 conv 流一个都不能出现。
    let forbidden_streams = [
        StreamId::agenda(other).to_string(),
        StreamId::conversation(other_conversation).to_string(),
    ];
    for line in &lines {
        let stream = line["stream_id"].as_str().unwrap_or_default();
        assert!(
            !forbidden_streams
                .iter()
                .any(|forbidden| forbidden == stream),
            "别人的流不得出现: {line}"
        );
    }
    // 载荷层面：别人写的正文也不得出现（即使流 id 被改写了也抓得到）。
    assert!(!exported.body.contains("别人的日程"), "别人的日程泄漏了");
    assert!(!exported.body.contains("别人的消息"), "别人的消息泄漏了");
    assert!(!exported.body.contains("别人的会话"), "别人的会话泄漏了");
    // 自己的数据必须都在（避免「过滤太狠」也通过）。
    assert!(exported.body.contains("我的日程"));
    assert!(exported.body.contains("我的消息"));
    // header 里的账号也必须是请求方。
    assert_eq!(lines[0]["account_id"], mine.to_string());
}

// ---------------------------------------------------------------------------
// 7) 历史被裁剪 → 409，且指明流
// ---------------------------------------------------------------------------

/// 一条流的历史被保留窗口裁掉开头后，导出必须整份失败：返回 409 `RESYNC_REQUIRED`，
/// 响应体里的 `stream` 就是那条导不出的流。**绝不**跳过缺失的开头继续往后导——
/// 那会得到一份「看起来完整、实际上缺头」的备份。
#[tokio::test]
async fn trimmed_stream_fails_the_whole_export() {
    let state = shared_state();
    let account = AccountId::new();

    // 其它流是完好的：日程 + 一个会话的三条消息，再把这个会话裁到只剩最后一条。
    post_agenda(&state, account, "完好的日程").await;
    let conversation = create_conversation(&state, account, "会被裁剪").await;
    for text in ["一", "二", "三"] {
        post_message(&state, account, conversation, text).await;
    }
    let removed = state
        .with_backend_mut(|backend| {
            backend.trim_stream(
                account,
                &StreamId::conversation(conversation),
                RetentionPolicy::new(1, 86_400_000),
                Timestamp::system_now(),
            )
        })
        .expect("内存后端裁剪不应失败");
    assert_eq!(removed, 2, "只保留最新一条");

    let exported = export(&state, account).await;
    assert_eq!(
        exported.status,
        StatusCode::CONFLICT,
        "历史被裁剪必须 409，不能给残缺备份: {}",
        exported.body
    );
    let body: Value = serde_json::from_str(&exported.body).expect("409 必须是 JSON，不是 NDJSON");
    assert_eq!(body["error"], "RESYNC_REQUIRED");
    assert_eq!(body["reason"], "trimmed");
    assert_eq!(
        body["stream"].as_str(),
        Some(StreamId::conversation(conversation).to_string().as_str()),
        "409 必须指明是哪条流导不出: {body}"
    );
    assert_eq!(body["cursor"], 3, "409 必须告诉调用方服务端高水位");
    assert!(
        !exported.body.contains("\"kind\":\"header\""),
        "失败时不得留下任何 NDJSON 行: {}",
        exported.body
    );
}

// ---------------------------------------------------------------------------
// 8) 分页：250 条事件全部导出
// ---------------------------------------------------------------------------

/// 一页是 200 条（`REPLAY_PAGE_LIMIT`）：250 条必须读完两页，一条都不能少。
/// 这条用例证明分页循环按 `cursor` 前进，而不是「读一页就当读完了」。
#[tokio::test]
async fn pagination_exports_every_event_beyond_one_page() {
    let state = shared_state();
    let account = AccountId::new();
    let conversation = create_conversation(&state, account, "长会话").await;
    let last_seq = append_events(
        &state,
        account,
        &StreamId::conversation(conversation),
        MESSAGE_CREATED,
        250,
    );
    assert_eq!(last_seq, 250);

    let lines = ok_lines(&export(&state, account).await);
    let rows = rows_on_stream(&lines, &StreamId::conversation(conversation));
    assert_eq!(rows.len(), 250, "250 条事件必须全部导出");
    // 逐条核对自己序号：分页不能跳过、不能重复、不能乱序。
    for (index, row) in rows.iter().enumerate() {
        assert_eq!(row["seq"], (index as u64) + 1, "第 {index} 行的 seq 不符");
    }
    assert_eq!(rows[249]["payload"]["text"], "第 250 条");

    // footer 必须反映实际导出的量。
    let footer = lines.last().expect("必须有 footer");
    assert_eq!(footer["kind"], "footer");
    assert_eq!(footer["events"], 250);
    assert_eq!(footer["cursor"], 250);
}

// ---------------------------------------------------------------------------
// 9) Content-Type
// ---------------------------------------------------------------------------

/// 调用方按 `Content-Type` 决定用 NDJSON 解析器，而不是按响应内容猜。
#[tokio::test]
async fn content_type_is_ndjson() {
    let state = shared_state();
    let account = AccountId::new();

    let exported = export(&state, account).await;
    assert_eq!(exported.status, StatusCode::OK);
    let content_type = exported
        .headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    assert_eq!(content_type, "application/x-ndjson; charset=utf-8");
    assert!(
        content_type.starts_with("application/x-ndjson"),
        "必须是 NDJSON 媒体类型（而不是 application/json）: {content_type}"
    );
}

// ---------------------------------------------------------------------------
// 10) header.account_id 与请求账号一致（含查询参数不能换账号）
// ---------------------------------------------------------------------------

/// `header.account_id` 只能来自 `AccountAuth`；`?account=` 之类的参数不得改变导出范围。
#[tokio::test]
async fn header_reports_the_requesting_account_and_ignores_query_parameters() {
    let state = shared_state();
    let account = AccountId::new();
    let other = AccountId::new();
    post_agenda(&state, account, "我的").await;
    post_agenda(&state, other, "别人的").await;

    let exported = call_text(
        &state,
        &format!(
            "/v1/export?account={other}&stream=agenda:{}",
            StreamId::agenda(other)
        ),
        Some(account),
    )
    .await;
    assert_eq!(exported.status, StatusCode::OK, "{}", exported.body);
    let lines = ndjson(&exported.body);

    assert_eq!(lines[0]["kind"], "header");
    assert_eq!(
        lines[0]["account_id"],
        account.to_string(),
        "header 必须报告请求账号，而不是查询参数里的账号"
    );
    assert_eq!(lines[0]["format"], "rein-export-v1");
    assert!(
        lines[0]["exported_at"].as_i64().is_some_and(|ts| ts > 0),
        "exported_at 必须是正数毫秒时间戳: {}",
        lines[0]
    );
    assert!(
        !exported.body.contains("别人的"),
        "查询参数不得把别人的数据导出来: {}",
        exported.body
    );
}

// ---------------------------------------------------------------------------
// 11) 删除事件同样是「原始数据」
// ---------------------------------------------------------------------------

/// 隐私导出的原则是「能给你的都给你」：同一条流上的删除事件也要原样导出，
/// 否则用户拿到的历史无法解释「这条日程为什么不见了」。
#[tokio::test]
async fn agenda_delete_event_is_exported_too() {
    let state = shared_state();
    let account = AccountId::new();
    let created = post_agenda(&state, account, "稍后删除").await;
    let item_id = created["item_id"].as_str().expect("必须回显 item_id");

    // 直接追加 `agenda.item_deleted`：删除端点的请求形状不是本用例要验证的东西，
    // 这里要验证的是「导出不按 kind 过滤」。
    state.with_backend_mut(|backend| {
        let stream = StreamId::agenda(account);
        let seq = Sequencer::next_seq(backend, account, &stream).expect("分配序号");
        let event = EventEnvelope::new(
            account,
            stream,
            seq,
            EventKind::parse(AGENDA_ITEM_DELETED).expect("合法事件种类"),
            Timestamp::system_now(),
            json!({ "id": item_id }),
        );
        EventSink::append(backend, &event).expect("写入事件");
    });

    let lines = ok_lines(&export(&state, account).await);
    let rows = rows_on_stream(&lines, &StreamId::agenda(account));
    assert_eq!(rows.len(), 2, "upsert 与 delete 都要导出: {rows:?}");
    assert_eq!(rows[0]["type"], AGENDA_ITEM_UPSERTED);
    assert_eq!(rows[1]["type"], AGENDA_ITEM_DELETED);
    assert_eq!(rows[1]["payload"]["id"].as_str(), Some(item_id));
}
